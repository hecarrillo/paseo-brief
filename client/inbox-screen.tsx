import {
  type PluginHostProps,
  type PluginScreenProps,
  useRpc,
  useSubscription,
} from "@getpaseo/plugin/client";
import { Icon, Loading, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  answerQuestionRpc,
  closeQuestionRpc,
  completeGrillRpc,
  getInboxRpc,
  setProjectStageRpc,
  submitBatchRpc,
  updateDecisionStatusRpc,
  watchBriefSubscription,
  type AttachedImageInput,
  type InboxPendingDecision,
  type InboxProjectItem,
  type InboxQuestionItem,
  type InboxReadyGrill,
  type ProjectDeliveryStatus,
} from "../shared/contracts";
import type { DecisionStatus, ProjectStage } from "../shared/schema";
import {
  BatchSendBar,
  type QueuedDecisionNote,
  type QueuedQuestionAnswer,
} from "./batch-bar";
import {
  formatShortTime,
  Pill,
  ProgressBar,
  ProjectSubagentsStrip,
  QuestionCard,
  ResultCardGrid,
  StatusDot,
} from "./components";
import type { AttachedImageDraft } from "./web";

type Theme = PluginHostProps["theme"];
type ProjectFilter =
  | "all"
  | "needs_input"
  | "ready_to_test"
  | "building"
  | "blocked"
  | "done";

function projectStatusColor(status: ProjectDeliveryStatus, theme: Theme): string {
  switch (status) {
    case "ready_to_test":
    case "done":
      return theme.colors.statusSuccess;
    case "building":
      return theme.colors.accent;
    case "needs_input":
      return theme.colors.statusWarning;
    case "blocked":
      return theme.colors.statusDanger;
    case "in_progress":
    case "no_brief":
      return theme.colors.foregroundMuted;
  }
}

function truncateLabel(text: string, max = 28): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** Interactive card for a needs_call or drifted decision that has no open question card yet. */
function PendingDecisionCard({
  item,
  theme,
  compact,
  defaultExpanded,
  hideWorkspaceLine = false,
  submitting,
  queuedNote,
  onQueueDecision,
  onRemoveQueuedDecision,
  onOpenBrief,
  onOpenAgent,
  onSubmitAction,
}: {
  item: InboxPendingDecision;
  theme: Theme;
  compact: boolean;
  defaultExpanded: boolean;
  hideWorkspaceLine?: boolean;
  submitting: boolean;
  queuedNote?: QueuedDecisionNote;
  onQueueDecision?: (entry: QueuedDecisionNote) => void;
  onRemoveQueuedDecision?: (decisionId: string) => void;
  onOpenBrief: () => void;
  onOpenAgent?: () => void;
  onSubmitAction: (payload: {
    workspaceId: string;
    decisionId: string;
    status: DecisionStatus;
    message: string;
    notifyAgent: boolean;
  }) => void;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [note, setNote] = useState(queuedNote?.message ?? "");
  const dec = item.decision;
  const isNeedsCall = dec.status === "needs_call";
  const accentColor = isNeedsCall ? theme.colors.statusWarning : theme.colors.statusDanger;

  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderColor: queuedNote ? theme.colors.accent : accentColor,
        borderWidth: 1,
        borderRadius: 10,
        overflow: "hidden",
      }}
    >
      <Pressable
        accessibilityRole="button"
        onPress={() => setExpanded((prev) => !prev)}
        style={{
          paddingHorizontal: 12,
          paddingVertical: 10,
          gap: 4,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
            <Pill label={dec.id} color={accentColor} backgroundColor={theme.colors.surface2} />
            <Pill label={isNeedsCall ? "Needs call" : "Drifted"} color={accentColor} />
            <Text
              numberOfLines={expanded ? undefined : 1}
              style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700", flex: 1 }}
            >
              {dec.title}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {queuedNote && <Pill label="Queued" color={theme.colors.accent} />}
            <Icon
              name={expanded ? "ChevronDown" : "ChevronRight"}
              size={14}
              color={theme.colors.foregroundMuted}
            />
          </View>
        </View>
        {!hideWorkspaceLine && (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
            {item.repoName} / {item.branchName} · updated {formatShortTime(dec.updatedAt)}
          </Text>
        )}
        {!expanded && queuedNote && (
          <Text numberOfLines={1} style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>
            Queued: {queuedNote.message}
          </Text>
        )}
      </Pressable>

      {expanded && (
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
            padding: compact ? 12 : 14,
            gap: 10,
            backgroundColor: theme.colors.surface0,
          }}
        >
          {dec.driftNote && (
            <Text style={{ color: accentColor, fontSize: 12, fontWeight: "600" }}>
              {dec.driftNote}
            </Text>
          )}
          <Text style={{ color: theme.colors.foreground, fontSize: 13, lineHeight: 19 }}>
            {dec.decision}
          </Text>
          {dec.rationale && (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
              Why: {dec.rationale}
            </Text>
          )}

          <TextInput
            value={note}
            onChangeText={setNote}
            placeholder="Add instruction, approval condition, or note (optional)..."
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

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {onQueueDecision && (
              <Pressable
                disabled={submitting}
                accessibilityRole="button"
                onPress={() => {
                  const msg = note.trim()
                    ? `Approved ${dec.id}: ${note.trim()}`
                    : `Approved ${dec.id} ("${dec.title}"). Proceed with this decision.`;
                  onQueueDecision({
                    decisionId: dec.id,
                    decisionTitle: dec.title,
                    status: "agreed",
                    message: msg,
                  });
                  setExpanded(false);
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  backgroundColor: theme.colors.accent,
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                  borderRadius: 8,
                  opacity: submitting ? 0.55 : 1,
                }}
              >
                <Icon name="Plus" size={13} color={theme.colors.accentForeground} />
                <Text style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "700" }}>
                  {queuedNote ? "Update batch" : "Add approval to batch"}
                </Text>
              </Pressable>
            )}
            {queuedNote && onRemoveQueuedDecision && (
              <Pressable
                disabled={submitting}
                accessibilityRole="button"
                onPress={() => onRemoveQueuedDecision(dec.id)}
                style={{
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                  borderWidth: 1,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  borderRadius: 8,
                }}
              >
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
                  Remove
                </Text>
              </Pressable>
            )}
            <Pressable
              disabled={submitting}
              accessibilityRole="button"
              onPress={() => {
                const msg = note.trim()
                  ? `Approved ${dec.id}: ${note.trim()}`
                  : `Approved ${dec.id} ("${dec.title}"). Proceed with this decision.`;
                onSubmitAction({
                  workspaceId: item.workspaceId,
                  decisionId: dec.id,
                  status: "agreed",
                  message: msg,
                  notifyAgent: true,
                });
                setNote("");
              }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                backgroundColor: onQueueDecision ? theme.colors.surface2 : theme.colors.accent,
                borderColor: theme.colors.border,
                borderWidth: onQueueDecision ? 1 : 0,
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderRadius: 8,
                opacity: submitting ? 0.55 : 1,
              }}
            >
              <Icon
                name="Check"
                size={13}
                color={onQueueDecision ? theme.colors.foreground : theme.colors.accentForeground}
              />
              <Text
                style={{
                  color: onQueueDecision ? theme.colors.foreground : theme.colors.accentForeground,
                  fontSize: 12,
                  fontWeight: onQueueDecision ? "600" : "700",
                }}
              >
                {onQueueDecision
                  ? "Approve now"
                  : isNeedsCall
                    ? "Approve & reply"
                    : "Mark agreed & reply"}
              </Text>
            </Pressable>

            <Pressable
              disabled={submitting}
              accessibilityRole="button"
              onPress={() => {
                const extra = note.trim() ? ` Context: ${note.trim()}` : "";
                onSubmitAction({
                  workspaceId: item.workspaceId,
                  decisionId: dec.id,
                  status: dec.status,
                  message: `Post concrete options for ${dec.id} ("${dec.title}") using brief_ask_question so I can choose from Brief Inbox.${extra}`,
                  notifyAgent: true,
                });
                setNote("");
              }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
                borderWidth: 1,
                paddingHorizontal: 11,
                paddingVertical: 8,
                borderRadius: 8,
                opacity: submitting ? 0.55 : 1,
              }}
            >
              <Icon name="Send" size={12} color={theme.colors.foreground} />
              <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                Ask for options
              </Text>
            </Pressable>

            {note.trim().length > 0 && (
              <Pressable
                disabled={submitting}
                accessibilityRole="button"
                onPress={() => {
                  onSubmitAction({
                    workspaceId: item.workspaceId,
                    decisionId: dec.id,
                    status: dec.status,
                    message: note.trim(),
                    notifyAgent: true,
                  });
                  setNote("");
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  backgroundColor: theme.colors.surface2,
                  borderColor: accentColor,
                  borderWidth: 1,
                  paddingHorizontal: 11,
                  paddingVertical: 8,
                  borderRadius: 8,
                  opacity: submitting ? 0.55 : 1,
                }}
              >
                <Icon name="Send" size={12} color={accentColor} />
                <Text style={{ color: accentColor, fontSize: 12, fontWeight: "700" }}>
                  Send note
                </Text>
              </Pressable>
            )}

            {!hideWorkspaceLine && (
              <Pressable
                accessibilityRole="button"
                onPress={onOpenBrief}
                style={{
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                  borderWidth: 1,
                  paddingHorizontal: 11,
                  paddingVertical: 8,
                  borderRadius: 8,
                }}
              >
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
                  Open brief
                </Text>
              </Pressable>
            )}

            {!hideWorkspaceLine && onOpenAgent && (
              <Pressable
                accessibilityRole="button"
                onPress={onOpenAgent}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.accent,
                  borderWidth: 1,
                  paddingHorizontal: 11,
                  paddingVertical: 8,
                  borderRadius: 8,
                }}
              >
                <Icon name="MessageSquare" size={12} color={theme.colors.accent} />
                <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>
                  {item.agentTitle ? `Agent: ${truncateLabel(item.agentTitle, 20)}` : "Open agent"}
                </Text>
              </Pressable>
            )}
          </View>
        </View>
      )}
    </View>
  );
}

/** Actionable card surfacing a Grill-me session that reached ready_to_lock directly in Brief Inbox. */
function ReadyGrillCard({
  item,
  theme,
  compact,
  completing,
  compactBeforeSend,
  onToggleCompactBeforeSend,
  onOpenBrief,
  onComplete,
}: {
  item: InboxReadyGrill;
  theme: Theme;
  compact: boolean;
  completing: boolean;
  compactBeforeSend: boolean;
  onToggleCompactBeforeSend: (next: boolean) => void;
  onOpenBrief: () => void;
  onComplete: (options: {
    startBuilding: boolean;
    cancel?: boolean;
    note?: string;
    compactBeforeSend?: boolean;
  }) => void;
}) {
  const [finalNote, setFinalNote] = useState("");
  const [showResults, setShowResults] = useState(false);

  const ctxPct = item.agentContextPercent;
  const willTriggerCompact =
    compactBeforeSend && (ctxPct === undefined || ctxPct === null || ctxPct > 25);
  const compactToggleLabel =
    ctxPct !== undefined && ctxPct !== null
      ? ctxPct > 25
        ? `Compact first (${ctxPct}% > 25%)`
        : `Compact if >25% (${ctxPct}%)`
      : "Compact if >25%";

  return (
    <View
      style={{
        backgroundColor: theme.colors.surface0,
        borderColor: theme.colors.statusSuccess,
        borderWidth: 1,
        borderRadius: 10,
        padding: compact ? 11 : 13,
        gap: 8,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Icon name="Flame" size={14} color={theme.colors.statusSuccess} />
          <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700" }}>
            Grill-me · Round {item.grill.round}
          </Text>
          <Pill
            label="Ready to lock"
            color={theme.colors.statusSuccess}
            backgroundColor={theme.colors.surface2}
          />
        </View>
        <Pressable
          disabled={completing}
          accessibilityRole="button"
          onPress={() => onComplete({ startBuilding: false, cancel: true })}
          style={{
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderRadius: 6,
            backgroundColor: theme.colors.surface2,
          }}
        >
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
            End
          </Text>
        </Pressable>
      </View>

      {item.grill.goal && (
        <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600", lineHeight: 17 }}>
          Goal: {item.grill.goal}
        </Text>
      )}

      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
        {item.grill.frontierSummary ??
          "All design branches resolved. Review diagram and confirm to lock."}
      </Text>

      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
          0 open questions · {item.settledDecisionsCount} settled decision
          {item.settledDecisionsCount === 1 ? "" : "s"} · {item.nodesCount} diagram part
          {item.nodesCount === 1 ? "" : "s"}
        </Text>
        {item.results.length > 0 && (
          <Pressable
            accessibilityRole="button"
            onPress={() => setShowResults((prev) => !prev)}
            style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
          >
            <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>
              {showResults
                ? "Hide findings"
                : `Show key findings (${item.results.length})`}
            </Text>
            <Icon
              name={showResults ? "ChevronUp" : "ChevronDown"}
              size={11}
              color={theme.colors.accent}
            />
          </Pressable>
        )}
      </View>

      {showResults && item.results.length > 0 && (
        <ResultCardGrid
          cards={item.results.slice(0, 6)}
          onSelectNode={() => onOpenBrief()}
          theme={theme}
          compact={compact}
        />
      )}

      <TextInput
        value={finalNote}
        onChangeText={setFinalNote}
        placeholder="Optional final note before locking (e.g. start with backend first)..."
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

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <Pressable
          disabled={completing}
          accessibilityRole="button"
          onPress={() => {
            onComplete({
              startBuilding: true,
              note: finalNote.trim() || undefined,
              compactBeforeSend,
            });
            setFinalNote("");
          }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: 8,
            backgroundColor: theme.colors.statusSuccess,
            opacity: completing ? 0.55 : 1,
          }}
        >
          <Icon name="Play" size={12} color={theme.colors.accentForeground} />
          <Text style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "700" }}>
            {completing
              ? willTriggerCompact
                ? "Compacting & locking..."
                : "Locking..."
              : "Lock & start building"}
          </Text>
        </Pressable>

        <Pressable
          disabled={completing}
          accessibilityRole="button"
          onPress={() => {
            onComplete({
              startBuilding: false,
              note: finalNote.trim() || undefined,
              compactBeforeSend,
            });
            setFinalNote("");
          }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: 11,
            paddingVertical: 8,
            borderRadius: 8,
            backgroundColor: theme.colors.surface2,
            borderColor: theme.colors.border,
            borderWidth: 1,
            opacity: completing ? 0.55 : 1,
          }}
        >
          <Icon name="Lock" size={12} color={theme.colors.foreground} />
          <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
            Lock plan only
          </Text>
        </Pressable>

        <Pressable
          disabled={completing}
          accessibilityRole="button"
          onPress={() => onToggleCompactBeforeSend(!compactBeforeSend)}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            backgroundColor: compactBeforeSend ? theme.colors.surface1 : theme.colors.surface2,
            borderColor: compactBeforeSend
              ? ctxPct !== undefined && ctxPct !== null && ctxPct > 25
                ? theme.colors.statusWarning
                : theme.colors.accent
              : theme.colors.border,
            borderWidth: 1,
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderRadius: 8,
            opacity: completing ? 0.5 : 1,
          }}
        >
          <Icon
            name={compactBeforeSend ? "CheckSquare" : "Square"}
            size={12}
            color={
              compactBeforeSend
                ? ctxPct !== undefined && ctxPct !== null && ctxPct > 25
                  ? theme.colors.statusWarning
                  : theme.colors.accent
                : theme.colors.foregroundMuted
            }
          />
          <Text
            style={{
              color: compactBeforeSend ? theme.colors.foreground : theme.colors.foregroundMuted,
              fontSize: 11,
              fontWeight: compactBeforeSend ? "700" : "600",
            }}
          >
            {compactToggleLabel}
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          onPress={onOpenBrief}
          style={{
            backgroundColor: theme.colors.surface2,
            borderColor: theme.colors.border,
            borderWidth: 1,
            paddingHorizontal: 11,
            paddingVertical: 8,
            borderRadius: 8,
          }}
        >
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
            Inspect diagram
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

interface ProjectBatchDraft {
  questions: Record<string, QueuedQuestionAnswer>;
  decisions: Record<string, QueuedDecisionNote>;
  generalNote: string;
  images: AttachedImageDraft[];
}

const EMPTY_BATCH_DRAFT: ProjectBatchDraft = {
  questions: {},
  decisions: {},
  generalNote: "",
  images: [],
};

function makeBriefKey(workspaceId: string, briefId?: string | null): string {
  return `${workspaceId}::${briefId ?? "branch"}`;
}

interface WaitingProjectGroup {
  briefKey: string;
  workspaceId: string;
  briefId: string;
  siblingBriefsCount: number;
  title: string;
  repoName: string;
  branchName: string;
  impactSummary: string | null;
  completionPercent: number | null;
  provenPartsCount: number;
  totalActivePartsCount: number;
  primaryAgentId: string | null;
  primaryAgentTitle: string | null;
  agentContextPercent: number | null;
  readyGrills: InboxReadyGrill[];
  openQuestions: InboxQuestionItem[];
  needsCallDecisions: InboxPendingDecision[];
  totalWaitingCount: number;
}

/** Grouped per-project waiting card: simpler project summary + all waiting items + inline batch queue. */
function WaitingProjectGroupCard({
  group,
  draft,
  defaultExpandFirstItem,
  theme,
  compact,
  submitting,
  completingGrill,
  sendingBatch,
  compactBeforeSend,
  onToggleCompactBeforeSend,
  onOpenBrief,
  onOpenAgent,
  onQueueQuestion,
  onRemoveQueuedQuestion,
  onQueueRecommended,
  onQueueDecision,
  onRemoveQueuedDecision,
  onChangeGeneralNote,
  onChangeBatchImages,
  onClearBatch,
  onSendBatch,
  onSubmitAnswer,
  onCloseQuestion,
  onSubmitDecisionAction,
  onCompleteGrill,
}: {
  group: WaitingProjectGroup;
  draft: ProjectBatchDraft;
  defaultExpandFirstItem: boolean;
  theme: Theme;
  compact: boolean;
  submitting: boolean;
  completingGrill: boolean;
  sendingBatch: boolean;
  compactBeforeSend: boolean;
  onToggleCompactBeforeSend: (next: boolean) => void;
  onOpenBrief: () => void;
  onOpenAgent?: () => void;
  onQueueQuestion: (item: QueuedQuestionAnswer) => void;
  onRemoveQueuedQuestion: (questionId: string) => void;
  onQueueRecommended: () => void;
  onQueueDecision: (item: QueuedDecisionNote) => void;
  onRemoveQueuedDecision: (decisionId: string) => void;
  onChangeGeneralNote: (text: string) => void;
  onChangeBatchImages: (images: AttachedImageDraft[]) => void;
  onClearBatch: () => void;
  onSendBatch: (sendToAgent: boolean) => void;
  onSubmitAnswer: (payload: {
    questionId: string;
    optionId?: string;
    note?: string;
    images?: AttachedImageInput[];
    sendToAgent: boolean;
    retryDelivery?: boolean;
    compactBeforeSend?: boolean;
    compactThresholdPercent?: number;
  }) => void;
  onCloseQuestion: (questionId: string, reason: string) => void;
  onSubmitDecisionAction: (payload: {
    workspaceId: string;
    decisionId: string;
    status: DecisionStatus;
    message: string;
    notifyAgent: boolean;
  }) => void;
  onCompleteGrill: (options: {
    startBuilding: boolean;
    cancel?: boolean;
    note?: string;
    compactBeforeSend?: boolean;
  }) => void;
}) {
  const [expanded, setExpanded] = useState(true);

  const queuedQuestionList = useMemo(() => Object.values(draft.questions), [draft.questions]);
  const queuedDecisionList = useMemo(() => Object.values(draft.decisions), [draft.decisions]);
  const queuedCount = queuedQuestionList.length + queuedDecisionList.length;

  const unqueuedRecommendedCount = useMemo(
    () =>
      group.openQuestions.filter(
        (item) => !draft.questions[item.question.id] && item.question.options.length > 0,
      ).length,
    [draft.questions, group.openQuestions],
  );

  const headerBorderColor =
    queuedCount > 0
      ? theme.colors.accent
      : group.readyGrills.length > 0 && group.openQuestions.length === 0
        ? theme.colors.statusSuccess
        : theme.colors.statusWarning;

  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderColor: headerBorderColor,
        borderWidth: 1,
        borderRadius: 12,
        overflow: "hidden",
      }}
    >
      {/* Simpler per-project header */}
      <View
        style={{
          padding: compact ? 11 : 13,
          gap: 7,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "flex-start",
            gap: 8,
          }}
        >
          <Pressable
            accessibilityRole="button"
            onPress={() => setExpanded((prev) => !prev)}
            style={{ flex: 1, gap: 3 }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
              <StatusDot color={headerBorderColor} size={8} />
              <Text
                numberOfLines={1}
                style={{
                  color: theme.colors.foreground,
                  fontSize: 14,
                  fontWeight: "700",
                  flexShrink: 1,
                }}
              >
                {group.title}
              </Text>
              {(group.siblingBriefsCount > 1 || group.briefId !== "branch") &&
                group.primaryAgentTitle && (
                  <Pill
                    label={`Tab: ${truncateLabel(group.primaryAgentTitle, 20)}`}
                    color={theme.colors.accent}
                    backgroundColor={theme.colors.surface2}
                  />
                )}
              {group.readyGrills.length > 0 && (
                <Pill label="Ready to lock" color={theme.colors.statusSuccess} />
              )}
              {group.openQuestions.length > 0 && (
                <Pill
                  label={`${group.openQuestions.length} Q`}
                  color={theme.colors.statusWarning}
                />
              )}
              {group.needsCallDecisions.length > 0 && (
                <Pill
                  label={`${group.needsCallDecisions.length} call`}
                  color={theme.colors.statusWarning}
                />
              )}
              {queuedCount > 0 && (
                <Pill
                  label={`${queuedCount} queued`}
                  color={theme.colors.accent}
                  backgroundColor={theme.colors.surface2}
                />
              )}
            </View>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, paddingLeft: 15 }}>
              {group.repoName} / {group.branchName}
              {group.totalActivePartsCount > 0
                ? ` · ${group.provenPartsCount}/${group.totalActivePartsCount} proven`
                : ""}
            </Text>
          </Pressable>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            {unqueuedRecommendedCount > 1 && (
              <Pressable
                disabled={submitting || sendingBatch}
                accessibilityRole="button"
                onPress={onQueueRecommended}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.accent,
                  borderWidth: 1,
                }}
              >
                <Icon name="CheckCircle2" size={11} color={theme.colors.accent} />
                <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "700" }}>
                  Queue recommended ({unqueuedRecommendedCount})
                </Text>
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              onPress={onOpenBrief}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 6,
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
                borderWidth: 1,
              }}
            >
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
                Open brief
              </Text>
            </Pressable>
            {onOpenAgent && (
              <Pressable
                accessibilityRole="button"
                onPress={onOpenAgent}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.accent,
                  borderWidth: 1,
                }}
              >
                <Icon name="MessageSquare" size={11} color={theme.colors.accent} />
                <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>
                  {group.primaryAgentTitle && !compact
                    ? truncateLabel(group.primaryAgentTitle, 20)
                    : "Agent"}
                </Text>
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              onPress={() => setExpanded((prev) => !prev)}
              style={{ padding: 4 }}
            >
              <Icon
                name={expanded ? "ChevronDown" : "ChevronRight"}
                size={15}
                color={theme.colors.foregroundMuted}
              />
            </Pressable>
          </View>
        </View>

        {group.impactSummary && (
          <Text
            numberOfLines={2}
            style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 17, paddingLeft: 15 }}
          >
            {group.impactSummary}
          </Text>
        )}

        {typeof group.completionPercent === "number" && (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 15 }}>
            <ProgressBar
              percent={group.completionPercent}
              color={
                group.completionPercent === 100
                  ? theme.colors.statusSuccess
                  : group.completionPercent >= 75
                    ? theme.colors.accent
                    : theme.colors.statusWarning
              }
              height={4}
              theme={theme}
            />
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, fontWeight: "700" }}>
              {group.completionPercent}%
            </Text>
          </View>
        )}
      </View>

      {/* Project's waiting items */}
      {expanded && (
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
            padding: compact ? 10 : 12,
            gap: 8,
            backgroundColor: theme.colors.surface0,
          }}
        >
          {group.readyGrills.map((grillItem) => (
            <ReadyGrillCard
              key={`grill-${grillItem.workspaceId}`}
              item={grillItem}
              theme={theme}
              compact={compact}
              completing={completingGrill}
              compactBeforeSend={compactBeforeSend}
              onToggleCompactBeforeSend={onToggleCompactBeforeSend}
              onOpenBrief={onOpenBrief}
              onComplete={onCompleteGrill}
            />
          ))}

          {group.openQuestions.map((item, idx) => (
            <QuestionCard
              key={`${item.workspaceId}:${item.question.id}`}
              question={item.question}
              decisionsById={new Map(item.affectedDecisions.map((d) => [d.id, d]))}
              nodesById={new Map()}
              nodeLabels={item.nodeLabels}
              theme={theme}
              compact={compact}
              defaultExpanded={
                defaultExpandFirstItem &&
                group.readyGrills.length === 0 &&
                idx === 0
              }
              submitting={submitting || sendingBatch}
              queuedAnswer={draft.questions[item.question.id]}
              onSelectNode={() => onOpenBrief()}
              agentContextPercent={item.agentContextPercent ?? group.agentContextPercent}
              compactBeforeSend={compactBeforeSend}
              onToggleCompactBeforeSend={onToggleCompactBeforeSend}
              onQueueAnswer={onQueueQuestion}
              onRemoveQueuedAnswer={onRemoveQueuedQuestion}
              onSubmitAnswer={onSubmitAnswer}
              onCloseQuestion={onCloseQuestion}
            />
          ))}

          {group.needsCallDecisions.map((item, idx) => (
            <PendingDecisionCard
              key={`${item.workspaceId}:${item.decision.id}`}
              item={item}
              theme={theme}
              compact={compact}
              hideWorkspaceLine
              defaultExpanded={
                defaultExpandFirstItem &&
                group.readyGrills.length === 0 &&
                group.openQuestions.length === 0 &&
                idx === 0
              }
              submitting={submitting || sendingBatch}
              queuedNote={draft.decisions[item.decision.id]}
              onQueueDecision={onQueueDecision}
              onRemoveQueuedDecision={onRemoveQueuedDecision}
              onOpenBrief={onOpenBrief}
              onOpenAgent={onOpenAgent}
              onSubmitAction={onSubmitDecisionAction}
            />
          ))}
        </View>
      )}

      {/* Per-project inline batch send bar */}
      <BatchSendBar
        embedded
        questionAnswers={queuedQuestionList}
        decisionNotes={queuedDecisionList}
        nodeNotes={[]}
        generalNote={draft.generalNote}
        onChangeGeneralNote={onChangeGeneralNote}
        batchImages={draft.images}
        onChangeBatchImages={onChangeBatchImages}
        onRemoveQuestion={onRemoveQueuedQuestion}
        onRemoveDecision={onRemoveQueuedDecision}
        onRemoveNode={() => {}}
        onClearAll={onClearBatch}
        onSendBatch={onSendBatch}
        actionLabel="Send batch"
        agentContextPercent={group.agentContextPercent}
        compactBeforeSend={compactBeforeSend}
        onToggleCompactBeforeSend={onToggleCompactBeforeSend}
        sending={sendingBatch}
        theme={theme}
        compact={compact}
      />
    </View>
  );
}

function ProjectCard({
  project,
  theme,
  compact,
  updatingStage,
  onOpen,
  onOpenWorkspace,
  onOpenAgent,
  onSetStage,
}: {
  project: InboxProjectItem;
  theme: Theme;
  compact: boolean;
  updatingStage: boolean;
  onOpen: () => void;
  onOpenWorkspace: (workspaceId: string) => void;
  onOpenAgent?: (agentId: string) => void;
  onSetStage: (stage: ProjectStage) => void;
}) {
  const statusColor = projectStatusColor(project.status, theme);
  const highlightBorder =
    project.status === "blocked" ||
    project.status === "needs_input" ||
    project.status === "ready_to_test" ||
    project.status === "building";

  const canMarkDone =
    project.summary.hasBrief &&
    !project.isBuilding &&
    (project.status === "ready_to_test" || project.status === "in_progress");
  const canReopenTest = project.summary.hasBrief && project.status === "done";

  return (
    <Pressable
      accessibilityRole="button"
      onPress={onOpen}
      style={{
        backgroundColor: theme.colors.surface1,
        borderColor: highlightBorder ? statusColor : theme.colors.border,
        borderWidth: 1,
        borderRadius: 12,
        padding: compact ? 12 : 14,
        gap: 8,
        opacity: project.status === "done" ? 0.82 : 1,
      }}
    >
      {/* Row 1: Title, Repo/Branch, Status Pill */}
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: 10,
        }}
      >
        <View style={{ flex: 1, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
            <StatusDot color={statusColor} size={8} />
            <Text
              numberOfLines={1}
              style={{
                color: theme.colors.foreground,
                fontSize: 14,
                fontWeight: "700",
                flexShrink: 1,
              }}
            >
              {project.title}
            </Text>
            {project.siblingBriefsCount > 1 && project.primaryAgentTitle && (
              <Pill
                label={`Tab: ${truncateLabel(project.primaryAgentTitle, 18)}`}
                color={theme.colors.accent}
                backgroundColor={theme.colors.surface2}
              />
            )}
          </View>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, paddingLeft: 15 }}>
            {project.repoName} / {project.branchName}
            {project.activityAt ? ` · ${formatShortTime(project.activityAt)}` : ""}
          </Text>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 8,
              paddingVertical: 3,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: statusColor,
              backgroundColor: theme.colors.surface2,
            }}
          >
            {project.status === "building" && (
              <Icon
                name={project.isSubagentDriven ? "Cpu" : "Loader"}
                size={11}
                color={statusColor}
              />
            )}
            {project.status === "ready_to_test" && (
              <Icon name="CheckCircle2" size={11} color={statusColor} />
            )}
            {project.status === "done" && <Icon name="Check" size={11} color={statusColor} />}
            <Text style={{ color: statusColor, fontSize: 11, fontWeight: "700" }}>
              {project.statusLabel}
            </Text>
          </View>
        </View>
      </View>

      {/* Row 2: Impact summary */}
      <Text
        numberOfLines={2}
        style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 18 }}
      >
        {project.impactSummary}
      </Text>

      {/* Completion progress bar (50% built · 75% dev · 100% live in prod) */}
      {project.summary.hasBrief && typeof project.summary.completionPercent === "number" && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <ProgressBar
            percent={project.summary.completionPercent}
            color={
              project.summary.completionPercent === 100
                ? theme.colors.statusSuccess
                : project.summary.completionPercent >= 75
                  ? theme.colors.accent
                  : theme.colors.statusWarning
            }
            height={4}
            theme={theme}
          />
          <Text
            style={{
              color:
                project.summary.completionPercent === 100
                  ? theme.colors.statusSuccess
                  : theme.colors.foregroundMuted,
              fontSize: 10,
              fontWeight: "700",
            }}
          >
            {project.summary.completionPercent}%
          </Text>
        </View>
      )}

      {/* Live subagent-driven development / active build indicator */}
      {project.isBuilding && (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            backgroundColor: theme.colors.surface0,
            borderColor: theme.colors.accent,
            borderWidth: 1,
            borderRadius: 8,
            paddingHorizontal: 9,
            paddingVertical: 6,
          }}
        >
          <Icon
            name={project.isSubagentDriven ? "Cpu" : "Activity"}
            size={12}
            color={theme.colors.accent}
          />
          <Text
            numberOfLines={1}
            style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600", flex: 1 }}
          >
            {project.isSubagentDriven
              ? `Subagent-driven build running (${Math.max(
                  project.runningSubagentsCount,
                  project.runningAgentsCount,
                )} active)`
              : "Agent currently building"}
            {project.activeAgentTitles.length > 0
              ? `: ${project.activeAgentTitles.join(", ")}`
              : ""}
          </Text>
        </View>
      )}

      {/* Row 3: Progress, proof, and attention chips + quick Done / Ready toggle */}
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 6,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          {project.summary.hasBrief && (project.summary.totalActivePartsCount ?? 0) > 0 ? (
            <Pill
              label={`${project.summary.provenPartsCount ?? 0}/${project.summary.totalActivePartsCount ?? 0} proven`}
              color={
                project.summary.provenPartsCount === project.summary.totalActivePartsCount
                  ? theme.colors.statusSuccess
                  : theme.colors.statusWarning
              }
            />
          ) : project.summary.hasBrief ? (
            <Pill
              label={`${project.summary.builtDecisions}/${project.summary.totalActiveDecisions} built`}
              color={
                project.summary.totalActiveDecisions > 0 &&
                project.summary.builtDecisions === project.summary.totalActiveDecisions
                  ? theme.colors.statusSuccess
                  : theme.colors.foregroundMuted
              }
            />
          ) : null}
          {project.screenshotProofCount > 0 && (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 3,
                paddingHorizontal: 7,
                paddingVertical: 2,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: theme.colors.statusSuccess,
              }}
            >
              <Icon name="Camera" size={10} color={theme.colors.statusSuccess} />
              <Text style={{ color: theme.colors.statusSuccess, fontSize: 11, fontWeight: "700" }}>
                {project.screenshotProofCount}
              </Text>
            </View>
          )}
          {project.pendingPermissionsCount > 0 && (
            <Pill
              label={`${project.pendingPermissionsCount} permission`}
              color={theme.colors.statusWarning}
            />
          )}
          {project.summary.openQuestions > 0 && (
            <Pill label={`${project.summary.openQuestions} Q`} color={theme.colors.statusWarning} />
          )}
          {project.summary.needsCallDecisions > 0 && (
            <Pill
              label={`${project.summary.needsCallDecisions} call`}
              color={theme.colors.statusWarning}
            />
          )}
          {project.summary.driftedDecisions > 0 && (
            <Pill
              label={`${project.summary.driftedDecisions} drift`}
              color={theme.colors.statusDanger}
            />
          )}
          {project.summary.commitsSinceUpdate > 0 && (
            <Pill
              label={`${project.summary.commitsSinceUpdate} behind`}
              color={theme.colors.statusWarning}
            />
          )}
          {project.summary.dirtyFilesCount > 0 && (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
              {project.summary.dirtyFilesCount} uncommitted
            </Text>
          )}
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          {project.primaryAgentId && onOpenAgent && (
            <Pressable
              accessibilityRole="button"
              onPress={(e) => {
                e.stopPropagation();
                onOpenAgent(project.primaryAgentId!);
              }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 6,
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.accent,
                borderWidth: 1,
              }}
            >
              <Icon name="MessageSquare" size={11} color={theme.colors.accent} />
              <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "700" }}>
                {project.primaryAgentTitle && !compact
                  ? `Agent: ${truncateLabel(project.primaryAgentTitle, 24)}`
                  : "Open agent"}
              </Text>
            </Pressable>
          )}
          {canMarkDone && (
            <Pressable
              disabled={updatingStage}
              accessibilityRole="button"
              onPress={(e) => {
                e.stopPropagation();
                onSetStage("done");
              }}
              style={{
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 6,
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.statusSuccess,
                borderWidth: 1,
              }}
            >
              <Text style={{ color: theme.colors.statusSuccess, fontSize: 11, fontWeight: "700" }}>
                Mark done
              </Text>
            </Pressable>
          )}
          {canReopenTest && (
            <Pressable
              disabled={updatingStage}
              accessibilityRole="button"
              onPress={(e) => {
                e.stopPropagation();
                onSetStage("ready_to_test");
              }}
              style={{
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 6,
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
                borderWidth: 1,
              }}
            >
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
                Ready to test
              </Text>
            </Pressable>
          )}
        </View>
      </View>

      {/* Spun-up child worktrees rolled up into this single project card */}
      {project.childWorkspaces.length > 0 && (
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, fontWeight: "600" }}>
            Sub-worktrees ({project.childWorkspaces.length}):
          </Text>
          {project.childWorkspaces.map((child) => {
            const dotColor =
              child.openQuestions > 0 || child.needsCallDecisions > 0
                ? theme.colors.statusWarning
                : child.driftedDecisions > 0
                  ? theme.colors.statusDanger
                  : child.isRunning
                    ? theme.colors.accent
                    : theme.colors.foregroundMuted;
            return (
              <Pressable
                key={child.workspaceId}
                accessibilityRole="button"
                onPress={(e) => {
                  e.stopPropagation();
                  onOpenWorkspace(child.workspaceId);
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: 999,
                  backgroundColor: theme.colors.surface0,
                  borderColor:
                    child.isRunning || child.openQuestions > 0 || child.needsCallDecisions > 0
                      ? dotColor
                      : theme.colors.border,
                  borderWidth: 1,
                }}
              >
                <StatusDot color={dotColor} size={5} />
                <Text
                  style={{
                    color: child.isRunning ? theme.colors.accent : theme.colors.foreground,
                    fontSize: 10,
                    fontWeight: "600",
                  }}
                >
                  {truncateLabel(child.title || child.branchName, 26)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}

      {/* Additional workspace agents quick links when multiple agents exist */}
      {project.agents.length > 1 && onOpenAgent && (
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, fontWeight: "600" }}>
            Agents:
          </Text>
          {project.agents.map((agent) => (
            <Pressable
              key={agent.id}
              accessibilityRole="button"
              onPress={(e) => {
                e.stopPropagation();
                onOpenAgent(agent.id);
              }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 7,
                paddingVertical: 2,
                borderRadius: 999,
                backgroundColor: theme.colors.surface0,
                borderColor: agent.isRunning ? theme.colors.accent : theme.colors.border,
                borderWidth: 1,
              }}
            >
              <StatusDot
                color={
                  agent.isRunning
                    ? theme.colors.accent
                    : agent.status === "error"
                      ? theme.colors.statusDanger
                      : theme.colors.foregroundMuted
                }
                size={5}
              />
              <Text
                style={{
                  color: agent.isRunning ? theme.colors.accent : theme.colors.foreground,
                  fontSize: 10,
                  fontWeight: "600",
                }}
              >
                {truncateLabel(agent.title, 22)}
              </Text>
            </Pressable>
          ))}
        </View>
      )}

      {/* Project subagents grouped cleanly under this project card */}
      {project.subagents.length > 0 && (
        <ProjectSubagentsStrip
          subagents={project.subagents}
          theme={theme}
          compact={compact}
          variant="card"
          onOpenAgent={onOpenAgent}
        />
      )}

      {project.pendingItemSummary && (
        <Text
          numberOfLines={1}
          style={{
            color:
              project.status === "blocked" ? theme.colors.statusDanger : theme.colors.statusWarning,
            fontSize: 11,
            fontWeight: "600",
          }}
        >
          Pending: {project.pendingItemSummary}
        </Text>
      )}

      {project.latestUpdateSummary && (
        <Text
          numberOfLines={1}
          style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}
        >
          Latest: {project.latestUpdateSummary}
          {project.latestUpdateAt ? ` (${formatShortTime(project.latestUpdateAt)})` : ""}
        </Text>
      )}
    </Pressable>
  );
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
  const getInbox = useRpc(getInboxRpc);
  const answerQuestion = useRpc(answerQuestionRpc);
  const closeQuestion = useRpc(closeQuestionRpc);
  const updateDecisionStatus = useRpc(updateDecisionStatusRpc);
  const setProjectStage = useRpc(setProjectStageRpc);
  const submitBatch = useRpc(submitBatchRpc);
  const completeGrill = useRpc(completeGrillRpc);

  const [filter, setFilter] = useState<ProjectFilter>("all");
  const [compactBeforeSend, setCompactBeforeSend] = useState(false);
  const [batchByKey, setBatchByKey] = useState<Record<string, ProjectBatchDraft>>({});
  const [sendingBatchKey, setSendingBatchKey] = useState<string | null>(null);
  const [sendingAllBatches, setSendingAllBatches] = useState(false);

  const inboxQuery = useQuery({
    queryKey: ["paseo-brief", "inbox"],
    queryFn: () => getInbox({}),
    refetchInterval: 10_000,
  });

  useSubscription(watchBriefSubscription, {}, () => {
    void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
    void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
  });

  const answerMutation = useMutation({
    mutationFn: (payload: {
      workspaceId: string;
      briefId?: string;
      questionId: string;
      optionId?: string;
      note?: string;
      images?: AttachedImageInput[];
      sendToAgent: boolean;
      retryDelivery?: boolean;
      compactBeforeSend?: boolean;
      compactThresholdPercent?: number;
    }) => answerQuestion(payload),
    onSuccess(result, variables) {
      void queryClient.invalidateQueries({
        queryKey: ["paseo-brief", "workspace", variables.workspaceId],
      });
      const bKey = makeBriefKey(variables.workspaceId, variables.briefId);
      setBatchByKey((prev) => {
        const draft = prev[bKey];
        if (!draft || !draft.questions[variables.questionId]) return prev;
        const nextQuestions = { ...draft.questions };
        delete nextQuestions[variables.questionId];
        return {
          ...prev,
          [bKey]: { ...draft, questions: nextQuestions },
        };
      });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      toast.show(result.deliveryNote, {
        variant: result.deliveryOk ? "success" : "warning",
      });
    },
    onError(error) {
      toast.error(error instanceof Error ? error.message : String(error));
    },
  });

  const closeQuestionMutation = useMutation({
    mutationFn: (payload: {
      workspaceId: string;
      briefId?: string;
      questionId: string;
      reason: string;
    }) => closeQuestion(payload),
    onSuccess(result, variables) {
      void queryClient.invalidateQueries({
        queryKey: ["paseo-brief", "workspace", variables.workspaceId],
      });
      const bKey = makeBriefKey(variables.workspaceId, variables.briefId);
      setBatchByKey((prev) => {
        const draft = prev[bKey];
        if (!draft || !draft.questions[variables.questionId]) return prev;
        const nextQuestions = { ...draft.questions };
        delete nextQuestions[variables.questionId];
        return {
          ...prev,
          [bKey]: { ...draft, questions: nextQuestions },
        };
      });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      toast.show(result.note, { variant: "success" });
    },
    onError(error) {
      toast.error(error instanceof Error ? error.message : String(error));
    },
  });

  const stageMutation = useMutation({
    mutationFn: (payload: { workspaceId: string; briefId?: string; stage: ProjectStage }) =>
      setProjectStage(payload),
    onSuccess(result, variables) {
      void queryClient.invalidateQueries({
        queryKey: ["paseo-brief", "workspace", variables.workspaceId],
      });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      toast.show(result.note, { variant: "success" });
    },
    onError(error) {
      toast.error(error instanceof Error ? error.message : String(error));
    },
  });

  const decisionMutation = useMutation({
    mutationFn: (payload: {
      workspaceId: string;
      briefId?: string;
      decisionId: string;
      status: DecisionStatus;
      message: string;
      notifyAgent: boolean;
    }) => updateDecisionStatus(payload),
    onSuccess(result, variables) {
      void queryClient.invalidateQueries({
        queryKey: ["paseo-brief", "workspace", variables.workspaceId],
      });
      const bKey = makeBriefKey(variables.workspaceId, variables.briefId);
      setBatchByKey((prev) => {
        const draft = prev[bKey];
        if (!draft || !draft.decisions[variables.decisionId]) return prev;
        const nextDecisions = { ...draft.decisions };
        delete nextDecisions[variables.decisionId];
        return {
          ...prev,
          [bKey]: { ...draft, decisions: nextDecisions },
        };
      });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      toast.show(result.note, { variant: result.notifiedAgentId ? "success" : "info" });
    },
    onError(error) {
      toast.error(error instanceof Error ? error.message : String(error));
    },
  });

  const completeGrillMutation = useMutation({
    mutationFn: (payload: {
      workspaceId: string;
      briefId?: string;
      startBuilding: boolean;
      cancel?: boolean;
      note?: string;
      compactBeforeSend?: boolean;
    }) =>
      completeGrill({
        workspaceId: payload.workspaceId,
        briefId: payload.briefId,
        startBuilding: payload.startBuilding,
        cancel: Boolean(payload.cancel),
        note: payload.note,
        compactBeforeSend: payload.compactBeforeSend ?? false,
        compactThresholdPercent: 25,
      }),
    onSuccess(result, variables) {
      void queryClient.invalidateQueries({
        queryKey: ["paseo-brief", "workspace", variables.workspaceId],
      });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      toast.show(result.message, { variant: result.sent ? "success" : "info" });
    },
    onError(error) {
      toast.error(error instanceof Error ? error.message : String(error));
    },
  });

  const batchMutation = useMutation({
    mutationFn: async (payload: {
      briefKey: string;
      workspaceId: string;
      briefId: string;
      draft: ProjectBatchDraft;
      sendToAgent: boolean;
      compactBeforeSend: boolean;
    }) => {
      setSendingBatchKey(payload.briefKey);
      try {
        return await submitBatch({
          workspaceId: payload.workspaceId,
          briefId: payload.briefId,
          questionAnswers: Object.values(payload.draft.questions).map((q) => ({
            questionId: q.questionId,
            optionId: q.optionId,
            note: q.note,
            images: q.images?.map(({ data, mimeType, name }) => ({ data, mimeType, name })),
          })),
          decisionNotes: Object.values(payload.draft.decisions).map((d) => ({
            decisionId: d.decisionId,
            status: d.status,
            message: d.message,
          })),
          nodeNotes: [],
          generalNote: payload.draft.generalNote.trim() || undefined,
          images:
            payload.draft.images.length > 0
              ? payload.draft.images.map(({ data, mimeType, name }) => ({ data, mimeType, name }))
              : undefined,
          sendToAgent: payload.sendToAgent,
          compactBeforeSend: payload.compactBeforeSend,
          compactThresholdPercent: 25,
        });
      } finally {
        setSendingBatchKey((curr) => (curr === payload.briefKey ? null : curr));
      }
    },
    onSuccess(result, variables) {
      void queryClient.invalidateQueries({
        queryKey: ["paseo-brief", "workspace", variables.workspaceId],
      });
      setBatchByKey((prev) => {
        const next = { ...prev };
        delete next[variables.briefKey];
        return next;
      });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      toast.show(result.note, { variant: result.deliveryOk ? "success" : "warning" });
    },
    onError(error) {
      toast.error(error instanceof Error ? error.message : String(error));
    },
  });

  const projects = inboxQuery.data?.projects ?? [];
  const openQuestions = inboxQuery.data?.openQuestions ?? [];
  const readyGrills = inboxQuery.data?.readyGrills ?? [];
  const pendingDecisions = inboxQuery.data?.pendingDecisions ?? [];
  const needsCallDecisions = pendingDecisions.filter((d) => d.decision.status === "needs_call");
  const driftedDecisions = pendingDecisions.filter((d) => d.decision.status === "drifted");
  const waitingTotal = readyGrills.length + openQuestions.length + needsCallDecisions.length;
  const failedDeliveries = inboxQuery.data?.failedDeliveries ?? [];

  // Prune queued items if they are no longer open on the server.
  const openItemsKey = useMemo(() => {
    const qKeys = openQuestions.map(
      (q) => `${makeBriefKey(q.workspaceId, q.briefId)}:${q.question.id}`,
    );
    const dKeys = needsCallDecisions.map(
      (d) => `${makeBriefKey(d.workspaceId, d.briefId)}:${d.decision.id}`,
    );
    return `${qKeys.join(",")}|${dKeys.join(",")}`;
  }, [needsCallDecisions, openQuestions]);

  useEffect(() => {
    const openQByKey = new Map<string, Set<string>>();
    for (const item of openQuestions) {
      const key = makeBriefKey(item.workspaceId, item.briefId);
      const set = openQByKey.get(key) ?? new Set<string>();
      set.add(item.question.id);
      openQByKey.set(key, set);
    }
    const openDByKey = new Map<string, Set<string>>();
    for (const item of needsCallDecisions) {
      const key = makeBriefKey(item.workspaceId, item.briefId);
      const set = openDByKey.get(key) ?? new Set<string>();
      set.add(item.decision.id);
      openDByKey.set(key, set);
    }
    setBatchByKey((prev) => {
      let changed = false;
      const next: Record<string, ProjectBatchDraft> = {};
      for (const [bKey, draft] of Object.entries(prev)) {
        const validQs = openQByKey.get(bKey);
        const validDs = openDByKey.get(bKey);
        const filteredQuestions: Record<string, QueuedQuestionAnswer> = {};
        for (const [qId, qVal] of Object.entries(draft.questions)) {
          if (validQs?.has(qId)) {
            filteredQuestions[qId] = qVal;
          } else {
            changed = true;
          }
        }
        const filteredDecisions: Record<string, QueuedDecisionNote> = {};
        for (const [dId, dVal] of Object.entries(draft.decisions)) {
          if (validDs?.has(dId)) {
            filteredDecisions[dId] = dVal;
          } else {
            changed = true;
          }
        }
        if (
          Object.keys(filteredQuestions).length > 0 ||
          Object.keys(filteredDecisions).length > 0 ||
          draft.generalNote.trim().length > 0 ||
          draft.images.length > 0
        ) {
          next[bKey] = {
            ...draft,
            questions: filteredQuestions,
            decisions: filteredDecisions,
          };
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [openItemsKey]);

  // Group all waiting items (ready-to-lock grills, open questions, needs_call decisions) per project/brief.
  const waitingGroups = useMemo<WaitingProjectGroup[]>(() => {
    const projectByKey = new Map<string, InboxProjectItem>();
    const projectByWsId = new Map<string, InboxProjectItem>();
    for (const p of projects) {
      const pKey = makeBriefKey(p.workspaceId, p.briefId);
      projectByKey.set(pKey, p);
      if (!projectByWsId.has(p.workspaceId)) {
        projectByWsId.set(p.workspaceId, p);
      }
      for (const child of p.childWorkspaces) {
        if (!projectByWsId.has(child.workspaceId)) {
          projectByWsId.set(child.workspaceId, p);
        }
      }
    }

    const groupMap = new Map<string, WaitingProjectGroup>();
    const ensureGroup = (meta: {
      workspaceId: string;
      briefId?: string;
      workspaceName: string;
      repoName: string;
      branchName: string;
      projectTitle?: string;
      agentId: string | null;
      agentTitle: string | null;
      agentContextPercent?: number | null;
    }): WaitingProjectGroup => {
      const briefId = meta.briefId ?? "branch";
      const briefKey = makeBriefKey(meta.workspaceId, briefId);
      const existing = groupMap.get(briefKey);
      if (existing) {
        if (
          existing.agentContextPercent === null &&
          meta.agentContextPercent !== undefined &&
          meta.agentContextPercent !== null
        ) {
          existing.agentContextPercent = meta.agentContextPercent;
        }
        if (!existing.primaryAgentId && meta.agentId) {
          existing.primaryAgentId = meta.agentId;
          existing.primaryAgentTitle = meta.agentTitle;
        }
        return existing;
      }
      const exactProj = projectByKey.get(briefKey);
      const proj = exactProj ?? projectByWsId.get(meta.workspaceId);
      const isExactProj = Boolean(exactProj);
      const created: WaitingProjectGroup = {
        briefKey,
        workspaceId: meta.workspaceId,
        briefId,
        siblingBriefsCount: proj?.siblingBriefsCount ?? 1,
        title: (isExactProj ? proj?.title : meta.projectTitle) ?? meta.workspaceName,
        repoName: meta.repoName,
        branchName: meta.branchName,
        impactSummary: isExactProj ? proj?.impactSummary ?? null : null,
        completionPercent:
          isExactProj && proj?.summary.hasBrief
            ? proj.summary.completionPercent ?? null
            : null,
        provenPartsCount: isExactProj ? proj?.summary.provenPartsCount ?? 0 : 0,
        totalActivePartsCount: isExactProj ? proj?.summary.totalActivePartsCount ?? 0 : 0,
        primaryAgentId: (isExactProj ? proj?.primaryAgentId : null) ?? meta.agentId,
        primaryAgentTitle: (isExactProj ? proj?.primaryAgentTitle : null) ?? meta.agentTitle,
        agentContextPercent:
          meta.agentContextPercent ??
          (isExactProj ? proj?.primaryAgentContextPercent ?? null : null),
        readyGrills: [],
        openQuestions: [],
        needsCallDecisions: [],
        totalWaitingCount: 0,
      };
      groupMap.set(briefKey, created);
      return created;
    };

    for (const item of readyGrills) {
      const g = ensureGroup(item);
      g.readyGrills.push(item);
      g.totalWaitingCount += 1;
    }
    for (const item of openQuestions) {
      const g = ensureGroup(item);
      g.openQuestions.push(item);
      g.totalWaitingCount += 1;
    }
    for (const item of needsCallDecisions) {
      const g = ensureGroup(item);
      g.needsCallDecisions.push(item);
      g.totalWaitingCount += 1;
    }

    const list = Array.from(groupMap.values());
    list.sort((a, b) => {
      const readyDiff = (b.readyGrills.length > 0 ? 1 : 0) - (a.readyGrills.length > 0 ? 1 : 0);
      if (readyDiff !== 0) return readyDiff;
      const countDiff = b.totalWaitingCount - a.totalWaitingCount;
      if (countDiff !== 0) return countDiff;
      return a.title.localeCompare(b.title);
    });
    return list;
  }, [needsCallDecisions, openQuestions, projects, readyGrills]);

  const queuedTotals = useMemo(() => {
    let totalItems = 0;
    const keys: string[] = [];
    for (const [bKey, draft] of Object.entries(batchByKey)) {
      const count =
        Object.keys(draft.questions).length + Object.keys(draft.decisions).length;
      if (count > 0) {
        totalItems += count;
        keys.push(bKey);
      }
    }
    return { totalItems, keys };
  }, [batchByKey]);

  const updateProjectDraft = (
    briefKey: string,
    updater: (prev: ProjectBatchDraft) => ProjectBatchDraft,
  ) => {
    setBatchByKey((prev) => ({
      ...prev,
      [briefKey]: updater(prev[briefKey] ?? EMPTY_BATCH_DRAFT),
    }));
  };

  const handleSendAllQueuedBatches = async () => {
    if (queuedTotals.keys.length === 0 || sendingAllBatches) return;
    setSendingAllBatches(true);
    let sentProjects = 0;
    let failedProjects = 0;
    const groupByKey = new Map(waitingGroups.map((g) => [g.briefKey, g]));
    try {
      for (const bKey of queuedTotals.keys) {
        const draft = batchByKey[bKey];
        const group = groupByKey.get(bKey);
        if (!draft || !group) continue;
        const count =
          Object.keys(draft.questions).length + Object.keys(draft.decisions).length;
        if (count === 0) continue;
        try {
          const result = await submitBatch({
            workspaceId: group.workspaceId,
            briefId: group.briefId,
            questionAnswers: Object.values(draft.questions).map((q) => ({
              questionId: q.questionId,
              optionId: q.optionId,
              note: q.note,
              images: q.images?.map(({ data, mimeType, name }) => ({ data, mimeType, name })),
            })),
            decisionNotes: Object.values(draft.decisions).map((d) => ({
              decisionId: d.decisionId,
              status: d.status,
              message: d.message,
            })),
            nodeNotes: [],
            generalNote: draft.generalNote.trim() || undefined,
            images:
              draft.images.length > 0
                ? draft.images.map(({ data, mimeType, name }) => ({ data, mimeType, name }))
                : undefined,
            sendToAgent: true,
            compactBeforeSend,
            compactThresholdPercent: 25,
          });
          void queryClient.invalidateQueries({
            queryKey: ["paseo-brief", "workspace", group.workspaceId],
          });
          setBatchByKey((prev) => {
            const next = { ...prev };
            delete next[bKey];
            return next;
          });
          if (result.deliveryOk) {
            sentProjects += 1;
          } else {
            failedProjects += 1;
          }
        } catch {
          failedProjects += 1;
        }
      }
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      toast.show(
        failedProjects === 0
          ? `Sent queued batches to ${sentProjects} brief${sentProjects === 1 ? "" : "s"}.`
          : `Sent to ${sentProjects} brief(s), ${failedProjects} had delivery issues.`,
        { variant: failedProjects === 0 ? "success" : "warning" },
      );
    } finally {
      setSendingAllBatches(false);
    }
  };

  const counts = useMemo(() => {
    let readyToTest = 0;
    let building = 0;
    let needsInput = 0;
    let blocked = 0;
    let done = 0;
    for (const p of projects) {
      if (p.status === "ready_to_test") readyToTest += 1;
      if (p.isBuilding || p.status === "building") building += 1;
      if (p.status === "needs_input") needsInput += 1;
      if (p.status === "blocked") blocked += 1;
      if (p.status === "done") done += 1;
    }
    return { all: projects.length, readyToTest, building, needsInput, blocked, done };
  }, [projects]);

  const filteredProjects = useMemo(() => {
    if (filter === "all") return projects;
    if (filter === "building") {
      return projects.filter((p) => p.isBuilding || p.status === "building");
    }
    return projects.filter((p) => p.status === filter);
  }, [filter, projects]);

  if (inboxQuery.isPending) {
    return <Loading />;
  }

  if (inboxQuery.isError) {
    return (
      <View style={{ flex: 1, padding: 20, backgroundColor: theme.colors.surface0, gap: 10 }}>
        <Text style={{ color: theme.colors.statusDanger, fontSize: 15, fontWeight: "700" }}>
          Could not load Brief Inbox
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
          {inboxQuery.error instanceof Error
            ? inboxQuery.error.message
            : String(inboxQuery.error)}
        </Text>
      </View>
    );
  }

  const padding = layout.compact ? 14 : 22;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding, gap: 16, paddingBottom: 48 }}
    >
      {/* Header */}
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <View style={{ gap: 2 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: 20, fontWeight: "700" }}>
            Brief Inbox
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            All active projects, live build status, impact summary, and open questions.
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Pressable
            accessibilityRole="button"
            onPress={() => setCompactBeforeSend((prev) => !prev)}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 8,
              backgroundColor: compactBeforeSend ? theme.colors.surface1 : theme.colors.surface2,
              borderColor: compactBeforeSend ? theme.colors.accent : theme.colors.border,
              borderWidth: 1,
            }}
          >
            <Icon
              name={compactBeforeSend ? "CheckSquare" : "Square"}
              size={12}
              color={compactBeforeSend ? theme.colors.accent : theme.colors.foregroundMuted}
            />
            <Text
              style={{
                color: compactBeforeSend ? theme.colors.foreground : theme.colors.foregroundMuted,
                fontSize: 12,
                fontWeight: compactBeforeSend ? "700" : "600",
              }}
            >
              Compact if &gt;25%
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => void inboxQuery.refetch()}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 8,
              backgroundColor: theme.colors.surface2,
              borderColor: theme.colors.border,
              borderWidth: 1,
            }}
          >
            <Icon name="RefreshCw" size={12} color={theme.colors.foreground} />
            <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
              Refresh
            </Text>
          </Pressable>
        </View>
      </View>

      {/* Failed deliveries */}
      {failedDeliveries.length > 0 && (
        <View style={{ gap: 8 }}>
          <Text style={{ color: theme.colors.statusDanger, fontSize: 14, fontWeight: "700" }}>
            Failed replies ({failedDeliveries.length})
          </Text>
          {failedDeliveries.map((item) => (
            <QuestionCard
              key={`${makeBriefKey(item.workspaceId, item.briefId)}:${item.question.id}`}
              question={item.question}
              decisionsById={new Map(item.affectedDecisions.map((d) => [d.id, d]))}
              nodesById={new Map()}
              nodeLabels={item.nodeLabels}
              theme={theme}
              compact={layout.compact}
              defaultExpanded
              submitting={answerMutation.isPending}
              workspaceHeader={`${item.repoName} / ${item.branchName}`}
              onSelectNode={() => {
                navigation?.openWorkspace({ workspaceId: item.workspaceId });
                openBriefForWorkspace(item.workspaceId, item.briefId, item.agentId ?? undefined);
              }}
              onOpenBrief={() => {
                navigation?.openWorkspace({ workspaceId: item.workspaceId });
                openBriefForWorkspace(item.workspaceId, item.briefId, item.agentId ?? undefined);
              }}
              onOpenAgent={
                item.agentId && navigation?.openAgent
                  ? () => navigation.openAgent({ agentId: item.agentId!, focusHost: true })
                  : undefined
              }
              agentLabel={item.agentTitle ? truncateLabel(item.agentTitle, 20) : undefined}
              agentContextPercent={item.agentContextPercent ?? null}
              compactBeforeSend={compactBeforeSend}
              onToggleCompactBeforeSend={setCompactBeforeSend}
              onSubmitAnswer={(payload) =>
                answerMutation.mutate({
                  workspaceId: item.workspaceId,
                  briefId: item.briefId,
                  ...payload,
                })
              }
            />
          ))}
        </View>
      )}

      {/* Grouped per-project waiting list: ready-to-lock grills, open questions, approvals, actions & needs_call decisions */}
      {waitingTotal > 0 && (
        <View style={{ gap: 10 }}>
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 8,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <Text style={{ color: theme.colors.statusWarning, fontSize: 14, fontWeight: "700" }}>
                Waiting on you ({waitingTotal} across {waitingGroups.length} project
                {waitingGroups.length === 1 ? "" : "s"})
              </Text>
            </View>
            {queuedTotals.keys.length >= 2 && (
              <Pressable
                disabled={sendingAllBatches || batchMutation.isPending}
                accessibilityRole="button"
                onPress={() => void handleSendAllQueuedBatches()}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 12,
                  paddingVertical: 6,
                  borderRadius: 8,
                  backgroundColor: theme.colors.accent,
                  opacity: sendingAllBatches || batchMutation.isPending ? 0.55 : 1,
                }}
              >
                <Icon name="Send" size={12} color={theme.colors.accentForeground} />
                <Text
                  style={{
                    color: theme.colors.accentForeground,
                    fontSize: 12,
                    fontWeight: "700",
                  }}
                >
                  {sendingAllBatches
                    ? "Sending all queued..."
                    : `Send all queued (${queuedTotals.totalItems} across ${queuedTotals.keys.length} briefs)`}
                </Text>
              </Pressable>
            )}
          </View>

          {waitingGroups.map((group, groupIdx) => {
            const draft = batchByKey[group.briefKey] ?? EMPTY_BATCH_DRAFT;
            return (
              <WaitingProjectGroupCard
                key={group.briefKey}
                group={group}
                draft={draft}
                defaultExpandFirstItem={groupIdx === 0}
                theme={theme}
                compact={layout.compact}
                submitting={
                  answerMutation.isPending ||
                  closeQuestionMutation.isPending ||
                  decisionMutation.isPending ||
                  sendingAllBatches
                }
                completingGrill={completeGrillMutation.isPending}
                sendingBatch={
                  sendingAllBatches || sendingBatchKey === group.briefKey
                }
                compactBeforeSend={compactBeforeSend}
                onToggleCompactBeforeSend={setCompactBeforeSend}
                onOpenBrief={() => {
                  navigation?.openWorkspace({ workspaceId: group.workspaceId });
                  openBriefForWorkspace(
                    group.workspaceId,
                    group.briefId,
                    group.primaryAgentId ?? undefined,
                  );
                }}
                onOpenAgent={
                  group.primaryAgentId && navigation?.openAgent
                    ? () =>
                        navigation.openAgent({
                          agentId: group.primaryAgentId!,
                          focusHost: true,
                        })
                    : undefined
                }
                onQueueQuestion={(item) => {
                  updateProjectDraft(group.briefKey, (prev) => ({
                    ...prev,
                    questions: { ...prev.questions, [item.questionId]: item },
                  }));
                  toast.show(`Queued ${item.questionId} for ${group.title}.`, {
                    variant: "info",
                  });
                }}
                onRemoveQueuedQuestion={(questionId) => {
                  updateProjectDraft(group.briefKey, (prev) => {
                    const nextQuestions = { ...prev.questions };
                    delete nextQuestions[questionId];
                    return { ...prev, questions: nextQuestions };
                  });
                }}
                onQueueRecommended={() => {
                  const unqueued = group.openQuestions.filter(
                    (item) =>
                      !draft.questions[item.question.id] && item.question.options.length > 0,
                  );
                  if (unqueued.length === 0) return;
                  updateProjectDraft(group.briefKey, (prev) => {
                    const nextQuestions = { ...prev.questions };
                    for (const item of unqueued) {
                      const opt =
                        item.question.options.find((o) => o.recommended) ??
                        item.question.options[0];
                      if (!opt) continue;
                      nextQuestions[item.question.id] = {
                        questionId: item.question.id,
                        questionTitle: item.question.title,
                        optionId: opt.id,
                        optionLabel: `${opt.id}. ${opt.label}`,
                      };
                    }
                    return { ...prev, questions: nextQuestions };
                  });
                  toast.show(
                    `Queued recommended choice for ${unqueued.length} question(s) in ${group.title}.`,
                    { variant: "info" },
                  );
                }}
                onQueueDecision={(entry) => {
                  updateProjectDraft(group.briefKey, (prev) => ({
                    ...prev,
                    decisions: { ...prev.decisions, [entry.decisionId]: entry },
                  }));
                  toast.show(`Queued ${entry.decisionId} for ${group.title}.`, {
                    variant: "info",
                  });
                }}
                onRemoveQueuedDecision={(decisionId) => {
                  updateProjectDraft(group.briefKey, (prev) => {
                    const nextDecisions = { ...prev.decisions };
                    delete nextDecisions[decisionId];
                    return { ...prev, decisions: nextDecisions };
                  });
                }}
                onChangeGeneralNote={(text) => {
                  updateProjectDraft(group.briefKey, (prev) => ({
                    ...prev,
                    generalNote: text,
                  }));
                }}
                onChangeBatchImages={(images) => {
                  updateProjectDraft(group.briefKey, (prev) => ({
                    ...prev,
                    images,
                  }));
                }}
                onClearBatch={() => {
                  setBatchByKey((prev) => {
                    const next = { ...prev };
                    delete next[group.briefKey];
                    return next;
                  });
                }}
                onSendBatch={(sendToAgent) => {
                  batchMutation.mutate({
                    briefKey: group.briefKey,
                    workspaceId: group.workspaceId,
                    briefId: group.briefId,
                    draft,
                    sendToAgent,
                    compactBeforeSend,
                  });
                }}
                onSubmitAnswer={(payload) =>
                  answerMutation.mutate({
                    workspaceId: group.workspaceId,
                    briefId: group.briefId,
                    ...payload,
                  })
                }
                onCloseQuestion={(questionId, reason) =>
                  closeQuestionMutation.mutate({
                    workspaceId: group.workspaceId,
                    briefId: group.briefId,
                    questionId,
                    reason,
                  })
                }
                onSubmitDecisionAction={(payload) =>
                  decisionMutation.mutate({ ...payload, briefId: group.briefId })
                }
                onCompleteGrill={(options) =>
                  completeGrillMutation.mutate({
                    workspaceId: group.workspaceId,
                    briefId: group.briefId,
                    ...options,
                  })
                }
              />
            );
          })}
        </View>
      )}

      {/* Drifted decisions across worktrees (collapsed 1-liners, expand for options) */}
      {driftedDecisions.length > 0 && (
        <View style={{ gap: 8 }}>
          <Text style={{ color: theme.colors.statusDanger, fontSize: 14, fontWeight: "700" }}>
            Drifted decisions ({driftedDecisions.length})
          </Text>
          {driftedDecisions.map((item) => (
            <PendingDecisionCard
              key={`${makeBriefKey(item.workspaceId, item.briefId)}:${item.decision.id}`}
              item={item}
              theme={theme}
              compact={layout.compact}
              defaultExpanded={false}
              submitting={decisionMutation.isPending}
              onOpenBrief={() => {
                navigation?.openWorkspace({ workspaceId: item.workspaceId });
                openBriefForWorkspace(item.workspaceId, item.briefId, item.agentId ?? undefined);
              }}
              onOpenAgent={
                item.agentId && navigation?.openAgent
                  ? () => navigation.openAgent({ agentId: item.agentId!, focusHost: true })
                  : undefined
              }
              onSubmitAction={(payload) =>
                decisionMutation.mutate({ ...payload, briefId: item.briefId })
              }
            />
          ))}
        </View>
      )}

      {/* Active Projects Dashboard */}
      <View style={{ gap: 10 }}>
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 15, fontWeight: "700" }}>
            Active projects ({filteredProjects.length})
          </Text>

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
            {(
              [
                ["all", `All (${counts.all})`, theme.colors.accent],
                ["ready_to_test", `Ready to test (${counts.readyToTest})`, theme.colors.statusSuccess],
                ["building", `Building (${counts.building})`, theme.colors.accent],
                ["needs_input", `Needs input (${counts.needsInput})`, theme.colors.statusWarning],
                ["blocked", `Blocked (${counts.blocked})`, theme.colors.statusDanger],
                ["done", `Done (${counts.done})`, theme.colors.statusSuccess],
              ] as const
            ).map(([key, label, dotColor]) => {
              const active = filter === key;
              return (
                <Pressable
                  key={key}
                  accessibilityRole="button"
                  onPress={() => setFilter(key)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: 999,
                    backgroundColor: active ? theme.colors.accent : theme.colors.surface1,
                    borderWidth: 1,
                    borderColor: active ? theme.colors.accent : theme.colors.border,
                  }}
                >
                  {!active && key !== "all" && <StatusDot color={dotColor} size={6} />}
                  <Text
                    style={{
                      color: active ? theme.colors.accentForeground : theme.colors.foregroundMuted,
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
        </View>

        {filteredProjects.length > 0 ? (
          <View style={{ gap: 8 }}>
            {filteredProjects.map((project) => (
              <ProjectCard
                key={makeBriefKey(project.workspaceId, project.briefId)}
                project={project}
                theme={theme}
                compact={layout.compact}
                updatingStage={stageMutation.isPending}
                onOpen={() => {
                  navigation?.openWorkspace({ workspaceId: project.workspaceId });
                  openBriefForWorkspace(
                    project.workspaceId,
                    project.briefId,
                    project.primaryAgentId ?? undefined,
                  );
                }}
                onOpenWorkspace={(wsId) => {
                  navigation?.openWorkspace({ workspaceId: wsId });
                  openBriefForWorkspace(wsId);
                }}
                onOpenAgent={
                  navigation?.openAgent
                    ? (agentId) => navigation.openAgent({ agentId, focusHost: true })
                    : undefined
                }
                onSetStage={(stage) =>
                  stageMutation.mutate({
                    workspaceId: project.workspaceId,
                    briefId: project.briefId,
                    stage,
                  })
                }
              />
            ))}
          </View>
        ) : (
          <View
            style={{
              backgroundColor: theme.colors.surface1,
              borderColor: theme.colors.border,
              borderWidth: 1,
              borderRadius: 10,
              padding: 14,
            }}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
              {projects.length === 0
                ? "No active workspaces found."
                : "No active projects match this filter."}
            </Text>
          </View>
        )}
      </View>
    </ScrollView>
  );
}
