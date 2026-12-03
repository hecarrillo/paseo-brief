import {
  type PluginAgentPanelProps,
  type PluginTab,
  type PluginWorkspacePanelProps,
  useRpc,
  useSettings,
  useSubscription,
  useTabState,
  useWorkspace,
} from "@getpaseo/plugin/client";
import { Icon, Loading, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { z } from "zod";
import {
  answerQuestionRpc,
  closeQuestionRpc,
  completeGrillRpc,
  getBriefRpc,
  markSeenRpc,
  openHtmlRpc,
  requestRefreshRpc,
  setProjectStageRpc,
  startGrillRpc,
  submitBatchRpc,
  updateDecisionStatusRpc,
  watchBriefSubscription,
  type AttachedImageInput,
  type WorkspaceBriefPayload,
} from "../shared/contracts";
import { deriveMapVisualFromArchitecture, resolveBriefVisuals } from "../shared/diagram";
import {
  computeBriefProgress,
  computeNodeProgress,
  type DecisionStatus,
  type ProjectStage,
} from "../shared/schema";
import { companionSettings } from "../shared/settings";
import {
  BatchSendBar,
  type QueuedDecisionNote,
  type QueuedNodeNote,
  type QueuedQuestionAnswer,
} from "./batch-bar";
import {
  DecisionRow,
  formatShortTime,
  GrillBanner,
  HistoryList,
  PartRow,
  QuestionCard,
  ResultList,
} from "./components";
import {
  ActionButton,
  HairlineDivider,
  SectionHeader,
  StatusDot,
  SurfaceCard,
  ThinProgressBar,
} from "./primitives";
import { ProofImageLightbox, type ProofLightboxImage } from "./proof-gallery";
import { useCompanionAgentId } from "./split-controller";
import { RADIUS, SPACE, stageLabel, TYPE } from "./tokens";
import { VisualSection, type PartVisualMeta } from "./visuals";
import type { AttachedImageDraft } from "./web";

const tabStateSchema = z.object({
  view: z.enum(["branch", "repo"]).default("branch"),
  briefId: z.string().optional(),
});

export function BriefPanel(props: PluginWorkspacePanelProps) {
  return <BriefPanelCore {...props} />;
}

export function AgentBriefPanel(props: PluginAgentPanelProps) {
  return <BriefPanelCore {...props} pinnedAgentId={props.params?.agentId ?? props.agentId} />;
}

function toImageInputs(images?: AttachedImageDraft[]): AttachedImageInput[] | undefined {
  if (!images || images.length === 0) return undefined;
  return images.map((img) => ({
    name: img.name,
    mimeType: img.mimeType,
    data: img.data,
  }));
}

function BriefPanelCore({
  theme,
  layout,
  navigation,
  workspaceId,
  tab,
  pinnedAgentId,
}: {
  theme: PluginWorkspacePanelProps["theme"];
  layout: PluginWorkspacePanelProps["layout"];
  navigation?: PluginWorkspacePanelProps["navigation"];
  workspaceId: string;
  tab: PluginTab;
  pinnedAgentId?: string;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const settings = useSettings(companionSettings);
  const compactBeforeSend =
    settings.status === "ready" ? settings.values.compactBeforeSendDefault : false;

  const workspace = useWorkspace(workspaceId, (w) => ({
    name: w.name,
    title: w.title,
    projectDisplayName: w.projectDisplayName,
  }));

  const [tabState, setTabState] = useTabState(tab, tabStateSchema, { view: "branch" });
  const [panelWidth, setPanelWidth] = useState(layout.compact ? 360 : 540);
  const [menuOpen, setMenuOpen] = useState(false);
  const [grillPromptOpen, setGrillPromptOpen] = useState(false);
  const [grillGoalDraft, setGrillGoalDraft] = useState("");

  // Shared selection linking visuals <-> parts list.
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [expandedPartId, setExpandedPartId] = useState<string | null>(null);
  const [expandedDecisionId, setExpandedDecisionId] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<ProofLightboxImage | null>(null);

  // Collapsed-by-default secondary sections.
  const [showResults, setShowResults] = useState(false);
  const [showDecisions, setShowDecisions] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  // Batch queue state.
  const [queuedQuestions, setQueuedQuestions] = useState<Record<string, QueuedQuestionAnswer>>({});
  const [queuedDecisions, setQueuedDecisions] = useState<Record<string, QueuedDecisionNote>>({});
  const [queuedNodes, setQueuedNodes] = useState<Record<string, QueuedNodeNote>>({});
  const [batchGeneralNote, setBatchGeneralNote] = useState("");
  const [batchImages, setBatchImages] = useState<AttachedImageDraft[]>([]);

  const markedSeenForRef = useRef<string | null>(null);

  // Follow the active agent in the sibling chat pane unless pinned or manually switched.
  const tabId = (tab as { id?: string }).id;
  const companionAgentId = useCompanionAgentId(
    workspaceId,
    tabId,
    !pinnedAgentId && !tabState.briefId,
  );

  const effectiveAgentId = pinnedAgentId ?? (!tabState.briefId ? companionAgentId ?? undefined : undefined);
  const requestedBriefId = pinnedAgentId ? undefined : tabState.briefId;
  const queryScopeKey = effectiveAgentId
    ? `agent:${effectiveAgentId}`
    : (requestedBriefId ?? "default");
  const briefQueryKey = ["paseo-brief", "workspace", workspaceId, queryScopeKey] as const;

  const getBrief = useRpc(getBriefRpc);
  const markSeen = useRpc(markSeenRpc);
  const answerQuestion = useRpc(answerQuestionRpc);
  const closeQuestion = useRpc(closeQuestionRpc);
  const updateDecisionStatus = useRpc(updateDecisionStatusRpc);
  const setProjectStage = useRpc(setProjectStageRpc);
  const startGrill = useRpc(startGrillRpc);
  const completeGrill = useRpc(completeGrillRpc);
  const submitBatch = useRpc(submitBatchRpc);
  const openHtml = useRpc(openHtmlRpc);
  const requestRefresh = useRpc(requestRefreshRpc);

  const briefQuery = useQuery({
    queryKey: briefQueryKey,
    queryFn: () =>
      getBrief({
        workspaceId,
        briefId: requestedBriefId,
        agentId: effectiveAgentId,
      }),
    staleTime: 10_000,
  });

  useSubscription(
    watchBriefSubscription,
    { workspaceId },
    () => {
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "workspace", workspaceId] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
    },
  );

  const payload = briefQuery.data;
  const activeBriefId = payload?.briefId ?? requestedBriefId ?? "branch";
  const branch = payload?.branch ?? null;
  const repo = payload?.repo ?? null;

  useEffect(() => {
    const key = `${workspaceId}::${activeBriefId}::${branch?.updatedAt ?? ""}`;
    if (!branch || markedSeenForRef.current === key) return;
    markedSeenForRef.current = key;
    void markSeen({ workspaceId, briefId: activeBriefId }).catch(() => {});
  }, [workspaceId, activeBriefId, branch, markSeen]);

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "workspace", workspaceId] });
    void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
    void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
  };

  const answerMutation = useMutation({
    mutationFn: answerQuestion,
    onMutate: async (vars) => {
      toast.show(vars.sendToAgent === false ? "Saving answer..." : "Sending to agent...", {
        variant: "info",
        durationMs: 1800,
      });
      await queryClient.cancelQueries({ queryKey: briefQueryKey });
      const prev = queryClient.getQueryData<WorkspaceBriefPayload>(briefQueryKey);
      if (prev?.branch) {
        queryClient.setQueryData<WorkspaceBriefPayload>(briefQueryKey, {
          ...prev,
          branch: {
            ...prev.branch,
            questions: prev.branch.questions.map((q) =>
              q.id === vars.questionId
                ? {
                    ...q,
                    status: "answered" as const,
                    deliveryStatus: vars.sendToAgent === false ? "saved_only" : "delivered",
                  }
                : q,
            ),
          },
        });
      }
      return { prev };
    },
    onSuccess: (res) => {
      queryClient.setQueryData(briefQueryKey, res.brief);
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      toast.show(res.deliveryNote || (res.deliveryOk ? "Sent to agent" : "Saved answer"), {
        variant: res.deliveryOk ? "success" : "warning",
      });
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(briefQueryKey, ctx.prev);
      toast.error(err instanceof Error ? err.message : "Could not save answer");
    },
  });

  const dismissMutation = useMutation({
    mutationFn: closeQuestion,
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: briefQueryKey });
      const prev = queryClient.getQueryData<WorkspaceBriefPayload>(briefQueryKey);
      if (prev?.branch) {
        queryClient.setQueryData<WorkspaceBriefPayload>(briefQueryKey, {
          ...prev,
          branch: {
            ...prev.branch,
            questions: prev.branch.questions.map((q) =>
              q.id === vars.questionId ? { ...q, status: "closed" as const } : q,
            ),
          },
        });
      }
      return { prev };
    },
    onSuccess: (res) => {
      queryClient.setQueryData(briefQueryKey, res.brief);
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      toast.show("Dismissed", { variant: "info" });
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(briefQueryKey, ctx.prev);
      toast.error(err instanceof Error ? err.message : "Could not dismiss");
    },
  });

  const decisionStatusMutation = useMutation({
    mutationFn: updateDecisionStatus,
    onSuccess: (res) => {
      queryClient.setQueryData(briefQueryKey, res.brief);
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      toast.show("Updated decision", { variant: "success" });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not update decision"),
  });

  const stageMutation = useMutation({
    mutationFn: setProjectStage,
    onSuccess: (res) => {
      queryClient.setQueryData(briefQueryKey, res.brief);
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      toast.show("Updated stage", { variant: "success" });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not update stage"),
  });

  const startGrillMutation = useMutation({
    mutationFn: startGrill,
    onMutate: () => {
      toast.show("Starting grill-me...", { variant: "info", durationMs: 1800 });
    },
    onSuccess: (res) => {
      queryClient.setQueryData(briefQueryKey, res.brief);
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      setGrillPromptOpen(false);
      setGrillGoalDraft("");
      toast.show(res.message || (res.sent ? "Started grill-me session" : "Grill-me queued"), {
        variant: "success",
      });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not start grill-me"),
  });

  const completeGrillMutation = useMutation({
    mutationFn: completeGrill,
    onMutate: async (vars) => {
      toast.show(
        vars.cancel ? "Closing grill-me..." : "Locking plan & notifying agent...",
        { variant: "info", durationMs: 1800 },
      );
      await queryClient.cancelQueries({ queryKey: briefQueryKey });
      const prev = queryClient.getQueryData<WorkspaceBriefPayload>(briefQueryKey);
      if (prev?.branch?.grillSession) {
        queryClient.setQueryData<WorkspaceBriefPayload>(briefQueryKey, {
          ...prev,
          branch: {
            ...prev.branch,
            grillSession: { ...prev.branch.grillSession, status: "completed" },
          },
        });
      }
      return { prev };
    },
    onSuccess: (res) => {
      queryClient.setQueryData(briefQueryKey, res.brief);
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      toast.show(res.message || "Locked plan", { variant: "success" });
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(briefQueryKey, ctx.prev);
      toast.error(err instanceof Error ? err.message : "Could not update grill-me");
    },
  });

  const batchMutation = useMutation({
    mutationFn: submitBatch,
    onMutate: async (vars) => {
      toast.show(vars.sendToAgent === false ? "Saving batch..." : "Sending batch to agent...", {
        variant: "info",
        durationMs: 1800,
      });
      await queryClient.cancelQueries({ queryKey: briefQueryKey });
      const prev = queryClient.getQueryData<WorkspaceBriefPayload>(briefQueryKey);
      const answeredIds = new Set((vars.questionAnswers ?? []).map((q) => q.questionId));
      if (prev?.branch && answeredIds.size > 0) {
        queryClient.setQueryData<WorkspaceBriefPayload>(briefQueryKey, {
          ...prev,
          branch: {
            ...prev.branch,
            questions: prev.branch.questions.map((q) =>
              answeredIds.has(q.id)
                ? {
                    ...q,
                    status: "answered" as const,
                    deliveryStatus: vars.sendToAgent === false ? "saved_only" : "delivered",
                  }
                : q,
            ),
          },
        });
      }
      return { prev };
    },
    onSuccess: (res) => {
      setQueuedQuestions({});
      setQueuedDecisions({});
      setQueuedNodes({});
      setBatchGeneralNote("");
      setBatchImages([]);
      queryClient.setQueryData(briefQueryKey, res.brief);
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      toast.show(
        res.note ||
          (res.deliveryOk
            ? `Sent batch (${res.sentCount} items)`
            : `Saved batch (${res.sentCount} items)`),
        { variant: res.deliveryOk ? "success" : "warning" },
      );
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(briefQueryKey, ctx.prev);
      toast.error(err instanceof Error ? err.message : "Could not send batch");
    },
  });

  const refreshMutation = useMutation({
    mutationFn: requestRefresh,
    onSuccess: (res) => {
      invalidateAll();
      toast.show(res.message || (res.sent ? "Asked agent to sync brief" : "Sync requested"), {
        variant: "info",
      });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not request sync"),
  });

  const openHtmlMutation = useMutation({
    mutationFn: openHtml,
    onSuccess: (res) => {
      toast.show(res.message || `HTML board ready: ${res.htmlPath}`, {
        variant: res.opened ? "success" : "info",
      });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not open HTML board"),
  });

  const openQuestions = useMemo(
    () =>
      (branch?.questions ?? []).filter(
        (q) => q.status === "open" || q.deliveryStatus === "failed",
      ),
    [branch?.questions],
  );

  const questionNodeIds = useMemo(() => {
    const ids = new Set<string>();
    for (const q of openQuestions) {
      for (const n of q.affectedNodeIds) ids.add(n);
    }
    return ids;
  }, [openQuestions]);

  const partsById = useMemo(() => {
    const map = new Map<string, PartVisualMeta>();
    const branchDone = branch?.stage === "done";
    for (const node of branch?.architecture.nodes ?? []) {
      const nodeDecisions = (branch?.decisions ?? []).filter(
        (d) => d.status !== "superseded" && d.affectsNodes.includes(node.id),
      );
      const np = computeNodeProgress(node, nodeDecisions, { branchDone });
      map.set(node.id, {
        node,
        completionPercent: np.completionPercent ?? 0,
        hasOpenQuestion: questionNodeIds.has(node.id),
      });
    }
    return map;
  }, [branch?.architecture.nodes, branch?.decisions, branch?.stage, questionNodeIds]);

  const nodeLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const node of branch?.architecture.nodes ?? []) {
      map.set(node.id, node.label);
    }
    return map;
  }, [branch?.architecture.nodes]);

  const visuals = useMemo(() => (branch ? resolveBriefVisuals(branch) : []), [branch]);

  const driftedOrCallDecisions = useMemo(() => {
    const coveredByQuestion = new Set<string>();
    for (const q of openQuestions) {
      for (const id of q.affectedDecisionIds) coveredByQuestion.add(id);
    }
    return (branch?.decisions ?? []).filter(
      (d) =>
        (d.status === "drifted" || d.status === "needs_call") && !coveredByQuestion.has(d.id),
    );
  }, [branch?.decisions, openQuestions]);

  const progress = useMemo(() => (branch ? computeBriefProgress(branch) : null), [branch]);

  const handleSelectPart = (partId: string) => {
    setSelectedPartId((prev) => (prev === partId ? null : partId));
    setExpandedPartId(partId);
  };

  if (briefQuery.isLoading && !payload) {
    return <Loading />;
  }

  const availableBriefs = payload?.availableBriefs ?? [];
  const hasGrillNeedingAttention = Boolean(
    branch?.grillSession && branch.grillSession.status !== "completed",
  );
  const needsYouCount =
    openQuestions.length +
    driftedOrCallDecisions.length +
    (branch?.grillSession?.status === "ready_to_lock" ? 1 : 0);
  const hasNeedsYouSection = needsYouCount > 0 || hasGrillNeedingAttention;

  return (
    <View
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      onLayout={(e) => {
        const w = Math.round(e.nativeEvent.layout.width);
        if (w > 0 && Math.abs(w - panelWidth) > 12) {
          setPanelWidth(w);
        }
      }}
    >
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          padding: SPACE.lg,
          gap: SPACE.xl,
          paddingBottom: 48,
        }}
      >
        {/* Multi-agent brief switcher (only shown when 2+ briefs exist in this workspace) */}
        {!pinnedAgentId && availableBriefs.length > 1 ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.md }}>
            {availableBriefs.map((item) => {
              const active = item.briefId === activeBriefId;
              const waiting = item.openQuestions + (item.grillReadyToLock ? 1 : 0);
              return (
                <Pressable
                  key={item.briefId}
                  accessibilityRole="button"
                  onPress={() => setTabState({ ...tabState, briefId: item.briefId })}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingBottom: 4,
                    borderBottomWidth: active ? 2 : 0,
                    borderBottomColor: theme.colors.accent,
                  }}
                >
                  {item.isRunning ? <StatusDot color={theme.colors.accent} /> : null}
                  <Text
                    style={{
                      fontSize: TYPE.meta,
                      fontWeight: active ? "600" : "500",
                      color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                    }}
                    numberOfLines={1}
                  >
                    {item.ownerAgentTitle || item.title}
                    {waiting > 0 ? ` (${waiting})` : ""}
                  </Text>
                </Pressable>
              );
            })}
            {tabState.briefId ? (
              <ActionButton
                label="Follow chat"
                variant="text"
                theme={theme}
                onPress={() => setTabState({ ...tabState, briefId: undefined })}
              />
            ) : null}
          </View>
        ) : null}

        {/* Repo baseline view (opened from overflow menu) */}
        {tabState.view === "repo" ? (
          <View style={{ gap: SPACE.xl }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: SPACE.sm,
              }}
            >
              <Text style={{ fontSize: TYPE.title, fontWeight: "700", color: theme.colors.foreground }}>
                {repo?.repoName || workspace?.projectDisplayName || "Repo baseline"}
              </Text>
              <ActionButton
                label="Back to brief"
                icon="ArrowLeft"
                variant="text"
                theme={theme}
                onPress={() => setTabState({ ...tabState, view: "branch" })}
              />
            </View>

            {!repo ? (
              <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
                No shared repo baseline yet. Agents create it with brief_update_repo_baseline.
              </Text>
            ) : (
              <>
                <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
                  {repo.summary}
                </Text>

                {(() => {
                  const repoVisual = deriveMapVisualFromArchitecture(repo.architecture);
                  return repoVisual ? (
                    <VisualSection
                      visuals={[repoVisual]}
                      panelWidth={panelWidth}
                      theme={theme}
                    />
                  ) : null;
                })()}

                {repo.invariants.length > 0 ? (
                  <View style={{ gap: SPACE.sm }}>
                    <SectionHeader
                      title="Invariants"
                      count={repo.invariants.length}
                      theme={theme}
                    />
                    {repo.invariants.map((inv, idx) => (
                      <View key={inv.id}>
                        <View style={{ paddingVertical: SPACE.sm, gap: 2 }}>
                          <Text style={{ fontSize: TYPE.body, fontWeight: "600", color: theme.colors.foreground }}>
                            {inv.title}
                          </Text>
                          <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
                            {inv.detail}
                          </Text>
                        </View>
                        {idx < repo.invariants.length - 1 ? <HairlineDivider theme={theme} /> : null}
                      </View>
                    ))}
                  </View>
                ) : null}

                {repo.glossary.length > 0 ? (
                  <View style={{ gap: SPACE.sm }}>
                    <SectionHeader title="Glossary" count={repo.glossary.length} theme={theme} />
                    {repo.glossary.map((entry, idx) => (
                      <View key={entry.term}>
                        <View style={{ paddingVertical: SPACE.sm, gap: 2 }}>
                          <Text style={{ fontSize: TYPE.body, fontWeight: "600", color: theme.colors.foreground }}>
                            {entry.term}
                          </Text>
                          <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
                            {entry.meaning}
                          </Text>
                        </View>
                        {idx < repo.glossary.length - 1 ? <HairlineDivider theme={theme} /> : null}
                      </View>
                    ))}
                  </View>
                ) : null}
              </>
            )}
          </View>
        ) : !branch ? (
          /* Empty state when no brief has been created yet */
          <View style={{ gap: SPACE.md, paddingTop: SPACE.xl }}>
            <Text style={{ fontSize: TYPE.title, fontWeight: "700", color: theme.colors.foreground }}>
              {workspace?.title || workspace?.name || "Shared Brief"}
            </Text>
            <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
              No brief yet for this tab. Ask the agent to sync its current plan or start a grill-me session.
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.sm }}>
              <ActionButton
                label={refreshMutation.isPending ? "Requesting..." : "Sync brief"}
                icon="RefreshCw"
                variant="primary"
                theme={theme}
                disabled={refreshMutation.isPending}
                onPress={() =>
                  refreshMutation.mutate({ workspaceId, briefId: activeBriefId })
                }
              />
              <ActionButton
                label="Start grill-me"
                icon="Flame"
                variant="text"
                theme={theme}
                onPress={() => setGrillPromptOpen((v) => !v)}
              />
              {repo ? (
                <ActionButton
                  label="Repo baseline"
                  variant="text"
                  theme={theme}
                  onPress={() => setTabState({ ...tabState, view: "repo" })}
                />
              ) : null}
            </View>
            {grillPromptOpen ? (
              <SurfaceCard theme={theme}>
                <TextInput
                  value={grillGoalDraft}
                  onChangeText={setGrillGoalDraft}
                  placeholder="What are we designing or deciding? (optional)"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={{
                    color: theme.colors.foreground,
                    fontSize: TYPE.body,
                    backgroundColor: theme.colors.surface0,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    borderRadius: RADIUS.sm,
                    paddingHorizontal: SPACE.sm,
                    paddingVertical: 7,
                  }}
                />
                <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
                  <ActionButton
                    label="Start grill-me"
                    variant="primary"
                    theme={theme}
                    disabled={startGrillMutation.isPending}
                    onPress={() =>
                      startGrillMutation.mutate({
                        workspaceId,
                        briefId: activeBriefId,
                        goal: grillGoalDraft.trim() || undefined,
                      })
                    }
                  />
                  <ActionButton
                    label="Cancel"
                    variant="text"
                    theme={theme}
                    onPress={() => setGrillPromptOpen(false)}
                  />
                </View>
              </SurfaceCard>
            ) : null}
          </View>
        ) : (
          /* Active Brief — calm single scroll */
          <>
            {/* 1. Header: title, 1-line summary, 1 status line, 1 thin progress bar */}
            <View style={{ gap: SPACE.sm }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "flex-start",
                  justifyContent: "space-between",
                  gap: SPACE.sm,
                }}
              >
                <Text
                  style={{
                    fontSize: TYPE.title,
                    fontWeight: "700",
                    color: theme.colors.foreground,
                    flex: 1,
                  }}
                >
                  {branch.title}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Brief actions"
                  onPress={() => setMenuOpen((v) => !v)}
                  style={({ pressed }) => ({
                    padding: SPACE.xs,
                    borderRadius: RADIUS.sm,
                    backgroundColor: menuOpen ? theme.colors.surface1 : "transparent",
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <Icon name="MoreHorizontal" size={18} color={theme.colors.foregroundMuted} />
                </Pressable>
              </View>

              <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
                {branch.impactSummary || branch.summary}
              </Text>

              <View
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: SPACE.sm,
                }}
              >
                <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                  {progress && progress.completionPercent !== null
                    ? `${progress.completionPercent}%`
                    : "0%"}
                  {progress && progress.totalActivePartsCount > 0
                    ? ` · ${progress.provenPartsCount}/${progress.totalActivePartsCount} proven`
                    : ""}
                  {` · ${stageLabel(branch.stage)}`}
                  {branch.updatedAt ? ` · ${formatShortTime(branch.updatedAt)}` : ""}
                </Text>
                {payload?.git?.commitsSinceUpdate ? (
                  <Text style={{ fontSize: TYPE.meta, color: theme.colors.statusWarning }}>
                    +{payload.git.commitsSinceUpdate} commit
                    {payload.git.commitsSinceUpdate === 1 ? "" : "s"}
                  </Text>
                ) : null}
              </View>

              <ThinProgressBar percent={progress?.completionPercent ?? 0} theme={theme} />

              {/* Compact overflow menu for secondary chrome (Sync, Grill, Mark done, Repo, HTML) */}
              {menuOpen ? (
                <SurfaceCard theme={theme}>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm }}>
                    <ActionButton
                      label="Sync brief"
                      icon="RefreshCw"
                      variant="text"
                      theme={theme}
                      disabled={refreshMutation.isPending}
                      onPress={() => {
                        setMenuOpen(false);
                        refreshMutation.mutate({ workspaceId, briefId: activeBriefId });
                      }}
                    />
                    <ActionButton
                      label="Start grill-me"
                      icon="Flame"
                      variant="text"
                      theme={theme}
                      onPress={() => {
                        setMenuOpen(false);
                        setGrillPromptOpen(true);
                      }}
                    />
                    <ActionButton
                      label={branch.stage === "done" ? "Reopen" : "Mark done"}
                      icon="CheckCircle2"
                      variant="text"
                      theme={theme}
                      onPress={() => {
                        setMenuOpen(false);
                        const nextStage: ProjectStage =
                          branch.stage === "done" ? "building" : "done";
                        stageMutation.mutate({
                          workspaceId,
                          briefId: activeBriefId,
                          stage: nextStage,
                        });
                      }}
                    />
                    <ActionButton
                      label="Repo baseline"
                      icon="BookOpen"
                      variant="text"
                      theme={theme}
                      onPress={() => {
                        setMenuOpen(false);
                        setTabState({ ...tabState, view: "repo" });
                      }}
                    />
                    <ActionButton
                      label="HTML board"
                      icon="ExternalLink"
                      variant="text"
                      theme={theme}
                      onPress={() => {
                        setMenuOpen(false);
                        openHtmlMutation.mutate({ workspaceId, briefId: activeBriefId });
                      }}
                    />
                  </View>
                </SurfaceCard>
              ) : null}

              {grillPromptOpen ? (
                <SurfaceCard theme={theme}>
                  <TextInput
                    value={grillGoalDraft}
                    onChangeText={setGrillGoalDraft}
                    placeholder="What should we grill and design? (optional)"
                    placeholderTextColor={theme.colors.foregroundMuted}
                    style={{
                      color: theme.colors.foreground,
                      fontSize: TYPE.body,
                      backgroundColor: theme.colors.surface0,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      borderRadius: RADIUS.sm,
                      paddingHorizontal: SPACE.sm,
                      paddingVertical: 7,
                    }}
                  />
                  <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
                    <ActionButton
                      label="Start grill-me"
                      variant="primary"
                      theme={theme}
                      disabled={startGrillMutation.isPending}
                      onPress={() =>
                        startGrillMutation.mutate({
                          workspaceId,
                          briefId: activeBriefId,
                          goal: grillGoalDraft.trim() || undefined,
                        })
                      }
                    />
                    <ActionButton
                      label="Cancel"
                      variant="text"
                      theme={theme}
                      onPress={() => setGrillPromptOpen(false)}
                    />
                  </View>
                </SurfaceCard>
              ) : null}
            </View>

            {/* 2. Needs you (hidden completely when nothing awaits the user) */}
            {hasNeedsYouSection ? (
              <View style={{ gap: SPACE.md }}>
                <SectionHeader
                  title="Needs you"
                  count={needsYouCount > 0 ? needsYouCount : undefined}
                  theme={theme}
                />

                {branch.grillSession && branch.grillSession.status !== "completed" ? (
                  <GrillBanner
                    session={branch.grillSession}
                    settledDecisionCount={branch.decisions.filter((d) => d.status !== "superseded").length}
                    partCount={branch.architecture.nodes.length}
                    theme={theme}
                    busy={completeGrillMutation.isPending}
                    onComplete={(action, finalNote) =>
                      completeGrillMutation.mutate({
                        workspaceId,
                        briefId: activeBriefId,
                        startBuilding: action === "lock_and_build",
                        cancel: action === "cancel",
                        note: finalNote,
                        compactBeforeSend,
                      })
                    }
                  />
                ) : null}

                {openQuestions.map((q) => (
                  <QuestionCard
                    key={q.id}
                    question={q}
                    theme={theme}
                    panelWidth={panelWidth}
                    partsById={partsById}
                    nodeLabelById={nodeLabelById}
                    onSelectNode={handleSelectPart}
                    submitting={answerMutation.isPending}
                    queuedAnswer={queuedQuestions[q.id]}
                    onSubmit={(ans) =>
                      answerMutation.mutate({
                        workspaceId,
                        briefId: activeBriefId,
                        questionId: q.id,
                        optionId: ans.optionId,
                        note: ans.note,
                        images: toImageInputs(ans.images),
                        sendToAgent: ans.sendToAgent,
                        compactBeforeSend,
                      })
                    }
                    onQueueAnswer={(ans) =>
                      setQueuedQuestions((prev) => ({
                        ...prev,
                        [q.id]: {
                          questionId: q.id,
                          questionTitle: q.title,
                          optionId: ans.optionId,
                          optionLabel: ans.optionLabel,
                          note: ans.note,
                          images: ans.images,
                        },
                      }))
                    }
                    onRemoveQueuedAnswer={() =>
                      setQueuedQuestions((prev) => {
                        const next = { ...prev };
                        delete next[q.id];
                        return next;
                      })
                    }
                    onDismiss={() =>
                      dismissMutation.mutate({
                        workspaceId,
                        briefId: activeBriefId,
                        questionId: q.id,
                        reason: "Dismissed from Shared Brief.",
                      })
                    }
                  />
                ))}

                {driftedOrCallDecisions.map((dec) => (
                  <SurfaceCard key={dec.id} theme={theme}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
                      <StatusDot
                        color={
                          dec.status === "needs_call"
                            ? theme.colors.statusDanger
                            : theme.colors.statusWarning
                        }
                      />
                      <Text
                        style={{
                          fontSize: TYPE.body,
                          fontWeight: "600",
                          color: theme.colors.foreground,
                          flex: 1,
                        }}
                      >
                        {dec.title}
                      </Text>
                    </View>
                    <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
                      {dec.driftNote || dec.decision}
                    </Text>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
                      <ActionButton
                        label={dec.status === "needs_call" ? "Approve decision" : "Confirm built"}
                        variant="primary"
                        theme={theme}
                        onPress={() =>
                          decisionStatusMutation.mutate({
                            workspaceId,
                            briefId: activeBriefId,
                            decisionId: dec.id,
                            status: dec.status === "needs_call" ? "agreed" : "built",
                          })
                        }
                      />
                    </View>
                  </SurfaceCard>
                ))}
              </View>
            ) : null}

            {/* Active Batch Send Bar */}
            <BatchSendBar
              theme={theme}
              queuedQuestions={Object.values(queuedQuestions)}
              queuedDecisions={Object.values(queuedDecisions)}
              queuedNodes={Object.values(queuedNodes)}
              generalNote={batchGeneralNote}
              onChangeGeneralNote={setBatchGeneralNote}
              batchImages={batchImages}
              onChangeBatchImages={setBatchImages}
              sending={batchMutation.isPending}
              onRemoveQuestion={(id) =>
                setQueuedQuestions((prev) => {
                  const next = { ...prev };
                  delete next[id];
                  return next;
                })
              }
              onRemoveDecision={(id) =>
                setQueuedDecisions((prev) => {
                  const next = { ...prev };
                  delete next[id];
                  return next;
                })
              }
              onRemoveNode={(id) =>
                setQueuedNodes((prev) => {
                  const next = { ...prev };
                  delete next[id];
                  return next;
                })
              }
              onClearAll={() => {
                setQueuedQuestions({});
                setQueuedDecisions({});
                setQueuedNodes({});
                setBatchGeneralNote("");
                setBatchImages([]);
              }}
              onSend={(sendToAgent) => {
                const allImages = [
                  ...Object.values(queuedQuestions).flatMap((q) => q.images ?? []),
                  ...batchImages,
                ];
                batchMutation.mutate({
                  workspaceId,
                  briefId: activeBriefId,
                  sendToAgent,
                  compactBeforeSend,
                  questionAnswers: Object.values(queuedQuestions).map((q) => ({
                    questionId: q.questionId,
                    optionId: q.optionId,
                    note: q.note,
                    images: toImageInputs(q.images),
                  })),
                  decisionNotes: Object.values(queuedDecisions).map((d) => ({
                    decisionId: d.decisionId,
                    status: d.approveCall ? "agreed" : "drifted",
                    message: d.note,
                  })),
                  nodeNotes: Object.values(queuedNodes).map((n) => ({
                    nodeId: n.nodeId,
                    message: n.note,
                  })),
                  generalNote: batchGeneralNote.trim() || undefined,
                  images: toImageInputs(allImages.length > 0 ? allImages : undefined),
                });
              }}
            />

            {/* 3. Visual (native map/steps/tree/table or generated Mermaid) */}
            {visuals.length > 0 ? (
              <VisualSection
                visuals={visuals}
                partsById={partsById}
                selectedPartId={selectedPartId}
                onSelectPart={handleSelectPart}
                panelWidth={panelWidth}
                theme={theme}
              />
            ) : null}

            {/* 4. Parts list (flat two-line rows with hairline dividers) */}
            {branch.architecture.nodes.length > 0 ? (
              <View style={{ gap: SPACE.xs }}>
                <SectionHeader
                  title="Parts"
                  count={branch.architecture.nodes.length}
                  theme={theme}
                />
                <View style={{ gap: 0 }}>
                  {branch.architecture.nodes.map((node, idx) => (
                    <View key={node.id}>
                      <PartRow
                        node={node}
                        workspaceId={workspaceId}
                        theme={theme}
                        selected={selectedPartId === node.id}
                        expanded={expandedPartId === node.id}
                        hasOpenQuestion={questionNodeIds.has(node.id)}
                        queuedNote={queuedNodes[node.id]?.note}
                        onSelect={() =>
                          setSelectedPartId((prev) => (prev === node.id ? null : node.id))
                        }
                        onToggleExpand={() =>
                          setExpandedPartId((prev) => (prev === node.id ? null : node.id))
                        }
                        onQueueNote={(note) =>
                          setQueuedNodes((prev) => ({
                            ...prev,
                            [node.id]: { nodeId: node.id, nodeLabel: node.label, note },
                          }))
                        }
                        onClearQueuedNote={() =>
                          setQueuedNodes((prev) => {
                            const next = { ...prev };
                            delete next[node.id];
                            return next;
                          })
                        }
                        onOpenLightbox={setLightboxImage}
                      />
                      {idx < branch.architecture.nodes.length - 1 ? (
                        <HairlineDivider theme={theme} />
                      ) : null}
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {/* 5. Results & Decisions (collapsed count rows by default) */}
            {branch.results.length > 0 ? (
              <View style={{ gap: SPACE.sm }}>
                <SectionHeader
                  title="Results"
                  count={branch.results.length}
                  theme={theme}
                  collapsible
                  expanded={showResults}
                  onToggle={() => setShowResults((v) => !v)}
                />
                {showResults ? (
                  <ResultList
                    cards={branch.results}
                    theme={theme}
                    panelWidth={panelWidth}
                    nodeLabelById={nodeLabelById}
                    onSelectNode={handleSelectPart}
                  />
                ) : null}
              </View>
            ) : null}

            {branch.decisions.length > 0 ? (
              <View style={{ gap: SPACE.xs }}>
                <SectionHeader
                  title="Decisions"
                  count={branch.decisions.length}
                  theme={theme}
                  collapsible
                  expanded={showDecisions}
                  onToggle={() => setShowDecisions((v) => !v)}
                />
                {showDecisions ? (
                  <View style={{ gap: 0 }}>
                    {branch.decisions.map((dec, idx) => (
                      <View key={dec.id}>
                        <DecisionRow
                          decision={dec}
                          workspaceId={workspaceId}
                          theme={theme}
                          expanded={expandedDecisionId === dec.id}
                          queuedNote={queuedDecisions[dec.id]?.note}
                          onToggleExpand={() =>
                            setExpandedDecisionId((prev) => (prev === dec.id ? null : dec.id))
                          }
                          onUpdateStatus={(status: DecisionStatus) =>
                            decisionStatusMutation.mutate({
                              workspaceId,
                              briefId: activeBriefId,
                              decisionId: dec.id,
                              status,
                            })
                          }
                          onQueueNote={(note) =>
                            setQueuedDecisions((prev) => ({
                              ...prev,
                              [dec.id]: {
                                decisionId: dec.id,
                                decisionTitle: dec.title,
                                note,
                              },
                            }))
                          }
                          onClearQueuedNote={() =>
                            setQueuedDecisions((prev) => {
                              const next = { ...prev };
                              delete next[dec.id];
                              return next;
                            })
                          }
                          onOpenLightbox={setLightboxImage}
                        />
                        {idx < branch.decisions.length - 1 ? (
                          <HairlineDivider theme={theme} />
                        ) : null}
                      </View>
                    ))}
                  </View>
                ) : null}
              </View>
            ) : null}

            {/* 6. History (collapsed drawer at the bottom — replaces top Latest updates feed) */}
            {branch.updates.length > 0 ? (
              <View style={{ gap: SPACE.sm }}>
                <SectionHeader
                  title="History"
                  count={branch.updates.length}
                  theme={theme}
                  collapsible
                  expanded={showHistory}
                  onToggle={() => setShowHistory((v) => !v)}
                />
                {showHistory ? <HistoryList updates={branch.updates} theme={theme} /> : null}
              </View>
            ) : null}
          </>
        )}
      </ScrollView>

      <ProofImageLightbox
        image={lightboxImage}
        theme={theme}
        onClose={() => setLightboxImage(null)}
      />
    </View>
  );
}
