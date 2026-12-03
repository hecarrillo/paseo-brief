import {
  type PluginAgentPanelProps,
  type PluginTab,
  type PluginWorkspacePanelProps,
  useRpc,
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
} from "../shared/contracts";
import type { ArchitectureNode, Decision, DecisionStatus, ProjectStage } from "../shared/schema";
import {
  BatchSendBar,
  type QueuedDecisionNote,
  type QueuedNodeNote,
  type QueuedQuestionAnswer,
} from "./batch-bar";
import {
  DecisionRow,
  DiagramSection,
  formatShortTime,
  GrillSessionBanner,
  LatestUpdatesSection,
  Pill,
  ProgressBar,
  ProjectSubagentsStrip,
  QuestionCard,
  ResultCardGrid,
  StatusDot,
} from "./components";
import { ProofImageLightbox, type ProofLightboxImage } from "./proof-gallery";
import type { AttachedImageDraft } from "./web";

const tabStateSchema = z.object({
  view: z.enum(["branch", "repo"]).default("branch"),
  briefId: z.string().optional(),
});

type DecisionFilter = "all" | "needs_call" | "drifted" | "agreed" | "built";

export function BriefPanel(props: PluginWorkspacePanelProps) {
  return <BriefPanelCore {...props} />;
}

export function AgentBriefPanel(props: PluginAgentPanelProps) {
  return <BriefPanelCore {...props} pinnedAgentId={props.params?.agentId ?? props.agentId} />;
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
  const workspace = useWorkspace(workspaceId, (w) => ({
    name: w.name,
    title: w.title,
    projectDisplayName: w.projectDisplayName,
  }));

  const [tabState, setTabState] = useTabState(tab, tabStateSchema, { view: "branch" });
  const [decisionFilter, setDecisionFilter] = useState<DecisionFilter>("all");
  const [expandedNodeId, setExpandedNodeId] = useState<string | null>(null);
  const [filterNodeId, setFilterNodeId] = useState<string | null>(null);
  const [expandedDecisionId, setExpandedDecisionId] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<ProofLightboxImage | null>(null);
  const [queuedQuestions, setQueuedQuestions] = useState<Record<string, QueuedQuestionAnswer>>({});
  const [queuedDecisions, setQueuedDecisions] = useState<Record<string, QueuedDecisionNote>>({});
  const [queuedNodes, setQueuedNodes] = useState<Record<string, QueuedNodeNote>>({});
  const [batchGeneralNote, setBatchGeneralNote] = useState("");
  const [batchImages, setBatchImages] = useState<AttachedImageDraft[]>([]);
  const [showNonGoals, setShowNonGoals] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  const [showDecisions, setShowDecisions] = useState(false);
  const [showInvariants, setShowInvariants] = useState(false);
  const [showGlossary, setShowGlossary] = useState(false);
  const [syncPendingSince, setSyncPendingSince] = useState<string | null>(null);
  const [grillDrawerOpen, setGrillDrawerOpen] = useState(false);
  const [grillGoalDraft, setGrillGoalDraft] = useState("");
  const [compactBeforeSend, setCompactBeforeSend] = useState(false);

  // Capture the prior seen timestamp for this visit so newly changed decisions stand out.
  const priorSeenRef = useRef<string | null>(null);
  const markedSeenForRef = useRef<string | null>(null);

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

  const requestedBriefId = pinnedAgentId ? undefined : tabState.briefId;
  const queryScopeKey = pinnedAgentId
    ? `agent:${pinnedAgentId}`
    : (requestedBriefId ?? "default");
  const briefQueryKey = ["paseo-brief", "workspace", workspaceId, queryScopeKey] as const;

  const briefQuery = useQuery({
    queryKey: briefQueryKey,
    queryFn: () =>
      getBrief({
        workspaceId,
        briefId: requestedBriefId,
        agentId: pinnedAgentId,
      }),
  });

  useSubscription(watchBriefSubscription, { workspaceId }, () => {
    void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "workspace", workspaceId] });
    void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
    void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
  });

  const data = briefQuery.data;
  const activeBriefId = data?.briefId ?? requestedBriefId;
  const availableBriefs = data?.availableBriefs ?? [];
  const branch = data?.branch ?? null;
  const repo = data?.repo ?? null;

  useEffect(() => {
    if (!syncPendingSince) return;
    const timer = setTimeout(() => {
      setSyncPendingSince(null);
    }, 30_000);
    return () => clearTimeout(timer);
  }, [syncPendingSince]);

  useEffect(() => {
    if (!branch) return;
    if (priorSeenRef.current === null && branch.lastSeenByUserAt) {
      priorSeenRef.current = branch.lastSeenByUserAt;
    }
    if (
      syncPendingSince &&
      branch.updatedAt > syncPendingSince &&
      branch.updatedByAgentTitle !== "User"
    ) {
      setSyncPendingSince(null);
      toast.show("Shared Brief synced.", { variant: "success" });
    }
    const marker = `${workspaceId}:${activeBriefId ?? "branch"}:${branch.updatedAt}`;
    if (markedSeenForRef.current !== marker) {
      markedSeenForRef.current = marker;
      void markSeen({ workspaceId, briefId: activeBriefId }).catch(() => {});
    }
  }, [activeBriefId, branch, markSeen, syncPendingSince, toast, workspaceId]);

  const answerMutation = useMutation({
    mutationFn: (payload: {
      questionId: string;
      optionId?: string;
      note?: string;
      images?: AttachedImageInput[];
      sendToAgent: boolean;
      retryDelivery?: boolean;
      compactBeforeSend?: boolean;
      compactThresholdPercent?: number;
    }) => answerQuestion({ workspaceId, briefId: activeBriefId, ...payload }),
    onSuccess(result) {
      queryClient.setQueryData(briefQueryKey, result.brief);
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      toast.show(result.deliveryNote, {
        variant: result.deliveryOk ? "success" : "warning",
      });
    },
    onError(error) {
      toast.error(error instanceof Error ? error.message : String(error));
    },
  });

  const closeQuestionMutation = useMutation({
    mutationFn: (payload: { questionId: string; reason: string }) =>
      closeQuestion({ workspaceId, briefId: activeBriefId, ...payload }),
    onSuccess(result) {
      queryClient.setQueryData(briefQueryKey, result.brief);
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      toast.show(result.note, { variant: "success" });
    },
    onError(error) {
      toast.error(error instanceof Error ? error.message : String(error));
    },
  });

  const decisionStatusMutation = useMutation({
    mutationFn: ({
      decisionId,
      status,
      message,
      notifyAgent,
    }: {
      decisionId: string;
      status: DecisionStatus;
      message?: string;
      notifyAgent: boolean;
    }) =>
      updateDecisionStatus({
        workspaceId,
        briefId: activeBriefId,
        decisionId,
        status,
        message,
        notifyAgent,
      }),
    onSuccess(result) {
      queryClient.setQueryData(briefQueryKey, result.brief);
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      toast.show(result.note, { variant: result.notifiedAgentId ? "success" : "info" });
    },
    onError(error) {
      toast.error(error instanceof Error ? error.message : String(error));
    },
  });

  const stageMutation = useMutation({
    mutationFn: (stage: ProjectStage) =>
      setProjectStage({ workspaceId, briefId: activeBriefId, stage }),
    onSuccess(result) {
      queryClient.setQueryData(briefQueryKey, result.brief);
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      toast.show(result.note, { variant: "success" });
    },
    onError(error) {
      toast.error(error instanceof Error ? error.message : String(error));
    },
  });

  const openHtmlMutation = useMutation({
    mutationFn: () => openHtml({ workspaceId, briefId: activeBriefId }),
    onSuccess(result) {
      toast.show(result.message, { variant: result.opened ? "info" : "warning" });
    },
    onError(error) {
      toast.error(error instanceof Error ? error.message : String(error));
    },
  });

  const refreshMutation = useMutation({
    mutationFn: (includeRepoBaseline: boolean) =>
      requestRefresh({
        workspaceId,
        briefId: activeBriefId,
        agentId: pinnedAgentId ?? data?.primaryAgentId ?? undefined,
        includeRepoBaseline,
      }),
    onSuccess(result) {
      if (result.sent) {
        setSyncPendingSince(branch?.updatedAt ?? new Date().toISOString());
      }
      toast.show(result.message, { variant: result.sent ? "info" : "warning" });
    },
    onError(error) {
      toast.error(error instanceof Error ? error.message : String(error));
    },
  });

  const startGrillMutation = useMutation({
    mutationFn: (goal?: string) =>
      startGrill({
        workspaceId,
        briefId: activeBriefId,
        agentId: pinnedAgentId ?? data?.primaryAgentId ?? undefined,
        goal,
      }),
    onSuccess(result) {
      queryClient.setQueryData(briefQueryKey, result.brief);
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      setGrillDrawerOpen(false);
      setGrillGoalDraft("");
      setTabState({ ...tabState, view: "branch" });
      toast.show(result.message, { variant: result.sent ? "success" : "warning" });
    },
    onError(error) {
      toast.error(error instanceof Error ? error.message : String(error));
    },
  });

  const completeGrillMutation = useMutation({
    mutationFn: (options: { startBuilding: boolean; cancel?: boolean; note?: string }) =>
      completeGrill({
        workspaceId,
        briefId: activeBriefId,
        agentId: pinnedAgentId ?? data?.primaryAgentId ?? undefined,
        startBuilding: options.startBuilding,
        cancel: Boolean(options.cancel),
        note: options.note,
        compactBeforeSend,
        compactThresholdPercent: 25,
      }),
    onSuccess(result) {
      queryClient.setQueryData(briefQueryKey, result.brief);
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      toast.show(result.message, { variant: result.sent ? "success" : "info" });
    },
    onError(error) {
      toast.error(error instanceof Error ? error.message : String(error));
    },
  });

  const batchMutation = useMutation({
    mutationFn: (payload: {
      questionAnswers: Array<{
        questionId: string;
        optionId?: string;
        note?: string;
        images?: AttachedImageInput[];
      }>;
      decisionNotes: Array<{ decisionId: string; status: DecisionStatus; message: string }>;
      nodeNotes: Array<{ nodeId: string; message: string }>;
      generalNote?: string;
      images?: AttachedImageInput[];
      sendToAgent: boolean;
      compactBeforeSend?: boolean;
      compactThresholdPercent?: number;
      clearBatchOnSuccess?: boolean;
    }) =>
      submitBatch({
        workspaceId,
        briefId: activeBriefId,
        questionAnswers: payload.questionAnswers,
        decisionNotes: payload.decisionNotes,
        nodeNotes: payload.nodeNotes,
        generalNote: payload.generalNote,
        images: payload.images,
        sendToAgent: payload.sendToAgent,
        compactBeforeSend: payload.compactBeforeSend ?? false,
        compactThresholdPercent: payload.compactThresholdPercent ?? 25,
      }),
    onSuccess(result, variables) {
      queryClient.setQueryData(briefQueryKey, result.brief);
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      if (variables.clearBatchOnSuccess) {
        setQueuedQuestions({});
        setQueuedDecisions({});
        setQueuedNodes({});
        setBatchGeneralNote("");
        setBatchImages([]);
      }
      toast.show(result.note, { variant: result.deliveryOk ? "success" : "warning" });
    },
    onError(error) {
      toast.error(error instanceof Error ? error.message : String(error));
    },
  });

  // Drop queued question answers if a question is no longer open.
  const openQuestionIdsKey = branch
    ? branch.questions
        .filter((q) => q.status === "open")
        .map((q) => q.id)
        .join(",")
    : "";
  useEffect(() => {
    const openSet = new Set(openQuestionIdsKey ? openQuestionIdsKey.split(",") : []);
    setQueuedQuestions((prev) => {
      const entries = Object.entries(prev);
      if (entries.every(([id]) => openSet.has(id))) return prev;
      return Object.fromEntries(entries.filter(([id]) => openSet.has(id)));
    });
  }, [openQuestionIdsKey]);

  const queuedQuestionList = useMemo(() => Object.values(queuedQuestions), [queuedQuestions]);
  const queuedDecisionList = useMemo(() => Object.values(queuedDecisions), [queuedDecisions]);
  const queuedNodeList = useMemo(() => Object.values(queuedNodes), [queuedNodes]);
  const queuedNodeMap = useMemo(
    () => new Map(queuedNodeList.map((n) => [n.nodeId, n])),
    [queuedNodeList],
  );

  const { decisionsById, decisionsByNode, branchNodesById, questionNodeIds } = useMemo(() => {
    const decById = new Map<string, Decision>();
    const decByNode = new Map<string, string[]>();
    const nodesById = new Map<string, ArchitectureNode>();
    const qNodes = new Set<string>();

    if (branch) {
      for (const node of branch.architecture.nodes) {
        nodesById.set(node.id, node);
      }
      for (const dec of branch.decisions) {
        decById.set(dec.id, dec);
        if (dec.status === "superseded") continue;
        for (const nodeId of dec.affectsNodes) {
          const list = decByNode.get(nodeId) ?? [];
          list.push(dec.id);
          decByNode.set(nodeId, list);
        }
      }
      for (const q of branch.questions) {
        if (q.status === "open") {
          for (const nodeId of q.affectedNodeIds) {
            qNodes.add(nodeId);
          }
        }
      }
    }

    return {
      decisionsById: decById,
      decisionsByNode: decByNode,
      branchNodesById: nodesById,
      questionNodeIds: qNodes,
    };
  }, [branch]);

  const activeQuestions = useMemo(
    () =>
      branch
        ? branch.questions.filter(
            (q) => q.status === "open" || (q.status === "answered" && q.deliveryStatus === "failed"),
          )
        : [],
    [branch],
  );
  const pastQuestions = useMemo(
    () =>
      branch
        ? branch.questions.filter(
            (q) => q.status !== "open" && q.deliveryStatus !== "failed",
          )
        : [],
    [branch],
  );

  const filteredDecisions = useMemo(() => {
    if (!branch) return [];
    return branch.decisions.filter((dec) => {
      const statusOk = decisionFilter === "all" || dec.status === decisionFilter;
      const nodeOk = !filterNodeId || dec.affectsNodes.includes(filterNodeId);
      return statusOk && nodeOk;
    });
  }, [branch, decisionFilter, filterNodeId]);

  if (briefQuery.isPending) {
    return <Loading />;
  }

  if (briefQuery.isError) {
    return (
      <View
        style={{
          flex: 1,
          padding: layout.compact ? 14 : 20,
          backgroundColor: theme.colors.surface0,
          gap: 10,
        }}
      >
        <Text style={{ color: theme.colors.statusDanger, fontSize: 14, fontWeight: "700" }}>
          Could not load Shared Brief
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          {briefQuery.error instanceof Error
            ? briefQuery.error.message
            : String(briefQuery.error)}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => void briefQuery.refetch()}
          style={{
            alignSelf: "flex-start",
            backgroundColor: theme.colors.surface2,
            borderColor: theme.colors.border,
            borderWidth: 1,
            paddingHorizontal: 11,
            paddingVertical: 7,
            borderRadius: 8,
          }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
            Retry
          </Text>
        </Pressable>
      </View>
    );
  }

  const padding = layout.compact ? 12 : 18;
  const summary = data?.summary;
  const git = data?.git;
  const isWaitingForSync = Boolean(syncPendingSince) || refreshMutation.isPending;
  const grillSession = branch?.grillSession ?? null;
  const isGrillOpen =
    grillSession?.status === "active" || grillSession?.status === "ready_to_lock";

  const openQuestionsOnly = activeQuestions.filter((q) => q.status === "open");
  const unqueuedRecommended = openQuestionsOnly.filter(
    (q) => !queuedQuestions[q.id] && q.options.length > 0,
  );
  const settledDecisionsCount = branch
    ? branch.decisions.filter((d) => d.status === "agreed" || d.status === "built").length
    : 0;

  const handleQueueAllRecommended = () => {
    if (unqueuedRecommended.length === 0) return;
    setQueuedQuestions((prev) => {
      const next = { ...prev };
      for (const q of unqueuedRecommended) {
        const opt = q.options.find((o) => o.recommended) ?? q.options[0];
        if (!opt) continue;
        next[q.id] = {
          questionId: q.id,
          questionTitle: q.title,
          optionId: opt.id,
          optionLabel: `${opt.id}. ${opt.label}`,
        };
      }
      return next;
    });
    toast.show(
      `Queued recommended choice for ${unqueuedRecommended.length} question(s). Review or send round below.`,
      { variant: "info" },
    );
  };

  const renderQuestionsBlock = () =>
    activeQuestions.length > 0 ? (
      <View style={{ gap: 8 }}>
        {isGrillOpen ? (
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 6,
            }}
          >
            <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "700" }}>
              Round {grillSession?.round ?? 1} questions ({activeQuestions.length})
            </Text>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
              Tap a diagram part chip to inspect above
            </Text>
          </View>
        ) : (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text style={{ color: theme.colors.statusWarning, fontSize: 14, fontWeight: "700" }}>
              Waiting on you ({activeQuestions.length})
            </Text>
          </View>
        )}
        {activeQuestions.map((question, idx) => (
          <QuestionCard
            key={question.id}
            question={question}
            decisionsById={decisionsById}
            nodesById={branchNodesById}
            theme={theme}
            compact={layout.compact}
            defaultExpanded={idx === 0 || isGrillOpen || question.deliveryStatus === "failed"}
            submitting={
              answerMutation.isPending ||
              batchMutation.isPending ||
              closeQuestionMutation.isPending
            }
            queuedAnswer={queuedQuestions[question.id]}
            agentContextPercent={
              data?.questionAgentContextPercents?.[question.id] ??
              data?.primaryAgentContextPercent ??
              null
            }
            compactBeforeSend={compactBeforeSend}
            onToggleCompactBeforeSend={setCompactBeforeSend}
            onSelectNode={(nodeId) => setExpandedNodeId(nodeId)}
            onQueueAnswer={(item) => {
              setQueuedQuestions((prev) => ({ ...prev, [item.questionId]: item }));
              toast.show(`Added ${item.questionId} to batch.`, { variant: "info" });
            }}
            onRemoveQueuedAnswer={(questionId) =>
              setQueuedQuestions((prev) => {
                const next = { ...prev };
                delete next[questionId];
                return next;
              })
            }
            onSubmitAnswer={(payload) => answerMutation.mutate(payload)}
            onCloseQuestion={(questionId, reason) =>
              closeQuestionMutation.mutate({ questionId, reason })
            }
          />
        ))}
      </View>
    ) : null;

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding, gap: 14, paddingBottom: 40 }}
    >
      {/* Top toolbar */}
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <View style={{ flexDirection: "row", gap: 6 }}>
          {(["branch", "repo"] as const).map((mode) => {
            const active = tabState.view === mode;
            return (
              <Pressable
                key={mode}
                accessibilityRole="button"
                onPress={() => {
                  setTabState({ ...tabState, view: mode });
                  setExpandedNodeId(null);
                  setFilterNodeId(null);
                }}
                style={{
                  paddingHorizontal: 11,
                  paddingVertical: 5,
                  borderRadius: 999,
                  backgroundColor: active ? theme.colors.accent : theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: active ? theme.colors.accent : theme.colors.border,
                }}
              >
                <Text
                  style={{
                    color: active ? theme.colors.accentForeground : theme.colors.foreground,
                    fontSize: 12,
                    fontWeight: "700",
                  }}
                >
                  {mode === "branch" ? "Branch" : "Repo"}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          {(git?.commitsSinceUpdate ?? 0) > 0 && (
            <Pill label={`${git?.commitsSinceUpdate} commits behind`} color={theme.colors.statusWarning} />
          )}
          {(git?.dirtyFilesCount ?? 0) > 0 && (
            <Pill label={`${git?.dirtyFilesCount} uncommitted`} color={theme.colors.statusWarning} />
          )}
          {data?.primaryAgentId && navigation?.openAgent && (
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                navigation.openAgent({ agentId: data.primaryAgentId!, focusHost: true })
              }
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 9,
                paddingVertical: 5,
                borderRadius: 8,
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.accent,
                borderWidth: 1,
              }}
            >
              <Icon name="MessageSquare" size={12} color={theme.colors.accent} />
              <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>
                Open agent
              </Text>
            </Pressable>
          )}
          {tabState.view === "branch" && !isGrillOpen && (
            <Pressable
              disabled={startGrillMutation.isPending}
              accessibilityRole="button"
              onPress={() => setGrillDrawerOpen((prev) => !prev)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 9,
                paddingVertical: 5,
                borderRadius: 8,
                backgroundColor: grillDrawerOpen ? theme.colors.accent : theme.colors.surface2,
                borderColor: grillDrawerOpen ? theme.colors.accent : theme.colors.border,
                borderWidth: 1,
              }}
            >
              <Icon
                name="Flame"
                size={12}
                color={grillDrawerOpen ? theme.colors.accentForeground : theme.colors.foreground}
              />
              <Text
                style={{
                  color: grillDrawerOpen ? theme.colors.accentForeground : theme.colors.foreground,
                  fontSize: 12,
                  fontWeight: "600",
                }}
              >
                Grill me
              </Text>
            </Pressable>
          )}
          <Pressable
            disabled={isWaitingForSync}
            accessibilityRole="button"
            onPress={() => refreshMutation.mutate(tabState.view === "repo")}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 9,
              paddingVertical: 5,
              borderRadius: 8,
              backgroundColor: theme.colors.surface2,
              borderColor: summary?.isStale ? theme.colors.statusWarning : theme.colors.border,
              borderWidth: 1,
            }}
          >
            <Icon name="RefreshCw" size={12} color={theme.colors.foreground} />
            <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
              {isWaitingForSync ? "Waiting..." : "Sync"}
            </Text>
          </Pressable>

          <Pressable
            disabled={openHtmlMutation.isPending}
            accessibilityRole="button"
            onPress={() => openHtmlMutation.mutate()}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 9,
              paddingVertical: 5,
              borderRadius: 8,
              backgroundColor: theme.colors.surface2,
              borderColor: theme.colors.border,
              borderWidth: 1,
            }}
          >
            <Icon name="ExternalLink" size={12} color={theme.colors.foreground} />
            <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
              Host HTML
            </Text>
          </Pressable>
        </View>
      </View>

      {/* Per-agent brief switcher when multiple agent tabs have briefs in this workspace */}
      {tabState.view === "branch" && !pinnedAgentId && availableBriefs.length > 1 && (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 6,
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderRadius: 10,
            backgroundColor: theme.colors.surface1,
            borderColor: theme.colors.border,
            borderWidth: 1,
          }}
        >
          <Text
            style={{
              color: theme.colors.foregroundMuted,
              fontSize: 11,
              fontWeight: "700",
              marginRight: 2,
            }}
          >
            Agent briefs ({availableBriefs.length}):
          </Text>
          {availableBriefs.map((opt) => {
            const isSelected = opt.briefId === activeBriefId;
            const dotColor =
              opt.openQuestions > 0 || opt.grillReadyToLock
                ? theme.colors.statusWarning
                : opt.isRunning
                  ? theme.colors.accent
                  : theme.colors.foregroundMuted;
            const shortTitle =
              opt.title.length > 26 ? `${opt.title.slice(0, 25)}…` : opt.title;
            return (
              <Pressable
                key={opt.briefId}
                accessibilityRole="button"
                onPress={() => {
                  setTabState({ ...tabState, view: "branch", briefId: opt.briefId });
                  setExpandedNodeId(null);
                  setFilterNodeId(null);
                  setQueuedQuestions({});
                  setQueuedDecisions({});
                  setQueuedNodes({});
                  setBatchGeneralNote("");
                  setBatchImages([]);
                  priorSeenRef.current = null;
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                  borderRadius: 999,
                  backgroundColor: isSelected ? theme.colors.accent : theme.colors.surface2,
                  borderWidth: 1,
                  borderColor: isSelected
                    ? theme.colors.accent
                    : opt.openQuestions > 0 || opt.grillReadyToLock
                      ? theme.colors.statusWarning
                      : theme.colors.border,
                }}
              >
                <StatusDot
                  color={isSelected ? theme.colors.accentForeground : dotColor}
                  size={6}
                />
                <Text
                  style={{
                    color: isSelected ? theme.colors.accentForeground : theme.colors.foreground,
                    fontSize: 11,
                    fontWeight: isSelected ? "700" : "600",
                  }}
                >
                  {shortTitle}
                </Text>
                {opt.openQuestions > 0 && (
                  <Text
                    style={{
                      color: isSelected
                        ? theme.colors.accentForeground
                        : theme.colors.statusWarning,
                      fontSize: 10,
                      fontWeight: "700",
                    }}
                  >
                    · {opt.openQuestions} Q
                  </Text>
                )}
                {opt.grillReadyToLock && (
                  <Text
                    style={{
                      color: isSelected
                        ? theme.colors.accentForeground
                        : theme.colors.statusSuccess,
                      fontSize: 10,
                      fontWeight: "700",
                    }}
                  >
                    · lock
                  </Text>
                )}
              </Pressable>
            );
          })}
        </View>
      )}

      {/* Pinned agent indicator when opened as an agent-scoped panel */}
      {pinnedAgentId && (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: 8,
            backgroundColor: theme.colors.surface1,
            borderColor: theme.colors.border,
            borderWidth: 1,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
            <Icon name="Compass" size={12} color={theme.colors.accent} />
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
              Agent brief{data?.primaryAgentTitle ? ` · ${data.primaryAgentTitle}` : ""}
            </Text>
          </View>
          {availableBriefs.length > 1 && (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>
              {availableBriefs.length} separate briefs in this workspace
            </Text>
          )}
        </View>
      )}

      {/* Start Grill-me inline composer */}
      {grillDrawerOpen && tabState.view === "branch" && !isGrillOpen && (
        <View
          style={{
            backgroundColor: theme.colors.surface1,
            borderColor: theme.colors.accent,
            borderWidth: 1,
            borderRadius: 12,
            padding: layout.compact ? 12 : 14,
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="Flame" size={14} color={theme.colors.accent} />
            <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700" }}>
              Start /grill-with-docs session in Shared Brief
            </Text>
          </View>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
            The agent checks existing ADRs and glossary first, maps the architecture diagram, posts
            each round of design questions under the diagram, and preserves/updates `docs/adr/` ADRs
            and `GLOSSARY.md` as decisions settle.
          </Text>
          <TextInput
            value={grillGoalDraft}
            onChangeText={setGrillGoalDraft}
            placeholder="What do you want to design or stress-test? (optional — defaults to this branch)"
            placeholderTextColor={theme.colors.foregroundMuted}
            style={{
              backgroundColor: theme.colors.surface2,
              borderColor: theme.colors.border,
              borderWidth: 1,
              borderRadius: 8,
              paddingHorizontal: 10,
              paddingVertical: 7,
              color: theme.colors.foreground,
              fontSize: 12,
            }}
          />
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Pressable
              disabled={startGrillMutation.isPending}
              accessibilityRole="button"
              onPress={() => startGrillMutation.mutate(grillGoalDraft.trim() || undefined)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 12,
                paddingVertical: 7,
                borderRadius: 8,
                backgroundColor: theme.colors.accent,
                opacity: startGrillMutation.isPending ? 0.55 : 1,
              }}
            >
              <Icon name="Flame" size={12} color={theme.colors.accentForeground} />
              <Text
                style={{
                  color: theme.colors.accentForeground,
                  fontSize: 12,
                  fontWeight: "700",
                }}
              >
                {startGrillMutation.isPending ? "Starting..." : "Start grill-me"}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => setGrillDrawerOpen(false)}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 7,
                borderRadius: 8,
                backgroundColor: theme.colors.surface2,
              }}
            >
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
                Cancel
              </Text>
            </Pressable>
          </View>
        </View>
      )}

      {/* Corrupt JSON or branch mismatch banners */}
      {data?.parseError && (
        <View
          style={{
            backgroundColor: theme.colors.surface1,
            borderColor: theme.colors.statusDanger,
            borderWidth: 1,
            borderRadius: 10,
            padding: 12,
            gap: 4,
          }}
        >
          <Text style={{ color: theme.colors.statusDanger, fontSize: 13, fontWeight: "700" }}>
            Corrupt branch.json (writes blocked)
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            {data.parseError}
          </Text>
        </View>
      )}

      {git?.branchMismatch && branch && (
        <View
          style={{
            backgroundColor: theme.colors.surface1,
            borderColor: theme.colors.statusWarning,
            borderWidth: 1,
            borderRadius: 10,
            padding: 12,
            gap: 4,
          }}
        >
          <Text style={{ color: theme.colors.statusWarning, fontSize: 13, fontWeight: "700" }}>
            Branch mismatch
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            This brief belongs to {branch.branch}, but HEAD is on {git.branch}. Ask the agent to
            archive it before writing for {git.branch}.
          </Text>
        </View>
      )}

      {tabState.view === "branch" ? (
        branch ? (
          <>
            {/* Compact header + provenance */}
            <View style={{ gap: 4 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 8,
                }}
              >
                <Text
                  style={{
                    color: theme.colors.foreground,
                    fontSize: 18,
                    fontWeight: "700",
                    flexShrink: 1,
                  }}
                >
                  {branch.title}
                </Text>
                <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                  {(summary?.openQuestions ?? 0) > 0 && (
                    <Pill label={`${summary?.openQuestions} open`} color={theme.colors.statusWarning} />
                  )}
                  {(summary?.needsCallDecisions ?? 0) > 0 && (
                    <Pill label={`${summary?.needsCallDecisions} call`} color={theme.colors.statusWarning} />
                  )}
                  {(summary?.driftedDecisions ?? 0) > 0 && (
                    <Pill label={`${summary?.driftedDecisions} drift`} color={theme.colors.statusDanger} />
                  )}
                  {typeof summary?.completionPercent === "number" ? (
                    <Pill
                      label={`${summary.completionPercent}% complete`}
                      color={
                        summary.completionPercent === 100
                          ? theme.colors.statusSuccess
                          : theme.colors.accent
                      }
                    />
                  ) : (
                    <Pill
                      label={`${summary?.builtDecisions ?? 0}/${summary?.totalActiveDecisions ?? 0} built`}
                      color={
                        (summary?.totalActiveDecisions ?? 0) > 0 &&
                        summary?.builtDecisions === summary?.totalActiveDecisions
                          ? theme.colors.statusSuccess
                          : theme.colors.foregroundMuted
                      }
                    />
                  )}
                  {(summary?.totalActivePartsCount ?? 0) > 0 && (
                    <Pill
                      label={`${summary?.provenPartsCount ?? 0}/${summary?.totalActivePartsCount ?? 0} proven`}
                      color={
                        summary?.provenPartsCount === summary?.totalActivePartsCount
                          ? theme.colors.statusSuccess
                          : theme.colors.statusWarning
                      }
                    />
                  )}
                  {branch.stage === "done" ? (
                    <Pressable
                      disabled={stageMutation.isPending}
                      accessibilityRole="button"
                      onPress={() => stageMutation.mutate("ready_to_test")}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        paddingHorizontal: 8,
                        paddingVertical: 2,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: theme.colors.statusSuccess,
                        backgroundColor: theme.colors.surface2,
                      }}
                    >
                      <Icon name="Check" size={10} color={theme.colors.statusSuccess} />
                      <Text style={{ color: theme.colors.statusSuccess, fontSize: 11, fontWeight: "700" }}>
                        Done
                      </Text>
                    </Pressable>
                  ) : (
                    <Pressable
                      disabled={stageMutation.isPending}
                      accessibilityRole="button"
                      onPress={() => stageMutation.mutate("done")}
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 2,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor:
                          branch.stage === "ready_to_test" ||
                          ((summary?.totalActiveDecisions ?? 0) > 0 &&
                            summary?.builtDecisions === summary?.totalActiveDecisions)
                            ? theme.colors.statusSuccess
                            : theme.colors.border,
                        backgroundColor: theme.colors.surface2,
                      }}
                    >
                      <Text
                        style={{
                          color:
                            branch.stage === "ready_to_test" ||
                            ((summary?.totalActiveDecisions ?? 0) > 0 &&
                              summary?.builtDecisions === summary?.totalActiveDecisions)
                              ? theme.colors.statusSuccess
                              : theme.colors.foregroundMuted,
                          fontSize: 11,
                          fontWeight: "700",
                        }}
                      >
                        {branch.stage === "ready_to_test" ||
                        ((summary?.totalActiveDecisions ?? 0) > 0 &&
                          summary?.builtDecisions === summary?.totalActiveDecisions)
                          ? "Ready to test · Mark done"
                          : "Mark done"}
                      </Text>
                    </Pressable>
                  )}
                </View>
              </View>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 18 }}>
                {branch.impactSummary ?? branch.summary}
              </Text>
              {typeof summary?.completionPercent === "number" && (
                <View style={{ gap: 3, paddingTop: 2 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <ProgressBar
                      percent={summary.completionPercent}
                      color={
                        summary.completionPercent === 100
                          ? theme.colors.statusSuccess
                          : summary.completionPercent >= 75
                            ? theme.colors.accent
                            : theme.colors.statusWarning
                      }
                      height={5}
                      theme={theme}
                    />
                    <Text
                      style={{
                        color:
                          summary.completionPercent === 100
                            ? theme.colors.statusSuccess
                            : theme.colors.foregroundMuted,
                        fontSize: 11,
                        fontWeight: "700",
                      }}
                    >
                      {summary.completionPercent}%
                    </Text>
                  </View>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>
                    50% implemented · 75% tested in dev · 90% prod gated · 100% live in prod (no gates)
                  </Text>
                </View>
              )}
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                Updated {formatShortTime(branch.updatedAt)}
                {branch.updatedByAgentTitle ? ` by ${branch.updatedByAgentTitle}` : ""}
                {branch.lastVerifiedCommit ? ` · verified ${branch.lastVerifiedCommit.slice(0, 7)}` : ""}
              </Text>
            </View>

            {/* Active Grill-me Focus Banner */}
            {isGrillOpen && grillSession && (
              <GrillSessionBanner
                grill={grillSession}
                openQuestionsCount={openQuestionsOnly.length}
                unqueuedRecommendedCount={unqueuedRecommended.length}
                settledDecisionsCount={settledDecisionsCount}
                nodesCount={branch.architecture.nodes.length}
                completing={completeGrillMutation.isPending}
                onQueueAllRecommended={handleQueueAllRecommended}
                onComplete={(opts) => completeGrillMutation.mutate(opts)}
                theme={theme}
                compact={layout.compact}
              />
            )}

            {/* Open Questions ABOVE diagram in normal mode; BELOW diagram during Grill-me for diagram focus */}
            {!isGrillOpen && renderQuestionsBlock()}

            {/* Project Subagents Strip (uncluttered per-project visibility) */}
            {(data?.subagents?.length ?? 0) > 0 && (
              <ProjectSubagentsStrip
                subagents={data!.subagents}
                theme={theme}
                compact={layout.compact}
                variant="panel"
                onOpenAgent={
                  navigation?.openAgent
                    ? (agentId) => navigation.openAgent({ agentId, focusHost: true })
                    : undefined
                }
              />
            )}

            {/* Latest Updates Feed (above diagram in normal mode) */}
            {!isGrillOpen && (
              <LatestUpdatesSection
                updates={branch.updates}
                decisions={branch.decisions}
                nodesById={branchNodesById}
                priorSeenAt={priorSeenRef.current}
                theme={theme}
                onJumpDecision={(decisionId) => {
                  setDecisionFilter("all");
                  setFilterNodeId(null);
                  setExpandedDecisionId(decisionId);
                }}
                onJumpNode={(nodeId) => setExpandedNodeId(nodeId)}
              />
            )}

            {/* Key Results & Findings Cards (above diagram when populated) */}
            {(branch.results?.length ?? 0) > 0 && (
              <View style={{ gap: 8 }}>
                <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "700" }}>
                  Key results &amp; findings ({branch.results.length})
                </Text>
                <ResultCardGrid
                  cards={branch.results}
                  nodesById={branchNodesById}
                  onSelectNode={(nodeId) => setExpandedNodeId(nodeId)}
                  theme={theme}
                  compact={layout.compact}
                />
              </View>
            )}

            {/* DIAGRAM FIRST + EXPANDABLE ARCHITECTURE PARTS */}
            <DiagramSection
              workspaceId={workspaceId}
              architecture={branch.architecture}
              decisionsById={decisionsById}
              decisionsByNode={decisionsByNode}
              questionNodeIds={questionNodeIds}
              branchDone={branch.stage === "done"}
              expandedNodeId={expandedNodeId}
              filterNodeId={filterNodeId}
              queuedNodeNotes={queuedNodeMap}
              onToggleExpandNode={setExpandedNodeId}
              onFilterByNode={setFilterNodeId}
              onJumpDecision={(decisionId) => {
                setShowDecisions(true);
                setDecisionFilter("all");
                setExpandedDecisionId(decisionId);
              }}
              onQueueNodeNote={(item) => {
                setQueuedNodes((prev) => ({ ...prev, [item.nodeId]: item }));
                toast.show(`Added ${item.nodeLabel} note to batch.`, { variant: "info" });
              }}
              onRemoveNodeNote={(nodeId) =>
                setQueuedNodes((prev) => {
                  const next = { ...prev };
                  delete next[nodeId];
                  return next;
                })
              }
              onSendNodeNoteNow={(item) =>
                batchMutation.mutate({
                  questionAnswers: [],
                  decisionNotes: [],
                  nodeNotes: [{ nodeId: item.nodeId, message: item.message }],
                  sendToAgent: true,
                })
              }
              onPreviewImage={setLightboxImage}
              theme={theme}
              compact={layout.compact}
            />

            {/* During Grill-me, render current round questions directly beneath the diagram */}
            {isGrillOpen && renderQuestionsBlock()}

            {/* Locked Decisions (collapsed by default unless drifted/needs_call or expanded by user) */}
            {branch.decisions.length > 0 && (() => {
              const hasAttentionDecisions =
                (summary?.needsCallDecisions ?? 0) > 0 || (summary?.driftedDecisions ?? 0) > 0;
              const decisionsVisible =
                showDecisions || hasAttentionDecisions || Boolean(filterNodeId);
              return (
                <View style={{ gap: 8 }}>
                  <View
                    style={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 6,
                    }}
                  >
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setShowDecisions((prev) => !prev)}
                      style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
                    >
                      <Icon
                        name={decisionsVisible ? "ChevronDown" : "ChevronRight"}
                        size={13}
                        color={theme.colors.foregroundMuted}
                      />
                      <Text
                        style={{
                          color: decisionsVisible
                            ? theme.colors.foreground
                            : theme.colors.foregroundMuted,
                          fontSize: 13,
                          fontWeight: "700",
                        }}
                      >
                        Decisions ({summary?.builtDecisions ?? 0}/{summary?.totalActiveDecisions ?? branch.decisions.length} built)
                      </Text>
                      {!decisionsVisible && (summary?.needsCallDecisions ?? 0) === 0 && (summary?.driftedDecisions ?? 0) === 0 && (
                        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                          · click to view
                        </Text>
                      )}
                    </Pressable>
                    {filterNodeId && (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => setFilterNodeId(null)}
                        style={{
                          paddingHorizontal: 7,
                          paddingVertical: 2,
                          borderRadius: 6,
                          backgroundColor: theme.colors.surface2,
                        }}
                      >
                        <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>
                          {branchNodesById.get(filterNodeId)?.label ?? filterNodeId} ×
                        </Text>
                      </Pressable>
                    )}

                    {decisionsVisible && (
                      <View style={{ flexDirection: "row", gap: 4, flexWrap: "wrap" }}>
                        {(
                          [
                            ["all", "All"],
                            ["needs_call", "Call"],
                            ["drifted", "Drift"],
                            ["agreed", "Agreed"],
                            ["built", "Built"],
                          ] as const
                        ).map(([key, label]) => {
                          const active = decisionFilter === key;
                          return (
                            <Pressable
                              key={key}
                              accessibilityRole="button"
                              onPress={() => setDecisionFilter(key)}
                              style={{
                                paddingHorizontal: 8,
                                paddingVertical: 3,
                                borderRadius: 999,
                                backgroundColor: active ? theme.colors.accent : theme.colors.surface1,
                                borderWidth: 1,
                                borderColor: active ? theme.colors.accent : theme.colors.border,
                              }}
                            >
                              <Text
                                style={{
                                  color: active
                                    ? theme.colors.accentForeground
                                    : theme.colors.foregroundMuted,
                                  fontSize: 11,
                                  fontWeight: "600",
                                }}
                              >
                                {label}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    )}
                  </View>

                  {decisionsVisible &&
                    (filteredDecisions.length > 0 ? (
                      <View style={{ gap: 6 }}>
                        {filteredDecisions.map((decision) => (
                          <DecisionRow
                            key={decision.id}
                            workspaceId={workspaceId}
                            decision={decision}
                            nodesById={branchNodesById}
                            theme={theme}
                            compact={layout.compact}
                            expanded={expandedDecisionId === decision.id}
                            isNewSinceSeen={Boolean(
                              priorSeenRef.current && decision.updatedAt > priorSeenRef.current,
                            )}
                            queuedNote={queuedDecisions[decision.id]}
                            onToggle={() =>
                              setExpandedDecisionId((prev) =>
                                prev === decision.id ? null : decision.id,
                              )
                            }
                            updating={decisionStatusMutation.isPending || batchMutation.isPending}
                            onSendNote={(payload) => decisionStatusMutation.mutate(payload)}
                            onQueueNote={(item) => {
                              setQueuedDecisions((prev) => ({ ...prev, [item.decisionId]: item }));
                              toast.show(`Added ${item.decisionId} note to batch.`, { variant: "info" });
                            }}
                            onRemoveQueuedNote={(decisionId) =>
                              setQueuedDecisions((prev) => {
                                const next = { ...prev };
                                delete next[decisionId];
                                return next;
                              })
                            }
                            onSelectNode={(nodeId) => setExpandedNodeId(nodeId)}
                            onPreviewImage={setLightboxImage}
                          />
                        ))}
                      </View>
                    ) : (
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                        No decisions match this filter.
                      </Text>
                    ))}
                </View>
              );
            })()}

            {/* Latest Updates Feed (below decisions during Grill-me to keep diagram + round questions at top) */}
            {isGrillOpen && (
              <LatestUpdatesSection
                updates={branch.updates}
                decisions={branch.decisions}
                nodesById={branchNodesById}
                priorSeenAt={priorSeenRef.current}
                theme={theme}
                onJumpDecision={(decisionId) => {
                  setDecisionFilter("all");
                  setFilterNodeId(null);
                  setExpandedDecisionId(decisionId);
                }}
                onJumpNode={(nodeId) => setExpandedNodeId(nodeId)}
              />
            )}

            {/* Collapsed drawers */}
            {branch.nonGoals.length > 0 && (
              <View style={{ gap: 6 }}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setShowNonGoals((prev) => !prev)}
                  style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
                >
                  <Icon
                    name={showNonGoals ? "ChevronDown" : "ChevronRight"}
                    size={13}
                    color={theme.colors.foregroundMuted}
                  />
                  <Text
                    style={{
                      color: theme.colors.foregroundMuted,
                      fontSize: 12,
                      fontWeight: "600",
                    }}
                  >
                    Out of scope ({branch.nonGoals.length})
                  </Text>
                </Pressable>
                {showNonGoals && (
                  <View
                    style={{
                      backgroundColor: theme.colors.surface1,
                      borderColor: theme.colors.border,
                      borderWidth: 1,
                      borderRadius: 10,
                      padding: 10,
                      gap: 4,
                    }}
                  >
                    {branch.nonGoals.map((item, idx) => (
                      <Text
                        key={`${item}-${idx}`}
                        style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}
                      >
                        • {item}
                      </Text>
                    ))}
                  </View>
                )}
              </View>
            )}

            {pastQuestions.length > 0 && (
              <View style={{ gap: 6 }}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setShowResolved((prev) => !prev)}
                  style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
                >
                  <Icon
                    name={showResolved ? "ChevronDown" : "ChevronRight"}
                    size={13}
                    color={theme.colors.foregroundMuted}
                  />
                  <Text
                    style={{
                      color: theme.colors.foregroundMuted,
                      fontSize: 12,
                      fontWeight: "600",
                    }}
                  >
                    Past questions ({pastQuestions.length})
                  </Text>
                </Pressable>
                {showResolved &&
                  pastQuestions.map((question) => (
                    <QuestionCard
                      key={question.id}
                      question={question}
                      decisionsById={decisionsById}
                      nodesById={branchNodesById}
                      theme={theme}
                      compact={layout.compact}
                      defaultExpanded={false}
                      submitting={false}
                      onSubmitAnswer={() => {}}
                    />
                  ))}
              </View>
            )}
          </>
        ) : (
          <View
            style={{
              backgroundColor: theme.colors.surface1,
              borderColor: theme.colors.border,
              borderWidth: 1,
              borderRadius: 12,
              padding: 18,
              gap: 10,
            }}
          >
            <Text style={{ color: theme.colors.foreground, fontSize: 16, fontWeight: "700" }}>
              No brief for {workspace?.title ?? workspace?.name ?? "this worktree"}
            </Text>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
              {git?.isGitRepo
                ? "Finish a grill-me session or ask the agent to map this branch."
                : "This folder is not a git repository. Open a repo or worktree to track a branch brief."}
            </Text>
            {git?.isGitRepo && (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Pressable
                  disabled={startGrillMutation.isPending}
                  accessibilityRole="button"
                  onPress={() => setGrillDrawerOpen(true)}
                  style={{
                    backgroundColor: theme.colors.accent,
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderRadius: 8,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <Icon name="Flame" size={13} color={theme.colors.accentForeground} />
                  <Text
                    style={{
                      color: theme.colors.accentForeground,
                      fontSize: 12,
                      fontWeight: "700",
                    }}
                  >
                    Start grill-me
                  </Text>
                </Pressable>
                <Pressable
                  disabled={isWaitingForSync}
                  accessibilityRole="button"
                  onPress={() => refreshMutation.mutate(false)}
                  style={{
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    borderWidth: 1,
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderRadius: 8,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <Icon name="Compass" size={13} color={theme.colors.foreground} />
                  <Text
                    style={{
                      color: theme.colors.foreground,
                      fontSize: 12,
                      fontWeight: "700",
                    }}
                  >
                    {isWaitingForSync ? "Asking agent..." : "Build brief with agent"}
                  </Text>
                </Pressable>
              </View>
            )}
          </View>
        )
      ) : repo ? (
        <View style={{ gap: 14 }}>
          <View style={{ gap: 4 }}>
            <Text style={{ color: theme.colors.foreground, fontSize: 18, fontWeight: "700" }}>
              {repo.repoName}
            </Text>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 18 }}>
              {repo.summary}
            </Text>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
              Updated {formatShortTime(repo.updatedAt)}
              {repo.updatedByAgentTitle ? ` by ${repo.updatedByAgentTitle}` : ""}
            </Text>
          </View>

          <DiagramSection
            workspaceId={workspaceId}
            architecture={repo.architecture}
            decisionsByNode={new Map()}
            questionNodeIds={new Set()}
            expandedNodeId={expandedNodeId}
            onToggleExpandNode={setExpandedNodeId}
            onPreviewImage={setLightboxImage}
            theme={theme}
            compact={layout.compact}
          />

          {repo.invariants.length > 0 && (
            <View style={{ gap: 6 }}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setShowInvariants((prev) => !prev)}
                style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
              >
                <Icon
                  name={showInvariants ? "ChevronDown" : "ChevronRight"}
                  size={13}
                  color={theme.colors.foregroundMuted}
                />
                <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700" }}>
                  Repo rules ({repo.invariants.length})
                </Text>
              </Pressable>
              {showInvariants &&
                repo.invariants.map((inv) => (
                  <View
                    key={inv.id}
                    style={{
                      backgroundColor: theme.colors.surface1,
                      borderColor: theme.colors.border,
                      borderWidth: 1,
                      borderRadius: 8,
                      padding: 10,
                      gap: 3,
                    }}
                  >
                    <Text
                      style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700" }}
                    >
                      {inv.id}: {inv.title}
                    </Text>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                      {inv.detail}
                    </Text>
                  </View>
                ))}
            </View>
          )}

          {repo.glossary.length > 0 && (
            <View style={{ gap: 6 }}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setShowGlossary((prev) => !prev)}
                style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
              >
                <Icon
                  name={showGlossary ? "ChevronDown" : "ChevronRight"}
                  size={13}
                  color={theme.colors.foregroundMuted}
                />
                <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700" }}>
                  Terms ({repo.glossary.length})
                </Text>
              </Pressable>
              {showGlossary &&
                repo.glossary.map((entry) => (
                  <View
                    key={entry.term}
                    style={{
                      backgroundColor: theme.colors.surface1,
                      borderColor: theme.colors.border,
                      borderWidth: 1,
                      borderRadius: 8,
                      padding: 10,
                      gap: 2,
                    }}
                  >
                    <Text
                      style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700" }}
                    >
                      {entry.term}
                    </Text>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                      {entry.meaning}
                    </Text>
                  </View>
                ))}
            </View>
          )}
        </View>
      ) : (
        <View
          style={{
            backgroundColor: theme.colors.surface1,
            borderColor: theme.colors.border,
            borderWidth: 1,
            borderRadius: 12,
            padding: 18,
            gap: 10,
          }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 16, fontWeight: "700" }}>
            No repo baseline for {workspace?.projectDisplayName ?? "this repo"}
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
            Build the repo diagram once. Every worktree inherits it.
          </Text>
          <Pressable
            disabled={isWaitingForSync}
            accessibilityRole="button"
            onPress={() => refreshMutation.mutate(true)}
            style={{
              alignSelf: "flex-start",
              backgroundColor: theme.colors.accent,
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 8,
            }}
          >
            <Text
              style={{
                color: theme.colors.accentForeground,
                fontSize: 12,
                fontWeight: "700",
              }}
            >
              {isWaitingForSync ? "Asking agent..." : "Build repo map with agent"}
            </Text>
          </Pressable>
        </View>
      )}
    </ScrollView>
    {tabState.view === "branch" && branch && (
      <BatchSendBar
        questionAnswers={queuedQuestionList}
        decisionNotes={queuedDecisionList}
        nodeNotes={queuedNodeList}
        generalNote={batchGeneralNote}
        onChangeGeneralNote={setBatchGeneralNote}
        batchImages={batchImages}
        onChangeBatchImages={setBatchImages}
        onRemoveQuestion={(questionId) =>
          setQueuedQuestions((prev) => {
            const next = { ...prev };
            delete next[questionId];
            return next;
          })
        }
        onRemoveDecision={(decisionId) =>
          setQueuedDecisions((prev) => {
            const next = { ...prev };
            delete next[decisionId];
            return next;
          })
        }
        onRemoveNode={(nodeId) =>
          setQueuedNodes((prev) => {
            const next = { ...prev };
            delete next[nodeId];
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
        onSendBatch={(sendToAgent) =>
          batchMutation.mutate({
            questionAnswers: queuedQuestionList.map((q) => ({
              questionId: q.questionId,
              optionId: q.optionId,
              note: q.note,
              images:
                q.images && q.images.length > 0
                  ? q.images.map(({ data, mimeType, name }) => ({ data, mimeType, name }))
                  : undefined,
            })),
            decisionNotes: queuedDecisionList.map((d) => ({
              decisionId: d.decisionId,
              status: d.status,
              message: d.message,
            })),
            nodeNotes: queuedNodeList.map((n) => ({
              nodeId: n.nodeId,
              message: n.message,
            })),
            generalNote: batchGeneralNote.trim() || undefined,
            images:
              batchImages.length > 0
                ? batchImages.map(({ data, mimeType, name }) => ({ data, mimeType, name }))
                : undefined,
            sendToAgent,
            compactBeforeSend,
            compactThresholdPercent: 25,
            clearBatchOnSuccess: true,
          })
        }
        actionLabel={isGrillOpen ? `Send round ${grillSession?.round ?? 1}` : "Send all"}
        agentContextPercent={data?.primaryAgentContextPercent ?? null}
        compactBeforeSend={compactBeforeSend}
        onToggleCompactBeforeSend={setCompactBeforeSend}
        sending={batchMutation.isPending}
        theme={theme}
        compact={layout.compact}
      />
    )}
    <ProofImageLightbox
      image={lightboxImage}
      theme={theme}
      onClose={() => setLightboxImage(null)}
    />
    </View>
  );
}
