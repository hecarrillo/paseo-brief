import {
  type PluginHostProps,
  type PluginScreenProps,
  useRpc,
  useSubscription,
} from "@getpaseo/plugin/client";
import { Icon, Loading, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  answerQuestionRpc,
  getInboxRpc,
  setProjectStageRpc,
  watchBriefSubscription,
  type InboxProjectItem,
  type ProjectDeliveryStatus,
} from "../shared/contracts";
import type { ProjectStage } from "../shared/schema";
import { formatShortTime, Pill, QuestionCard, StatusDot } from "./components";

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

function ProjectCard({
  project,
  theme,
  compact,
  updatingStage,
  onOpen,
  onOpenAgent,
  onSetStage,
}: {
  project: InboxProjectItem;
  theme: Theme;
  compact: boolean;
  updatingStage: boolean;
  onOpen: () => void;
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
          {project.summary.hasBrief && (
            <Pill
              label={`${project.summary.builtDecisions}/${project.summary.totalActiveDecisions} built`}
              color={
                project.summary.totalActiveDecisions > 0 &&
                project.summary.builtDecisions === project.summary.totalActiveDecisions
                  ? theme.colors.statusSuccess
                  : theme.colors.foregroundMuted
              }
            />
          )}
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
  const setProjectStage = useRpc(setProjectStageRpc);

  const [filter, setFilter] = useState<ProjectFilter>("all");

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
      sendToAgent: boolean;
      retryDelivery?: boolean;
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

  const projects = inboxQuery.data?.projects ?? [];
  const openQuestions = inboxQuery.data?.openQuestions ?? [];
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
              theme={theme}
              compact={layout.compact}
              defaultExpanded
              submitting={answerMutation.isPending}
              workspaceHeader={`${item.repoName} / ${item.branchName}`}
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
              onSubmitAnswer={(payload) =>
                answerMutation.mutate({ workspaceId: item.workspaceId, ...payload })
              }
            />
          ))}
        </View>
      )}

      {/* Open questions, approvals & actions waiting on user across all worktrees */}
      {openQuestions.length > 0 && (
        <View style={{ gap: 8 }}>
          <Text style={{ color: theme.colors.statusWarning, fontSize: 14, fontWeight: "700" }}>
            Waiting on you ({openQuestions.length})
          </Text>
          {openQuestions.map((item, idx) => (
            <QuestionCard
              key={`${item.workspaceId}:${item.question.id}`}
              question={item.question}
              decisionsById={new Map(item.affectedDecisions.map((d) => [d.id, d]))}
              nodesById={new Map()}
              theme={theme}
              compact={layout.compact}
              defaultExpanded={idx === 0}
              submitting={answerMutation.isPending}
              workspaceHeader={`${item.repoName} / ${item.branchName}`}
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
              onSubmitAnswer={(payload) =>
                answerMutation.mutate({ workspaceId: item.workspaceId, ...payload })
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
                key={project.workspaceId}
                project={project}
                theme={theme}
                compact={layout.compact}
                updatingStage={stageMutation.isPending}
                onOpen={() => {
                  navigation?.openWorkspace({ workspaceId: project.workspaceId });
                  openBriefForWorkspace(project.workspaceId);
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
