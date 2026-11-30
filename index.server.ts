import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  answerQuestionRpc,
  closeQuestionRpc,
  completeGrillRpc,
  getBriefRpc,
  getInboxRpc,
  listBriefSummariesRpc,
  markSeenRpc,
  openHtmlRpc,
  readProofImageRpc,
  requestRefreshRpc,
  setProjectStageRpc,
  startGrillRpc,
  submitBatchRpc,
  updateDecisionStatusRpc,
  watchBriefSubscription,
} from "./shared/contracts";
import { captureTurnActionItems } from "./server/action-detector";
import {
  handleAnswerQuestion,
  handleCloseQuestion,
  handleCompleteGrill,
  handleGetBrief,
  handleGetInbox,
  handleListSummaries,
  handleMarkSeen,
  handleOpenHtml,
  handleReadProofImage,
  handleRequestRefresh,
  handleSetProjectStage,
  handleStartGrill,
  handleSubmitBatch,
  handleUpdateDecisionStatus,
  handleWatchBrief,
} from "./server/handlers";
import {
  closeAllWatchers,
  emitBriefChange,
  resolveBriefPaths,
  trackSubagentTurnEnd,
  trackSubagentTurnStart,
} from "./server/store";
import { createBriefTools, SHARED_BRIEF_SYSTEM_PROMPT } from "./server/tools";

const PARENT_AGENT_ID_LABEL = "paseo.parent-agent-id";

function isDelegatedSubagentLabels(labels?: Readonly<Record<string, string>> | null): boolean {
  if (!labels) return false;
  const val =
    labels[PARENT_AGENT_ID_LABEL] ?? labels.parentAgentId ?? labels["paseo/parentAgentId"];
  return typeof val === "string" && val.trim().length > 0;
}

export default function contribute(server: PluginServerContext) {
  const { readOnlyTools, allTools } = createBriefTools(server);

  server.handle(getBriefRpc, (input, { paseo }) => handleGetBrief(input, paseo));
  server.handle(listBriefSummariesRpc, (input, { paseo }) => handleListSummaries(input, paseo));
  server.handle(getInboxRpc, (input, { paseo }) => handleGetInbox(input, paseo));
  server.handle(markSeenRpc, (input, { paseo }) => handleMarkSeen(input, paseo));
  server.handle(answerQuestionRpc, (input, { paseo }) => handleAnswerQuestion(input, paseo));
  server.handle(closeQuestionRpc, (input, { paseo }) => handleCloseQuestion(input, paseo));
  server.handle(updateDecisionStatusRpc, (input, { paseo }) =>
    handleUpdateDecisionStatus(input, paseo),
  );
  server.handle(setProjectStageRpc, (input, { paseo }) => handleSetProjectStage(input, paseo));
  server.handle(openHtmlRpc, (input, { paseo }) => handleOpenHtml(input, paseo));
  server.handle(readProofImageRpc, (input, { paseo }) => handleReadProofImage(input, paseo));
  server.handle(submitBatchRpc, (input, { paseo }) => handleSubmitBatch(input, paseo));
  server.handle(startGrillRpc, (input, { paseo }) => handleStartGrill(input, paseo));
  server.handle(completeGrillRpc, (input, { paseo }) => handleCompleteGrill(input, paseo));
  server.handle(requestRefreshRpc, (input, { paseo }) => handleRequestRefresh(input, paseo));
  server.handle(watchBriefSubscription, (input, ctx) => handleWatchBrief(input, ctx));

  const removeOpenHook = server.addHook("agent.open.before", async ({ request }) => {
    if (request.background || request.purpose === "history") {
      return;
    }

    // Delegated subagents (spun up by a main agent, stamped with `paseo.parent-agent-id` —
    // whether in the same workspace or inside a spun-up child worktree) report back to their
    // main agent and must never create or mutate their own Shared Brief.
    // Standalone main agents in branched/handoff worktrees have no `paseo.parent-agent-id`
    // and keep full Shared Brief write tools.
    const isSubagent = isDelegatedSubagentLabels(request.labels);

    const isReadOnlyAgent =
      isSubagent ||
      Boolean(request.title?.startsWith("[Advisor]")) ||
      request.labels["brief/readonly"] === "true";

    if (isReadOnlyAgent) {
      return {
        ...request,
        tools: [...request.tools, ...readOnlyTools],
      };
    }

    return {
      ...request,
      appendSystemPrompt: [
        ...(request.appendSystemPrompt ?? []),
        SHARED_BRIEF_SYSTEM_PROMPT,
      ],
      tools: [...request.tools, ...allTools],
    };
  });

  const notifyWorkspaceActivity = async (cwd: string | null | undefined) => {
    if (!cwd) return;
    try {
      const paths = await resolveBriefPaths(cwd);
      emitBriefChange(paths.briefRoot, "turn_end");
    } catch {
      // Ignore transient git lookup failures.
    }
  };

  // Track subagent-driven development turns and emit live inbox updates on turn/permission events.
  const removeTurnBeforeHook = server.addHook("agent.turn.before", async ({ agent }) => {
    if (agent.parentAgentId) {
      trackSubagentTurnStart(agent);
    }
    await notifyWorkspaceActivity(agent.cwd);
  });

  const removeTurnAfterHook = server.addHook(
    "agent.turn.after",
    async ({ agent, turnId, outcome }, { paseo, signal }) => {
      trackSubagentTurnEnd(agent.id);
      if (outcome.kind === "completed") {
        try {
          await captureTurnActionItems(agent, turnId, paseo, signal);
        } catch {
          // Never fail turn-after lifecycle on heuristic capture errors.
        }
      }
      await notifyWorkspaceActivity(agent.cwd);
    },
  );

  const removeCloseHook = server.addHook("agent.close.after", async ({ agent }) => {
    trackSubagentTurnEnd(agent.id);
    await notifyWorkspaceActivity(agent.cwd);
  });

  const removeArchiveHook = server.addHook("agent.archive.after", async ({ agent }) => {
    trackSubagentTurnEnd(agent.id);
    await notifyWorkspaceActivity(agent.cwd);
  });

  const removePermBeforeHook = server.addHook("agent.permission.before", async ({ agent }) => {
    await notifyWorkspaceActivity(agent.cwd);
  });

  const removePermAfterHook = server.addHook("agent.permission.after", async ({ agent }) => {
    await notifyWorkspaceActivity(agent.cwd);
  });

  return () => {
    removeOpenHook();
    removeTurnBeforeHook();
    removeTurnAfterHook();
    removeCloseHook();
    removeArchiveHook();
    removePermBeforeHook();
    removePermAfterHook();
    closeAllWatchers();
  };
}
