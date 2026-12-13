import {
  type PluginScreenProps,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import { copyText, Icon, Loading, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  answerQuestionRpc,
  askInboxRpc,
  closeQuestionRpc,
  completeGrillRpc,
  getInboxIndexSummaryRpc,
  getInboxRpc,
  getMonitorsRpc,
  submitBatchRpc,
  updateDecisionStatusRpc,
  type AttachedImageInput,
  type InboxPendingDecision,
  type InboxProjectItem,
  type InboxQuestionItem,
  type InboxReadyGrill,
} from "../shared/contracts";
import { compareQuestionsInOrder } from "../shared/schema";
import { companionSettings } from "../shared/settings";
import {
  BatchSendBar,
  type QueuedDecisionNote,
  type QueuedQuestionAnswer,
} from "./batch-bar";
import {
  formatShortTime,
  grillActionToCompletePayload,
  GrillBanner,
  QuestionCard,
  ShareBlurbCard,
} from "./components";
import { FlowDiagram } from "./flow-diagram";
import {
  InboxAskView,
  InboxCriticalBanner,
  InboxHealthView,
  type AskTurn,
} from "./inbox-health-ask";
import {
  ActionButton,
  BadgePill,
  HairlineDivider,
  StatusDot,
  SurfaceCard,
  ThinProgressBar,
} from "./primitives";
import {
  questionKindColor,
  questionKindLabel,
  RADIUS,
  SPACE,
  stageLabel,
  TYPE,
  type Theme,
} from "./tokens";
import type { AttachedImageDraft } from "./web";

type InboxSegment = "waiting" | "projects" | "health" | "ask";

type WaitingEntry =
  | {
      key: string;
      groupKey: string;
      type: "question";
      workspaceId: string;
      briefId: string;
      title: string;
      subtitle: string;
      kindLabel: string;
      kindColor: string;
      age: string;
      timestampMs: number;
      timestampIso: string;
      item: InboxQuestionItem;
    }
  | {
      key: string;
      groupKey: string;
      type: "grill";
      workspaceId: string;
      briefId: string;
      title: string;
      subtitle: string;
      kindLabel: string;
      kindColor: string;
      age: string;
      timestampMs: number;
      timestampIso: string;
      item: InboxReadyGrill;
    }
  | {
      key: string;
      groupKey: string;
      type: "decision";
      workspaceId: string;
      briefId: string;
      title: string;
      subtitle: string;
      kindLabel: string;
      kindColor: string;
      age: string;
      timestampMs: number;
      timestampIso: string;
      item: InboxPendingDecision;
    };

interface WaitingGroup {
  groupKey: string;
  workspaceId: string;
  briefId: string;
  projectTitle: string;
  repoBranch: string;
  agentId: string | null;
  project: InboxProjectItem | null;
  latestTimestampMs: number;
  latestAge: string;
  entries: WaitingEntry[];
}

function parseTimestampMs(iso?: string | null): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

interface ProjectQueueState {
  questions: Record<string, QueuedQuestionAnswer>;
  decisions: Record<string, QueuedDecisionNote>;
  generalNote: string;
  images: AttachedImageDraft[];
}

const EMPTY_QUEUE: ProjectQueueState = {
  questions: {},
  decisions: {},
  generalNote: "",
  images: [],
};

function toImageInputs(images?: AttachedImageDraft[]): AttachedImageInput[] | undefined {
  if (!images || images.length === 0) return undefined;
  return images.map((img) => ({
    name: img.name,
    mimeType: img.mimeType,
    data: img.data,
  }));
}

function projectQueueCount(q?: ProjectQueueState): number {
  if (!q) return 0;
  return (
    Object.keys(q.questions).length +
    Object.keys(q.decisions).length +
    (q.generalNote.trim() ? 1 : 0) +
    (q.images.length > 0 ? 1 : 0)
  );
}

function makeGroupKey(workspaceId: string, briefId?: string): string {
  return `${workspaceId}::${briefId || "branch"}`;
}

export function BriefInboxScreen({
  theme,
  layout,
  navigation,
  openBriefForWorkspace,
}: PluginScreenProps & {
  openBriefForWorkspace: (workspaceId: string, briefId?: string, agentId?: string) => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const settings = useSettings(companionSettings);
  const compactBeforeSend =
    settings.status === "ready" ? settings.values.compactBeforeSendDefault : false;
  const askProvider = settings.status === "ready" ? settings.values.askProvider : "claude";
  const askModel = settings.status === "ready" ? settings.values.askModel : "sonnet";
  const askProviderLabel =
    askProvider === "codex"
      ? `Codex${askModel && askModel !== "default" ? ` (${askModel})` : ""}`
      : `Claude ${askModel ? askModel.charAt(0).toUpperCase() + askModel.slice(1) : "Sonnet"}`;

  const [screenWidth, setScreenWidth] = useState(layout.compact ? 420 : 1080);
  const [segment, setSegment] = useState<InboxSegment>("waiting");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [compactShowPartsKey, setCompactShowPartsKey] = useState<string | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [queuesByGroup, setQueuesByGroup] = useState<Record<string, ProjectQueueState>>({});
  const [sendingAll, setSendingAll] = useState(false);
  const [askTurns, setAskTurns] = useState<AskTurn[]>([]);

  const getInbox = useRpc(getInboxRpc);
  const getMonitors = useRpc(getMonitorsRpc);
  const getInboxIndex = useRpc(getInboxIndexSummaryRpc);
  const askInbox = useRpc(askInboxRpc);
  const answerQuestion = useRpc(answerQuestionRpc);
  const closeQuestion = useRpc(closeQuestionRpc);
  const completeGrill = useRpc(completeGrillRpc);
  const updateDecisionStatus = useRpc(updateDecisionStatusRpc);
  const submitBatch = useRpc(submitBatchRpc);

  const inboxQueryKey = ["paseo-brief", "inbox"] as const;
  const monitorsQueryKey = ["paseo-brief", "monitors"] as const;
  const indexQueryKey = ["paseo-brief", "inbox-index"] as const;

  const inboxQuery = useQuery({
    queryKey: inboxQueryKey,
    queryFn: () => getInbox({}),
    staleTime: 10_000,
    refetchInterval: 20_000,
  });

  const monitorsQuery = useQuery({
    queryKey: monitorsQueryKey,
    queryFn: () => getMonitors({ refresh: false }),
    staleTime: 60_000,
    refetchInterval: 300_000,
  });

  const indexQuery = useQuery({
    queryKey: indexQueryKey,
    queryFn: () => getInboxIndex({ refresh: false }),
    enabled: segment === "ask",
    staleTime: 30_000,
  });

  const refreshMonitorsMutation = useMutation({
    mutationFn: () => getMonitors({ refresh: true }),
    onSuccess: (res) => {
      queryClient.setQueryData(monitorsQueryKey, res);
      toast.show("Refreshed environment health checks", { variant: "success" });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not refresh health checks");
    },
  });

  const refreshIndexMutation = useMutation({
    mutationFn: () => getInboxIndex({ refresh: true }),
    onSuccess: (res) => {
      queryClient.setQueryData(indexQueryKey, res);
      toast.show("Refreshed workspace & agent index", { variant: "success" });
    },
  });

  const askMutation = useMutation({
    mutationFn: (question: string) =>
      askInbox({
        question,
        history: askTurns
          .slice(0, 3)
          .reverse()
          .flatMap((t) =>
            t.error
              ? []
              : [
                  { role: "user" as const, text: t.question },
                  { role: "assistant" as const, text: t.answer },
                ],
          ),
        provider: askProvider,
        model: askModel,
      }),
    onSuccess: (res, question) => {
      setAskTurns((prev) => [
        {
          id: `ask-${Date.now()}`,
          question,
          answer: res.answer,
          citations: res.citations,
          provider: res.provider,
          model: res.model,
          durationMs: res.durationMs,
          error: res.ok ? undefined : (res.error ?? "Headless query failed."),
        },
        ...prev,
      ]);
    },
    onError: (err, question) => {
      const message = err instanceof Error ? err.message : "Could not run headless query";
      setAskTurns((prev) => [
        {
          id: `ask-${Date.now()}`,
          question,
          answer: "",
          citations: [],
          provider: askProvider,
          model: askModel,
          durationMs: 0,
          error: message,
        },
        ...prev,
      ]);
      toast.error(message);
    },
  });

  type InboxData = NonNullable<typeof inboxQuery.data>;

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: inboxQueryKey });
    void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
    void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "workspace"] });
  };

  const answerMutation = useMutation({
    mutationFn: answerQuestion,
    onMutate: async (vars) => {
      toast.show(vars.sendToAgent === false ? "Saving answer..." : "Sending to agent...", {
        variant: "info",
        durationMs: 1800,
      });
      await queryClient.cancelQueries({ queryKey: inboxQueryKey });
      const prev = queryClient.getQueryData<InboxData>(inboxQueryKey);
      if (prev) {
        const match = (q: InboxQuestionItem) =>
          q.workspaceId === vars.workspaceId &&
          (q.briefId || "branch") === (vars.briefId || "branch") &&
          q.question.id === vars.questionId;
        queryClient.setQueryData<InboxData>(inboxQueryKey, {
          ...prev,
          openQuestions: prev.openQuestions.filter((q) => !match(q)),
          failedDeliveries: prev.failedDeliveries.filter((q) => !match(q)),
        });
      }
      return { prev };
    },
    onSuccess: (res) => {
      invalidateAll();
      toast.show(res.deliveryNote || (res.deliveryOk ? "Sent to agent" : "Saved answer"), {
        variant: res.deliveryOk ? "success" : "warning",
      });
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(inboxQueryKey, ctx.prev);
      toast.error(err instanceof Error ? err.message : "Could not send reply");
    },
  });

  const dismissMutation = useMutation({
    mutationFn: closeQuestion,
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: inboxQueryKey });
      const prev = queryClient.getQueryData<InboxData>(inboxQueryKey);
      if (prev) {
        const match = (q: InboxQuestionItem) =>
          q.workspaceId === vars.workspaceId &&
          (q.briefId || "branch") === (vars.briefId || "branch") &&
          q.question.id === vars.questionId;
        queryClient.setQueryData<InboxData>(inboxQueryKey, {
          ...prev,
          openQuestions: prev.openQuestions.filter((q) => !match(q)),
          failedDeliveries: prev.failedDeliveries.filter((q) => !match(q)),
        });
      }
      return { prev };
    },
    onSuccess: () => {
      invalidateAll();
      toast.show("Dismissed", { variant: "info" });
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(inboxQueryKey, ctx.prev);
      toast.error(err instanceof Error ? err.message : "Could not dismiss");
    },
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
      await queryClient.cancelQueries({ queryKey: inboxQueryKey });
      const prev = queryClient.getQueryData<InboxData>(inboxQueryKey);
      if (prev) {
        queryClient.setQueryData<InboxData>(inboxQueryKey, {
          ...prev,
          readyGrills: prev.readyGrills.filter(
            (g) =>
              !(
                g.workspaceId === vars.workspaceId &&
                (g.briefId || "branch") === (vars.briefId || "branch")
              ),
          ),
        });
      }
      return { prev };
    },
    onSuccess: (res) => {
      invalidateAll();
      toast.show(res.message || "Locked plan", { variant: "success" });
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(inboxQueryKey, ctx.prev);
      toast.error(err instanceof Error ? err.message : "Could not lock plan");
    },
  });

  const decisionMutation = useMutation({
    mutationFn: updateDecisionStatus,
    onMutate: async (vars) => {
      toast.show("Updating decision...", { variant: "info", durationMs: 1500 });
      await queryClient.cancelQueries({ queryKey: inboxQueryKey });
      const prev = queryClient.getQueryData<InboxData>(inboxQueryKey);
      if (prev) {
        queryClient.setQueryData<InboxData>(inboxQueryKey, {
          ...prev,
          pendingDecisions: prev.pendingDecisions.filter(
            (d) =>
              !(
                d.workspaceId === vars.workspaceId &&
                (d.briefId || "branch") === (vars.briefId || "branch") &&
                d.decision.id === vars.decisionId
              ),
          ),
        });
      }
      return { prev };
    },
    onSuccess: () => {
      invalidateAll();
      toast.show("Updated decision", { variant: "success" });
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(inboxQueryKey, ctx.prev);
      toast.error(err instanceof Error ? err.message : "Could not update decision");
    },
  });

  const batchMutation = useMutation({
    mutationFn: submitBatch,
    onMutate: async (vars) => {
      toast.show(vars.sendToAgent === false ? "Saving batch..." : "Sending batch to agent...", {
        variant: "info",
        durationMs: 1800,
      });
      await queryClient.cancelQueries({ queryKey: inboxQueryKey });
      const prev = queryClient.getQueryData<InboxData>(inboxQueryKey);
      const qIds = new Set((vars.questionAnswers ?? []).map((q) => q.questionId));
      const dIds = new Set((vars.decisionNotes ?? []).map((d) => d.decisionId));
      if (prev) {
        queryClient.setQueryData<InboxData>(inboxQueryKey, {
          ...prev,
          openQuestions: prev.openQuestions.filter(
            (q) =>
              !(
                q.workspaceId === vars.workspaceId &&
                (q.briefId || "branch") === (vars.briefId || "branch") &&
                qIds.has(q.question.id)
              ),
          ),
          pendingDecisions: prev.pendingDecisions.filter(
            (d) =>
              !(
                d.workspaceId === vars.workspaceId &&
                (d.briefId || "branch") === (vars.briefId || "branch") &&
                dIds.has(d.decision.id)
              ),
          ),
        });
      }
      return { prev };
    },
    onSuccess: (res, vars) => {
      const gk = makeGroupKey(vars.workspaceId, vars.briefId);
      setQueuesByGroup((prev) => {
        const next = { ...prev };
        delete next[gk];
        return next;
      });
      invalidateAll();
      toast.show(
        res.note ||
          (res.deliveryOk
            ? `Sent batch (${res.sentCount} items)`
            : `Saved batch (${res.sentCount} items)`),
        { variant: res.deliveryOk ? "success" : "warning" },
      );
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(inboxQueryKey, ctx.prev);
      toast.error(err instanceof Error ? err.message : "Could not send batch");
    },
  });

  const data = inboxQuery.data;

  const { groups, allEntries } = useMemo(() => {
    const groupMap = new Map<string, WaitingGroup>();

    const projectByKey = new Map<string, InboxProjectItem>();
    for (const p of data?.projects ?? []) {
      projectByKey.set(makeGroupKey(p.workspaceId, p.briefId), p);
    }

    const ensureGroup = (
      workspaceId: string,
      briefId: string,
      fallbackName: string,
      repoName: string,
      branchName: string,
      agentId: string | null,
    ): WaitingGroup => {
      const gk = makeGroupKey(workspaceId, briefId);
      let g = groupMap.get(gk);
      if (!g) {
        const proj = projectByKey.get(gk);
        g = {
          groupKey: gk,
          workspaceId,
          briefId,
          projectTitle: proj?.title || fallbackName,
          repoBranch: `${repoName}/${branchName}`,
          agentId: agentId ?? proj?.primaryAgentId ?? null,
          project: proj ?? null,
          latestTimestampMs: 0,
          latestAge: "",
          entries: [],
        };
        groupMap.set(gk, g);
      }
      return g;
    };

    const recordGroupTimestamp = (g: WaitingGroup, tsMs: number, tsIso: string) => {
      if (tsMs > g.latestTimestampMs) {
        g.latestTimestampMs = tsMs;
        g.latestAge = formatShortTime(tsIso);
      }
    };

    for (const grill of data?.readyGrills ?? []) {
      const g = ensureGroup(
        grill.workspaceId,
        grill.briefId,
        grill.workspaceName,
        grill.repoName,
        grill.branchName,
        grill.agentId,
      );
      const tsIso = grill.grill.startedAt;
      const tsMs = parseTimestampMs(tsIso);
      const entry: WaitingEntry = {
        key: `grill:${g.groupKey}`,
        groupKey: g.groupKey,
        type: "grill",
        workspaceId: grill.workspaceId,
        briefId: grill.briefId,
        title: grill.grill.goal || "Plan ready to lock",
        subtitle: `Round ${grill.grill.round} · ${grill.settledDecisionsCount} decisions`,
        kindLabel: "Lock plan",
        kindColor: theme.colors.statusSuccess,
        age: formatShortTime(tsIso),
        timestampMs: tsMs,
        timestampIso: tsIso,
        item: grill,
      };
      g.entries.push(entry);
      recordGroupTimestamp(g, tsMs, tsIso);
    }

    const seenQuestions = new Set<string>();
    const combinedQuestions = [
      ...(data?.openQuestions ?? []),
      ...(data?.failedDeliveries ?? []),
    ].sort((a, b) => compareQuestionsInOrder(a.question, b.question));
    for (const q of combinedQuestions) {
      const dedupKey = `${q.workspaceId}::${q.briefId}::${q.question.id}`;
      if (seenQuestions.has(dedupKey)) continue;
      seenQuestions.add(dedupKey);
      const g = ensureGroup(
        q.workspaceId,
        q.briefId,
        q.workspaceName,
        q.repoName,
        q.branchName,
        q.agentId,
      );
      const tsIso = q.question.askedAt;
      const tsMs = parseTimestampMs(tsIso);
      const entry: WaitingEntry = {
        key: `q:${g.groupKey}:${q.question.id}`,
        groupKey: g.groupKey,
        type: "question",
        workspaceId: q.workspaceId,
        briefId: q.briefId,
        title: q.question.title,
        subtitle: q.question.whyNow,
        kindLabel:
          q.question.deliveryStatus === "failed"
            ? "Delivery failed"
            : questionKindLabel(q.question.kind),
        kindColor:
          q.question.deliveryStatus === "failed"
            ? theme.colors.statusDanger
            : questionKindColor(q.question.kind, theme),
        age: formatShortTime(tsIso),
        timestampMs: tsMs,
        timestampIso: tsIso,
        item: q,
      };
      g.entries.push(entry);
      recordGroupTimestamp(g, tsMs, tsIso);
    }

    for (const d of data?.pendingDecisions ?? []) {
      const g = ensureGroup(
        d.workspaceId,
        d.briefId,
        d.workspaceName,
        d.repoName,
        d.branchName,
        d.agentId,
      );
      const tsIso = d.decision.updatedAt;
      const tsMs = parseTimestampMs(tsIso);
      const entry: WaitingEntry = {
        key: `d:${g.groupKey}:${d.decision.id}`,
        groupKey: g.groupKey,
        type: "decision",
        workspaceId: d.workspaceId,
        briefId: d.briefId,
        title: d.decision.title,
        subtitle: d.decision.driftNote || d.decision.decision,
        kindLabel: "Needs call",
        kindColor: theme.colors.statusDanger,
        age: formatShortTime(tsIso),
        timestampMs: tsMs,
        timestampIso: tsIso,
        item: d,
      };
      g.entries.push(entry);
      recordGroupTimestamp(g, tsMs, tsIso);
    }

    // Order project/grilling sessions by most recent activity first while preserving
    // natural question order (Q1, Q2, ...) inside each session.
    const sortedGroups = [...groupMap.values()].sort((a, b) => {
      if (b.latestTimestampMs !== a.latestTimestampMs) {
        return b.latestTimestampMs - a.latestTimestampMs;
      }
      return a.projectTitle.localeCompare(b.projectTitle);
    });

    const flat = sortedGroups.flatMap((g) => g.entries);
    return { groups: sortedGroups, allEntries: flat };
  }, [data, theme]);

  // Keep a valid item selected on wide master-detail view.
  useEffect(() => {
    if (allEntries.length === 0) {
      if (selectedKey !== null) setSelectedKey(null);
      return;
    }
    if (!selectedKey || !allEntries.some((e) => e.key === selectedKey)) {
      setSelectedKey(allEntries[0].key);
    }
  }, [allEntries, selectedKey]);

  const totalQueuedCount = useMemo(
    () => Object.values(queuesByGroup).reduce((sum, q) => sum + projectQueueCount(q), 0),
    [queuesByGroup],
  );

  const updateGroupQueue = (
    groupKey: string,
    updater: (prev: ProjectQueueState) => ProjectQueueState,
  ) => {
    setQueuesByGroup((prev) => ({
      ...prev,
      [groupKey]: updater(prev[groupKey] ?? EMPTY_QUEUE),
    }));
  };

  const queueRecommendedForGroup = (group: WaitingGroup) => {
    updateGroupQueue(group.groupKey, (prev) => {
      const nextQuestions = { ...prev.questions };
      const nextDecisions = { ...prev.decisions };
      for (const entry of group.entries) {
        if (entry.type === "question") {
          const rec =
            entry.item.question.options.find((o) => o.recommended) ??
            entry.item.question.options[0];
          if (rec) {
            nextQuestions[entry.item.question.id] = {
              questionId: entry.item.question.id,
              questionTitle: entry.item.question.title,
              optionId: rec.id,
              optionLabel: rec.label,
            };
          }
        } else if (entry.type === "decision") {
          nextDecisions[entry.item.decision.id] = {
            decisionId: entry.item.decision.id,
            decisionTitle: entry.item.decision.title,
            note: "Approved.",
            approveCall: true,
          };
        }
      }
      return { ...prev, questions: nextQuestions, decisions: nextDecisions };
    });
  };

  const sendGroupBatch = async (groupKey: string, sendToAgent: boolean) => {
    const queue = queuesByGroup[groupKey];
    if (!queue || projectQueueCount(queue) === 0) return;
    const [workspaceId, briefId] = groupKey.split("::");
    const allImages = [
      ...Object.values(queue.questions).flatMap((q) => q.images ?? []),
      ...queue.images,
    ];
    await batchMutation.mutateAsync({
      workspaceId,
      briefId: briefId || "branch",
      sendToAgent,
      compactBeforeSend,
      questionAnswers: Object.values(queue.questions).map((q) => ({
        questionId: q.questionId,
        optionId: q.optionId,
        note: q.note,
        images: toImageInputs(q.images),
      })),
      decisionNotes: Object.values(queue.decisions).map((d) => ({
        decisionId: d.decisionId,
        status: d.approveCall ? "agreed" : "drifted",
        message: d.note,
      })),
      nodeNotes: [],
      generalNote: queue.generalNote.trim() || undefined,
      images: toImageInputs(allImages.length > 0 ? allImages : undefined),
    });
  };

  const sendAllQueued = async () => {
    const activeKeys = Object.entries(queuesByGroup)
      .filter(([, q]) => projectQueueCount(q) > 0)
      .map(([k]) => k);
    if (activeKeys.length === 0) return;
    setSendingAll(true);
    try {
      for (const gk of activeKeys) {
        await sendGroupBatch(gk, true);
      }
    } finally {
      setSendingAll(false);
    }
  };

  if (inboxQuery.isLoading && !data) {
    return <Loading />;
  }

  const toggleGroupCollapsed = (groupKey: string) => {
    setCollapsedGroups((prev) => ({
      ...prev,
      [groupKey]: !prev[groupKey],
    }));
  };

  const allGroupsCollapsed =
    groups.length > 0 && groups.every((g) => Boolean(collapsedGroups[g.groupKey]));

  const toggleAllGroupsCollapsed = () => {
    if (allGroupsCollapsed) {
      setCollapsedGroups({});
    } else {
      const next: Record<string, boolean> = {};
      for (const g of groups) {
        next[g.groupKey] = true;
      }
      setCollapsedGroups(next);
    }
  };

  const isMasterDetail = !layout.compact && screenWidth >= 820;
  const selectedEntry = allEntries.find((e) => e.key === selectedKey) ?? null;
  const selectedGroup = selectedEntry
    ? groups.find((g) => g.groupKey === selectedEntry.groupKey) ?? null
    : null;
  const projects = data?.projects ?? [];

  const renderDetail = (entry: WaitingEntry, detailWidth: number) => {
    const groupQueue = queuesByGroup[entry.groupKey] ?? EMPTY_QUEUE;
    const group = groups.find((g) => g.groupKey === entry.groupKey);
    const projectSummary =
      group?.project?.summaryText?.trim() || group?.project?.impactSummary?.trim() || "";
    const projectOverview = group?.project?.overview;
    const affectedPartIds = new Set<string>(
      entry.type === "question"
        ? entry.item.question.affectedNodeIds
        : entry.type === "decision"
          ? entry.item.decision.affectsNodes
          : [],
    );
    const showCompactParts = !isMasterDetail && compactShowPartsKey === entry.key;

    return (
      <View style={{ gap: SPACE.md }}>
        {/* Context bar for the selected item */}
        <View style={{ gap: SPACE.xs }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "flex-start",
              justifyContent: "space-between",
              gap: SPACE.sm,
            }}
          >
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text
                style={{ fontSize: TYPE.heading, fontWeight: "600", color: theme.colors.foreground }}
                numberOfLines={1}
              >
                {group?.projectTitle}
              </Text>
              <Text
                style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}
                numberOfLines={1}
              >
                {group?.repoBranch}
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs }}>
              {group?.project?.releaseBlurb ? (
                <ActionButton
                  label="Blurb"
                  icon="Copy"
                  variant="text"
                  theme={theme}
                  onPress={async () => {
                    try {
                      await copyText(group.project!.releaseBlurb!);
                      toast.show("Copied release blurb", { variant: "success" });
                    } catch {
                      toast.error("Could not copy release blurb");
                    }
                  }}
                />
              ) : null}
              <ActionButton
                label="Open brief"
                icon="Compass"
                variant="text"
                theme={theme}
                onPress={() => {
                  navigation?.openWorkspace({ workspaceId: entry.workspaceId, focusHost: true });
                  openBriefForWorkspace(entry.workspaceId, entry.briefId, group?.agentId ?? undefined);
                }}
              />
              {group?.agentId && navigation?.openAgent ? (
                <ActionButton
                  label="Agent"
                  icon="MessageSquare"
                  variant="text"
                  theme={theme}
                  onPress={() =>
                    navigation.openAgent({ agentId: group.agentId!, focusHost: true })
                  }
                />
              ) : null}
            </View>
          </View>

          {projectSummary ? (
            <Text style={{ fontSize: TYPE.body, color: theme.colors.foreground }}>
              {projectSummary}
            </Text>
          ) : null}
        </View>

        {/* Compact project parts diagram above the card (always on master-detail, toggled on compact) */}
        {projectOverview ? (
          isMasterDetail ? (
            <FlowDiagram
              visual={projectOverview}
              highlightedPartIds={affectedPartIds}
              panelWidth={detailWidth}
              dense
              theme={theme}
            />
          ) : (
            <View style={{ gap: SPACE.sm }}>
              <Pressable
                accessibilityRole="button"
                onPress={() =>
                  setCompactShowPartsKey((prev) => (prev === entry.key ? null : entry.key))
                }
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  opacity: pressed ? 0.72 : 1,
                })}
              >
                <Icon
                  name={showCompactParts ? "ChevronDown" : "ChevronRight"}
                  size={12}
                  color={theme.colors.accent}
                />
                <Text style={{ fontSize: TYPE.meta, fontWeight: "500", color: theme.colors.accent }}>
                  {showCompactParts
                    ? "Hide parts"
                    : `Show parts (${group?.project?.partLabels.length || ""})`}
                </Text>
              </Pressable>
              {showCompactParts ? (
                <FlowDiagram
                  visual={projectOverview}
                  highlightedPartIds={affectedPartIds}
                  panelWidth={detailWidth}
                  dense
                  theme={theme}
                />
              ) : null}
            </View>
          )
        ) : null}

        {entry.type === "question" ? (
          <QuestionCard
            question={entry.item.question}
            theme={theme}
            panelWidth={detailWidth}
            nodeLabelById={
              entry.item.nodeLabels ? new Map(Object.entries(entry.item.nodeLabels)) : undefined
            }
            submitting={answerMutation.isPending}
            queuedAnswer={groupQueue.questions[entry.item.question.id]}
            onSubmit={(ans) =>
              answerMutation.mutate({
                workspaceId: entry.workspaceId,
                briefId: entry.briefId,
                questionId: entry.item.question.id,
                optionId: ans.optionId,
                note: ans.note,
                images: toImageInputs(ans.images),
                sendToAgent: ans.sendToAgent,
                compactBeforeSend,
              })
            }
            onQueueAnswer={(ans) => {
              const qId = entry.item.question.id;
              const nextGroupQuestions = {
                ...groupQueue.questions,
                [qId]: {
                  questionId: qId,
                  questionTitle: entry.item.question.title,
                  optionId: ans.optionId,
                  optionLabel: ans.optionLabel,
                  note: ans.note,
                  images: ans.images,
                },
              };
              updateGroupQueue(entry.groupKey, (prev) => ({
                ...prev,
                questions: {
                  ...prev.questions,
                  [qId]: nextGroupQuestions[qId],
                },
              }));

              // Auto-advance to the next unqueued item in the same project group.
              if (group) {
                const curIdx = group.entries.findIndex((e) => e.key === entry.key);
                const ordered =
                  curIdx >= 0
                    ? [...group.entries.slice(curIdx + 1), ...group.entries.slice(0, curIdx)]
                    : group.entries;
                const nextEntry = ordered.find((e) =>
                  e.type === "question"
                    ? !nextGroupQuestions[e.item.question.id]
                    : e.type === "decision"
                      ? !groupQueue.decisions[e.item.decision.id]
                      : true,
                );
                if (nextEntry) {
                  setSelectedKey(nextEntry.key);
                }
              }
            }}
            onRemoveQueuedAnswer={() =>
              updateGroupQueue(entry.groupKey, (prev) => {
                const next = { ...prev.questions };
                delete next[entry.item.question.id];
                return { ...prev, questions: next };
              })
            }
            onDismiss={() =>
              dismissMutation.mutate({
                workspaceId: entry.workspaceId,
                briefId: entry.briefId,
                questionId: entry.item.question.id,
                reason: "Dismissed from Brief Inbox.",
              })
            }
          />
        ) : entry.type === "grill" ? (
          <GrillBanner
            session={entry.item.grill}
            settledDecisionCount={entry.item.settledDecisionsCount}
            partCount={entry.item.nodesCount}
            theme={theme}
            busy={completeGrillMutation.isPending}
            onComplete={(action, finalNote) =>
              completeGrillMutation.mutate({
                workspaceId: entry.workspaceId,
                briefId: entry.briefId,
                ...grillActionToCompletePayload(action, finalNote, compactBeforeSend),
              })
            }
          />
        ) : (
          <SurfaceCard theme={theme}>
            <BadgePill
              label="Needs call"
              color={theme.colors.statusDanger}
              backgroundColor={theme.colors.surface2}
            />
            <Text style={{ fontSize: TYPE.heading, fontWeight: "600", color: theme.colors.foreground }}>
              {entry.item.decision.title}
            </Text>
            <Text style={{ fontSize: TYPE.body, color: theme.colors.foreground }}>
              {entry.item.decision.decision}
            </Text>
            {entry.item.decision.driftNote ? (
              <Text style={{ fontSize: TYPE.meta, color: theme.colors.statusWarning }}>
                Drift: {entry.item.decision.driftNote}
              </Text>
            ) : null}
            <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
              <ActionButton
                label="Approve decision"
                icon="Check"
                variant="primary"
                theme={theme}
                disabled={decisionMutation.isPending}
                onPress={() =>
                  decisionMutation.mutate({
                    workspaceId: entry.workspaceId,
                    briefId: entry.briefId,
                    decisionId: entry.item.decision.id,
                    status: "agreed",
                  })
                }
              />
              <ActionButton
                label="Add to batch"
                variant="text"
                theme={theme}
                onPress={() => {
                  const dId = entry.item.decision.id;
                  const nextGroupDecisions = {
                    ...groupQueue.decisions,
                    [dId]: {
                      decisionId: dId,
                      decisionTitle: entry.item.decision.title,
                      note: "Approved.",
                      approveCall: true,
                    },
                  };
                  updateGroupQueue(entry.groupKey, (prev) => ({
                    ...prev,
                    decisions: {
                      ...prev.decisions,
                      [dId]: nextGroupDecisions[dId],
                    },
                  }));
                  if (group) {
                    const curIdx = group.entries.findIndex((e) => e.key === entry.key);
                    const ordered =
                      curIdx >= 0
                        ? [...group.entries.slice(curIdx + 1), ...group.entries.slice(0, curIdx)]
                        : group.entries;
                    const nextEntry = ordered.find((e) =>
                      e.type === "question"
                        ? !groupQueue.questions[e.item.question.id]
                        : e.type === "decision"
                          ? !nextGroupDecisions[e.item.decision.id]
                          : true,
                    );
                    if (nextEntry) {
                      setSelectedKey(nextEntry.key);
                    }
                  }
                }}
              />
            </View>
          </SurfaceCard>
        )}

        {/* Per-project Batch bar right underneath detail */}
        {projectQueueCount(groupQueue) > 0 ? (
          <BatchSendBar
            theme={theme}
            queuedQuestions={Object.values(groupQueue.questions)}
            queuedDecisions={Object.values(groupQueue.decisions)}
            queuedNodes={[]}
            generalNote={groupQueue.generalNote}
            onChangeGeneralNote={(text) =>
              updateGroupQueue(entry.groupKey, (prev) => ({ ...prev, generalNote: text }))
            }
            batchImages={groupQueue.images}
            onChangeBatchImages={(imgs) =>
              updateGroupQueue(entry.groupKey, (prev) => ({ ...prev, images: imgs }))
            }
            sending={batchMutation.isPending}
            onRemoveQuestion={(id) =>
              updateGroupQueue(entry.groupKey, (prev) => {
                const next = { ...prev.questions };
                delete next[id];
                return { ...prev, questions: next };
              })
            }
            onRemoveDecision={(id) =>
              updateGroupQueue(entry.groupKey, (prev) => {
                const next = { ...prev.decisions };
                delete next[id];
                return { ...prev, decisions: next };
              })
            }
            onRemoveNode={() => {}}
            onClearAll={() =>
              setQueuesByGroup((prev) => {
                const next = { ...prev };
                delete next[entry.groupKey];
                return next;
              })
            }
            onSend={(sendToAgent) => {
              void sendGroupBatch(entry.groupKey, sendToAgent);
            }}
          />
        ) : null}
      </View>
    );
  };

  return (
    <View
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      onLayout={(e) => {
        const w = Math.round(e.nativeEvent.layout.width);
        if (w > 0 && Math.abs(w - screenWidth) > 16) {
          setScreenWidth(w);
        }
      }}
    >
      {/* Top header & segment switcher */}
      <View
        style={{
          paddingHorizontal: SPACE.lg,
          paddingTop: SPACE.lg,
          paddingBottom: SPACE.sm,
          gap: SPACE.md,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: SPACE.sm,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.lg, flexWrap: "wrap" }}>
            {(() => {
              const monitors = monitorsQuery.data?.monitors ?? [];
              const criticalAlerts = monitorsQuery.data?.criticalAlerts ?? [];
              const hasCritical = criticalAlerts.some((a) => a.severity === "critical");
              const hasWarn = criticalAlerts.length > 0;
              const healthDotColor = hasCritical
                ? theme.colors.statusDanger
                : hasWarn
                  ? theme.colors.statusWarning
                  : monitors.length > 0
                    ? theme.colors.statusSuccess
                    : undefined;

              const tabs: Array<{
                id: InboxSegment;
                label: string;
                countText?: string;
                dotColor?: string;
              }> = [
                {
                  id: "waiting",
                  label: "Needs you",
                  countText: String(allEntries.length),
                  dotColor: allEntries.length > 0 ? theme.colors.statusWarning : undefined,
                },
                {
                  id: "projects",
                  label: "Projects",
                  countText: String(projects.length),
                },
                {
                  id: "health",
                  label: "Health",
                  countText:
                    criticalAlerts.length > 0
                      ? `${criticalAlerts.length} alert${criticalAlerts.length === 1 ? "" : "s"}`
                      : monitors.length > 0
                        ? "OK"
                        : undefined,
                  dotColor: healthDotColor,
                },
                {
                  id: "ask",
                  label: "Ask",
                  countText: askTurns.length > 0 ? String(askTurns.length) : undefined,
                },
              ];

              return tabs.map((tabItem) => {
                const active = segment === tabItem.id;
                return (
                  <Pressable
                    key={tabItem.id}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: active }}
                    onPress={() => setSegment(tabItem.id)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                      paddingBottom: 6,
                      borderBottomWidth: active ? 2 : 0,
                      borderBottomColor: theme.colors.accent,
                    }}
                  >
                    {tabItem.dotColor ? <StatusDot color={tabItem.dotColor} size={6} /> : null}
                    <Text
                      style={{
                        fontSize: TYPE.heading,
                        fontWeight: active ? "600" : "500",
                        color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                      }}
                    >
                      {tabItem.label}
                    </Text>
                    {tabItem.countText ? (
                      <Text
                        style={{
                          fontSize: TYPE.meta,
                          fontWeight: tabItem.id === "health" && hasWarn ? "700" : "400",
                          color:
                            tabItem.id === "health" && tabItem.dotColor
                              ? tabItem.dotColor
                              : theme.colors.foregroundMuted,
                        }}
                      >
                        {tabItem.countText}
                      </Text>
                    ) : null}
                  </Pressable>
                );
              });
            })()}
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
            {totalQueuedCount > 0 ? (
              <ActionButton
                label={sendingAll ? "Sending..." : `Send all queued (${totalQueuedCount})`}
                icon="Send"
                variant="primary"
                theme={theme}
                disabled={sendingAll}
                onPress={() => {
                  void sendAllQueued();
                }}
              />
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Refresh inbox"
              onPress={() => void inboxQuery.refetch()}
              style={({ pressed }) => ({ padding: SPACE.xs, opacity: pressed ? 0.65 : 1 })}
            >
              <Icon name="RefreshCw" size={15} color={theme.colors.foregroundMuted} />
            </Pressable>
          </View>
        </View>
      </View>

      <HairlineDivider theme={theme} />

      {/* Top alert banner whenever any monitor reports prod behind or drift */}
      <InboxCriticalBanner
        alerts={monitorsQuery.data?.criticalAlerts ?? []}
        refreshing={refreshMonitorsMutation.isPending}
        theme={theme}
        onOpenHealth={() => setSegment("health")}
        onRefresh={() => refreshMonitorsMutation.mutate()}
      />

      {/* Segment 1: Needs you (master-detail on wide, single list on compact) */}
      {segment === "waiting" ? (
        allEntries.length === 0 ? (
          <View style={{ flex: 1, padding: SPACE.xl, gap: SPACE.sm }}>
            <Text style={{ fontSize: TYPE.heading, fontWeight: "600", color: theme.colors.foreground }}>
              All clear
            </Text>
            <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
              No questions, plans ready to lock, or decisions waiting on you.
            </Text>
          </View>
        ) : isMasterDetail ? (
          <View style={{ flex: 1, flexDirection: "row" }}>
            {/* Left list pane */}
            <View
              style={{
                width: Math.min(360, Math.max(290, Math.round(screenWidth * 0.34))),
                borderRightWidth: 1,
                borderRightColor: theme.colors.border,
              }}
            >
              <ScrollView
                style={{ flex: 1 }}
                contentContainerStyle={{ padding: SPACE.md, gap: SPACE.md, paddingBottom: 40 }}
              >
                {groups.length > 1 ? (
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: SPACE.xs,
                    }}
                  >
                    <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                      {groups.length} sessions · Newest first
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      onPress={toggleAllGroupsCollapsed}
                      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                    >
                      <Text style={{ fontSize: TYPE.meta, color: theme.colors.accent }}>
                        {allGroupsCollapsed ? "Expand all" : "Compact all"}
                      </Text>
                    </Pressable>
                  </View>
                ) : null}

                {groups.map((group) => {
                  const qCount = projectQueueCount(queuesByGroup[group.groupKey]);
                  const isCollapsed = Boolean(collapsedGroups[group.groupKey]);
                  const hasSelected = selectedEntry?.groupKey === group.groupKey;
                  return (
                    <View key={group.groupKey} style={{ gap: SPACE.xs }}>
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: SPACE.sm,
                          paddingHorizontal: isCollapsed ? SPACE.sm : SPACE.xs,
                          paddingVertical: isCollapsed ? SPACE.sm : 2,
                          borderRadius: RADIUS.sm,
                          backgroundColor: isCollapsed ? theme.colors.surface1 : "transparent",
                          borderWidth: isCollapsed && hasSelected ? 1.5 : 0,
                          borderColor:
                            isCollapsed && hasSelected ? theme.colors.accent : "transparent",
                        }}
                      >
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ expanded: !isCollapsed }}
                          onPress={() => toggleGroupCollapsed(group.groupKey)}
                          style={({ pressed }) => ({
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 5,
                            flex: 1,
                            minWidth: 0,
                            opacity: pressed ? 0.72 : 1,
                          })}
                        >
                          <Icon
                            name={isCollapsed ? "ChevronRight" : "ChevronDown"}
                            size={13}
                            color={
                              isCollapsed && hasSelected
                                ? theme.colors.accent
                                : theme.colors.foregroundMuted
                            }
                          />
                          <Text
                            style={{
                              fontSize: TYPE.meta,
                              fontWeight: "600",
                              color: isCollapsed
                                ? theme.colors.foreground
                                : theme.colors.foregroundMuted,
                              flexShrink: 1,
                            }}
                            numberOfLines={1}
                          >
                            {group.projectTitle}
                          </Text>
                          <Text
                            style={{
                              fontSize: TYPE.meta,
                              color: theme.colors.foregroundMuted,
                              flexShrink: 0,
                            }}
                          >
                            {group.entries.length}
                            {isCollapsed && group.latestAge ? ` · ${group.latestAge}` : ""}
                          </Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => queueRecommendedForGroup(group)}
                          style={({ pressed }) => ({ flexShrink: 0, opacity: pressed ? 0.72 : 1 })}
                        >
                          <Text style={{ fontSize: TYPE.meta, color: theme.colors.accent }}>
                            {qCount > 0 ? `Queued (${qCount})` : "Queue rec."}
                          </Text>
                        </Pressable>
                      </View>

                      {!isCollapsed
                        ? group.entries.map((entry) => {
                            const isSelected = entry.key === selectedEntry?.key;
                            const groupQ = queuesByGroup[entry.groupKey];
                            const isQueued =
                              entry.type === "question"
                                ? Boolean(groupQ?.questions[entry.item.question.id])
                                : entry.type === "decision"
                                  ? Boolean(groupQ?.decisions[entry.item.decision.id])
                                  : false;

                            return (
                              <Pressable
                                key={entry.key}
                                accessibilityRole="button"
                                onPress={() => setSelectedKey(entry.key)}
                                style={({ pressed }) => ({
                                  padding: SPACE.sm,
                                  borderRadius: RADIUS.sm,
                                  backgroundColor: isSelected ? theme.colors.surface1 : "transparent",
                                  borderWidth: isSelected ? 1.5 : 0,
                                  borderColor: isSelected ? theme.colors.accent : "transparent",
                                  gap: 4,
                                  opacity: pressed ? 0.8 : 1,
                                })}
                              >
                                <View
                                  style={{
                                    flexDirection: "row",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    gap: SPACE.xs,
                                  }}
                                >
                                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                                    <StatusDot color={isQueued ? theme.colors.accent : entry.kindColor} />
                                    <Text
                                      style={{
                                        fontSize: TYPE.meta,
                                        color: isQueued ? theme.colors.accent : entry.kindColor,
                                        fontWeight: "600",
                                      }}
                                    >
                                      {isQueued ? "Queued" : entry.kindLabel}
                                    </Text>
                                  </View>
                                  <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                                    {entry.age}
                                  </Text>
                                </View>
                                <Text
                                  style={{
                                    fontSize: TYPE.body,
                                    fontWeight: "600",
                                    color: theme.colors.foreground,
                                  }}
                                  numberOfLines={2}
                                >
                                  {entry.title}
                                </Text>
                              </Pressable>
                            );
                          })
                        : null}
                    </View>
                  );
                })}
              </ScrollView>
            </View>

            {/* Right detail pane */}
            <ScrollView
              style={{ flex: 1 }}
              contentContainerStyle={{
                padding: SPACE.lg,
                maxWidth: 760,
                paddingBottom: 48,
              }}
            >
              {selectedEntry && selectedGroup
                ? renderDetail(selectedEntry, Math.max(360, screenWidth - 400))
                : null}
            </ScrollView>
          </View>
        ) : (
          /* Compact single-list view with inline expandable detail */
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{ padding: SPACE.lg, gap: SPACE.md, paddingBottom: 48 }}
          >
            {groups.length > 1 ? (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                  {groups.length} sessions · Newest first
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={toggleAllGroupsCollapsed}
                  style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                >
                  <Text style={{ fontSize: TYPE.meta, color: theme.colors.accent }}>
                    {allGroupsCollapsed ? "Expand all" : "Compact all"}
                  </Text>
                </Pressable>
              </View>
            ) : null}

            {groups.map((group) => {
              const qCount = projectQueueCount(queuesByGroup[group.groupKey]);
              const isCollapsed = Boolean(collapsedGroups[group.groupKey]);
              return (
                <View key={group.groupKey} style={{ gap: SPACE.sm }}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: SPACE.sm,
                      paddingHorizontal: isCollapsed ? SPACE.sm : 0,
                      paddingVertical: isCollapsed ? SPACE.sm : 2,
                      borderRadius: RADIUS.sm,
                      backgroundColor: isCollapsed ? theme.colors.surface1 : "transparent",
                    }}
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: !isCollapsed }}
                      onPress={() => toggleGroupCollapsed(group.groupKey)}
                      style={({ pressed }) => ({
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 5,
                        flex: 1,
                        minWidth: 0,
                        opacity: pressed ? 0.72 : 1,
                      })}
                    >
                      <Icon
                        name={isCollapsed ? "ChevronRight" : "ChevronDown"}
                        size={13}
                        color={theme.colors.foregroundMuted}
                      />
                      <Text
                        style={{
                          fontSize: TYPE.meta,
                          fontWeight: "600",
                          color: isCollapsed
                            ? theme.colors.foreground
                            : theme.colors.foregroundMuted,
                          flexShrink: 1,
                        }}
                        numberOfLines={1}
                      >
                        {group.projectTitle}
                      </Text>
                      <Text
                        style={{
                          fontSize: TYPE.meta,
                          color: theme.colors.foregroundMuted,
                          flexShrink: 0,
                        }}
                      >
                        {group.entries.length}
                        {group.latestAge ? ` · ${group.latestAge}` : ""}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => queueRecommendedForGroup(group)}
                      style={({ pressed }) => ({ flexShrink: 0, opacity: pressed ? 0.72 : 1 })}
                    >
                      <Text style={{ fontSize: TYPE.meta, color: theme.colors.accent }}>
                        {qCount > 0 ? `Queued (${qCount})` : "Queue rec."}
                      </Text>
                    </Pressable>
                  </View>

                  {!isCollapsed
                    ? group.entries.map((entry) => {
                        const open = selectedKey === entry.key;
                        return (
                          <View key={entry.key} style={{ gap: SPACE.sm }}>
                            <Pressable
                              onPress={() => setSelectedKey(open ? null : entry.key)}
                              style={{ paddingVertical: SPACE.sm, gap: 4 }}
                            >
                              <View
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: SPACE.sm,
                                }}
                              >
                                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
                                  <StatusDot color={entry.kindColor} />
                                  <Text
                                    style={{
                                      fontSize: TYPE.body,
                                      fontWeight: "600",
                                      color: theme.colors.foreground,
                                      flex: 1,
                                    }}
                                    numberOfLines={2}
                                  >
                                    {entry.title}
                                  </Text>
                                </View>
                                <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                                  {entry.age}
                                </Text>
                              </View>
                            </Pressable>
                            {open ? renderDetail(entry, Math.max(300, screenWidth - 32)) : null}
                            <HairlineDivider theme={theme} />
                          </View>
                        );
                      })
                    : null}
                </View>
              );
            })}
          </ScrollView>
        )
      ) : segment === "projects" ? (
        /* Segment 2: Dense flat project rows */
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{
            padding: SPACE.lg,
            maxWidth: 880,
            paddingBottom: 48,
          }}
        >
          {projects.length === 0 ? (
            <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
              No active Shared Briefs yet.
            </Text>
          ) : (
            projects.map((proj, idx) => (
              <ProjectDenseRow
                key={makeGroupKey(proj.workspaceId, proj.briefId)}
                project={proj}
                theme={theme}
                isLast={idx === projects.length - 1}
                onOpenBrief={() => {
                  navigation?.openWorkspace({ workspaceId: proj.workspaceId, focusHost: true });
                  openBriefForWorkspace(
                    proj.workspaceId,
                    proj.briefId,
                    proj.primaryAgentId ?? undefined,
                  );
                }}
                onOpenAgent={
                  proj.primaryAgentId && navigation?.openAgent
                    ? () => navigation.openAgent({ agentId: proj.primaryAgentId!, focusHost: true })
                    : undefined
                }
              />
            ))
          )}
        </ScrollView>
      ) : segment === "health" ? (
        /* Segment 3: Environment & DB ledger health overview */
        <InboxHealthView
          monitors={monitorsQuery.data?.monitors ?? []}
          loading={monitorsQuery.isLoading}
          refreshing={refreshMonitorsMutation.isPending}
          checkedAt={monitorsQuery.data?.checkedAt ?? null}
          theme={theme}
          onRefresh={() => refreshMonitorsMutation.mutate()}
        />
      ) : (
        /* Segment 4: Headless LLM Ask across workspaces, agents, git, and health */
        <InboxAskView
          turns={askTurns}
          asking={askMutation.isPending}
          providerLabel={askProviderLabel}
          indexedWorkspaces={indexQuery.data?.workspaceCount ?? projects.length}
          indexedAgents={indexQuery.data?.agentCount ?? 0}
          recentChanges={indexQuery.data?.recentChanges ?? []}
          theme={theme}
          onAsk={(question) => askMutation.mutate(question)}
          onClearHistory={() => setAskTurns([])}
          onRefreshIndex={() => refreshIndexMutation.mutate()}
          onOpenBrief={(wsId, bId, agId) => {
            navigation?.openWorkspace({ workspaceId: wsId, focusHost: true });
            openBriefForWorkspace(wsId, bId, agId);
          }}
          onOpenAgent={
            navigation?.openAgent
              ? (agentId) => navigation.openAgent({ agentId, focusHost: true })
              : undefined
          }
        />
      )}
    </View>
  );
}

function ProjectDenseRow({
  project,
  theme,
  isLast,
  onOpenBrief,
  onOpenAgent,
}: {
  project: InboxProjectItem;
  theme: Theme;
  isLast: boolean;
  onOpenBrief: () => void;
  onOpenAgent?: () => void;
}) {
  const toast = useToast();
  const [showBlurb, setShowBlurb] = useState(false);

  const waiting =
    project.summary.openQuestions +
    project.summary.needsCallDecisions +
    (project.grillStatus === "ready_to_lock" ? 1 : 0);
  const dotColor =
    waiting > 0
      ? theme.colors.statusWarning
      : project.isBuilding
        ? theme.colors.accent
        : project.status === "done"
          ? theme.colors.statusSuccess
          : theme.colors.foregroundMuted;
  const pct = project.summary.completionPercent ?? 0;

  const oneLinerText = project.oneLiner?.trim() || project.impactSummary?.trim() || "";
  const blurbText = project.releaseBlurb?.trim() || "";
  const partsPreview =
    project.partLabels.length > 0
      ? `${project.partLabels.length} part${project.partLabels.length === 1 ? "" : "s"}: ${project.partLabels.slice(0, 5).join(" · ")}${project.partLabels.length > 5 ? " · …" : ""}`
      : "";

  const handleCopy = async (text: string, label: string) => {
    try {
      await copyText(text);
      toast.show(`Copied ${label}`, { variant: "success" });
    } catch {
      toast.error(`Could not copy ${label}`);
    }
  };

  return (
    <View>
      <View style={{ paddingVertical: SPACE.md, gap: SPACE.xs }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: SPACE.sm,
          }}
        >
          <Pressable
            accessibilityRole="button"
            onPress={onOpenBrief}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: SPACE.sm,
              flex: 1,
              minWidth: 0,
              opacity: pressed ? 0.78 : 1,
            })}
          >
            <StatusDot color={dotColor} />
            <Text
              style={{
                fontSize: TYPE.heading,
                fontWeight: "600",
                color: theme.colors.foreground,
                flexShrink: 1,
              }}
              numberOfLines={1}
            >
              {project.title}
            </Text>
            <Text
              style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted, flexShrink: 1 }}
              numberOfLines={1}
            >
              {project.repoName}/{project.branchName}
            </Text>
          </Pressable>

          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexShrink: 0 }}>
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              {pct}% · {project.statusLabel || stageLabel(project.explicitStage ?? undefined)}
              {waiting > 0 ? ` · ${waiting} waiting` : ""}
            </Text>
            {oneLinerText ? (
              <ActionButton
                label="1-liner"
                icon="Copy"
                variant="text"
                theme={theme}
                onPress={() => void handleCopy(oneLinerText, "1-liner")}
              />
            ) : null}
            {blurbText ? (
              <ActionButton
                label="Blurb"
                icon="Share2"
                variant="text"
                theme={theme}
                onPress={() => setShowBlurb((v) => !v)}
              />
            ) : null}
            {onOpenAgent ? (
              <ActionButton
                label="Agent"
                variant="text"
                theme={theme}
                onPress={onOpenAgent}
              />
            ) : null}
          </View>
        </View>

        {oneLinerText ? (
          <Pressable onPress={onOpenBrief} style={({ pressed }) => ({ opacity: pressed ? 0.8 : 1 })}>
            <Text
              style={{
                fontSize: TYPE.body,
                color: theme.colors.foreground,
                paddingLeft: 14,
              }}
              numberOfLines={2}
            >
              {oneLinerText}
            </Text>
          </Pressable>
        ) : null}

        {partsPreview ? (
          <Text
            style={{
              fontSize: TYPE.meta,
              color: theme.colors.foregroundMuted,
              paddingLeft: 14,
            }}
            numberOfLines={1}
          >
            {partsPreview}
          </Text>
        ) : null}

        {showBlurb && blurbText ? (
          <View style={{ paddingLeft: 14, paddingTop: SPACE.xs }}>
            <ShareBlurbCard
              copy={{
                oneLiner: oneLinerText,
                releaseBlurb: blurbText,
                oneLinerAutoDrafted: false,
                releaseBlurbAutoDrafted: false,
              }}
              theme={theme}
              onClose={() => setShowBlurb(false)}
            />
          </View>
        ) : null}

        <View style={{ paddingLeft: 14, paddingTop: 2 }}>
          <ThinProgressBar percent={pct} theme={theme} />
        </View>
      </View>
      {!isLast ? <HairlineDivider theme={theme} /> : null}
    </View>
  );
}
