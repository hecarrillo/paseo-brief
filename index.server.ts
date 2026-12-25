import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  answerQuestionRpc,
  askInboxRpc,
  closeQuestionRpc,
  completeGrillRpc,
  exportProofPdfRpc,
  getBriefRpc,
  getInboxIndexSummaryRpc,
  getInboxRpc,
  getMonitorsRpc,
  listBriefSummariesRpc,
  markSeenRpc,
  openExportedReportRpc,
  openHtmlRpc,
  readProofImageRpc,
  requestRefreshRpc,
  resolveQaRpc,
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
  handleExportProofPdf,
  handleGetBrief,
  handleGetInbox,
  handleListSummaries,
  handleMarkSeen,
  handleOpenExportedReport,
  handleOpenHtml,
  handleReadProofImage,
  handleRequestRefresh,
  handleResolveQa,
  handleSetProjectStage,
  handleStartGrill,
  handleSubmitBatch,
  handleUpdateDecisionStatus,
  handleWatchBrief,
} from "./server/handlers";
import { handleAskInbox, handleGetInboxIndexSummary } from "./server/inbox-index";
import { handleGetMonitors } from "./server/monitors";
import { closeReportServer } from "./server/report-server";
import {
  closeAllWatchers,
  emitBriefChange,
  resolveBriefPaths,
  trackSubagentTurnEnd,
  trackSubagentTurnStart,
} from "./server/store";
import { createBriefTools, SHARED_BRIEF_SYSTEM_PROMPT } from "./server/tools";
import { companionSettings, DEFAULT_COMPANION_SETTINGS } from "./shared/settings";

const PARENT_AGENT_ID_LABEL = "paseo.parent-agent-id";

function getParentAgentIdFromLabels(
  labels?: Readonly<Record<string, string>> | null,
): string | null {
  if (!labels) return null;
  const val =
    labels[PARENT_AGENT_ID_LABEL] ?? labels.parentAgentId ?? labels["paseo/parentAgentId"];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

export default function contribute(server: PluginServerContext) {
  const settingsHandle =
    typeof server.registerSettings === "function"
      ? server.registerSettings(companionSettings)
      : null;

  async function readSettingsValues() {
    if (!settingsHandle) return DEFAULT_COMPANION_SETTINGS;
    try {
      const state = await settingsHandle.read();
      if (state.status === "ready") return state.values;
    } catch {
      // Fallback to defaults
    }
    return DEFAULT_COMPANION_SETTINGS;
  }

  const { readOnlyTools, allTools } = createBriefTools(server);

  server.handle(getBriefRpc, (input, { paseo }) => handleGetBrief(input, paseo));
  server.handle(listBriefSummariesRpc, (input, { paseo }) => handleListSummaries(input, paseo));
  server.handle(getInboxRpc, (input, { paseo }) => handleGetInbox(input, paseo));
  server.handle(getMonitorsRpc, async (input, { paseo }) => {
    const cfg = await readSettingsValues();
    return handleGetMonitors(input, paseo, cfg.monitorPaths);
  });
  server.handle(getInboxIndexSummaryRpc, (input, { paseo }) =>
    handleGetInboxIndexSummary(input, paseo),
  );
  server.handle(askInboxRpc, async (input, { paseo }) => {
    const cfg = await readSettingsValues();
    return handleAskInbox(input, paseo, {
      provider: cfg.askProvider,
      model: cfg.askModel,
    });
  });
  server.handle(markSeenRpc, (input, { paseo }) => handleMarkSeen(input, paseo));
  server.handle(answerQuestionRpc, (input, { paseo }) => handleAnswerQuestion(input, paseo));
  server.handle(closeQuestionRpc, (input, { paseo }) => handleCloseQuestion(input, paseo));
  server.handle(updateDecisionStatusRpc, (input, { paseo }) =>
    handleUpdateDecisionStatus(input, paseo),
  );
  server.handle(setProjectStageRpc, (input, { paseo }) => handleSetProjectStage(input, paseo));
  server.handle(resolveQaRpc, (input, { paseo }) => handleResolveQa(input, paseo));
  server.handle(openHtmlRpc, (input, { paseo }) => handleOpenHtml(input, paseo));
  server.handle(exportProofPdfRpc, (input, { paseo }) => handleExportProofPdf(input, paseo));
  server.handle(openExportedReportRpc, (input, { paseo }) =>
    handleOpenExportedReport(input, paseo),
  );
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

    // Same-workspace delegated subagents (stamped with `paseo.parent-agent-id` inside the
    // parent's own workspace) stay read-only (`brief_get` only) so they report back to their
    // coordinator instead of mutating the Shared Brief.
    // Agents spawned into a distinct workspace/worktree (even within the same repo or folder)
    // own that workspace's Shared Brief and receive full write tools.
    const parentAgentId = getParentAgentIdFromLabels(request.labels);
    let isSameWorkspaceSubagent = Boolean(parentAgentId);
    if (parentAgentId && request.workspaceId) {
      try {
        const [{ entries: allWorkspaces }, { entries: allAgents }] = await Promise.all([
          paseo.workspaces.list(),
          paseo.agents.list(),
        ]);
        const myWs = allWorkspaces.find((w) => w.id === request.workspaceId);
        const parentAgent = allAgents.find((e) => e.agent.id === parentAgentId)?.agent;
        const parentWsId = parentAgent?.workspaceId ?? myWs?.parentWorkspaceId ?? null;
        if (parentWsId && request.workspaceId !== parentWsId) {
          isSameWorkspaceSubagent = false;
        }
      } catch {
        // Default conservatively to read-only if lookup fails.
      }
    }

    const isReadOnlyAgent =
      isSameWorkspaceSubagent ||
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
    closeReportServer();
    closeAllWatchers();
  };
}
