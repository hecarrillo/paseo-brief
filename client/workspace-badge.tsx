import { type PluginWorkspaceRowBadgeItemProps, useRpc } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { listBriefSummariesRpc } from "../shared/contracts";

export function BriefWorkspaceBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const listSummaries = useRpc(listBriefSummariesRpc);

  // Backed by server summary cache + live invalidation; avoids polling storms across 20+ worktrees.
  const { data } = useQuery({
    queryKey: ["paseo-brief", "summaries"],
    queryFn: () => listSummaries({}),
    staleTime: 30_000,
    refetchInterval: 45_000,
  });

  const summary = data?.summaries?.[workspaceId];
  if (!summary) {
    return null;
  }

  if (summary.parseError) {
    return (
      <WorkspaceRowBadge
        icon="AlertOctagon"
        label="brief err"
        tone="danger"
        accessibilityLabel="Corrupt branch.json file"
      />
    );
  }

  if (!summary.hasBrief) {
    return null;
  }

  if (summary.failedDeliveries > 0) {
    return (
      <WorkspaceRowBadge
        icon="AlertCircle"
        label="retry"
        tone="danger"
        accessibilityLabel={`${summary.failedDeliveries} failed brief reply`}
      />
    );
  }

  if (summary.openQuestions > 0) {
    return (
      <WorkspaceRowBadge
        icon="HelpCircle"
        label={`${summary.openQuestions} Q`}
        tone="warning"
        accessibilityLabel={`${summary.openQuestions} open brief question${summary.openQuestions === 1 ? "" : "s"}`}
      />
    );
  }

  if (summary.grillReadyToLock) {
    return (
      <WorkspaceRowBadge
        icon="Flame"
        label="lock"
        tone="warning"
        accessibilityLabel="Grill-me session ready to lock"
      />
    );
  }

  if (summary.qaReady) {
    return (
      <WorkspaceRowBadge
        icon="FlaskConical"
        label={`${(summary.qaEnv || "dev").toUpperCase()} QA`}
        tone="info"
        accessibilityLabel={
          summary.qaGatedTo
            ? `Ready for ${summary.qaEnv || "dev"} QA (enabled for ${summary.qaGatedTo})`
            : `Ready for ${summary.qaEnv || "dev"} QA`
        }
      />
    );
  }

  if (summary.driftedDecisions > 0) {
    return (
      <WorkspaceRowBadge
        icon="AlertTriangle"
        label={`${summary.driftedDecisions} drift`}
        tone="danger"
        accessibilityLabel={`${summary.driftedDecisions} drifted decision${summary.driftedDecisions === 1 ? "" : "s"}`}
      />
    );
  }

  if (summary.needsCallDecisions > 0) {
    return (
      <WorkspaceRowBadge
        icon="Flag"
        label={`${summary.needsCallDecisions} call`}
        tone="warning"
        accessibilityLabel={`${summary.needsCallDecisions} decision needing a call`}
      />
    );
  }

  if (summary.isStale) {
    return (
      <WorkspaceRowBadge
        icon="Clock"
        label={summary.branchMismatch ? "branch?" : "stale"}
        tone="warning"
        accessibilityLabel="Brief is behind current worktree state"
      />
    );
  }

  if (summary.totalActiveDecisions > 0) {
    const allBuilt = summary.builtDecisions === summary.totalActiveDecisions;
    return (
      <WorkspaceRowBadge
        icon="Compass"
        label={`${summary.builtDecisions}/${summary.totalActiveDecisions}`}
        tone={allBuilt ? "success" : "muted"}
        accessibilityLabel={`${summary.builtDecisions} of ${summary.totalActiveDecisions} locked decisions built`}
      />
    );
  }

  return null;
}
