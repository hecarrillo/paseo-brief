import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  answerQuestionRpc,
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
import {
  handleAnswerQuestion,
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

  const removeOpenHook = server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    if (request.background || request.purpose === "history") {
      return;
    }

    // Delegated subagents (spun up by a main agent) report back to their main agent
    // and must never create or mutate their own Shared Brief.
    const isSubagent = isDelegatedSubagentLabels(request.labels);

    // Agents running inside a child worktree spun up from an active parent workspace
    // belong to the parent project; only the main agent owns the Shared Brief.
    let isChildWorkspace = false;
    if (!isSubagent && request.workspaceId) {
      try {
        const ws = await paseo.workspaces.ref(request.workspaceId).refresh();
        if (ws?.parentWorkspaceId) {
          const parentWs = await paseo.workspaces.ref(ws.parentWorkspaceId).refresh();
          if (parentWs && !parentWs.archivingAt) {
            isChildWorkspace = true;
          }
        }
      } catch {
        // Ignore transient lookup errors and fall back to normal behavior.
      }
    }

    const isReadOnlyAgent =
      isSubagent ||
      isChildWorkspace ||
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

  const removeTurnAfterHook = server.addHook("agent.turn.after", async ({ agent }) => {
    trackSubagentTurnEnd(agent.id);
    await notifyWorkspaceActivity(agent.cwd);
  });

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
