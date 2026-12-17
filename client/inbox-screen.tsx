import {
  type PluginScreenProps,
  useHosts,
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
  resolveQaRpc,
  submitBatchRpc,
  updateDecisionStatusRpc,
  type AttachedImageInput,
  type InboxPendingDecision,
  type InboxProjectItem,
  type InboxQaItem,
  type InboxQuestionItem,
  type InboxReadyGrill,
} from "../shared/contracts";
import { compareQuestionsInOrder, type QaHandoffStatus } from "../shared/schema";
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
import { DevQaHandoffCard } from "./qa-adr";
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
    }
  | {
      key: string;
      groupKey: string;
      type: "qa";
      workspaceId: string;
      briefId: string;
      title: string;
      subtitle: string;
      kindLabel: string;
      kindColor: string;
      age: string;
      timestampMs: number;
      timestampIso: string;
      item: InboxQaItem;
    };

interface WaitingGroup {
  groupKey: string;
  workspaceId: string;
  briefId: string;
  projectTitle: string;
  projectName: string;
  hostId: string;
  hostLabel: string;
  repoBranch: string;
  agentId: string | null;
  project: InboxProjectItem | null;
  latestTimestampMs: number;
  latestAge: string;
  hasQaReady: boolean;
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
  host,
  layout,
  navigation,
  openBriefForWorkspace,
}: PluginScreenProps & {
  openBriefForWorkspace: (workspaceId: string, briefId?: string, agentId?: string) => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const clientHosts = useHosts();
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
  const [hostFilter, setHostFilter] = useState<string>("all");
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [workspaceFilter, setWorkspaceFilter] = useState<string>("all");
  const [qaOnly, setQaOnly] = useState(false);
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
  const resolveQa = useRpc(resolveQaRpc);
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

  const resolveQaMutation = useMutation({
    mutationFn: resolveQa,
    onMutate: async (vars) => {
      toast.show(vars.status === "passed" ? "Marking Dev QA passed..." : "Sending QA feedback...", {
        variant: "info",
        durationMs: 1800,
      });
      await queryClient.cancelQueries({ queryKey: inboxQueryKey });
      const prev = queryClient.getQueryData<InboxData>(inboxQueryKey);
      if (prev && vars.status !== "ready") {
        queryClient.setQueryData<InboxData>(inboxQueryKey, {
          ...prev,
          qaReadyItems: (prev.qaReadyItems ?? []).filter(
            (q) =>
              !(
                q.workspaceId === vars.workspaceId &&
                (q.briefId || "branch") === (vars.briefId || "branch")
              ),
          ),
        });
      }
      return { prev };
    },
    onSuccess: (res) => {
      invalidateAll();
      toast.show(res.note, {
        variant: res.status === "passed" ? "success" : "info",
      });
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(inboxQueryKey, ctx.prev);
      toast.error(err instanceof Error ? err.message : "Could not update Dev QA");
    },
  });

  const data = inboxQuery.data;
  const currentHostId = data?.host?.id ?? host?.id ?? "local";
  const currentHostLabel = data?.host?.label ?? host?.label ?? "This computer";

  const { rawGroups, totalWaitingCount, totalQaReadyCount } = useMemo(() => {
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
      projectName?: string,
      itemHostId?: string,
      itemHostLabel?: string,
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
          projectName: projectName || proj?.projectName || repoName,
          hostId: itemHostId || proj?.hostId || currentHostId,
          hostLabel: itemHostLabel || proj?.hostLabel || currentHostLabel,
          repoBranch: `${repoName}/${branchName}`,
          agentId: agentId ?? proj?.primaryAgentId ?? null,
          project: proj ?? null,
          latestTimestampMs: 0,
          latestAge: "",
          hasQaReady: false,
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
        grill.projectName,
        grill.hostId,
        grill.hostLabel,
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

    for (const qaItem of data?.qaReadyItems ?? []) {
      const g = ensureGroup(
        qaItem.workspaceId,
        qaItem.briefId,
        qaItem.workspaceName,
        qaItem.repoName,
        qaItem.branchName,
        qaItem.agentId,
        qaItem.projectName,
        qaItem.hostId,
        qaItem.hostLabel,
      );
      g.hasQaReady = true;
      const tsIso = qaItem.updatedAt;
      const tsMs = parseTimestampMs(tsIso);
      const envLabel = (qaItem.qa.env || "dev").toUpperCase();
      const entry: WaitingEntry = {
        key: `qa:${g.groupKey}`,
        groupKey: g.groupKey,
        type: "qa",
        workspaceId: qaItem.workspaceId,
        briefId: qaItem.briefId,
        title: qaItem.qa.gatedTo
          ? `Test on ${qaItem.qa.env || "dev"} (${qaItem.qa.gatedTo})`
          : `Ready for functional QA on ${qaItem.qa.env || "dev"}`,
        subtitle: qaItem.qa.featureFlag
          ? `Flag: ${qaItem.qa.featureFlag}`
          : qaItem.qa.branch
            ? `Merged to ${qaItem.qa.branch}`
            : qaItem.projectTitle,
        kindLabel: `${envLabel} QA`,
        kindColor: theme.colors.accent,
        age: formatShortTime(tsIso),
        timestampMs: tsMs,
        timestampIso: tsIso,
        item: qaItem,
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
        q.projectName,
        q.hostId,
        q.hostLabel,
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
        d.projectName,
        d.hostId,
        d.hostLabel,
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

    const totalWaiting = sortedGroups.reduce((acc, g) => acc + g.entries.length, 0);
    return {
      rawGroups: sortedGroups,
      totalWaitingCount: totalWaiting,
      totalQaReadyCount: (data?.qaReadyItems ?? []).length,
    };
  }, [data, theme, currentHostId, currentHostLabel]);

  const rawProjects = data?.projects ?? [];

  // Build available computers (hosts) from Paseo client `useHosts()` + server `knownHosts` + current host.
  const availableHosts = useMemo(() => {
    const byId = new Map<string, { id: string; label: string; status: string; count: number }>();
    const addHost = (id: string, label: string, status: string) => {
      if (!id) return;
      const prev = byId.get(id);
      if (!prev) {
        byId.set(id, { id, label: label || id, status, count: 0 });
      } else if (status === "online" && prev.status !== "online") {
        prev.status = "online";
      }
    };
    addHost(currentHostId, currentHostLabel, "online");
    for (const h of data?.knownHosts ?? []) {
      addHost(h.id, h.label, h.status);
    }
    for (const h of clientHosts ?? []) {
      addHost(h.serverId, h.label, h.status);
    }
    if (segment === "waiting") {
      for (const g of rawGroups) {
        addHost(g.hostId, g.hostLabel, "online");
        const rec = byId.get(g.hostId);
        if (rec) rec.count += g.entries.length;
      }
    } else {
      for (const p of rawProjects) {
        const hId = p.hostId || currentHostId;
        const hLabel = p.hostLabel || currentHostLabel;
        addHost(hId, hLabel, "online");
        const rec = byId.get(hId);
        if (rec) rec.count += 1;
      }
    }
    return [...byId.values()].sort((a, b) => {
      if (a.id === currentHostId && b.id !== currentHostId) return -1;
      if (b.id === currentHostId && a.id !== currentHostId) return 1;
      return a.label.localeCompare(b.label);
    });
  }, [clientHosts, data?.knownHosts, currentHostId, currentHostLabel, rawGroups, rawProjects, segment]);

  // Build available project/repo buckets respecting the selected computer.
  const availableProjects = useMemo(() => {
    const counts = new Map<string, number>();
    if (segment === "waiting") {
      for (const g of rawGroups) {
        if (hostFilter !== "all" && g.hostId !== hostFilter) continue;
        const name = g.projectName || g.repoBranch.split("/")[0] || "workspace";
        counts.set(name, (counts.get(name) ?? 0) + g.entries.length);
      }
    } else {
      for (const p of rawProjects) {
        const hId = p.hostId || currentHostId;
        if (hostFilter !== "all" && hId !== hostFilter) continue;
        const name = p.projectName || p.repoName;
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [rawGroups, rawProjects, hostFilter, currentHostId, segment]);

  // Build specific workspace/branch options when a project is selected.
  const availableWorkspaces = useMemo(() => {
    if (projectFilter === "all") return [];
    const seen = new Map<string, { id: string; label: string; count: number }>();
    if (segment === "waiting") {
      for (const g of rawGroups) {
        if (hostFilter !== "all" && g.hostId !== hostFilter) continue;
        const pName = g.projectName || g.repoBranch.split("/")[0] || "workspace";
        if (pName !== projectFilter) continue;
        const prev = seen.get(g.workspaceId);
        if (prev) prev.count += g.entries.length;
        else seen.set(g.workspaceId, { id: g.workspaceId, label: g.projectTitle, count: g.entries.length });
      }
    } else {
      for (const p of rawProjects) {
        const hId = p.hostId || currentHostId;
        if (hostFilter !== "all" && hId !== hostFilter) continue;
        if ((p.projectName || p.repoName) !== projectFilter) continue;
        if (!seen.has(p.workspaceId)) {
          seen.set(p.workspaceId, { id: p.workspaceId, label: p.title || p.branchName, count: 1 });
        }
      }
    }
    return [...seen.values()];
  }, [projectFilter, hostFilter, rawGroups, rawProjects, currentHostId, segment]);

  const { groups, allEntries } = useMemo(() => {
    const filtered: WaitingGroup[] = [];
    for (const g of rawGroups) {
      if (hostFilter !== "all" && g.hostId !== hostFilter) continue;
      const pName = g.projectName || g.repoBranch.split("/")[0] || "workspace";
      if (projectFilter !== "all" && pName !== projectFilter) continue;
      if (workspaceFilter !== "all" && g.workspaceId !== workspaceFilter) continue;
      const entries = qaOnly ? g.entries.filter((e) => e.type === "qa") : g.entries;
      if (entries.length === 0) continue;
      filtered.push(entries.length === g.entries.length ? g : { ...g, entries });
    }
    return {
      groups: filtered,
      allEntries: filtered.flatMap((g) => g.entries),
    };
  }, [rawGroups, hostFilter, projectFilter, workspaceFilter, qaOnly]);

  const filteredProjects = useMemo(() => {
    return rawProjects.filter((p) => {
      const hId = p.hostId || currentHostId;
      if (hostFilter !== "all" && hId !== hostFilter) return false;
      const pName = p.projectName || p.repoName;
      if (projectFilter !== "all" && pName !== projectFilter) return false;
      if (workspaceFilter !== "all" && p.workspaceId !== workspaceFilter) return false;
      if (qaOnly && !p.summary.qaReady) return false;
      return true;
    });
  }, [rawProjects, hostFilter, projectFilter, workspaceFilter, qaOnly, currentHostId]);

  const hasActiveFilters =
    hostFilter !== "all" || projectFilter !== "all" || workspaceFilter !== "all" || qaOnly;

  const clearFilters = () => {
    setHostFilter("all");
    setProjectFilter("all");
    setWorkspaceFilter("all");
    setQaOnly(false);
  };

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
        ) : entry.type === "qa" ? (
          <DevQaHandoffCard
            qa={entry.item.qa}
            theme={theme}
            busy={resolveQaMutation.isPending}
            onResolve={(status: QaHandoffStatus, note?: string) =>
              resolveQaMutation.mutate({
                workspaceId: entry.workspaceId,
                briefId: entry.briefId,
                status,
                note,
                notifyAgent: true,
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
                  countText: hasActiveFilters
                    ? `${allEntries.length}/${totalWaitingCount}`
                    : String(totalWaitingCount),
                  dotColor: totalWaitingCount > 0 ? theme.colors.statusWarning : undefined,
                },
                {
                  id: "projects",
                  label: "Projects",
                  countText: hasActiveFilters
                    ? `${filteredProjects.length}/${rawProjects.length}`
                    : String(rawProjects.length),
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

      {/* Computer, Workspace/Project, and Dev QA filters (mirrors Paseo sidebar filters) */}
      {(segment === "waiting" || segment === "projects") &&
      (availableHosts.length > 0 || availableProjects.length > 1 || totalQaReadyCount > 0) ? (
        <View
          style={{
            paddingHorizontal: SPACE.lg,
            paddingVertical: SPACE.sm,
            gap: SPACE.xs,
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              alignItems: "center",
              gap: SPACE.xs,
            }}
          >
            {/* Computer filter pills */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginRight: 4 }}>
              <Icon name="Monitor" size={12} color={theme.colors.foregroundMuted} />
              <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                Computer
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              onPress={() => setHostFilter("all")}
              style={({ pressed }) => ({
                paddingHorizontal: SPACE.sm,
                paddingVertical: 3,
                borderRadius: RADIUS.sm,
                backgroundColor:
                  hostFilter === "all" ? theme.colors.surface2 : "transparent",
                borderWidth: 1,
                borderColor:
                  hostFilter === "all" ? theme.colors.accent : theme.colors.border,
                opacity: pressed ? 0.72 : 1,
              })}
            >
              <Text
                style={{
                  fontSize: TYPE.meta,
                  fontWeight: hostFilter === "all" ? "600" : "500",
                  color:
                    hostFilter === "all"
                      ? theme.colors.foreground
                      : theme.colors.foregroundMuted,
                }}
              >
                All
              </Text>
            </Pressable>
            {availableHosts.map((h) => {
              const active = hostFilter === h.id;
              const online = h.status === "online";
              return (
                <Pressable
                  key={h.id}
                  accessibilityRole="button"
                  onPress={() => setHostFilter(active ? "all" : h.id)}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingHorizontal: SPACE.sm,
                    paddingVertical: 3,
                    borderRadius: RADIUS.sm,
                    backgroundColor: active ? theme.colors.surface2 : "transparent",
                    borderWidth: 1,
                    borderColor: active ? theme.colors.accent : theme.colors.border,
                    opacity: pressed ? 0.72 : 1,
                  })}
                >
                  <StatusDot
                    color={online ? theme.colors.statusSuccess : theme.colors.foregroundMuted}
                    size={6}
                  />
                  <Text
                    style={{
                      fontSize: TYPE.meta,
                      fontWeight: active ? "600" : "500",
                      color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                    }}
                  >
                    {h.label}
                    {h.count > 0 ? ` (${h.count})` : ""}
                  </Text>
                </Pressable>
              );
            })}

            {/* Dev QA quick filter */}
            {totalQaReadyCount > 0 ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => setQaOnly((v) => !v)}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: SPACE.sm,
                  paddingVertical: 3,
                  marginLeft: SPACE.sm,
                  borderRadius: RADIUS.sm,
                  backgroundColor: qaOnly ? theme.colors.accent : theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: qaOnly ? theme.colors.accent : theme.colors.border,
                  opacity: pressed ? 0.78 : 1,
                })}
              >
                <Icon
                  name="FlaskConical"
                  size={12}
                  color={qaOnly ? theme.colors.accentForeground : theme.colors.accent}
                />
                <Text
                  style={{
                    fontSize: TYPE.meta,
                    fontWeight: "600",
                    color: qaOnly ? theme.colors.accentForeground : theme.colors.accent,
                  }}
                >
                  Dev QA ({totalQaReadyCount})
                </Text>
              </Pressable>
            ) : null}

            {hasActiveFilters ? (
              <Pressable
                accessibilityRole="button"
                onPress={clearFilters}
                style={({ pressed }) => ({
                  paddingHorizontal: SPACE.xs,
                  paddingVertical: 3,
                  marginLeft: "auto",
                  opacity: pressed ? 0.7 : 1,
                })}
              >
                <Text style={{ fontSize: TYPE.meta, color: theme.colors.accent }}>
                  Clear filters
                </Text>
              </Pressable>
            ) : null}
          </View>

          {/* Workspace / Project filter pills */}
          {availableProjects.length > 0 ? (
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                gap: SPACE.xs,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginRight: 4 }}>
                <Icon name="FolderGit2" size={12} color={theme.colors.foregroundMuted} />
                <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                  Workspace
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setProjectFilter("all");
                  setWorkspaceFilter("all");
                }}
                style={({ pressed }) => ({
                  paddingHorizontal: SPACE.sm,
                  paddingVertical: 3,
                  borderRadius: RADIUS.sm,
                  backgroundColor:
                    projectFilter === "all" ? theme.colors.surface2 : "transparent",
                  borderWidth: 1,
                  borderColor:
                    projectFilter === "all" ? theme.colors.accent : theme.colors.border,
                  opacity: pressed ? 0.72 : 1,
                })}
              >
                <Text
                  style={{
                    fontSize: TYPE.meta,
                    fontWeight: projectFilter === "all" ? "600" : "500",
                    color:
                      projectFilter === "all"
                        ? theme.colors.foreground
                        : theme.colors.foregroundMuted,
                  }}
                >
                  All
                </Text>
              </Pressable>
              {availableProjects.map((proj) => {
                const active = projectFilter === proj.name;
                return (
                  <Pressable
                    key={proj.name}
                    accessibilityRole="button"
                    onPress={() => {
                      if (active) {
                        setProjectFilter("all");
                        setWorkspaceFilter("all");
                      } else {
                        setProjectFilter(proj.name);
                        setWorkspaceFilter("all");
                      }
                    }}
                    style={({ pressed }) => ({
                      paddingHorizontal: SPACE.sm,
                      paddingVertical: 3,
                      borderRadius: RADIUS.sm,
                      backgroundColor: active ? theme.colors.surface2 : "transparent",
                      borderWidth: 1,
                      borderColor: active ? theme.colors.accent : theme.colors.border,
                      opacity: pressed ? 0.72 : 1,
                    })}
                  >
                    <Text
                      style={{
                        fontSize: TYPE.meta,
                        fontWeight: active ? "600" : "500",
                        color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                      }}
                    >
                      {proj.name} ({proj.count})
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          {/* Worktree / session sub-filter when a project has multiple workspaces */}
          {availableWorkspaces.length > 1 ? (
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                gap: SPACE.xs,
                paddingLeft: 16,
              }}
            >
              <Pressable
                accessibilityRole="button"
                onPress={() => setWorkspaceFilter("all")}
                style={({ pressed }) => ({
                  paddingHorizontal: SPACE.xs,
                  paddingVertical: 2,
                  borderRadius: RADIUS.sm,
                  backgroundColor:
                    workspaceFilter === "all" ? theme.colors.surface2 : "transparent",
                  opacity: pressed ? 0.72 : 1,
                })}
              >
                <Text
                  style={{
                    fontSize: TYPE.meta,
                    fontWeight: workspaceFilter === "all" ? "600" : "400",
                    color:
                      workspaceFilter === "all"
                        ? theme.colors.foreground
                        : theme.colors.foregroundMuted,
                  }}
                >
                  All in {projectFilter}
                </Text>
              </Pressable>
              {availableWorkspaces.slice(0, 12).map((ws) => {
                const active = workspaceFilter === ws.id;
                return (
                  <Pressable
                    key={ws.id}
                    accessibilityRole="button"
                    onPress={() => setWorkspaceFilter(active ? "all" : ws.id)}
                    style={({ pressed }) => ({
                      paddingHorizontal: SPACE.xs,
                      paddingVertical: 2,
                      borderRadius: RADIUS.sm,
                      backgroundColor: active ? theme.colors.surface2 : "transparent",
                      opacity: pressed ? 0.72 : 1,
                    })}
                  >
                    <Text
                      style={{
                        fontSize: TYPE.meta,
                        fontWeight: active ? "600" : "400",
                        color: active ? theme.colors.accent : theme.colors.foregroundMuted,
                      }}
                      numberOfLines={1}
                    >
                      {ws.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Segment 1: Needs you (master-detail on wide, single list on compact) */}
      {segment === "waiting" ? (
        allEntries.length === 0 ? (
          <View style={{ flex: 1, padding: SPACE.xl, gap: SPACE.sm }}>
            <Text style={{ fontSize: TYPE.heading, fontWeight: "600", color: theme.colors.foreground }}>
              {hasActiveFilters ? "No matching items" : "All clear"}
            </Text>
            <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
              {hasActiveFilters
                ? hostFilter !== "all" && hostFilter !== currentHostId
                  ? `This Brief Inbox is hosted on ${currentHostLabel}. Switch to the selected computer in Paseo or clear filters to view ${currentHostLabel}'s briefs.`
                  : "No open questions, plans ready to lock, or Dev QA items match the current filters."
                : "No questions, plans ready to lock, Dev QA handoffs, or decisions waiting on you."}
            </Text>
            {hasActiveFilters ? (
              <View style={{ alignItems: "flex-start", paddingTop: SPACE.xs }}>
                <ActionButton
                  label="Clear filters"
                  variant="text"
                  theme={theme}
                  onPress={clearFilters}
                />
              </View>
            ) : null}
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
          {filteredProjects.length === 0 ? (
            <View style={{ gap: SPACE.sm }}>
              <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
                {hasActiveFilters
                  ? hostFilter !== "all" && hostFilter !== currentHostId
                    ? `No briefs from that computer on ${currentHostLabel}. Switch to that computer in Paseo or clear filters.`
                    : "No Shared Briefs match the current filters."
                  : "No active Shared Briefs yet."}
              </Text>
              {hasActiveFilters ? (
                <View style={{ alignItems: "flex-start" }}>
                  <ActionButton
                    label="Clear filters"
                    variant="text"
                    theme={theme}
                    onPress={clearFilters}
                  />
                </View>
              ) : null}
            </View>
          ) : (
            filteredProjects.map((proj, idx) => (
              <ProjectDenseRow
                key={makeGroupKey(proj.workspaceId, proj.briefId)}
                project={proj}
                theme={theme}
                isLast={idx === filteredProjects.length - 1}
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
    (project.grillStatus === "ready_to_lock" ? 1 : 0) +
    (project.summary.qaReady ? 1 : 0);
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
              {project.hostLabel ? ` · ${project.hostLabel}` : ""}
            </Text>
          </Pressable>

          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexShrink: 0 }}>
            {project.summary.qaReady ? (
              <BadgePill
                label={`${(project.summary.qaEnv || "dev").toUpperCase()} QA`}
                color={theme.colors.accent}
                backgroundColor={theme.colors.surface2}
              />
            ) : null}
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
