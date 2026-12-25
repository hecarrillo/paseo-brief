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
import { copyText, Icon, Loading, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View, type ScrollView as NativeScrollView } from "react-native";
import { z } from "zod";
import {
  answerQuestionRpc,
  closeQuestionRpc,
  completeGrillRpc,
  exportProofPdfRpc,
  getBriefRpc,
  markSeenRpc,
  openExportedReportRpc,
  openHtmlRpc,
  requestRefreshRpc,
  resolveQaRpc,
  setProjectStageRpc,
  startGrillRpc,
  submitBatchRpc,
  updateDecisionStatusRpc,
  watchBriefSubscription,
  type AttachedImageInput,
  type WorkspaceBriefPayload,
} from "../shared/contracts";
import { deriveMapVisualFromArchitecture, resolveBriefVisuals } from "../shared/diagram";
import { buildProjectShareCopy, resolveBriefPurpose } from "../shared/share-copy";
import {
  compareQuestionsInOrder,
  computeBriefProgress,
  computeNodeProgress,
  computeVerificationSummary,
  isBriefQaReady,
  type DecisionStatus,
  type ProjectStage,
  type QaHandoffStatus,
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
  grillActionToCompletePayload,
  GrillBanner,
  HistoryList,
  PartRow,
  QuestionCard,
  ReadyToBuildBar,
  ResultList,
  ShareBlurbCard,
} from "./components";
import { GrillModeCanvas } from "./grill-canvas";
import { DevQaHandoffCard, ProjectAdrList } from "./qa-adr";
import {
  ActionButton,
  HairlineDivider,
  SectionHeader,
  StatusDot,
  SurfaceCard,
} from "./primitives";
import { ProofImageLightbox, type ProofLightboxImage } from "./proof-gallery";
import {
  VerificationReportView,
  type ExportedPdfArtifact,
} from "./report-view";
import { useCompanionAgentId } from "./split-controller";
import {
  questionKindColor,
  questionKindLabel,
  RADIUS,
  SPACE,
  stageLabel,
  TYPE,
} from "./tokens";
import { VisualSection, type PartVisualMeta } from "./visuals";
import {
  downloadBase64File,
  openBase64InNewTab,
  openExternal,
  type AttachedImageDraft,
} from "./web";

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
  const [shareOpen, setShareOpen] = useState(false);
  const [grillPromptOpen, setGrillPromptOpen] = useState(false);
  const [grillGoalDraft, setGrillGoalDraft] = useState("");

  // Shared selection linking visuals <-> parts detail.
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [expandedPartId, setExpandedPartId] = useState<string | null>(null);
  const [expandedDecisionId, setExpandedDecisionId] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<ProofLightboxImage | null>(null);
  const [exportedPdf, setExportedPdf] = useState<ExportedPdfArtifact | null>(null);

  useEffect(() => {
    setExportedPdf(null);
  }, [workspaceId, pinnedAgentId, tabState.briefId]);

  // Active expanded item in "Needs you" (first waiting item by default).
  const [activeWaitingKey, setActiveWaitingKey] = useState<string | null>(null);

  // Collapsed-by-default bottom drawer row (Parts, Results, Decisions, ADRs, History, Blurb).
  const [openDrawer, setOpenDrawer] = useState<
    "parts" | "results" | "decisions" | "adrs" | "history" | "blurb" | null
  >(null);

  // Top-level brief mode: Overview | Report (isolated verification & proofs) | Grill (dedicated grill canvas).
  const [briefMode, setBriefMode] = useState<"overview" | "report" | "grill">("overview");
  const lastAutoGrillKeyRef = useRef<string | null>(null);

  const scrollRef = useRef<NativeScrollView | null>(null);
  const needsYouYRef = useRef<number>(0);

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
  const resolveQa = useRpc(resolveQaRpc);
  const startGrill = useRpc(startGrillRpc);
  const completeGrill = useRpc(completeGrillRpc);
  const submitBatch = useRpc(submitBatchRpc);
  const openHtml = useRpc(openHtmlRpc);
  const exportProofPdf = useRpc(exportProofPdfRpc);
  const openExportedReport = useRpc(openExportedReportRpc);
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

  const resolveQaMutation = useMutation({
    mutationFn: resolveQa,
    onSuccess: (res) => {
      queryClient.setQueryData(briefQueryKey, res.brief);
      invalidateAll();
      toast.show(res.note, {
        variant: res.status === "passed" ? "success" : "info",
      });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not update Dev QA"),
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
        vars.cancel
          ? "Closing grill-me..."
          : vars.forceCompact
            ? "Compacting & starting build..."
            : "Locking plan & notifying agent...",
        { variant: "info", durationMs: vars.forceCompact ? 3500 : 1800 },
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

  const exportPdfMutation = useMutation({
    mutationFn: exportProofPdf,
    onMutate: () => {
      toast.show("Generating PDF proof report...", { variant: "info", durationMs: 2500 });
    },
    onSuccess: (res) => {
      const artifact: ExportedPdfArtifact = {
        fileName: res.fileName,
        pdfPath: res.pdfPath,
        pdfBase64: res.pdfBase64,
        htmlPath: res.htmlPath,
        localUrl: res.localUrl,
        tailscaleUrl: res.tailscaleUrl,
        includedScreenshots: res.includedScreenshots,
        includedChecks: res.includedChecks,
        excludedChecks: res.excludedChecks,
      };
      setExportedPdf(artifact);
      toast.show(res.message, {
        variant: res.pdfPath ? "success" : "info",
        durationMs: 4500,
      });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not export PDF report");
    },
  });

  const openExportedReportMutation = useMutation({
    mutationFn: openExportedReport,
    onSuccess: (res) => {
      if (!res.opened) {
        toast.show(res.message, { variant: "warning" });
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not open exported report");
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
      (branch?.questions ?? [])
        .filter((q) => q.status === "open" || q.deliveryStatus === "failed")
        .slice()
        .sort(compareQuestionsInOrder),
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
  const verificationSummary = useMemo(
    () => (branch ? computeVerificationSummary(branch) : null),
    [branch],
  );
  const purposeSentence = useMemo(() => (branch ? resolveBriefPurpose(branch) : ""), [branch]);
  const shareCopy = useMemo(() => (branch ? buildProjectShareCopy(branch) : null), [branch]);

  const grillActiveOrReady = Boolean(
    branch?.grillSession && branch.grillSession.status !== "completed",
  );
  const grillSessionKey = grillActiveOrReady
    ? `${workspaceId}::${activeBriefId}::${branch?.grillSession?.startedAt ?? ""}`
    : null;

  // Automatically open the dedicated Grill Mode canvas when entering an active grill session,
  // while still letting the user switch to Overview or Report freely.
  useEffect(() => {
    if (grillSessionKey) {
      if (lastAutoGrillKeyRef.current !== grillSessionKey) {
        lastAutoGrillKeyRef.current = grillSessionKey;
        setBriefMode("grill");
      }
    } else if (briefMode === "grill") {
      setBriefMode("overview");
    }
  }, [grillSessionKey, briefMode]);

  const handleSelectPart = (partId: string) => {
    setSelectedPartId((prev) => (prev === partId ? null : partId));
    setExpandedPartId(partId);
  };

  const handleCopyShare = async (text: string, label: string) => {
    try {
      await copyText(text);
      toast.show(`Copied ${label}`, { variant: "success" });
    } catch {
      toast.error(`Could not copy ${label}`);
    }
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

  type WaitingItem =
    | { key: string; kind: "grill"; label: string; title: string; age: string; color: string }
    | {
        key: string;
        kind: "question";
        label: string;
        title: string;
        age: string;
        color: string;
        question: (typeof openQuestions)[number];
      }
    | {
        key: string;
        kind: "decision";
        label: string;
        title: string;
        age: string;
        color: string;
        decision: (typeof driftedOrCallDecisions)[number];
      };

  const waitingItems: WaitingItem[] = [];
  if (branch?.grillSession && branch.grillSession.status === "ready_to_lock") {
    waitingItems.push({
      key: "grill",
      kind: "grill",
      label: "Lock plan",
      title: branch.grillSession.goal || `Round ${branch.grillSession.round}`,
      age: formatShortTime(branch.grillSession.startedAt),
      color: theme.colors.statusSuccess,
    });
  }
  for (const q of openQuestions) {
    waitingItems.push({
      key: `q:${q.id}`,
      kind: "question",
      label: questionKindLabel(q.kind),
      title: q.title,
      age: formatShortTime(q.askedAt),
      color: questionKindColor(q.kind, theme),
      question: q,
    });
  }
  for (const dec of driftedOrCallDecisions) {
    waitingItems.push({
      key: `d:${dec.id}`,
      kind: "decision",
      label: dec.status === "needs_call" ? "Needs call" : "Drifted",
      title: dec.title,
      age: formatShortTime(dec.updatedAt),
      color:
        dec.status === "needs_call" ? theme.colors.statusDanger : theme.colors.statusWarning,
      decision: dec,
    });
  }

  const resolvedWaitingKey =
    waitingItems.find((item) => item.key === activeWaitingKey)?.key ??
    waitingItems[0]?.key ??
    null;

  const selectedNode =
    selectedPartId && branch
      ? branch.architecture.nodes.find((n) => n.id === selectedPartId) ?? null
      : null;

  const isTwoColumn = panelWidth >= 900 && hasNeedsYouSection;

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
        ref={scrollRef}
        style={{ flex: 1 }}
        contentContainerStyle={{
          padding: SPACE.lg,
          gap: SPACE.lg,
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
                      dense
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
            {availableBriefs.filter((b) => b.briefId !== activeBriefId && b.updatedAt).length > 0 ? (
              <SurfaceCard theme={theme}>
                <Text
                  style={{
                    fontSize: TYPE.meta,
                    fontWeight: "600",
                    color: theme.colors.foregroundMuted,
                  }}
                >
                  Existing briefs in this worktree
                </Text>
                {availableBriefs
                  .filter((b) => b.briefId !== activeBriefId && b.updatedAt)
                  .map((item) => {
                    const waiting = item.openQuestions + (item.grillReadyToLock ? 1 : 0);
                    return (
                      <Pressable
                        key={item.briefId}
                        accessibilityRole="button"
                        onPress={() => setTabState({ ...tabState, briefId: item.briefId })}
                        style={({ pressed }) => ({
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: SPACE.sm,
                          paddingVertical: SPACE.xs,
                          opacity: pressed ? 0.75 : 1,
                        })}
                      >
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                          <Text
                            style={{
                              fontSize: TYPE.body,
                              fontWeight: "600",
                              color: theme.colors.foreground,
                            }}
                            numberOfLines={1}
                          >
                            {item.title}
                          </Text>
                          <Text
                            style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}
                            numberOfLines={1}
                          >
                            {item.ownerAgentTitle || item.briefId}
                            {item.completionPercent !== null ? ` · ${item.completionPercent}%` : ""}
                            {waiting > 0 ? ` · ${waiting} waiting` : ""}
                          </Text>
                        </View>
                        <Text style={{ fontSize: TYPE.meta, color: theme.colors.accent, fontWeight: "500" }}>
                          Open
                        </Text>
                      </Pressable>
                    );
                  })}
              </SurfaceCard>
            ) : null}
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
          /* Active Brief — purpose + diagram first, Needs you right below, collapsed drawers at bottom */
          <>
            {/* 1. Header: Title, foreground purpose sentence, single status line (+ waiting jump link) */}
            <View style={{ gap: SPACE.xs }}>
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
                <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                  {shareCopy ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Share blurb and one-liner"
                      onPress={() => {
                        setShareOpen((v) => !v);
                        setMenuOpen(false);
                      }}
                      style={({ pressed }) => ({
                        padding: SPACE.xs,
                        borderRadius: RADIUS.sm,
                        backgroundColor: shareOpen ? theme.colors.surface1 : "transparent",
                        opacity: pressed ? 0.7 : 1,
                      })}
                    >
                      <Icon
                        name="Share2"
                        size={16}
                        color={shareOpen ? theme.colors.accent : theme.colors.foregroundMuted}
                      />
                    </Pressable>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Brief actions"
                    onPress={() => {
                      setMenuOpen((v) => !v);
                      setShareOpen(false);
                    }}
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
              </View>

              {purposeSentence ? (
                <Text style={{ fontSize: TYPE.body, color: theme.colors.foreground }}>
                  {purposeSentence}
                </Text>
              ) : null}

              <View
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: SPACE.sm,
                  paddingTop: 2,
                }}
              >
                <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                  {stageLabel(branch.stage)}
                  {progress && progress.completionPercent !== null
                    ? ` · ${progress.completionPercent}%`
                    : " · 0%"}
                  {progress && progress.totalActivePartsCount > 0
                    ? ` · ${progress.provenPartsCount}/${progress.totalActivePartsCount} proven`
                    : ""}
                  {branch.updatedAt ? ` · ${formatShortTime(branch.updatedAt)}` : ""}
                </Text>
                {payload?.git?.commitsSinceUpdate ? (
                  <Text style={{ fontSize: TYPE.meta, color: theme.colors.statusWarning }}>
                    +{payload.git.commitsSinceUpdate} commit
                    {payload.git.commitsSinceUpdate === 1 ? "" : "s"}
                  </Text>
                ) : null}
                {needsYouCount > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      if (!isTwoColumn && needsYouYRef.current > 0) {
                        scrollRef.current?.scrollTo({
                          y: Math.max(0, needsYouYRef.current - 12),
                          animated: true,
                        });
                      }
                    }}
                    style={({ pressed }) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      opacity: pressed ? 0.7 : 1,
                    })}
                  >
                    <StatusDot color={theme.colors.statusWarning} />
                    <Text
                      style={{
                        fontSize: TYPE.meta,
                        fontWeight: "600",
                        color: theme.colors.statusWarning,
                      }}
                    >
                      {needsYouCount} need{needsYouCount === 1 ? "s" : ""} you{isTwoColumn ? "" : " ↓"}
                    </Text>
                  </Pressable>
                ) : null}
              </View>

              {/* Inline Share & Release Blurb card */}
              {shareOpen && shareCopy ? (
                <View style={{ paddingTop: SPACE.xs }}>
                  <ShareBlurbCard
                    copy={shareCopy}
                    theme={theme}
                    onClose={() => setShareOpen(false)}
                  />
                </View>
              ) : null}

              {/* Compact overflow menu for secondary chrome */}
              {menuOpen ? (
                <View style={{ paddingTop: SPACE.xs }}>
                  <SurfaceCard theme={theme}>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm }}>
                      {shareCopy ? (
                        <>
                          <ActionButton
                            label="Copy 1-liner"
                            icon="Copy"
                            variant="text"
                            theme={theme}
                            onPress={() => {
                              setMenuOpen(false);
                              void handleCopyShare(shareCopy.oneLiner, "1-liner");
                            }}
                          />
                          <ActionButton
                            label="Copy blurb"
                            icon="Share2"
                            variant="text"
                            theme={theme}
                            onPress={() => {
                              setMenuOpen(false);
                              void handleCopyShare(shareCopy.releaseBlurb, "release blurb");
                            }}
                          />
                        </>
                      ) : null}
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
                </View>
              ) : null}

              {grillPromptOpen ? (
                <View style={{ paddingTop: SPACE.xs }}>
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
                </View>
              ) : null}
            </View>

            {/* Mode tabs: Overview | Report (isolated verification & proofs) | Grill (when active) */}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: SPACE.xs,
                borderBottomWidth: 1,
                borderBottomColor: theme.colors.border,
                paddingBottom: SPACE.xs,
              }}
            >
              {(
                [
                  {
                    id: "overview" as const,
                    label: "Overview",
                    badge: needsYouCount > 0 ? String(needsYouCount) : undefined,
                    dotColor: needsYouCount > 0 ? theme.colors.statusWarning : undefined,
                  },
                  {
                    id: "report" as const,
                    label: "Report",
                    badge: verificationSummary
                      ? verificationSummary.failCount > 0
                        ? `${verificationSummary.failCount} fail`
                        : verificationSummary.passCount > 0
                          ? `${verificationSummary.passCount} pass`
                          : verificationSummary.screenshots.length > 0
                            ? `${verificationSummary.screenshots.length} shot`
                            : undefined
                      : undefined,
                    dotColor: verificationSummary
                      ? verificationSummary.status === "verified"
                        ? theme.colors.statusSuccess
                        : verificationSummary.status === "failed"
                          ? theme.colors.statusDanger
                          : verificationSummary.status === "partial"
                            ? theme.colors.statusWarning
                            : undefined
                      : undefined,
                  },
                  ...(grillActiveOrReady
                    ? [
                        {
                          id: "grill" as const,
                          label: `Grill · R${branch.grillSession?.round ?? 1}`,
                          badge:
                            branch.grillSession?.status === "ready_to_lock"
                              ? "Lock"
                              : openQuestions.length > 0
                                ? String(openQuestions.length)
                                : undefined,
                          dotColor:
                            branch.grillSession?.status === "ready_to_lock"
                              ? theme.colors.statusSuccess
                              : theme.colors.accent,
                        },
                      ]
                    : []),
                ] as Array<{
                  id: "overview" | "report" | "grill";
                  label: string;
                  badge?: string;
                  dotColor?: string;
                }>
              ).map((mTab) => {
                const active = briefMode === mTab.id;
                return (
                  <Pressable
                    key={mTab.id}
                    accessibilityRole="tab"
                    onPress={() => setBriefMode(mTab.id)}
                    style={({ pressed }) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                      paddingHorizontal: SPACE.sm,
                      paddingVertical: 5,
                      borderRadius: RADIUS.sm,
                      backgroundColor: active ? theme.colors.surface2 : "transparent",
                      opacity: pressed ? 0.75 : 1,
                    })}
                  >
                    {mTab.dotColor ? <StatusDot color={mTab.dotColor} size={6} /> : null}
                    <Text
                      style={{
                        fontSize: TYPE.body,
                        fontWeight: active ? "600" : "500",
                        color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                      }}
                    >
                      {mTab.label}
                    </Text>
                    {mTab.badge ? (
                      <Text
                        style={{
                          fontSize: TYPE.meta,
                          fontWeight: "600",
                          color: mTab.dotColor ?? theme.colors.foregroundMuted,
                        }}
                      >
                        {mTab.badge}
                      </Text>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>

            {briefMode === "report" ? (
              <VerificationReportView
                branch={branch}
                workspaceId={workspaceId}
                panelWidth={panelWidth}
                theme={theme}
                compact={layout.compact}
                requestingProof={refreshMutation.isPending}
                exportingPdf={exportPdfMutation.isPending}
                exportedPdf={exportedPdf}
                onRequestProof={() =>
                  refreshMutation.mutate({
                    workspaceId,
                    briefId: activeBriefId,
                    focus: "proof",
                  })
                }
                onExportPdf={() =>
                  exportPdfMutation.mutate({
                    workspaceId,
                    briefId: activeBriefId,
                    openAfterExport: false,
                  })
                }
                onOpenTailscalePdf={(artifact) => {
                  const url = artifact.tailscaleUrl ?? artifact.localUrl;
                  if (url) {
                    void openExternal(url);
                  } else if (artifact.pdfBase64) {
                    openBase64InNewTab(artifact.pdfBase64, "application/pdf");
                  }
                }}
                onOpenExportedPdf={(artifact) => {
                  const target = artifact.pdfPath ?? artifact.htmlPath;
                  openExportedReportMutation.mutate(
                    { workspaceId, filePath: target, reveal: false },
                    {
                      onSuccess: (res) => {
                        if (!res.opened) {
                          if (artifact.tailscaleUrl) {
                            void openExternal(artifact.tailscaleUrl);
                          } else if (artifact.pdfBase64) {
                            openBase64InNewTab(artifact.pdfBase64, "application/pdf");
                          }
                        }
                      },
                      onError: () => {
                        if (artifact.tailscaleUrl) {
                          void openExternal(artifact.tailscaleUrl);
                        } else if (artifact.pdfBase64) {
                          openBase64InNewTab(artifact.pdfBase64, "application/pdf");
                        }
                      },
                    },
                  );
                }}
                onDownloadExportedPdf={(artifact) => {
                  if (artifact.pdfBase64) {
                    const ok = downloadBase64File(
                      artifact.pdfBase64,
                      artifact.fileName,
                      "application/pdf",
                    );
                    if (ok) {
                      toast.show(`Downloading ${artifact.fileName}`, { variant: "success" });
                      return;
                    }
                  }
                  if (artifact.tailscaleUrl) {
                    const sep = artifact.tailscaleUrl.includes("?") ? "&" : "?";
                    void openExternal(`${artifact.tailscaleUrl}${sep}download=1`);
                    return;
                  }
                  const target = artifact.pdfPath ?? artifact.htmlPath;
                  openExportedReportMutation.mutate({ workspaceId, filePath: target, reveal: true });
                }}
                onRevealExportedPdf={(artifact) => {
                  const target = artifact.pdfPath ?? artifact.htmlPath;
                  openExportedReportMutation.mutate({ workspaceId, filePath: target, reveal: true });
                }}
                onDismissExportedPdf={() => setExportedPdf(null)}
                onPreviewImage={setLightboxImage}
                onInspectPart={(partId) => {
                  setSelectedPartId(partId);
                  setExpandedPartId(partId);
                  setBriefMode("overview");
                }}
              />
            ) : briefMode === "grill" && grillActiveOrReady ? (
              <View style={{ gap: SPACE.md }}>
                <GrillModeCanvas
                  branch={branch}
                  visuals={visuals}
                  partsById={partsById}
                  panelWidth={panelWidth}
                  theme={theme}
                  compactBeforeSend={compactBeforeSend}
                  questionAgentContextPercents={payload?.questionAgentContextPercents}
                  primaryAgentContextPercent={payload?.primaryAgentContextPercent}
                  queuedQuestions={queuedQuestions}
                  completingGrill={completeGrillMutation.isPending}
                  answeringQuestionId={
                    answerMutation.isPending ? answerMutation.variables?.questionId ?? null : null
                  }
                  closingQuestionId={
                    dismissMutation.isPending ? dismissMutation.variables?.questionId ?? null : null
                  }
                  onAnswerQuestion={({
                    questionId,
                    optionId,
                    note,
                    images,
                    sendToAgent,
                    compactBeforeSend: cardCompact,
                  }) =>
                    answerMutation.mutate({
                      workspaceId,
                      briefId: activeBriefId,
                      questionId,
                      optionId,
                      note,
                      images: toImageInputs(images),
                      sendToAgent,
                      compactBeforeSend: cardCompact,
                    })
                  }
                  onQueueQuestion={(draft) =>
                    setQueuedQuestions((prev) => ({ ...prev, [draft.questionId]: draft }))
                  }
                  onRemoveQueuedQuestion={(qid) =>
                    setQueuedQuestions((prev) => {
                      const next = { ...prev };
                      delete next[qid];
                      return next;
                    })
                  }
                  onCloseQuestion={(qid) =>
                    dismissMutation.mutate({
                      workspaceId,
                      briefId: activeBriefId,
                      questionId: qid,
                      reason: "Dismissed by user",
                    })
                  }
                  onCompleteGrill={({ startBuilding, executionMode, cancel, note, forceCompact }) =>
                    completeGrillMutation.mutate({
                      workspaceId,
                      briefId: activeBriefId,
                      startBuilding,
                      executionMode: executionMode ?? "subagents",
                      cancel: cancel ?? false,
                      note,
                      compactBeforeSend: forceCompact ? true : compactBeforeSend,
                      forceCompact: forceCompact ?? false,
                    })
                  }
                  onSwitchToOverview={() => setBriefMode("overview")}
                />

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
              </View>
            ) : (
            <>
            {/* 2 & 3. Diagram first + Needs you right below (or side-by-side at >= 900px) */}
            {(() => {
              const diagramBlock = (
                <View style={{ gap: SPACE.md }}>
                  {visuals.length > 0 ? (
                    <VisualSection
                      visuals={visuals}
                      partsById={partsById}
                      selectedPartId={selectedPartId}
                      highlightedPartIds={questionNodeIds}
                      onSelectPart={handleSelectPart}
                      panelWidth={isTwoColumn ? Math.floor(panelWidth * 0.52) : panelWidth}
                      dense={!isTwoColumn && hasNeedsYouSection}
                      theme={theme}
                    />
                  ) : null}

                  {/* Selected part detail right under the diagram (replaces duplicate Parts list) */}
                  {selectedNode ? (
                    <View
                      style={{
                        borderRadius: RADIUS.sm,
                        backgroundColor: theme.colors.surface1,
                        padding: SPACE.xs,
                      }}
                    >
                      <PartRow
                        node={selectedNode}
                        workspaceId={workspaceId}
                        theme={theme}
                        selected={false}
                        expanded
                        hasOpenQuestion={questionNodeIds.has(selectedNode.id)}
                        queuedNote={queuedNodes[selectedNode.id]?.note}
                        onSelect={() => setSelectedPartId(null)}
                        onToggleExpand={() => setSelectedPartId(null)}
                        onQueueNote={(note) =>
                          setQueuedNodes((prev) => ({
                            ...prev,
                            [selectedNode.id]: {
                              nodeId: selectedNode.id,
                              nodeLabel: selectedNode.label,
                              note,
                            },
                          }))
                        }
                        onClearQueuedNote={() =>
                          setQueuedNodes((prev) => {
                            const next = { ...prev };
                            delete next[selectedNode.id];
                            return next;
                          })
                        }
                        onOpenLightbox={setLightboxImage}
                      />
                    </View>
                  ) : null}
                </View>
              );

              const activeWaiting =
                waitingItems.find((item) => item.key === resolvedWaitingKey) ?? null;
              const collapsedWaiting = waitingItems.filter(
                (item) => item.key !== resolvedWaitingKey,
              );

              const needsYouBlock = hasNeedsYouSection ? (
                <View
                  style={{ gap: SPACE.md }}
                  onLayout={(e) => {
                    needsYouYRef.current = e.nativeEvent.layout.y;
                  }}
                >
                  <SectionHeader
                    title="Needs you"
                    count={needsYouCount > 0 ? needsYouCount : undefined}
                    theme={theme}
                  />

                  {branch.grillSession && branch.grillSession.status === "active" ? (
                    <GrillBanner
                      session={branch.grillSession}
                      settledDecisionCount={
                        branch.decisions.filter((d) => d.status !== "superseded").length
                      }
                      partCount={branch.architecture.nodes.length}
                      theme={theme}
                      busy={completeGrillMutation.isPending}
                      onComplete={(action, finalNote) =>
                        completeGrillMutation.mutate({
                          workspaceId,
                          briefId: activeBriefId,
                          ...grillActionToCompletePayload(action, finalNote, compactBeforeSend),
                        })
                      }
                    />
                  ) : null}

                  {activeWaiting ? (
                    activeWaiting.kind === "grill" && branch.grillSession ? (
                      <GrillBanner
                        session={branch.grillSession}
                        settledDecisionCount={
                          branch.decisions.filter((d) => d.status !== "superseded").length
                        }
                        partCount={branch.architecture.nodes.length}
                        theme={theme}
                        busy={completeGrillMutation.isPending}
                        onComplete={(action, finalNote) =>
                          completeGrillMutation.mutate({
                            workspaceId,
                            briefId: activeBriefId,
                            ...grillActionToCompletePayload(action, finalNote, compactBeforeSend),
                          })
                        }
                      />
                    ) : activeWaiting.kind === "question" ? (
                      <QuestionCard
                        key={activeWaiting.question.id}
                        question={activeWaiting.question}
                        theme={theme}
                        panelWidth={isTwoColumn ? Math.floor(panelWidth * 0.44) : panelWidth}
                        partsById={partsById}
                        nodeLabelById={nodeLabelById}
                        onSelectNode={handleSelectPart}
                        submitting={answerMutation.isPending}
                        queuedAnswer={queuedQuestions[activeWaiting.question.id]}
                        onSubmit={(ans) =>
                          answerMutation.mutate({
                            workspaceId,
                            briefId: activeBriefId,
                            questionId: activeWaiting.question.id,
                            optionId: ans.optionId,
                            note: ans.note,
                            images: toImageInputs(ans.images),
                            sendToAgent: ans.sendToAgent,
                            compactBeforeSend,
                          })
                        }
                        onQueueAnswer={(ans) => {
                          const qId = activeWaiting.question.id;
                          const nextQueued = {
                            ...queuedQuestions,
                            [qId]: {
                              questionId: qId,
                              questionTitle: activeWaiting.question.title,
                              optionId: ans.optionId,
                              optionLabel: ans.optionLabel,
                              note: ans.note,
                              images: ans.images,
                            },
                          };
                          setQueuedQuestions(nextQueued);

                          // Auto-open the next unqueued waiting item in order.
                          const curIdx = waitingItems.findIndex(
                            (item) => item.key === activeWaiting.key,
                          );
                          const isItemQueued = (item: WaitingItem) =>
                            item.kind === "question"
                              ? Boolean(nextQueued[item.question.id])
                              : item.kind === "decision"
                                ? Boolean(queuedDecisions[item.decision.id])
                                : false;
                          const orderedAfter =
                            curIdx >= 0
                              ? [
                                  ...waitingItems.slice(curIdx + 1),
                                  ...waitingItems.slice(0, curIdx),
                                ]
                              : waitingItems;
                          const nextUnqueued = orderedAfter.find((item) => !isItemQueued(item));
                          if (nextUnqueued) {
                            setActiveWaitingKey(nextUnqueued.key);
                          }
                        }}
                        onRemoveQueuedAnswer={() =>
                          setQueuedQuestions((prev) => {
                            const next = { ...prev };
                            delete next[activeWaiting.question.id];
                            return next;
                          })
                        }
                        onDismiss={() =>
                          dismissMutation.mutate({
                            workspaceId,
                            briefId: activeBriefId,
                            questionId: activeWaiting.question.id,
                            reason: "Dismissed from Shared Brief.",
                          })
                        }
                      />
                    ) : activeWaiting.kind === "decision" ? (
                      <SurfaceCard key={activeWaiting.decision.id} theme={theme}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
                          <StatusDot color={activeWaiting.color} />
                          <Text
                            style={{
                              fontSize: TYPE.body,
                              fontWeight: "600",
                              color: theme.colors.foreground,
                              flex: 1,
                            }}
                          >
                            {activeWaiting.decision.title}
                          </Text>
                        </View>
                        <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
                          {activeWaiting.decision.driftNote || activeWaiting.decision.decision}
                        </Text>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
                          <ActionButton
                            label={
                              activeWaiting.decision.status === "needs_call"
                                ? "Approve decision"
                                : "Confirm built"
                            }
                            variant="primary"
                            theme={theme}
                            onPress={() =>
                              decisionStatusMutation.mutate({
                                workspaceId,
                                briefId: activeBriefId,
                                decisionId: activeWaiting.decision.id,
                                status:
                                  activeWaiting.decision.status === "needs_call"
                                    ? "agreed"
                                    : "built",
                              })
                            }
                          />
                        </View>
                      </SurfaceCard>
                    ) : null
                  ) : null}

                  {/* Additional waiting items as compact 40px rows */}
                  {collapsedWaiting.length > 0 ? (
                    <View style={{ gap: 0 }}>
                      {collapsedWaiting.map((item, idx) => {
                        const isQueued =
                          item.kind === "question"
                            ? Boolean(queuedQuestions[item.question.id])
                            : item.kind === "decision"
                              ? Boolean(queuedDecisions[item.decision.id])
                              : false;
                        return (
                          <View key={item.key}>
                            <Pressable
                              accessibilityRole="button"
                              onPress={() => setActiveWaitingKey(item.key)}
                              style={({ pressed }) => ({
                                minHeight: 40,
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: SPACE.sm,
                                paddingVertical: SPACE.xs,
                                opacity: pressed ? 0.72 : 1,
                              })}
                            >
                              <View
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: SPACE.sm,
                                  flex: 1,
                                  minWidth: 0,
                                }}
                              >
                                <StatusDot color={isQueued ? theme.colors.accent : item.color} />
                                <Text
                                  style={{
                                    fontSize: TYPE.meta,
                                    fontWeight: "600",
                                    color: isQueued ? theme.colors.accent : item.color,
                                    flexShrink: 0,
                                  }}
                                >
                                  {isQueued ? "Queued" : item.label}
                                </Text>
                                <Text
                                  style={{
                                    fontSize: TYPE.body,
                                    color: theme.colors.foreground,
                                    flex: 1,
                                    minWidth: 0,
                                  }}
                                  numberOfLines={1}
                                >
                                  {item.title}
                                </Text>
                              </View>
                              {item.age ? (
                                <Text
                                  style={{
                                    fontSize: TYPE.meta,
                                    color: theme.colors.foregroundMuted,
                                    flexShrink: 0,
                                  }}
                                >
                                  {item.age}
                                </Text>
                              ) : null}
                            </Pressable>
                            {idx < collapsedWaiting.length - 1 ? (
                              <HairlineDivider theme={theme} />
                            ) : null}
                          </View>
                        );
                      })}
                    </View>
                  ) : null}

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
                </View>
              ) : (
                <View style={{ gap: SPACE.md }}>
                  {branch.stage === "planning" &&
                  (branch.decisions.length > 0 || branch.architecture.nodes.length > 0) ? (
                    <ReadyToBuildBar
                      settledDecisionCount={
                        branch.decisions.filter((d) => d.status !== "superseded").length
                      }
                      partCount={branch.architecture.nodes.length}
                      theme={theme}
                      busy={completeGrillMutation.isPending}
                      onComplete={(action, finalNote) =>
                        completeGrillMutation.mutate({
                          workspaceId,
                          briefId: activeBriefId,
                          ...grillActionToCompletePayload(action, finalNote, compactBeforeSend),
                        })
                      }
                    />
                  ) : null}
                  {/* Batch bar still renders if user queued part/decision notes with 0 open questions */}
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
                </View>
              );

              const qaVisible = Boolean(branch.qaHandoff || isBriefQaReady(branch));
              const effectiveQa = branch.qaHandoff ?? {
                status: "ready" as const,
                env: "dev",
                testSteps: [],
                flaggedAt: branch.updatedAt,
              };
              const qaBannerBlock = qaVisible ? (
                <DevQaHandoffCard
                  qa={effectiveQa}
                  theme={theme}
                  busy={resolveQaMutation.isPending}
                  onResolve={(status: QaHandoffStatus, note?: string) =>
                    resolveQaMutation.mutate({
                      workspaceId,
                      briefId: activeBriefId,
                      status,
                      note,
                      notifyAgent: true,
                    })
                  }
                />
              ) : null;

              if (isTwoColumn) {
                return (
                  <View style={{ gap: SPACE.md }}>
                    {qaBannerBlock}
                    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE.xl }}>
                      <View style={{ flex: 1.15, minWidth: 0 }}>{diagramBlock}</View>
                      <View style={{ flex: 1, minWidth: 0 }}>{needsYouBlock}</View>
                    </View>
                  </View>
                );
              }

              return (
                <>
                  {qaBannerBlock}
                  {diagramBlock}
                  {needsYouBlock}
                </>
              );
            })()}

            {/* 4. Collapsed bottom drawer row: Parts, Results, Decisions, ADRs, History, Blurb */}
            {(() => {
              const autoShowParts = branch.architecture.nodes.length === 1;
              const adrs = payload?.adrs ?? [];
              const branchAdrCount = adrs.filter(
                (a) => a.changeStatus !== "existing" || a.referencedInBrief,
              ).length;
              const drawerItems: Array<{
                id: "parts" | "results" | "decisions" | "adrs" | "history" | "blurb";
                label: string;
                count?: number;
                badgeText?: string;
              }> = [];
              if (branch.architecture.nodes.length > 0) {
                drawerItems.push({
                  id: "parts",
                  label: "Parts",
                  count: branch.architecture.nodes.length,
                });
              }
              if (branch.results.length > 0) {
                drawerItems.push({
                  id: "results",
                  label: "Results",
                  count: branch.results.length,
                });
              }
              if (branch.decisions.length > 0) {
                drawerItems.push({
                  id: "decisions",
                  label: "Decisions",
                  count: branch.decisions.length,
                });
              }
              if (adrs.length > 0) {
                drawerItems.push({
                  id: "adrs",
                  label: "ADRs",
                  count: adrs.length,
                  badgeText: branchAdrCount > 0 ? `${branchAdrCount} new` : undefined,
                });
              }
              if (branch.updates.length > 0) {
                drawerItems.push({
                  id: "history",
                  label: "History",
                  count: branch.updates.length,
                });
              }
              if (shareCopy) {
                drawerItems.push({ id: "blurb", label: "Blurb" });
              }

              const effectiveDrawer =
                openDrawer ?? (autoShowParts ? "parts" : null);

              return (
                <View style={{ gap: SPACE.md, paddingTop: SPACE.xs }}>
                  <HairlineDivider theme={theme} />
                  <View
                    style={{
                      flexDirection: "row",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: SPACE.lg,
                    }}
                  >
                    {drawerItems.map((item) => {
                      const active = effectiveDrawer === item.id;
                      return (
                        <Pressable
                          key={item.id}
                          accessibilityRole="button"
                          onPress={() =>
                            setOpenDrawer((prev) => (prev === item.id ? null : item.id))
                          }
                          style={({ pressed }) => ({
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 5,
                            paddingVertical: 2,
                            opacity: pressed ? 0.72 : 1,
                          })}
                        >
                          <Icon
                            name={active ? "ChevronDown" : "ChevronRight"}
                            size={13}
                            color={
                              active ? theme.colors.accent : theme.colors.foregroundMuted
                            }
                          />
                          <Text
                            style={{
                              fontSize: TYPE.body,
                              fontWeight: active ? "600" : "500",
                              color: active
                                ? theme.colors.foreground
                                : theme.colors.foregroundMuted,
                            }}
                          >
                            {item.label}
                          </Text>
                          {typeof item.count === "number" ? (
                            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                              {item.count}
                            </Text>
                          ) : null}
                          {item.badgeText ? (
                            <Text
                              style={{
                                fontSize: TYPE.meta,
                                fontWeight: "600",
                                color: theme.colors.statusSuccess,
                              }}
                            >
                              · {item.badgeText}
                            </Text>
                          ) : null}
                        </Pressable>
                      );
                    })}
                  </View>

                  {effectiveDrawer === "parts" ? (
                    <View style={{ gap: 0 }}>
                      {branch.architecture.nodes.map((node, idx) => (
                        <View key={node.id}>
                          <PartRow
                            node={node}
                            workspaceId={workspaceId}
                            theme={theme}
                            selected={selectedPartId === node.id}
                            expanded={expandedPartId === node.id || autoShowParts}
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
                  ) : effectiveDrawer === "results" ? (
                    <ResultList
                      cards={branch.results}
                      theme={theme}
                      panelWidth={panelWidth}
                      nodeLabelById={nodeLabelById}
                      onSelectNode={handleSelectPart}
                    />
                  ) : effectiveDrawer === "decisions" ? (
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
                  ) : effectiveDrawer === "adrs" ? (
                    <ProjectAdrList adrs={adrs} theme={theme} />
                  ) : effectiveDrawer === "history" ? (
                    <HistoryList updates={branch.updates} theme={theme} />
                  ) : effectiveDrawer === "blurb" && shareCopy ? (
                    <ShareBlurbCard copy={shareCopy} theme={theme} />
                  ) : null}
                </View>
              );
            })()}
            </>
            )}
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
