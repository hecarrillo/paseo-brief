import {
  type PluginHostProps,
  type PluginScreenProps,
  useRpc,
  useSubscription,
} from "@getpaseo/plugin/client";
import { Icon, Loading, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  answerQuestionRpc,
  closeQuestionRpc,
  getInboxRpc,
  setProjectStageRpc,
  updateDecisionStatusRpc,
  watchBriefSubscription,
  type AttachedImageInput,
  type InboxPendingDecision,
  type InboxProjectItem,
  type ProjectDeliveryStatus,
} from "../shared/contracts";
import type { DecisionStatus, ProjectStage } from "../shared/schema";
import {
  formatShortTime,
  Pill,
  ProgressBar,
  ProjectSubagentsStrip,
  QuestionCard,
  StatusDot,
} from "./components";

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
  submitting,
  onOpenBrief,
  onOpenAgent,
  onSubmitAction,
}: {
  item: InboxPendingDecision;
  theme: Theme;
  compact: boolean;
  defaultExpanded: boolean;
  submitting: boolean;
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
  const [note, setNote] = useState("");
  const dec = item.decision;
  const isNeedsCall = dec.status === "needs_call";
  const accentColor = isNeedsCall ? theme.colors.statusWarning : theme.colors.statusDanger;

  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderColor: accentColor,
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
          <Icon
            name={expanded ? "ChevronDown" : "ChevronRight"}
            size={14}
            color={theme.colors.foregroundMuted}
          />
        </View>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
          {item.repoName} / {item.branchName} · updated {formatShortTime(dec.updatedAt)}
        </Text>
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
                backgroundColor: theme.colors.accent,
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderRadius: 8,
                opacity: submitting ? 0.55 : 1,
              }}
            >
              <Icon name="Check" size={13} color={theme.colors.accentForeground} />
              <Text style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "700" }}>
                {isNeedsCall ? "Approve & reply" : "Mark agreed & reply"}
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

            {onOpenAgent && (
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
}: PluginScreenProps & { openBriefForWorkspace: (workspaceId: string) => void }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const getInbox = useRpc(getInboxRpc);
  const answerQuestion = useRpc(answerQuestionRpc);
  const closeQuestion = useRpc(closeQuestionRpc);
  const updateDecisionStatus = useRpc(updateDecisionStatusRpc);
  const setProjectStage = useRpc(setProjectStageRpc);

  const [filter, setFilter] = useState<ProjectFilter>("all");
  const [compactBeforeSend, setCompactBeforeSend] = useState(false);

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
      queryClient.setQueryData(["paseo-brief", "workspace", variables.workspaceId], result.brief);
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
    mutationFn: (payload: { workspaceId: string; questionId: string; reason: string }) =>
      closeQuestion(payload),
    onSuccess(result, variables) {
      queryClient.setQueryData(["paseo-brief", "workspace", variables.workspaceId], result.brief);
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      toast.show(result.note, { variant: "success" });
    },
    onError(error) {
      toast.error(error instanceof Error ? error.message : String(error));
    },
  });

  const stageMutation = useMutation({
    mutationFn: (payload: { workspaceId: string; stage: ProjectStage }) =>
      setProjectStage(payload),
    onSuccess(result, variables) {
      queryClient.setQueryData(["paseo-brief", "workspace", variables.workspaceId], result.brief);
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
      decisionId: string;
      status: DecisionStatus;
      message: string;
      notifyAgent: boolean;
    }) => updateDecisionStatus(payload),
    onSuccess(result, variables) {
      queryClient.setQueryData(["paseo-brief", "workspace", variables.workspaceId], result.brief);
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "inbox"] });
      void queryClient.invalidateQueries({ queryKey: ["paseo-brief", "summaries"] });
      toast.show(result.note, { variant: result.notifiedAgentId ? "success" : "info" });
    },
    onError(error) {
      toast.error(error instanceof Error ? error.message : String(error));
    },
  });

  const projects = inboxQuery.data?.projects ?? [];
  const openQuestions = inboxQuery.data?.openQuestions ?? [];
  const pendingDecisions = inboxQuery.data?.pendingDecisions ?? [];
  const needsCallDecisions = pendingDecisions.filter((d) => d.decision.status === "needs_call");
  const driftedDecisions = pendingDecisions.filter((d) => d.decision.status === "drifted");
  const waitingTotal = openQuestions.length + needsCallDecisions.length;
  const failedDeliveries = inboxQuery.data?.failedDeliveries ?? [];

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
              key={`${item.workspaceId}:${item.question.id}`}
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
                openBriefForWorkspace(item.workspaceId);
              }}
              onOpenBrief={() => {
                navigation?.openWorkspace({ workspaceId: item.workspaceId });
                openBriefForWorkspace(item.workspaceId);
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
                answerMutation.mutate({ workspaceId: item.workspaceId, ...payload })
              }
            />
          ))}
        </View>
      )}

      {/* Open questions, approvals, actions & needs_call decisions waiting on user */}
      {waitingTotal > 0 && (
        <View style={{ gap: 8 }}>
          <Text style={{ color: theme.colors.statusWarning, fontSize: 14, fontWeight: "700" }}>
            Waiting on you ({waitingTotal})
          </Text>
          {openQuestions.map((item, idx) => (
            <QuestionCard
              key={`${item.workspaceId}:${item.question.id}`}
              question={item.question}
              decisionsById={new Map(item.affectedDecisions.map((d) => [d.id, d]))}
              nodesById={new Map()}
              nodeLabels={item.nodeLabels}
              theme={theme}
              compact={layout.compact}
              defaultExpanded={idx === 0}
              submitting={answerMutation.isPending || closeQuestionMutation.isPending}
              workspaceHeader={`${item.repoName} / ${item.branchName}`}
              onSelectNode={() => {
                navigation?.openWorkspace({ workspaceId: item.workspaceId });
                openBriefForWorkspace(item.workspaceId);
              }}
              onOpenBrief={() => {
                navigation?.openWorkspace({ workspaceId: item.workspaceId });
                openBriefForWorkspace(item.workspaceId);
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
                answerMutation.mutate({ workspaceId: item.workspaceId, ...payload })
              }
              onCloseQuestion={(questionId, reason) =>
                closeQuestionMutation.mutate({ workspaceId: item.workspaceId, questionId, reason })
              }
            />
          ))}
          {needsCallDecisions.map((item, idx) => (
            <PendingDecisionCard
              key={`${item.workspaceId}:${item.decision.id}`}
              item={item}
              theme={theme}
              compact={layout.compact}
              defaultExpanded={openQuestions.length === 0 && idx === 0}
              submitting={decisionMutation.isPending}
              onOpenBrief={() => {
                navigation?.openWorkspace({ workspaceId: item.workspaceId });
                openBriefForWorkspace(item.workspaceId);
              }}
              onOpenAgent={
                item.agentId && navigation?.openAgent
                  ? () => navigation.openAgent({ agentId: item.agentId!, focusHost: true })
                  : undefined
              }
              onSubmitAction={(payload) => decisionMutation.mutate(payload)}
            />
          ))}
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
              key={`${item.workspaceId}:${item.decision.id}`}
              item={item}
              theme={theme}
              compact={layout.compact}
              defaultExpanded={false}
              submitting={decisionMutation.isPending}
              onOpenBrief={() => {
                navigation?.openWorkspace({ workspaceId: item.workspaceId });
                openBriefForWorkspace(item.workspaceId);
              }}
              onOpenAgent={
                item.agentId && navigation?.openAgent
                  ? () => navigation.openAgent({ agentId: item.agentId!, focusHost: true })
                  : undefined
              }
              onSubmitAction={(payload) => decisionMutation.mutate(payload)}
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
                key={project.workspaceId}
                project={project}
                theme={theme}
                compact={layout.compact}
                updatingStage={stageMutation.isPending}
                onOpen={() => {
                  navigation?.openWorkspace({ workspaceId: project.workspaceId });
                  openBriefForWorkspace(project.workspaceId);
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
                  stageMutation.mutate({ workspaceId: project.workspaceId, stage })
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
