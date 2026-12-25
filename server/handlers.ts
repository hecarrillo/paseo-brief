import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { RpcInput, RpcOutput, SubscriptionInput } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type {
  answerQuestionRpc,
  AttachedImageInput,
  BriefTabOption,
  closeQuestionRpc,
  completeGrillRpc,
  exportProofPdfRpc,
  getBriefRpc,
  getInboxRpc,
  InboxAgentRef,
  InboxAttentionWorkspace,
  InboxChildWorkspace,
  InboxPendingDecision,
  InboxProjectItem,
  InboxQaItem,
  InboxQuestionItem,
  InboxReadyGrill,
  listBriefSummariesRpc,
  markSeenRpc,
  openExportedReportRpc,
  openHtmlRpc,
  ProjectDeliveryStatus,
  ProjectSubagentRef,
  readProofImageRpc,
  requestRefreshRpc,
  resolveQaRpc,
  setProjectStageRpc,
  startGrillRpc,
  submitBatchRpc,
  updateDecisionStatusRpc,
  watchBriefSubscription,
} from "../shared/contracts";
import { deriveMapVisualFromArchitecture } from "../shared/diagram";
import {
  compareQuestionsInOrder,
  isBriefQaReady,
  isScreenshotProof,
  type BriefSummary,
} from "../shared/schema";
import { buildProjectShareCopy, resolveBriefPurpose } from "../shared/share-copy";
import { renderBriefHtml } from "./html";
import { exportPrintableProofPdf, openExportedReportOnHost } from "./pdf-report";
import {
  buildProofDataUrlMap,
  computeGitBriefState,
  DEFAULT_BRIEF_ID,
  getCachedSummary,
  getCachedWorkspaceBrief,
  getTrackedSubagentRunsForWorkspace,
  listBriefIdsInDirectory,
  loadWorkspaceBrief,
  normalizeBriefId,
  onBriefChange,
  parseAgentIdFromBriefId,
  prependBriefUpdate,
  readBranchBriefSafe,
  readRepoBaseline,
  readVerifiedProofImage,
  resolveAgentBriefId,
  resolveBriefPaths,
  saveBranchBrief,
  watchBriefDirectory,
  withFileLock,
} from "./store";

const execFileAsync = promisify(execFile);

function imageExtForMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes("jpeg") || lower.includes("jpg")) return "jpg";
  if (lower.includes("webp")) return "webp";
  if (lower.includes("gif")) return "gif";
  return "png";
}

async function persistAnswerImages(
  briefRoot: string,
  prefix: string,
  images?: readonly AttachedImageInput[],
): Promise<string[]> {
  if (!images || images.length === 0) return [];
  const proofsDir = path.join(briefRoot, ".brief", "proofs");
  await mkdir(proofsDir, { recursive: true });
  const safePrefix = prefix.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 40);
  const stamp = Date.now();
  const savedPaths: string[] = [];

  for (let i = 0; i < images.length; i += 1) {
    const img = images[i];
    if (!img.mimeType.toLowerCase().startsWith("image/")) continue;
    const buf = Buffer.from(img.data, "base64");
    if (buf.length === 0 || buf.length > 12 * 1024 * 1024) continue;
    const ext = imageExtForMime(img.mimeType);
    const filename = `answer-${safePrefix}-${stamp}-${i + 1}.${ext}`;
    await writeFile(path.join(proofsDir, filename), buf);
    savedPaths.push(`.brief/proofs/${filename}`);
  }
  return savedPaths;
}

type PaseoServerApi = Parameters<Parameters<PluginServerContext["handle"]>[1]>[1]["paseo"];

async function resolveWorkspaceDirectory(
  paseo: PaseoServerApi,
  workspaceId: string,
): Promise<string> {
  const refreshed = await paseo.workspaces.ref(workspaceId).refresh();
  if (refreshed?.workspaceDirectory) {
    return refreshed.workspaceDirectory;
  }
  const listed = await paseo.workspaces.list();
  const match = listed.entries.find((entry) => entry.id === workspaceId);
  if (match?.workspaceDirectory) {
    return match.workspaceDirectory;
  }
  throw new Error(`Workspace "${workspaceId}" was not found or has no directory.`);
}

// Closed Paseo agents resume automatically on send(); only reject archived or missing agents.
// Matches exact agent across same workspaceId or same resolved directory, falling back to the
// workspace's active main builder agent when no asking agent was recorded or it was archived.
async function resolveTargetAgentForReply(
  paseo: PaseoServerApi,
  workspaceId: string,
  cwd: string,
  preferredAgentId?: string,
): Promise<{ id: string | null; usedFallback: boolean; reason: string }> {
  const { entries } = await paseo.agents.list();
  const resolvedCwd = path.resolve(cwd);

  const inSameProject = (entry: (typeof entries)[number]) =>
    !entry.agent.archivedAt &&
    (entry.agent.workspaceId === workspaceId ||
      (Boolean(entry.agent.cwd) && path.resolve(entry.agent.cwd) === resolvedCwd));

  if (preferredAgentId) {
    const exact = entries.find(
      (entry) => entry.agent.id === preferredAgentId && inSameProject(entry),
    );
    if (exact) {
      return { id: exact.agent.id, usedFallback: false, reason: "ok" };
    }
  }

  // Fallback Tier 1: best non-archived main builder agent in this workspace/directory.
  const sortCandidates = (list: typeof entries) =>
    list.sort((a, b) => {
      const runA =
        a.agent.status === "running" || a.agent.status === "initializing"
          ? 2
          : a.agent.status !== "closed"
            ? 1
            : 0;
      const runB =
        b.agent.status === "running" || b.agent.status === "initializing"
          ? 2
          : b.agent.status !== "closed"
            ? 1
            : 0;
      if (runA !== runB) return runB - runA;
      return (b.agent.lastUserMessageAt ?? b.agent.updatedAt).localeCompare(
        a.agent.lastUserMessageAt ?? a.agent.updatedAt,
      );
    });

  const nonAdvisoryInProject = entries.filter(
    (entry) =>
      inSameProject(entry) &&
      !entry.agent.background &&
      !(entry.agent.title?.startsWith("[Advisor]") ?? false) &&
      entry.agent.labels?.["brief/readonly"] !== "true",
  );

  const mainCandidates = sortCandidates(
    nonAdvisoryInProject.filter((entry) => !isDelegatedSubagent(entry.agent.labels)),
  );
  if (mainCandidates[0]) {
    return { id: mainCandidates[0].agent.id, usedFallback: true, reason: "ok" };
  }

  // Fallback Tier 2: if this workspace only has an agent spawned by another agent (e.g., cross-repo
  // or dedicated worktree owner stamped with `paseo.parent-agent-id`), route replies to it.
  const spawnedCandidates = sortCandidates([...nonAdvisoryInProject]);
  if (spawnedCandidates[0]) {
    return { id: spawnedCandidates[0].agent.id, usedFallback: true, reason: "ok" };
  }

  return {
    id: null,
    usedFallback: false,
    reason: preferredAgentId
      ? "The asking agent was archived and no active agent was found in this workspace."
      : "No active agent was found in this workspace.",
  };
}

interface AgentUsageLike {
  contextWindowMaxTokens?: number;
  contextWindowUsedTokens?: number;
  inputTokens?: number;
  cachedInputTokens?: number;
}

export function getAgentContextPercent(
  agent?: { lastUsage?: AgentUsageLike | null } | null,
): number | null {
  const usage = agent?.lastUsage;
  if (!usage || !usage.contextWindowMaxTokens || usage.contextWindowMaxTokens <= 0) {
    return null;
  }
  const used =
    typeof usage.contextWindowUsedTokens === "number" && usage.contextWindowUsedTokens >= 0
      ? usage.contextWindowUsedTokens
      : (usage.inputTokens ?? 0) + (usage.cachedInputTokens ?? 0);
  if (used <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((used / usage.contextWindowMaxTokens) * 100)));
}

export async function maybeCompactAgentBeforeSend(
  paseo: PaseoServerApi,
  agentId: string,
  thresholdPercent = 25,
  options?: { force?: boolean },
): Promise<{
  compacted: boolean;
  percent: number | null;
  skippedReason?: "below_threshold" | "agent_busy" | "compact_failed";
  error?: string;
}> {
  const handle = paseo.agents.ref(agentId);
  let snapshot: { status?: string; lastUsage?: AgentUsageLike | null } | null = null;
  try {
    const refreshed = await handle.refresh();
    snapshot = refreshed?.agent ?? handle.current();
  } catch {
    snapshot = handle.current();
  }

  if (!snapshot) {
    try {
      const { entries } = await paseo.agents.list();
      snapshot = entries.find((e) => e.agent.id === agentId)?.agent ?? null;
    } catch {
      snapshot = null;
    }
  }

  const percent = getAgentContextPercent(snapshot);
  if (!options?.force && (percent === null || percent <= thresholdPercent)) {
    return { compacted: false, percent, skippedReason: "below_threshold" };
  }

  if (snapshot?.status === "running" || snapshot?.status === "initializing") {
    return { compacted: false, percent, skippedReason: "agent_busy" };
  }

  try {
    await handle.run("/compact", { timeoutMs: 90_000 });
    return { compacted: true, percent };
  } catch (error) {
    return {
      compacted: false,
      percent,
      skippedReason: "compact_failed",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

const PARENT_AGENT_ID_LABEL = "paseo.parent-agent-id";

function getParentAgentId(labels?: Readonly<Record<string, string>> | null): string | null {
  if (!labels) return null;
  const val =
    labels[PARENT_AGENT_ID_LABEL] ?? labels.parentAgentId ?? labels["paseo/parentAgentId"];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

function isDelegatedSubagent(labels?: Readonly<Record<string, string>> | null): boolean {
  return getParentAgentId(labels) !== null;
}

type ListedAgentEntry = Awaited<ReturnType<PaseoServerApi["agents"]["list"]>>["entries"][number];

function collectProjectSubagents(params: {
  allAgents: readonly ListedAgentEntry[];
  projectWorkspaceIds: ReadonlySet<string>;
  projectMainAgentIds: ReadonlySet<string>;
  projectId?: string | null;
  workspaceProjectIdById?: ReadonlyMap<string, string>;
  rootBranchName: string;
  workspaceBranchById: ReadonlyMap<string, string>;
  trackedSubagents?: ReturnType<typeof getTrackedSubagentRunsForWorkspace>;
}): ProjectSubagentRef[] {
  const {
    allAgents,
    projectWorkspaceIds,
    projectMainAgentIds,
    projectId,
    workspaceProjectIdById,
    rootBranchName,
    workspaceBranchById,
    trackedSubagents = [],
  } = params;

  const agentById = new Map<string, ListedAgentEntry["agent"]>();
  for (const entry of allAgents) {
    agentById.set(entry.agent.id, entry.agent);
  }

  // Walk up parentAgentId chain (max 6 hops) to check if a subagent descends from a project main agent.
  const descendsFromProjectMain = (agent: ListedAgentEntry["agent"]): boolean => {
    let currParent = getParentAgentId(agent.labels);
    const seen = new Set<string>([agent.id]);
    for (let depth = 0; depth < 6 && currParent; depth += 1) {
      if (projectMainAgentIds.has(currParent)) return true;
      if (seen.has(currParent)) return false;
      seen.add(currParent);
      const parentObj = agentById.get(currParent);
      if (!parentObj) return false;
      if (parentObj.workspaceId && projectWorkspaceIds.has(parentObj.workspaceId)) return true;
      currParent = getParentAgentId(parentObj.labels);
    }
    return false;
  };

  const seenIds = new Set<string>();
  const collected: ProjectSubagentRef[] = [];

  for (const { agent } of allAgents) {
    if (agent.archivedAt) continue;
    // Never list a project's own promoted main agent as a subagent.
    if (projectMainAgentIds.has(agent.id)) continue;
    const parentId = getParentAgentId(agent.labels);
    const isSub = parentId !== null || Boolean(agent.background);
    if (!isSub) continue;

    // Cross-repo spawned agents (different Paseo projectId) own their own project card, not this one.
    if (projectId && workspaceProjectIdById && agent.workspaceId) {
      const agentProjectId = workspaceProjectIdById.get(agent.workspaceId);
      if (agentProjectId && agentProjectId !== projectId) continue;
    }

    const inProjectWorkspace = Boolean(
      agent.workspaceId && projectWorkspaceIds.has(agent.workspaceId),
    );
    if (!inProjectWorkspace && !descendsFromProjectMain(agent)) continue;
    if (seenIds.has(agent.id)) continue;
    seenIds.add(agent.id);

    const parentObj = parentId ? agentById.get(parentId) : undefined;
    const wsBranch = agent.workspaceId ? workspaceBranchById.get(agent.workspaceId) : undefined;
    const branchName =
      wsBranch && wsBranch !== rootBranchName ? wsBranch : null;

    collected.push({
      id: agent.id,
      title: agent.title?.trim() || agent.provider,
      provider: agent.provider,
      status: agent.status,
      isRunning: agent.status === "running" || agent.status === "initializing",
      parentAgentId: parentId,
      parentAgentTitle: parentObj ? (parentObj.title?.trim() || parentObj.provider) : null,
      workspaceId: agent.workspaceId ?? null,
      branchName,
      updatedAt: agent.lastUserMessageAt ?? agent.updatedAt,
    });
  }

  for (const run of trackedSubagents) {
    if (seenIds.has(run.agentId)) continue;
    seenIds.add(run.agentId);
    const parentObj = run.parentAgentId ? agentById.get(run.parentAgentId) : undefined;
    const wsBranch = run.workspaceId ? workspaceBranchById.get(run.workspaceId) : undefined;
    collected.push({
      id: run.agentId,
      title: run.title?.trim() || run.provider,
      provider: run.provider,
      status: "running",
      isRunning: true,
      parentAgentId: run.parentAgentId ?? null,
      parentAgentTitle: parentObj ? (parentObj.title?.trim() || parentObj.provider) : null,
      workspaceId: run.workspaceId ?? null,
      branchName: wsBranch && wsBranch !== rootBranchName ? wsBranch : null,
      updatedAt: new Date(run.startedAt).toISOString(),
    });
  }

  collected.sort((a, b) => {
    const rank = (s: ProjectSubagentRef) =>
      s.isRunning ? 3 : s.status === "error" ? 2 : s.status !== "closed" ? 1 : 0;
    const diff = rank(b) - rank(a);
    if (diff !== 0) return diff;
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  return collected.slice(0, 20);
}

async function pickWorkspaceBuilderAgent(
  paseo: PaseoServerApi,
  workspaceId: string,
  preferredAgentId?: string,
): Promise<{ id: string; title: string } | null> {
  const { entries } = await paseo.agents.list();
  const baseCandidates = entries.filter(
    (entry) =>
      entry.agent.workspaceId === workspaceId &&
      !entry.agent.archivedAt &&
      !entry.agent.background &&
      !(entry.agent.title?.startsWith("[Advisor]") ?? false) &&
      entry.agent.labels?.["brief/readonly"] !== "true",
  );
  const mainOnly = baseCandidates.filter((entry) => !isDelegatedSubagent(entry.agent.labels));
  const candidates = mainOnly.length > 0 ? mainOnly : baseCandidates;

  if (preferredAgentId) {
    const exact = candidates.find((entry) => entry.agent.id === preferredAgentId);
    if (exact) {
      return { id: exact.agent.id, title: exact.agent.title?.trim() || exact.agent.provider };
    }
  }

  // Prefer running > open > closed, then most recently active.
  candidates.sort((a, b) => {
    const runA = a.agent.status === "running" || a.agent.status === "initializing" ? 2 : a.agent.status !== "closed" ? 1 : 0;
    const runB = b.agent.status === "running" || b.agent.status === "initializing" ? 2 : b.agent.status !== "closed" ? 1 : 0;
    if (runA !== runB) return runB - runA;
    return (b.agent.lastUserMessageAt ?? b.agent.updatedAt).localeCompare(
      a.agent.lastUserMessageAt ?? a.agent.updatedAt,
    );
  });
  const top = candidates[0];
  return top ? { id: top.agent.id, title: top.agent.title?.trim() || top.agent.provider } : null;
}

async function pickWorkspaceBuilderAgentId(
  paseo: PaseoServerApi,
  workspaceId: string,
  preferredAgentId?: string,
): Promise<string | null> {
  const picked = await pickWorkspaceBuilderAgent(paseo, workspaceId, preferredAgentId);
  return picked?.id ?? null;
}

function getBriefOwnerAgentId(
  brief?: { ownerAgentId?: string; updatedByAgentId?: string } | null,
  briefId?: string | null,
): string | null {
  return brief?.ownerAgentId ?? parseAgentIdFromBriefId(briefId) ?? brief?.updatedByAgentId ?? null;
}

async function loadWorkspaceBriefWithAgent(
  paseo: PaseoServerApi,
  workspaceId: string,
  cwd: string,
  signal?: AbortSignal,
  options?: { briefId?: string; agentId?: string },
): Promise<RpcOutput<typeof getBriefRpc>> {
  const [listedAgents, listedWorkspaces, existingBriefIds] = await Promise.all([
    paseo.agents.list().catch(() => ({ entries: [] as ListedAgentEntry[] })),
    paseo.workspaces.list().catch(() => ({ entries: [] })),
    listBriefIdsInDirectory(cwd, signal),
  ]);

  const allAgents = listedAgents.entries;
  const allWorkspaces = listedWorkspaces.entries;
  const allAgentsById = new Map(allAgents.map((e) => [e.agent.id, e.agent]));

  // Determine which briefId to load.
  let targetBriefId: string;
  if (options?.briefId) {
    targetBriefId = normalizeBriefId(options.briefId);
  } else if (options?.agentId) {
    const requestedAgent = allAgentsById.get(options.agentId);
    const resolved = await resolveAgentBriefId({
      cwd,
      agentId: options.agentId,
      parentAgentId: getParentAgentId(requestedAgent?.labels),
      allAgents: allAgents.map((e) => e.agent),
      signal,
    });
    targetBriefId = resolved.briefId;
  } else if (existingBriefIds.length > 0) {
    // Prefer an active (non-archived owner) brief, falling back to DEFAULT_BRIEF_ID or first brief.
    targetBriefId = existingBriefIds.includes(DEFAULT_BRIEF_ID)
      ? DEFAULT_BRIEF_ID
      : existingBriefIds[0];
  } else {
    targetBriefId = DEFAULT_BRIEF_ID;
  }

  // Load target brief + sibling brief options in parallel.
  const briefIdsToInspect = Array.from(new Set([...existingBriefIds, targetBriefId]));
  const loadedSlots = await Promise.all(
    briefIdsToInspect.map(async (slotId) => ({
      slotId,
      payload: await loadWorkspaceBrief(workspaceId, cwd, signal, slotId),
    })),
  );

  const slotMap = new Map(loadedSlots.map((s) => [s.slotId, s.payload]));
  let payload = slotMap.get(targetBriefId)!;

  // Build switcher options for all existing briefs (plus target slot if pinned to an agent without a brief yet).
  const rawOptions: Array<{ opt: BriefTabOption; isArchivedOwner: boolean }> = [];
  for (const { slotId, payload: slotPayload } of loadedSlots) {
    const hasFile = existingBriefIds.includes(slotId);
    if (!hasFile && slotId !== targetBriefId) continue;
    const ownerId =
      getBriefOwnerAgentId(slotPayload.branch, slotId) ??
      (slotId === targetBriefId && options?.agentId ? options.agentId : null);
    const ownerAgent = ownerId ? allAgentsById.get(ownerId) : undefined;
    const isArchivedOwner = Boolean(ownerAgent?.archivedAt);
    const ownerTitle =
      ownerAgent?.title?.trim() ||
      ownerAgent?.provider ||
      slotPayload.branch?.ownerAgentTitle ||
      slotPayload.branch?.updatedByAgentTitle ||
      null;
    const isRunning = Boolean(
      ownerAgent &&
        !ownerAgent.archivedAt &&
        (ownerAgent.status === "running" || ownerAgent.status === "initializing"),
    );
    rawOptions.push({
      isArchivedOwner,
      opt: {
        briefId: slotId,
        title: slotPayload.branch?.title ?? ownerTitle ?? (slotId === DEFAULT_BRIEF_ID ? "Workspace brief" : "Agent brief"),
        ownerAgentId: ownerId,
        ownerAgentTitle: ownerTitle,
        isRunning,
        openQuestions: slotPayload.summary.openQuestions,
        grillReadyToLock: Boolean(slotPayload.summary.grillReadyToLock),
        completionPercent: slotPayload.summary.completionPercent ?? null,
        updatedAt: slotPayload.summary.updatedAt,
      },
    });
  }

  const hasNonArchivedOption = rawOptions.some((r) => !r.isArchivedOwner);
  const filteredOptions = rawOptions
    .filter((r) => !hasNonArchivedOption || !r.isArchivedOwner || r.opt.briefId === targetBriefId)
    .map((r) => r.opt);

  // If no explicit briefId/agentId was requested and default brief belonged to an archived agent while
  // an active brief exists, switch automatically to the active brief.
  if (!options?.briefId && !options?.agentId && filteredOptions.length > 0) {
    const targetEntry = rawOptions.find((r) => r.opt.briefId === targetBriefId);
    if (targetEntry?.isArchivedOwner && hasNonArchivedOption) {
      const firstActive = filteredOptions[0];
      if (firstActive && slotMap.has(firstActive.briefId)) {
        targetBriefId = firstActive.briefId;
        payload = slotMap.get(targetBriefId)!;
      }
    }
  }

  filteredOptions.sort((a, b) => {
    const waitA = a.openQuestions + (a.grillReadyToLock ? 1 : 0);
    const waitB = b.openQuestions + (b.grillReadyToLock ? 1 : 0);
    if (waitA !== waitB) return waitB - waitA;
    if (a.isRunning !== b.isRunning) return a.isRunning ? -1 : 1;
    return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
  });

  const resolvedCwd = path.resolve(cwd);
  const currentWs = allWorkspaces.find((w) => w.id === workspaceId);
  const currentProjectId = currentWs?.projectId ?? null;
  const workspaceProjectIdById = new Map<string, string>();
  const projectWorkspaceIds = new Set<string>([workspaceId]);
  const workspaceBranchById = new Map<string, string>();
  for (const ws of allWorkspaces) {
    if (ws.archivingAt) continue;
    const wsName = ws.name ?? ws.title ?? "";
    if (wsName) workspaceBranchById.set(ws.id, wsName);
    if (ws.projectId) workspaceProjectIdById.set(ws.id, ws.projectId);
    if (ws.workspaceDirectory && path.resolve(ws.workspaceDirectory) === resolvedCwd) {
      projectWorkspaceIds.add(ws.id);
    }
    if (
      ws.parentWorkspaceId &&
      projectWorkspaceIds.has(ws.parentWorkspaceId) &&
      (!currentProjectId || ws.projectId === currentProjectId)
    ) {
      // Include same-repo delegated child workspaces (no standalone main agent of their own).
      const hasStandaloneMain = allAgents.some(
        (e) =>
          e.agent.workspaceId === ws.id &&
          !e.agent.archivedAt &&
          !e.agent.background &&
          !isDelegatedSubagent(e.agent.labels),
      );
      if (!hasStandaloneMain) {
        projectWorkspaceIds.add(ws.id);
      }
    }
  }

  const baseCandidates = allAgents.filter(
    (entry) =>
      entry.agent.workspaceId &&
      projectWorkspaceIds.has(entry.agent.workspaceId) &&
      !entry.agent.archivedAt &&
      !entry.agent.background &&
      !(entry.agent.title?.startsWith("[Advisor]") ?? false) &&
      entry.agent.labels?.["brief/readonly"] !== "true",
  );
  const nonDelegatedCandidates = baseCandidates.filter(
    (entry) => !isDelegatedSubagent(entry.agent.labels),
  );
  const mainCandidates =
    nonDelegatedCandidates.length > 0 ? nonDelegatedCandidates : baseCandidates;
  mainCandidates.sort((a, b) => {
    const runA =
      a.agent.status === "running" || a.agent.status === "initializing"
        ? 2
        : a.agent.status !== "closed"
          ? 1
          : 0;
    const runB =
      b.agent.status === "running" || b.agent.status === "initializing"
        ? 2
        : b.agent.status !== "closed"
          ? 1
          : 0;
    if (runA !== runB) return runB - runA;
    return (b.agent.lastUserMessageAt ?? b.agent.updatedAt).localeCompare(
      a.agent.lastUserMessageAt ?? a.agent.updatedAt,
    );
  });

  // Prefer the brief's own owning agent (or explicitly requested agentId) when not archived.
  const briefOwnerId =
    options?.agentId ?? getBriefOwnerAgentId(payload.branch, targetBriefId);
  const briefOwnerAgent = briefOwnerId ? allAgentsById.get(briefOwnerId) : undefined;
  const topMain =
    briefOwnerAgent && !briefOwnerAgent.archivedAt
      ? briefOwnerAgent
      : mainCandidates[0]?.agent ?? null;

  const projectMainAgentIds =
    filteredOptions.length > 1 && topMain
      ? new Set<string>([topMain.id])
      : new Set<string>(mainCandidates.map((e) => e.agent.id));
  const trackedSubagents = getTrackedSubagentRunsForWorkspace(workspaceId, cwd);
  const primaryAgentContextPercent = getAgentContextPercent(topMain);

  const questionAgentContextPercents: Record<string, number | null> = {};
  if (payload.branch) {
    for (const q of payload.branch.questions) {
      if (q.status === "open" || (q.status === "answered" && q.deliveryStatus === "failed")) {
        const asking = q.askedByAgentId ? allAgentsById.get(q.askedByAgentId) : undefined;
        const target = asking && !asking.archivedAt ? asking : topMain;
        questionAgentContextPercents[q.id] = getAgentContextPercent(target);
      }
    }
  }

  const subagents = collectProjectSubagents({
    allAgents,
    projectWorkspaceIds: filteredOptions.length > 1 ? new Set<string>() : projectWorkspaceIds,
    projectMainAgentIds,
    projectId: currentProjectId,
    workspaceProjectIdById,
    rootBranchName: payload.git.branch ?? payload.branch?.branch ?? "",
    workspaceBranchById,
    trackedSubagents:
      filteredOptions.length > 1 && topMain
        ? trackedSubagents.filter((r) => r.parentAgentId === topMain.id)
        : trackedSubagents,
  });

  return {
    ...payload,
    briefId: targetBriefId,
    availableBriefs: filteredOptions,
    primaryAgentId: topMain?.id ?? null,
    primaryAgentTitle: topMain ? (topMain.title?.trim() || topMain.provider) : null,
    primaryAgentContextPercent,
    questionAgentContextPercents,
    subagents,
  };
}

export async function handleGetBrief(
  { workspaceId, briefId, agentId }: RpcInput<typeof getBriefRpc>,
  paseo: PaseoServerApi,
  signal?: AbortSignal,
): Promise<RpcOutput<typeof getBriefRpc>> {
  const cwd = await resolveWorkspaceDirectory(paseo, workspaceId);
  return loadWorkspaceBriefWithAgent(paseo, workspaceId, cwd, signal, { briefId, agentId });
}

export async function handleListSummaries(
  _input: RpcInput<typeof listBriefSummariesRpc>,
  paseo: PaseoServerApi,
  signal?: AbortSignal,
): Promise<RpcOutput<typeof listBriefSummariesRpc>> {
  const [{ entries }, { entries: allAgents }] = await Promise.all([
    paseo.workspaces.list(),
    paseo.agents.list().catch(() => ({ entries: [] as ListedAgentEntry[] })),
  ]);
  const agentsById = new Map(allAgents.map((e) => [e.agent.id, e.agent]));
  const summaries: Record<string, BriefSummary> = {};
  const waitingByDir = new Map<string, number>();

  await Promise.all(
    entries.map(async (workspace) => {
      if (!workspace.workspaceDirectory || workspace.archivingAt) return;
      try {
        const briefIds = await listBriefIdsInDirectory(workspace.workspaceDirectory, signal);
        if (briefIds.length <= 1) {
          const singleBriefId = briefIds[0] ?? DEFAULT_BRIEF_ID;
          const payload = await getCachedWorkspaceBrief(
            workspace.id,
            workspace.workspaceDirectory,
            signal,
            singleBriefId,
          );
          const summary = payload.summary;
          if (summary.hasBrief || summary.hasRepoBaseline || summary.parseError) {
            summaries[workspace.id] = summary;
            if (!workspace.internal && !workspace.background) {
              const dirKey = path.resolve(workspace.workspaceDirectory);
              const waiting =
                Math.max(summary.openQuestions, summary.needsCallDecisions) +
                summary.failedDeliveries +
                (summary.grillReadyToLock ? 1 : 0);
              waitingByDir.set(dirKey, Math.max(waitingByDir.get(dirKey) ?? 0, waiting));
            }
          }
          return;
        }

        // Multiple per-agent briefs in this directory: aggregate across all active briefs.
        const loaded = await Promise.all(
          briefIds.map((bId) =>
            getCachedWorkspaceBrief(workspace.id, workspace.workspaceDirectory!, signal, bId),
          ),
        );
        const nonArchived = loaded.filter((p) => {
          const ownerId = getBriefOwnerAgentId(p.branch, p.briefId);
          const owner = ownerId ? agentsById.get(ownerId) : undefined;
          return !owner?.archivedAt;
        });
        const activePayloads = nonArchived.length > 0 ? nonArchived : loaded.slice(0, 1);

        let openQuestions = 0;
        let failedDeliveries = 0;
        let needsCallDecisions = 0;
        let driftedDecisions = 0;
        let builtDecisions = 0;
        let totalActiveDecisions = 0;
        let grillReadyToLock = false;
        let qaReady = false;
        let qaEnv: string | undefined;
        let qaGatedTo: string | undefined;
        let hasBrief = false;
        let hasRepoBaseline = false;
        let isStale = false;
        let hasUnseenChanges = false;
        let parseError: string | null = null;
        let latestUpdatedAt: string | null = null;
        let dirWaiting = 0;

        for (const p of activePayloads) {
          const s = p.summary;
          if (s.hasBrief) hasBrief = true;
          if (s.hasRepoBaseline) hasRepoBaseline = true;
          if (s.parseError && !parseError) parseError = s.parseError;
          openQuestions += s.openQuestions;
          failedDeliveries += s.failedDeliveries;
          needsCallDecisions += s.needsCallDecisions;
          driftedDecisions += s.driftedDecisions;
          builtDecisions += s.builtDecisions;
          totalActiveDecisions += s.totalActiveDecisions;
          if (s.grillReadyToLock) grillReadyToLock = true;
          if (s.qaReady) {
            qaReady = true;
            if (!qaEnv && s.qaEnv) qaEnv = s.qaEnv;
            if (!qaGatedTo && s.qaGatedTo) qaGatedTo = s.qaGatedTo;
          }
          if (s.isStale) isStale = true;
          if (s.hasUnseenChanges) hasUnseenChanges = true;
          if (s.updatedAt && (!latestUpdatedAt || s.updatedAt > latestUpdatedAt)) {
            latestUpdatedAt = s.updatedAt;
          }
          dirWaiting +=
            Math.max(s.openQuestions, s.needsCallDecisions) +
            s.failedDeliveries +
            (s.grillReadyToLock ? 1 : 0) +
            (s.qaReady ? 1 : 0);
        }

        const first = activePayloads[0]?.summary;
        if (first && (hasBrief || hasRepoBaseline || parseError)) {
          summaries[workspace.id] = {
            ...first,
            hasBrief,
            hasRepoBaseline,
            parseError,
            openQuestions,
            failedDeliveries,
            needsCallDecisions,
            driftedDecisions,
            grillReadyToLock,
            qaReady,
            qaEnv,
            qaGatedTo,
            builtDecisions,
            totalActiveDecisions,
            isStale,
            hasUnseenChanges,
            updatedAt: latestUpdatedAt,
          };
          if (!workspace.internal && !workspace.background) {
            const dirKey = path.resolve(workspace.workspaceDirectory);
            waitingByDir.set(dirKey, Math.max(waitingByDir.get(dirKey) ?? 0, dirWaiting));
          }
        }
      } catch {
        // Ignore unreadable workspaces.
      }
    }),
  );

  let totalWaiting = 0;
  for (const count of waitingByDir.values()) {
    totalWaiting += count;
  }

  return { summaries, totalWaiting };
}

const SUBAGENT_TITLE_RE = /\b(subagent|worker|implementer|reviewer|swarm)\b/i;

const PROJECT_STATUS_PRIORITY: Record<ProjectDeliveryStatus, number> = {
  needs_input: 0,
  blocked: 1,
  ready_to_test: 2,
  building: 3,
  in_progress: 4,
  done: 5,
  no_brief: 6,
};

export async function handleGetInbox(
  _input: RpcInput<typeof getInboxRpc>,
  paseo: PaseoServerApi,
  signal?: AbortSignal,
): Promise<RpcOutput<typeof getInboxRpc>> {
  const [{ entries: workspaces }, { entries: agentEntries }, hostDirectory] = await Promise.all([
    paseo.workspaces.list(),
    paseo.agents.list(),
    paseo.hosts.list().catch(() => null),
  ]);
  const selfHost = {
    id: hostDirectory?.self?.serverId ?? "local",
    label: hostDirectory?.self?.label?.trim() || os.hostname(),
  };
  const knownHosts: Array<{ id: string; label: string; status: string }> = [
    { id: selfHost.id, label: selfHost.label, status: "online" },
    ...(hostDirectory?.hosts ?? [])
      .filter((h): h is typeof h & { serverId: string } =>
        Boolean(h.serverId && h.serverId !== selfHost.id),
      )
      .map((h) => ({
        id: h.serverId,
        label: h.label?.trim() || h.serverId,
        status: h.status ?? "offline",
      })),
  ];

  // Index live non-archived agents by workspaceId and resolved cwd.
  const agentsByWorkspaceId = new Map<string, typeof agentEntries>();
  const agentsByCwd = new Map<string, typeof agentEntries>();
  for (const entry of agentEntries) {
    if (entry.agent.archivedAt) continue;
    if (entry.agent.workspaceId) {
      const list = agentsByWorkspaceId.get(entry.agent.workspaceId) ?? [];
      list.push(entry);
      agentsByWorkspaceId.set(entry.agent.workspaceId, list);
    }
    if (entry.agent.cwd) {
      const resolvedCwd = path.resolve(entry.agent.cwd);
      const list = agentsByCwd.get(resolvedCwd) ?? [];
      list.push(entry);
      agentsByCwd.set(resolvedCwd, list);
    }
  }

  const visibleWorkspaces = workspaces.filter(
    (w) =>
      Boolean(w.workspaceDirectory) &&
      !w.archivingAt &&
      !w.internal &&
      !w.background,
  );

  // Step 1: Load each unique workspace directory's cached brief once, then deduplicate workspaces
  // that share the exact same briefRoot (e.g. multiple local workspaces pointing at ~/ra).
  // If a directory holds multiple active per-agent briefs (different tabs in the same workspace),
  // emit one independent unit per active brief so each tab gets its own Inbox card & batch queue.
  type WorkspaceEntry = (typeof visibleWorkspaces)[number];
  type LoadedUnit = {
    unitKey: string;
    briefId: string;
    siblingBriefsCount: number;
    canonicalWorkspace: WorkspaceEntry;
    mergedWorkspaces: WorkspaceEntry[];
    briefRoot: string;
    payload: Awaited<ReturnType<typeof getCachedWorkspaceBrief>>;
    wsAgents: typeof agentEntries;
    trackedSubagents: ReturnType<typeof getTrackedSubagentRunsForWorkspace>;
    workspaceName: string;
    repoName: string;
    branchName: string;
    runningAgentsCount: number;
    runningSubagentsCount: number;
    pendingPermissionsCount: number;
    errorAgentsCount: number;
    activeAgentTitles: string[];
    isSubagentDriven: boolean;
    isLiveRunning: boolean;
    anyNeedsInputStatus: boolean;
    anyFailedStatus: boolean;
    inboxAgents: InboxAgentRef[];
    primaryAgent: InboxAgentRef | null;
    screenshotProofCount: number;
    pendingItemSummary: string | null;
    openWaitingApprovals: number;
    parentWorkspaceId: string | undefined;
    activityAt: string | null;
  };

  const allAgentsById = new Map(agentEntries.map((e) => [e.agent.id, e.agent]));

  // Deduplicate initial brief reads per resolved workspaceDirectory.
  const payloadByDir = new Map<string, Promise<Awaited<ReturnType<typeof getCachedWorkspaceBrief>> | null>>();
  const loadForWorkspace = (ws: WorkspaceEntry) => {
    const dirKey = path.resolve(ws.workspaceDirectory!);
    let promise = payloadByDir.get(dirKey);
    if (!promise) {
      promise = getCachedWorkspaceBrief(ws.id, ws.workspaceDirectory!, signal).catch(() => null);
      payloadByDir.set(dirKey, promise);
    }
    return promise;
  };

  const loadedPairs = await Promise.all(
    visibleWorkspaces.map(async (ws) => ({
      ws,
      payload: await loadForWorkspace(ws),
    })),
  );

  // Group workspaces sharing the exact same resolved brief root (gitTopLevel ?? workspaceDirectory).
  const groupsByBriefRoot = new Map<
    string,
    Array<{ ws: WorkspaceEntry; payload: Awaited<ReturnType<typeof getCachedWorkspaceBrief>> }>
  >();
  for (const item of loadedPairs) {
    if (!item.payload) continue;
    const briefRoot = path.resolve(item.payload.git.gitTopLevel ?? item.ws.workspaceDirectory!);
    const list = groupsByBriefRoot.get(briefRoot) ?? [];
    list.push({ ws: item.ws, payload: item.payload });
    groupsByBriefRoot.set(briefRoot, list);
  }

  const projects: InboxProjectItem[] = [];
  const openQuestions: InboxQuestionItem[] = [];
  const readyGrills: InboxReadyGrill[] = [];
  const qaReadyItems: InboxQaItem[] = [];
  const pendingDecisions: InboxPendingDecision[] = [];
  const failedDeliveries: InboxQuestionItem[] = [];
  const attentionWorkspaces: InboxAttentionWorkspace[] = [];

  const canonicalUnits = new Map<string, LoadedUnit>();
  const aliasToCanonicalId = new Map<string, string>();

  for (const [briefRoot, group] of groupsByBriefRoot.entries()) {
    const samplePayload = group[0].payload;
    const sampleBranch = samplePayload.branch;

    // Pick canonical workspace for this directory:
    // 1) Root (no parentWorkspaceId), 2) Owns branch.updatedByAgentId, 3) Running, 4) Latest activityAt.
    const sortedGroup = group.slice().sort((a, b) => {
      const rootA = a.ws.parentWorkspaceId ? 0 : 1;
      const rootB = b.ws.parentWorkspaceId ? 0 : 1;
      if (rootA !== rootB) return rootB - rootA;

      const authorA =
        sampleBranch?.updatedByAgentId &&
        (agentsByWorkspaceId.get(a.ws.id) ?? []).some(
          (e) => e.agent.id === sampleBranch.updatedByAgentId,
        )
          ? 1
          : 0;
      const authorB =
        sampleBranch?.updatedByAgentId &&
        (agentsByWorkspaceId.get(b.ws.id) ?? []).some(
          (e) => e.agent.id === sampleBranch.updatedByAgentId,
        )
          ? 1
          : 0;
      if (authorA !== authorB) return authorB - authorA;

      const runA = a.ws.status === "running" ? 1 : 0;
      const runB = b.ws.status === "running" ? 1 : 0;
      if (runA !== runB) return runB - runA;

      return (b.ws.activityAt ?? "").localeCompare(a.ws.activityAt ?? "");
    });

    const canonical = sortedGroup[0];
    const workspace = canonical.ws;

    // Discover all brief files in this directory (default branch.json + .brief/agents/*.json).
    const discoveredBriefIds = await listBriefIdsInDirectory(workspace.workspaceDirectory!, signal);
    let slotPayloads: Array<Awaited<ReturnType<typeof getCachedWorkspaceBrief>>>;
    if (discoveredBriefIds.length === 0) {
      slotPayloads = [{ ...canonical.payload, workspaceId: workspace.id, briefId: DEFAULT_BRIEF_ID }];
    } else if (discoveredBriefIds.length === 1 && discoveredBriefIds[0] === DEFAULT_BRIEF_ID) {
      slotPayloads = [{ ...canonical.payload, workspaceId: workspace.id, briefId: DEFAULT_BRIEF_ID }];
    } else {
      const loadedAll = await Promise.all(
        discoveredBriefIds.map((bId) =>
          bId === DEFAULT_BRIEF_ID
            ? Promise.resolve({ ...canonical.payload, workspaceId: workspace.id, briefId: DEFAULT_BRIEF_ID })
            : getCachedWorkspaceBrief(workspace.id, workspace.workspaceDirectory!, signal, bId),
        ),
      );
      const nonArchived = loadedAll.filter((p) => {
        const ownerId = getBriefOwnerAgentId(p.branch, p.briefId);
        const owner = ownerId ? allAgentsById.get(ownerId) : undefined;
        return !owner?.archivedAt;
      });
      slotPayloads = nonArchived.length > 0 ? nonArchived : loadedAll.slice(0, 1);
    }

    const isMultiBrief = slotPayloads.length > 1;
    const primaryUnitKey = isMultiBrief
      ? `${workspace.id}::${slotPayloads[0].briefId}`
      : workspace.id;
    for (const member of group) {
      aliasToCanonicalId.set(member.ws.id, primaryUnitKey);
    }

    // Merge all live agents & tracked subagents across all workspaces sharing this briefRoot.
    const seenAgentIds = new Set<string>();
    const allGroupAgents: typeof agentEntries = [];
    for (const member of group) {
      for (const entry of [
        ...(agentsByWorkspaceId.get(member.ws.id) ?? []),
        ...(agentsByCwd.get(path.resolve(member.ws.workspaceDirectory!)) ?? []),
      ]) {
        if (seenAgentIds.has(entry.agent.id)) continue;
        seenAgentIds.add(entry.agent.id);
        allGroupAgents.push(entry);
      }
    }

    const seenTracked = new Set<string>();
    const allGroupTrackedSubagents: ReturnType<typeof getTrackedSubagentRunsForWorkspace> = [];
    for (const member of group) {
      for (const run of getTrackedSubagentRunsForWorkspace(
        member.ws.id,
        member.ws.workspaceDirectory!,
      )) {
        if (seenTracked.has(run.agentId)) continue;
        seenTracked.add(run.agentId);
        allGroupTrackedSubagents.push(run);
      }
    }

    for (let slotIdx = 0; slotIdx < slotPayloads.length; slotIdx += 1) {
      const payload = slotPayloads[slotIdx];
      const briefId = payload.briefId ?? DEFAULT_BRIEF_ID;
      const branch = payload.branch;
      const unitKey = isMultiBrief ? `${workspace.id}::${briefId}` : workspace.id;

      const workspaceName = workspace.title ?? workspace.name;
      const repoName = branch?.repoName ?? workspace.projectDisplayName;
      const branchName = payload.git.branch ?? branch?.branch ?? workspace.name;

      // When multiple active briefs coexist in the same directory, scope live agents & status
      // to each brief's owning agent (and its subagents) so tabs never bleed into each other.
      const briefOwnerId = getBriefOwnerAgentId(branch, briefId);
      const wsAgents =
        isMultiBrief && briefOwnerId
          ? allGroupAgents.filter((entry) => {
              if (entry.agent.id === briefOwnerId) return true;
              const pId = getParentAgentId(entry.agent.labels);
              return pId === briefOwnerId;
            })
          : allGroupAgents;
      const trackedSubagents =
        isMultiBrief && briefOwnerId
          ? allGroupTrackedSubagents.filter((r) => r.parentAgentId === briefOwnerId)
          : allGroupTrackedSubagents;
      const slotSeenIds = new Set(wsAgents.map((e) => e.agent.id));

      let runningAgentsCount = 0;
      let runningSubagentsCount = 0;
      let pendingPermissionsCount = 0;
      let errorAgentsCount = 0;
      const activeAgentTitles: string[] = [];
      const trackedIds = new Set(trackedSubagents.map((r) => r.agentId));

      for (const { agent } of wsAgents) {
        pendingPermissionsCount += agent.pendingPermissions?.length ?? 0;
        if (agent.status === "error") {
          errorAgentsCount += 1;
        }
        const bgRunning = agent.backgroundWork?.runningCount ?? 0;
        if (bgRunning > 0) {
          runningSubagentsCount += bgRunning;
        }
        const isRunning = agent.status === "running" || agent.status === "initializing";
        if (isRunning) {
          runningAgentsCount += 1;
          const title = agent.title?.trim() || agent.provider;
          if (title && activeAgentTitles.length < 3) {
            activeAgentTitles.push(title);
          }
          const looksLikeSubagent =
            Boolean(agent.background) ||
            trackedIds.has(agent.id) ||
            isDelegatedSubagent(agent.labels) ||
            Boolean(agent.title && SUBAGENT_TITLE_RE.test(agent.title));
          if (looksLikeSubagent && bgRunning === 0) {
            runningSubagentsCount += 1;
          }
        }
      }

      for (const run of trackedSubagents) {
        if (!slotSeenIds.has(run.agentId)) {
          runningSubagentsCount += 1;
          runningAgentsCount += 1;
          const title = run.title?.trim() || run.provider;
          if (title && activeAgentTitles.length < 3) {
            activeAgentTitles.push(title);
          }
        }
      }

      const anyRunningStatus = !isMultiBrief && group.some((m) => m.ws.status === "running");
      const anyNeedsInputStatus = !isMultiBrief && group.some((m) => m.ws.status === "needs_input");
      const anyFailedStatus = !isMultiBrief && group.some((m) => m.ws.status === "failed");

      const isSubagentDriven = runningSubagentsCount > 0 || runningAgentsCount >= 2;
      const isLiveRunning = runningAgentsCount > 0 || runningSubagentsCount > 0 || anyRunningStatus;

      // Track ONLY main agents (exclude background helpers and delegated subagents spun up by a main agent).
      const visibleWorkspaceAgents = wsAgents
        .filter((entry) => !entry.agent.background && !isDelegatedSubagent(entry.agent.labels))
        .slice()
        .sort((a, b) => {
          const rank = (entry: (typeof wsAgents)[number]) => {
            const isOwner = Boolean(briefOwnerId && entry.agent.id === briefOwnerId);
            const isRun = entry.agent.status === "running" || entry.agent.status === "initializing";
            const isAdv =
              Boolean(entry.agent.title?.startsWith("[Advisor]")) ||
              entry.agent.labels?.["brief/readonly"] === "true";
            const isOpen = entry.agent.status !== "closed";
            const isBriefAuthor = Boolean(
              branch?.updatedByAgentId && entry.agent.id === branch.updatedByAgentId,
            );
            return (
              (isOwner ? 16 : 0) +
              (isRun ? 8 : 0) +
              (isOpen ? 4 : 0) +
              (isBriefAuthor ? 2 : 0) +
              (isAdv ? 0 : 1)
            );
          };
          const diff = rank(b) - rank(a);
          if (diff !== 0) return diff;
          return (b.agent.lastUserMessageAt ?? b.agent.updatedAt).localeCompare(
            a.agent.lastUserMessageAt ?? a.agent.updatedAt,
          );
        });

      const wsAgentsById = new Map(wsAgents.map((entry) => [entry.agent.id, entry.agent]));
      const inboxAgents: InboxAgentRef[] = visibleWorkspaceAgents.slice(0, 6).map(({ agent }) => ({
        id: agent.id,
        title: agent.title?.trim() || agent.provider,
        provider: agent.provider,
        status: agent.status,
        isRunning: agent.status === "running" || agent.status === "initializing",
      }));
      const primaryAgent = inboxAgents[0] ?? null;

      let screenshotProofCount = 0;
      let pendingItemSummary: string | null = null;
      let openWaitingApprovals = 0;

      if (branch) {
        for (const node of branch.architecture.nodes) {
          screenshotProofCount += node.proof.filter(isScreenshotProof).length;
        }
        for (const dec of branch.decisions) {
          screenshotProofCount += dec.proof.filter(isScreenshotProof).length;
        }

        const decById = new Map(branch.decisions.map((d) => [d.id, d]));
        const nodeLabels: Record<string, string> = {};
        for (const n of branch.architecture.nodes) {
          nodeLabels[n.id] = n.label;
        }
        const coveredByOpenQuestion = new Set<string>();
        for (const q of branch.questions) {
          const affectedDecisions = q.affectedDecisionIds
            .map((id) => decById.get(id))
            .filter((d): d is NonNullable<typeof d> => Boolean(d));
          const askingAgent = q.askedByAgentId
            ? wsAgentsById.get(q.askedByAgentId) ?? allAgentsById.get(q.askedByAgentId)
            : undefined;
          const fallbackWorkspaceAgent = primaryAgent
            ? wsAgentsById.get(primaryAgent.id)
            : wsAgents.find(
                (e) =>
                  !e.agent.background &&
                  !(e.agent.title?.startsWith("[Advisor]") ?? false) &&
                  e.agent.labels?.["brief/readonly"] !== "true",
              )?.agent;
          const resolvedAgentObj =
            askingAgent && !askingAgent.archivedAt ? askingAgent : fallbackWorkspaceAgent;
          const resolvedAgentId = resolvedAgentObj?.id ?? primaryAgent?.id ?? null;
          const resolvedAgentTitle =
            resolvedAgentObj?.title?.trim() ?? q.askedByAgentTitle ?? primaryAgent?.title ?? null;
          const resolvedAgentContextPercent = getAgentContextPercent(resolvedAgentObj);

          if (q.status === "open") {
            if (q.kind === "approval" || q.kind === "action") {
              openWaitingApprovals += 1;
            }
            for (const decId of q.affectedDecisionIds) {
              coveredByOpenQuestion.add(decId);
            }
            if (!pendingItemSummary) {
              pendingItemSummary = `${q.id}: ${q.title}`;
            }
            openQuestions.push({
              workspaceId: workspace.id,
              briefId,
              workspaceName,
              projectName: workspace.projectCustomName || workspace.projectDisplayName || repoName,
              hostId: selfHost.id,
              hostLabel: selfHost.label,
              repoName,
              branchName,
              agentId: resolvedAgentId,
              agentTitle: resolvedAgentTitle,
              agentContextPercent: resolvedAgentContextPercent,
              nodeLabels,
              question: q,
              affectedDecisions,
            });
          } else if (q.status === "answered" && q.deliveryStatus === "failed") {
            failedDeliveries.push({
              workspaceId: workspace.id,
              briefId,
              workspaceName,
              projectName: workspace.projectCustomName || workspace.projectDisplayName || repoName,
              hostId: selfHost.id,
              hostLabel: selfHost.label,
              repoName,
              branchName,
              agentId: resolvedAgentId,
              agentTitle: resolvedAgentTitle,
              agentContextPercent: resolvedAgentContextPercent,
              nodeLabels,
              question: q,
              affectedDecisions,
            });
          }
        }

        for (const dec of branch.decisions) {
          if (dec.status === "needs_call" && !coveredByOpenQuestion.has(dec.id)) {
            const decAgent = dec.updatedByAgentId ? wsAgentsById.get(dec.updatedByAgentId) : undefined;
            pendingDecisions.push({
              workspaceId: workspace.id,
              briefId,
              workspaceName,
              projectName: workspace.projectCustomName || workspace.projectDisplayName || repoName,
              hostId: selfHost.id,
              hostLabel: selfHost.label,
              repoName,
              branchName,
              agentId: decAgent?.id ?? primaryAgent?.id ?? null,
              agentTitle:
                decAgent?.title?.trim() ?? dec.updatedByAgentTitle ?? primaryAgent?.title ?? null,
              decision: dec,
            });
            if (!pendingItemSummary) {
              pendingItemSummary = `Needs call (${dec.id}): ${dec.title}`;
            }
          } else if (dec.status === "drifted") {
            const decAgent = dec.updatedByAgentId ? wsAgentsById.get(dec.updatedByAgentId) : undefined;
            pendingDecisions.push({
              workspaceId: workspace.id,
              briefId,
              workspaceName,
              projectName: workspace.projectCustomName || workspace.projectDisplayName || repoName,
              hostId: selfHost.id,
              hostLabel: selfHost.label,
              repoName,
              branchName,
              agentId: decAgent?.id ?? primaryAgent?.id ?? null,
              agentTitle:
                decAgent?.title?.trim() ?? dec.updatedByAgentTitle ?? primaryAgent?.title ?? null,
              decision: dec,
            });
            if (!pendingItemSummary) {
              pendingItemSummary = `Drifted (${dec.id}): ${dec.title}`;
            }
          }
        }

        if (branch.grillSession?.status === "ready_to_lock") {
          const grill = branch.grillSession;
          const grillAgent = grill.startedByAgentId
            ? wsAgentsById.get(grill.startedByAgentId) ?? allAgentsById.get(grill.startedByAgentId)
            : undefined;
          const fallbackAgent = primaryAgent
            ? wsAgentsById.get(primaryAgent.id)
            : wsAgents.find(
                (e) =>
                  !e.agent.background &&
                  !(e.agent.title?.startsWith("[Advisor]") ?? false) &&
                  e.agent.labels?.["brief/readonly"] !== "true",
              )?.agent;
          const resolvedGrillAgent =
            grillAgent && !grillAgent.archivedAt ? grillAgent : fallbackAgent;
          const settledDecisionsCount = branch.decisions.filter(
            (d) => d.status === "agreed" || d.status === "built",
          ).length;
          readyGrills.push({
            workspaceId: workspace.id,
            briefId,
            workspaceName,
            projectName: workspace.projectCustomName || workspace.projectDisplayName || repoName,
            hostId: selfHost.id,
            hostLabel: selfHost.label,
            repoName,
            branchName,
            projectTitle: branch.title,
            agentId: resolvedGrillAgent?.id ?? primaryAgent?.id ?? null,
            agentTitle:
              resolvedGrillAgent?.title?.trim() ??
              grill.startedByAgentTitle ??
              primaryAgent?.title ??
              null,
            agentContextPercent: getAgentContextPercent(resolvedGrillAgent),
            grill,
            settledDecisionsCount,
            nodesCount: branch.architecture.nodes.length,
            results: branch.results ?? [],
          });
          if (!pendingItemSummary) {
            pendingItemSummary = `Grill Round ${grill.round} ready to lock`;
          }
        }

        if (isBriefQaReady(branch)) {
          const qa = branch.qaHandoff ?? {
            status: "ready" as const,
            env: "dev",
            testSteps: [],
            flaggedAt: branch.updatedAt,
          };
          qaReadyItems.push({
            workspaceId: workspace.id,
            briefId,
            workspaceName,
            projectName: workspace.projectCustomName || workspace.projectDisplayName || repoName,
            hostId: selfHost.id,
            hostLabel: selfHost.label,
            repoName,
            branchName,
            projectTitle: branch.title,
            agentId: primaryAgent?.id ?? null,
            agentTitle: primaryAgent?.title ?? branch.updatedByAgentTitle ?? null,
            qa,
            updatedAt: qa.flaggedAt ?? branch.updatedAt,
          });
          if (!pendingItemSummary) {
            const target = qa.gatedTo ? ` (${qa.gatedTo})` : "";
            pendingItemSummary = `Ready for ${qa.env || "dev"} QA${target}`;
          }
        }
      }

      const latestGroupActivity = isMultiBrief
        ? branch?.updatedAt ??
          wsAgents
            .slice()
            .sort((a, b) => b.agent.updatedAt.localeCompare(a.agent.updatedAt))[0]
            ?.agent.updatedAt ??
          null
        : group.reduce<string | null>((acc, m) => {
            const candidate = m.ws.activityAt ?? null;
            if (!candidate) return acc;
            if (!acc || candidate > acc) return candidate;
            return acc;
          }, branch?.updatedAt ?? null);

      canonicalUnits.set(unitKey, {
        unitKey,
        briefId,
        siblingBriefsCount: slotPayloads.length,
        canonicalWorkspace: workspace,
        mergedWorkspaces: group.map((g) => g.ws),
        briefRoot,
        payload,
        wsAgents,
        trackedSubagents,
        workspaceName,
        repoName,
        branchName,
        runningAgentsCount,
        runningSubagentsCount,
        pendingPermissionsCount,
        errorAgentsCount,
        activeAgentTitles,
        isSubagentDriven,
        isLiveRunning,
        anyNeedsInputStatus,
        anyFailedStatus,
        inboxAgents,
        primaryAgent,
        screenshotProofCount,
        pendingItemSummary,
        openWaitingApprovals,
        parentWorkspaceId: slotIdx === 0 ? workspace.parentWorkspaceId : undefined,
        activityAt: latestGroupActivity,
      });
    }
  }

  // Step 2: Roll up same-repo delegated child workspaces (parentWorkspaceId pointing to an active
  // parent in the SAME projectId/repo AND having no standalone main agent of their own).
  // Cross-repo spawned workspaces (different projectId) and independent handoff/branch-off
  // workspaces with their own main agent stay top-level project cards.
  const isDelegatedChildUnit = (unit: LoadedUnit): boolean => {
    if (!unit.parentWorkspaceId) return false;
    // If this workspace has a standalone main agent (not a delegated subagent), it is its own project.
    if (unit.inboxAgents.length > 0) return false;
    const mappedParent = aliasToCanonicalId.get(unit.parentWorkspaceId) ?? unit.parentWorkspaceId;
    const parentUnit = canonicalUnits.get(mappedParent);
    if (!parentUnit) return false;
    // Never roll a workspace from a different repo/projectId into its spawner's project card.
    if (
      parentUnit.canonicalWorkspace.projectId &&
      unit.canonicalWorkspace.projectId &&
      parentUnit.canonicalWorkspace.projectId !== unit.canonicalWorkspace.projectId
    ) {
      return false;
    }
    return true;
  };

  const resolveRootId = (unitId: string): string => {
    let currId = unitId;
    const visited = new Set<string>([currId]);
    while (true) {
      const unit = canonicalUnits.get(currId);
      if (!unit || !isDelegatedChildUnit(unit)) return currId;
      const rawParent = unit.parentWorkspaceId;
      if (!rawParent) return currId;
      const mappedParent = aliasToCanonicalId.get(rawParent) ?? rawParent;
      if (!canonicalUnits.has(mappedParent) || visited.has(mappedParent)) {
        return currId;
      }
      visited.add(mappedParent);
      currId = mappedParent;
    }
  };

  const childrenByRootId = new Map<string, LoadedUnit[]>();
  const rootUnits: LoadedUnit[] = [];

  for (const unit of canonicalUnits.values()) {
    const rootId = resolveRootId(unit.unitKey);
    if (rootId === unit.unitKey) {
      rootUnits.push(unit);
    } else {
      const list = childrenByRootId.get(rootId) ?? [];
      list.push(unit);
      childrenByRootId.set(rootId, list);
    }
  }

  // Build workspaceId -> branchName and projectId lookups for subagent pills & cross-repo filtering.
  const workspaceBranchById = new Map<string, string>();
  const workspaceProjectIdById = new Map<string, string>();
  for (const unit of canonicalUnits.values()) {
    for (const member of unit.mergedWorkspaces) {
      workspaceBranchById.set(member.id, unit.branchName);
      if (member.projectId) workspaceProjectIdById.set(member.id, member.projectId);
    }
  }
  for (const ws of workspaces) {
    if (!workspaceBranchById.has(ws.id) && (ws.name || ws.title)) {
      workspaceBranchById.set(ws.id, ws.name || ws.title || "");
    }
    if (ws.projectId && !workspaceProjectIdById.has(ws.id)) {
      workspaceProjectIdById.set(ws.id, ws.projectId);
    }
  }

  // Step 3: Build strictly one InboxProjectItem per root brief/project, aggregating any children.
  for (const root of rootUnits) {
    const children = childrenByRootId.get(root.unitKey) ?? [];
    const branch = root.payload.branch;
    const baseSummary = root.payload.summary;

    let runningAgentsCount = root.runningAgentsCount;
    let runningSubagentsCount = root.runningSubagentsCount;
    let pendingPermissionsCount = root.pendingPermissionsCount;
    let errorAgentsCount = root.errorAgentsCount;
    let screenshotProofCount = root.screenshotProofCount;
    let openWaitingApprovals = root.openWaitingApprovals;
    let anyNeedsInputStatus = root.anyNeedsInputStatus;
    let anyFailedStatus = root.anyFailedStatus;
    let anyChildRunning = false;
    let parseError = root.payload.parseError;
    let activityAt = root.activityAt;
    let pendingItemSummary = root.pendingItemSummary;
    const activeAgentTitles = [...root.activeAgentTitles];

    let totalOpenQuestions = baseSummary.openQuestions;
    let totalFailedDeliveries = baseSummary.failedDeliveries;
    let totalNeedsCallDecisions = baseSummary.needsCallDecisions;
    let totalDriftedDecisions = baseSummary.driftedDecisions;

    const mergedAgentsById = new Map<string, InboxAgentRef>();
    for (const a of root.inboxAgents) {
      mergedAgentsById.set(a.id, a);
    }

    const childWorkspaces: InboxChildWorkspace[] = [];
    for (const child of children) {
      const cSum = child.payload.summary;
      totalOpenQuestions += cSum.openQuestions;
      totalFailedDeliveries += cSum.failedDeliveries;
      totalNeedsCallDecisions += cSum.needsCallDecisions;
      totalDriftedDecisions += cSum.driftedDecisions;
      pendingPermissionsCount += child.pendingPermissionsCount;
      errorAgentsCount += child.errorAgentsCount;
      screenshotProofCount += child.screenshotProofCount;
      openWaitingApprovals += child.openWaitingApprovals;
      if (child.anyNeedsInputStatus) anyNeedsInputStatus = true;
      if (child.anyFailedStatus) anyFailedStatus = true;
      if (!parseError && child.payload.parseError) parseError = child.payload.parseError;
      if (child.activityAt && (!activityAt || child.activityAt > activityAt)) {
        activityAt = child.activityAt;
      }
      if (!pendingItemSummary && child.pendingItemSummary) {
        pendingItemSummary = `${child.branchName}: ${child.pendingItemSummary}`;
      }

      if (child.isLiveRunning) {
        anyChildRunning = true;
        runningAgentsCount += Math.max(child.runningAgentsCount, 1);
        runningSubagentsCount += Math.max(child.runningSubagentsCount, child.runningAgentsCount, 1);
        for (const t of child.activeAgentTitles) {
          if (activeAgentTitles.length < 3 && !activeAgentTitles.includes(t)) {
            activeAgentTitles.push(t);
          }
        }
      }

      // Only surface a child worktree chip if it actually has pending items needing attention;
      // otherwise child worktrees roll silently into the parent project's live build/subagent count.
      if (cSum.openQuestions > 0 || cSum.needsCallDecisions > 0 || cSum.driftedDecisions > 0) {
        childWorkspaces.push({
          workspaceId: child.canonicalWorkspace.id,
          title: child.payload.branch?.title ?? child.workspaceName,
          branchName: child.branchName,
          repoName: child.repoName,
          isRunning: child.isLiveRunning,
          openQuestions: cSum.openQuestions,
          needsCallDecisions: cSum.needsCallDecisions,
          driftedDecisions: cSum.driftedDecisions,
          primaryAgentId: child.primaryAgent?.id ?? null,
          primaryAgentTitle: child.primaryAgent?.title ?? null,
        });
      }
    }

    childWorkspaces.sort((a, b) => {
      const runDiff = (b.isRunning ? 1 : 0) - (a.isRunning ? 1 : 0);
      if (runDiff !== 0) return runDiff;
      const attnA = a.openQuestions + a.needsCallDecisions + a.driftedDecisions;
      const attnB = b.openQuestions + b.needsCallDecisions + b.driftedDecisions;
      return attnB - attnA;
    });

    const summary: BriefSummary = {
      ...baseSummary,
      openQuestions: totalOpenQuestions,
      failedDeliveries: totalFailedDeliveries,
      needsCallDecisions: totalNeedsCallDecisions,
      driftedDecisions: totalDriftedDecisions,
    };

    const isLiveRunning = root.isLiveRunning || anyChildRunning;
    const isSubagentDriven =
      root.isSubagentDriven || anyChildRunning || runningSubagentsCount > 0 || runningAgentsCount >= 2;

    const allBuilt =
      summary.hasBrief &&
      summary.totalActiveDecisions > 0 &&
      summary.builtDecisions === summary.totalActiveDecisions;
    const grill = branch?.grillSession ?? null;
    const grillActive = grill?.status === "active";
    const grillReadyToLock = grill?.status === "ready_to_lock";

    let status: ProjectDeliveryStatus;
    let statusLabel: string;

    if (
      summary.openQuestions > 0 ||
      summary.failedDeliveries > 0 ||
      summary.needsCallDecisions > 0 ||
      pendingPermissionsCount > 0 ||
      grillReadyToLock ||
      anyNeedsInputStatus
    ) {
      status = "needs_input";
      statusLabel =
        pendingPermissionsCount > 0
          ? "Needs permission"
          : summary.openQuestions > 0
            ? grillActive
              ? `Grill R${grill.round} · ${summary.openQuestions} Q`
              : openWaitingApprovals > 0
                ? `Waiting on you · ${summary.openQuestions}`
                : `${summary.openQuestions} open Q`
            : grillReadyToLock
              ? "Grill ready to lock"
              : summary.failedDeliveries > 0
                ? "Reply failed"
                : "Needs call";
    } else if (
      Boolean(parseError) ||
      summary.driftedDecisions > 0 ||
      errorAgentsCount > 0 ||
      anyFailedStatus
    ) {
      status = "blocked";
      statusLabel = parseError
        ? "Brief error"
        : summary.driftedDecisions > 0
          ? `${summary.driftedDecisions} drifted`
          : "Agent error";
    } else if (isLiveRunning) {
      status = "building";
      statusLabel = grillActive
        ? `Grilling R${grill.round}`
        : isSubagentDriven
          ? runningSubagentsCount > 0
            ? `Building · ${runningSubagentsCount} subagent${runningSubagentsCount === 1 ? "" : "s"}`
            : `Building · ${runningAgentsCount} agents`
          : "Building";
    } else if (branch?.stage === "done") {
      status = "done";
      statusLabel = "Done";
    } else if (branch?.stage === "ready_to_test" || allBuilt) {
      status = "ready_to_test";
      statusLabel = "Ready to test";
    } else if (branch?.stage === "building") {
      status = "building";
      statusLabel = "Building";
    } else if (summary.hasBrief) {
      status = "in_progress";
      statusLabel = grillActive
        ? `Grill R${grill.round}`
        : summary.builtDecisions > 0
          ? "In progress"
          : "Planned";
    } else {
      status = "no_brief";
      statusLabel = "No brief";
    }

    const latestUpdate = branch?.updates?.[0] ?? null;
    const latestAgentTitle =
      root.wsAgents
        .slice()
        .sort((a, b) => b.agent.updatedAt.localeCompare(a.agent.updatedAt))[0]
        ?.agent.title?.trim() ?? null;

    const impactSummary =
      branch?.impactSummary?.trim() ||
      branch?.summary?.trim() ||
      (isLiveRunning && activeAgentTitles[0]
        ? `Active task: ${activeAgentTitles[0]}`
        : latestAgentTitle
          ? `Recent session: ${latestAgentTitle}`
          : "No Shared Brief yet. Open workspace to sync.");

    // If a top-level project card has no non-parented main agent (e.g., cross-repo workspace
    // spawned by an agent in another repo), promote its own non-background agent as primary.
    if (mergedAgentsById.size === 0) {
      const promoted = root.wsAgents
        .filter(
          (entry) =>
            !entry.agent.background &&
            !(entry.agent.title?.startsWith("[Advisor]") ?? false) &&
            entry.agent.labels?.["brief/readonly"] !== "true",
        )
        .slice()
        .sort((a, b) => (b.agent.lastUserMessageAt ?? b.agent.updatedAt).localeCompare(
          a.agent.lastUserMessageAt ?? a.agent.updatedAt,
        ));
      for (const { agent } of promoted.slice(0, 6)) {
        mergedAgentsById.set(agent.id, {
          id: agent.id,
          title: agent.title?.trim() || agent.provider,
          provider: agent.provider,
          status: agent.status,
          isRunning: agent.status === "running" || agent.status === "initializing",
        });
      }
    }

    const mergedAgents = Array.from(mergedAgentsById.values()).slice(0, 6);
    const primaryAgent = root.primaryAgent ?? mergedAgents[0] ?? null;
    const primaryAgentObj = primaryAgent
      ? root.wsAgents.find((e) => e.agent.id === primaryAgent.id)?.agent ??
        agentEntries.find((e) => e.agent.id === primaryAgent.id)?.agent ??
        null
      : null;
    const primaryAgentContextPercent = getAgentContextPercent(primaryAgentObj);

    // Collect every delegated subagent belonging to this project (same workspace, rolled-up
    // child worktrees, or spawned within the same repo/project by one of this project's main agents).
    const projectWorkspaceIds = new Set<string>();
    const projectMainAgentIds = new Set<string>();
    const projectTrackedSubagents = [...root.trackedSubagents];
    for (const m of root.mergedWorkspaces) projectWorkspaceIds.add(m.id);
    for (const a of mergedAgents) projectMainAgentIds.add(a.id);
    for (const child of children) {
      for (const m of child.mergedWorkspaces) projectWorkspaceIds.add(m.id);
      projectTrackedSubagents.push(...child.trackedSubagents);
    }
    const projectSubagents = collectProjectSubagents({
      allAgents: agentEntries,
      projectWorkspaceIds: root.siblingBriefsCount > 1 ? new Set<string>() : projectWorkspaceIds,
      projectMainAgentIds,
      projectId: root.canonicalWorkspace.projectId ?? null,
      workspaceProjectIdById,
      rootBranchName: root.branchName,
      workspaceBranchById,
      trackedSubagents: projectTrackedSubagents,
    });

    const shareCopy = branch ? buildProjectShareCopy(branch) : null;
    const overview = branch
      ? (deriveMapVisualFromArchitecture(branch.architecture) ?? undefined)
      : undefined;
    const partLabels = branch ? branch.architecture.nodes.map((n) => n.label) : [];
    const summaryText = branch ? resolveBriefPurpose(branch) || undefined : undefined;

    projects.push({
      workspaceId: root.canonicalWorkspace.id,
      briefId: root.briefId,
      workspaceName: root.workspaceName,
      projectName:
        root.canonicalWorkspace.projectCustomName ||
        root.canonicalWorkspace.projectDisplayName ||
        root.repoName,
      hostId: selfHost.id,
      hostLabel: selfHost.label,
      repoName: root.repoName,
      branchName: root.branchName,
      title: branch?.title ?? root.workspaceName,
      summaryText,
      impactSummary,
      oneLiner: shareCopy?.oneLiner,
      releaseBlurb: shareCopy?.releaseBlurb,
      qaHandoff: branch?.qaHandoff,
      partLabels,
      overview,
      status,
      statusLabel,
      isBuilding: isLiveRunning || status === "building",
      isSubagentDriven,
      runningAgentsCount,
      runningSubagentsCount,
      activeAgentTitles,
      primaryAgentId: primaryAgent?.id ?? null,
      primaryAgentTitle: primaryAgent?.title ?? null,
      primaryAgentContextPercent,
      siblingBriefsCount: root.siblingBriefsCount,
      agents: mergedAgents,
      subagents: projectSubagents,
      childWorkspaces,
      mergedWorkspacesCount: root.mergedWorkspaces.length + children.length,
      grillStatus: grill?.status ?? null,
      grillRound: grill?.round ?? null,
      pendingPermissionsCount,
      screenshotProofCount,
      explicitStage: branch?.stage ?? null,
      pendingItemSummary,
      latestUpdateSummary: latestUpdate?.summary ?? null,
      latestUpdateAt: latestUpdate?.at ?? null,
      activityAt,
      summary,
    });

    if (
      summary.driftedDecisions > 0 ||
      summary.needsCallDecisions > 0 ||
      summary.isStale ||
      Boolean(parseError)
    ) {
      attentionWorkspaces.push({
        workspaceId: root.canonicalWorkspace.id,
        workspaceName: root.workspaceName,
        repoName: root.repoName,
        branchName: root.branchName,
        summary,
      });
    }
  }

  openQuestions.sort((a, b) => compareQuestionsInOrder(a.question, b.question));
  readyGrills.sort((a, b) => b.grill.startedAt.localeCompare(a.grill.startedAt));
  qaReadyItems.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  pendingDecisions.sort((a, b) => {
    const prioA = a.decision.status === "needs_call" ? 0 : 1;
    const prioB = b.decision.status === "needs_call" ? 0 : 1;
    if (prioA !== prioB) return prioA - prioB;
    return b.decision.updatedAt.localeCompare(a.decision.updatedAt);
  });
  failedDeliveries.sort((a, b) => compareQuestionsInOrder(a.question, b.question));
  projects.sort((a, b) => {
    const prioDiff = PROJECT_STATUS_PRIORITY[a.status] - PROJECT_STATUS_PRIORITY[b.status];
    if (prioDiff !== 0) return prioDiff;
    return (b.activityAt ?? "").localeCompare(a.activityAt ?? "");
  });
  attentionWorkspaces.sort((a, b) => {
    const scoreA =
      (a.summary.parseError ? 100 : 0) +
      a.summary.driftedDecisions * 10 +
      a.summary.needsCallDecisions * 5 +
      (a.summary.isStale ? 1 : 0);
    const scoreB =
      (b.summary.parseError ? 100 : 0) +
      b.summary.driftedDecisions * 10 +
      b.summary.needsCallDecisions * 5 +
      (b.summary.isStale ? 1 : 0);
    return scoreB - scoreA;
  });

  return {
    host: selfHost,
    knownHosts,
    projects,
    openQuestions,
    readyGrills,
    qaReadyItems,
    pendingDecisions,
    failedDeliveries,
    attentionWorkspaces,
  };
}

export async function handleResolveQa(
  input: RpcInput<typeof resolveQaRpc>,
  paseo: PaseoServerApi,
  signal?: AbortSignal,
): Promise<RpcOutput<typeof resolveQaRpc>> {
  const cwd = await resolveWorkspaceDirectory(paseo, input.workspaceId);
  const paths = await resolveBriefPaths(cwd, signal, input.briefId);
  let briefTitle = paths.branchName;
  let ownerAgentId: string | undefined;

  await withFileLock(paths.branchJsonPath, async () => {
    const readRes = await readBranchBriefSafe(paths);
    if (readRes.status === "invalid") {
      throw new Error(readRes.error);
    }
    if (!readRes.brief) {
      throw new Error("No branch brief exists for this workspace yet.");
    }
    const existing = readRes.brief;
    briefTitle = existing.title;
    ownerAgentId = getBriefOwnerAgentId(existing, paths.briefId) ?? undefined;
    const now = new Date().toISOString();
    const prevQa = existing.qaHandoff;
    const nextQa = {
      status: input.status,
      env: prevQa?.env ?? "dev",
      branch: prevQa?.branch,
      url: prevQa?.url,
      featureFlag: prevQa?.featureFlag,
      gatedTo: prevQa?.gatedTo,
      prUrl: prevQa?.prUrl,
      testSteps: prevQa?.testSteps ?? [],
      notes: prevQa?.notes,
      flaggedAt: prevQa?.flaggedAt ?? existing.updatedAt,
      resolvedAt: input.status === "ready" ? undefined : now,
      resolutionNote: input.note?.trim() || undefined,
    };

    const nextStage =
      input.status === "passed"
        ? "done"
        : input.status === "issues_found"
          ? "building"
          : "ready_to_test";

    const summary =
      input.status === "passed"
        ? "Dev QA passed — marked done."
        : input.status === "issues_found"
          ? `Dev QA found issues${input.note?.trim() ? `: ${input.note.trim()}` : "."}`
          : "Re-flagged for Dev QA.";

    await saveBranchBrief(
      cwd,
      {
        ...existing,
        stage: nextStage,
        qaHandoff: nextQa,
        updates: prependBriefUpdate(existing.updates ?? [], {
          at: now,
          by: "User",
          kind: input.status === "ready" ? "qa_flagged" : "qa_resolved",
          summary,
          targetDecisionIds: [],
          targetNodeIds: [],
        }),
        lastSeenByUserAt: now,
        updatedAt: now,
        updatedByAgentTitle: "User",
      },
      { briefId: paths.briefId, advanceVerifiedCommit: false, signal },
    );
  });

  let notifiedAgentId: string | null = null;
  if (input.notifyAgent && input.status !== "ready") {
    const targetId = await pickWorkspaceBuilderAgentId(paseo, input.workspaceId, ownerAgentId);
    if (targetId) {
      const promptLines =
        input.status === "passed"
          ? [
              `Shared Brief Dev QA update on "${briefTitle}": PASSED.`,
              ...(input.note?.trim() ? [`User note: ${input.note.trim()}`] : []),
              "The user verified this on dev and marked QA passed. Proceed with any follow-up rollout/cleanup steps and keep the Shared Brief updated.",
            ]
          : [
              `Shared Brief Dev QA update on "${briefTitle}": ISSUES FOUND during functional testing on dev.`,
              ...(input.note?.trim() ? [`QA feedback: ${input.note.trim()}`] : []),
              "Investigate and fix the QA issue, verify locally, merge the fix to dev (still gated for the user's account), and re-flag `qaHandoff: { status: \"ready\" }` on the Shared Brief.",
            ];
      try {
        await paseo.agents.ref(targetId).send(promptLines.join("\n"));
        notifiedAgentId = targetId;
      } catch {
        // Best-effort agent notification.
      }
    }
  }

  const brief = await loadWorkspaceBriefWithAgent(paseo, input.workspaceId, cwd, signal, {
    briefId: paths.briefId,
  });
  return {
    brief,
    status: input.status,
    notifiedAgentId,
    note:
      input.status === "passed"
        ? "Marked Dev QA passed."
        : input.status === "issues_found"
          ? notifiedAgentId
            ? "Sent QA feedback to agent."
            : "Recorded QA feedback."
          : "Flagged for Dev QA.",
  };
}

export async function handleSetProjectStage(
  input: RpcInput<typeof setProjectStageRpc>,
  paseo: PaseoServerApi,
  signal?: AbortSignal,
): Promise<RpcOutput<typeof setProjectStageRpc>> {
  const cwd = await resolveWorkspaceDirectory(paseo, input.workspaceId);
  const paths = await resolveBriefPaths(cwd, signal, input.briefId);

  await withFileLock(paths.branchJsonPath, async () => {
    const readRes = await readBranchBriefSafe(paths);
    if (readRes.status === "invalid") {
      throw new Error(readRes.error);
    }
    if (!readRes.brief) {
      throw new Error("No branch brief exists for this workspace yet.");
    }
    const existing = readRes.brief;
    const now = new Date().toISOString();
    const label =
      input.stage === "done"
        ? "Done"
        : input.stage === "ready_to_test"
          ? "Ready to test"
          : input.stage === "building"
            ? "Building"
            : "Planning";

    await saveBranchBrief(
      cwd,
      {
        ...existing,
        stage: input.stage,
        updates: prependBriefUpdate(existing.updates ?? [], {
          at: now,
          by: "User",
          kind: "brief_synced",
          summary: `Project marked ${label}.`,
          targetDecisionIds: [],
          targetNodeIds: [],
        }),
        lastSeenByUserAt: now,
        updatedAt: now,
        updatedByAgentTitle: "User",
      },
      { briefId: paths.briefId, advanceVerifiedCommit: false, signal },
    );
  });

  const brief = await loadWorkspaceBriefWithAgent(paseo, input.workspaceId, cwd, signal, {
    briefId: paths.briefId,
  });
  return {
    brief,
    stage: input.stage,
    note: `Project marked ${input.stage.replaceAll("_", " ")}.`,
  };
}

export async function handleMarkSeen(
  { workspaceId, briefId }: RpcInput<typeof markSeenRpc>,
  paseo: PaseoServerApi,
  signal?: AbortSignal,
): Promise<RpcOutput<typeof markSeenRpc>> {
  const cwd = await resolveWorkspaceDirectory(paseo, workspaceId);
  const paths = await resolveBriefPaths(cwd, signal, briefId);
  const seenAt = new Date().toISOString();

  await withFileLock(paths.branchJsonPath, async () => {
    const readRes = await readBranchBriefSafe(paths);
    if (!readRes.brief) return;
    await saveBranchBrief(
      cwd,
      {
        ...readRes.brief,
        lastSeenByUserAt: seenAt,
      },
      { briefId: paths.briefId, advanceVerifiedCommit: false, preserveUpdatedAt: true, signal },
    );
  });

  return { seenAt };
}

export async function handleAnswerQuestion(
  input: RpcInput<typeof answerQuestionRpc>,
  paseo: PaseoServerApi,
  signal?: AbortSignal,
): Promise<RpcOutput<typeof answerQuestionRpc>> {
  const cwd = await resolveWorkspaceDirectory(paseo, input.workspaceId);
  const paths = await resolveBriefPaths(cwd, signal, input.briefId);

  // Step 1 (under lock): validate and persist the user's answer + updated decision text immediately.
  const prepared = await withFileLock(paths.branchJsonPath, async () => {
    const readRes = await readBranchBriefSafe(paths);
    if (readRes.status === "invalid") {
      throw new Error(readRes.error);
    }
    if (!readRes.brief) {
      throw new Error("No branch brief exists for this workspace.");
    }

    const existing = readRes.brief;
    const qIdx = existing.questions.findIndex((q) => q.id === input.questionId);
    if (qIdx < 0) {
      throw new Error(`Question "${input.questionId}" was not found.`);
    }

    const question = existing.questions[qIdx];
    const isRetry =
      input.retryDelivery &&
      question.status === "answered" &&
      question.deliveryStatus === "failed";

    if (question.status !== "open" && !isRetry) {
      throw new Error(`Question "${input.questionId}" is already ${question.status}.`);
    }

    const now = new Date().toISOString();
    const attachedImages = input.images ?? [];
    let selectedOption = input.optionId
      ? question.options.find((opt) => opt.id === input.optionId)
      : undefined;
    let note = input.note?.trim() || undefined;

    if (isRetry && question.answer) {
      selectedOption = question.answer.optionId
        ? question.options.find((opt) => opt.id === question.answer?.optionId)
        : undefined;
      note = question.answer.note;
    } else if (!selectedOption && !note && attachedImages.length === 0) {
      throw new Error("Select an option, enter a note, or attach an image before submitting.");
    }

    const savedImagePaths = isRetry
      ? (question.answer?.imagePaths ?? [])
      : await persistAnswerImages(paths.briefRoot, question.id, attachedImages);

    const answerSummary = [
      selectedOption
        ? `${selectedOption.id}: ${selectedOption.label} (${selectedOption.summary})`
        : null,
      note ? `Note: ${note}` : null,
      savedImagePaths.length > 0
        ? `Attached ${savedImagePaths.length} image${savedImagePaths.length === 1 ? "" : "s"} (${savedImagePaths.join(", ")})`
        : null,
    ]
      .filter(Boolean)
      .join(" | ");

    // New plain-English decision text reflecting the user's choice immediately.
    const nextDecisionText = selectedOption
      ? note
        ? `${selectedOption.summary} (${note})`
        : selectedOption.summary
      : (note ?? `User attached ${savedImagePaths.length} reference image(s).`);

    const nextQuestions = [...existing.questions];
    nextQuestions[qIdx] = {
      ...question,
      status: "answered",
      answer: isRetry
        ? question.answer
        : {
            optionId: selectedOption?.id,
            optionLabel: selectedOption?.label,
            note,
            imagePaths: savedImagePaths.length > 0 ? savedImagePaths : undefined,
            answeredAt: now,
          },
      deliveryStatus: input.sendToAgent ? "pending" : "saved_only",
      deliveryError: undefined,
    };

    const isOperationalCard = question.kind === "approval" || question.kind === "action";

    const nextDecisions = isRetry
      ? existing.decisions
      : existing.decisions.map((dec) => {
          if (!question.affectedDecisionIds.includes(dec.id) || dec.status === "superseded") {
            return dec;
          }
          if (isOperationalCard) {
            return {
              ...dec,
              status: dec.status === "needs_call" ? (dec.statusBeforeCall ?? "agreed") : dec.status,
              statusBeforeCall: undefined,
              driftNote: dec.driftNote?.startsWith(`${question.id}:`) ? undefined : dec.driftNote,
              history: [
                ...dec.history,
                {
                  at: now,
                  by: "User",
                  action: "resolved_question" as const,
                  previousStatus: dec.status,
                  note: `${question.id} (${question.kind}): ${answerSummary}`,
                },
              ],
              updatedAt: now,
              updatedByAgentTitle: "User",
            };
          }
          return {
            ...dec,
            decision: nextDecisionText,
            status: "agreed" as const,
            statusBeforeCall: undefined,
            // Unlock one clean STE rewrite by the agent after receiving this answer.
            pendingRewriteForQuestionId: question.id,
            driftNote: undefined,
            history: [
              ...dec.history,
              {
                at: now,
                by: "User",
                action: "resolved_question" as const,
                previousStatus: dec.status,
                previousDecision: dec.decision,
                note: `${question.id}: ${answerSummary}`,
              },
            ],
            updatedAt: now,
            updatedByAgentTitle: "User",
          };
        });

    await saveBranchBrief(
      cwd,
      {
        ...existing,
        decisions: nextDecisions,
        questions: nextQuestions,
        updates: isRetry
          ? existing.updates
          : prependBriefUpdate(existing.updates ?? [], {
              at: now,
              by: "User",
              kind: "question_answered",
              summary: `Answered ${question.id}: ${selectedOption ? selectedOption.label : (note ?? "updated")}`,
              targetDecisionIds: question.affectedDecisionIds,
              targetNodeIds: question.affectedNodeIds,
            }),
        lastSeenByUserAt: now,
        updatedAt: now,
        updatedByAgentTitle: "User",
      },
      { briefId: paths.briefId, paths, skipHtml: true, advanceVerifiedCommit: false, signal },
    );

    const activeGrillRound =
      existing.grillSession?.status === "active" ? existing.grillSession.round : null;
    const remainingOpenQuestions = nextQuestions.filter((q) => q.status === "open").length;
    const ownerAgentId = getBriefOwnerAgentId(existing, paths.briefId) ?? undefined;
    return { question, answerSummary, activeGrillRound, remainingOpenQuestions, ownerAgentId };
  });

  // Step 2 (OUTSIDE the file lock): deliver reply to the asking agent via Paseo.
  let deliveryStatus: "delivered" | "failed" | "saved_only" = "saved_only";
  let deliveryError: string | undefined;
  let deliveredToAgentId: string | null = null;
  let deliveryNote = "Decision saved to Shared Brief.";
  let deliveryOk = true;
  let compacted = false;

  if (input.sendToAgent) {
    const preferredId = input.targetAgentId ?? prepared.question.askedByAgentId ?? prepared.ownerAgentId;
    const target = await resolveTargetAgentForReply(paseo, input.workspaceId, cwd, preferredId);

    if (!target.id) {
      deliveryStatus = "failed";
      deliveryError = target.reason;
      deliveryOk = false;
      deliveryNote = `Decision saved, reply not delivered: ${target.reason}`;
    } else {
      let compactNoteSuffix = "";
      let compactContextHint: string | null = null;
      if (input.compactBeforeSend) {
        const threshold = input.compactThresholdPercent ?? 25;
        const compactRes = await maybeCompactAgentBeforeSend(paseo, target.id, threshold);
        if (compactRes.compacted) {
          compacted = true;
          compactNoteSuffix = ` (compacted from ${compactRes.percent}% context first)`;
          compactContextHint = `Context was just compacted (was ${compactRes.percent}%). Call brief_get if you need the full Shared Brief before acting.`;
        } else if (compactRes.skippedReason === "agent_busy") {
          compactNoteSuffix = " (skipped compact: agent busy)";
        } else if (compactRes.skippedReason === "compact_failed") {
          compactNoteSuffix = " (compact skipped on error, reply still sent)";
        }
      }

      const isOperationalCard =
        prepared.question.kind === "approval" || prepared.question.kind === "action";
      const commandsBlock =
        isOperationalCard && (prepared.question.commands?.length ?? 0) > 0
          ? `Commands on this card:\n${prepared.question.commands
              .map((c) => `- ${c.label}:\n${c.command}`)
              .join("\n")}`
          : null;
      const promptLines = [
        compactContextHint,
        `Shared Brief ${isOperationalCard ? prepared.question.kind : "decision"} on ${prepared.question.id} ("${prepared.question.title}"):`,
        `Choice: ${prepared.answerSummary}`,
        commandsBlock,
        !isOperationalCard && prepared.question.affectedDecisionIds.length > 0
          ? `Affected decisions (${prepared.question.affectedDecisionIds.join(", ")}) were updated to this choice and unlocked for one clean STE refinement if needed.`
          : null,
        prepared.activeGrillRound !== null
          ? prepared.remainingOpenQuestions > 0
            ? `Grill-with-docs Round ${prepared.activeGrillRound} is active (${prepared.remainingOpenQuestions} open question(s) remain). Update the diagram, settled decisions, GLOSSARY.md, and any warranted docs/adr/ ADRs if needed.`
            : `Grill-with-docs Round ${prepared.activeGrillRound} is now answered. Update the diagram and lock settled decisions as "agreed" via brief_update_branch, update GLOSSARY.md inline for resolved terms, and write/update docs/adr/ ADRs for qualifying tradeoffs (preserving existing ADRs). Then post the next frontier round with brief_ask_question (increment grillSession.round) OR set grillSession.status: "ready_to_lock" if the frontier is empty. Keep your chat reply to one line.`
          : "Proceed with this decision and keep the Shared Brief updated.",
      ].filter(Boolean);

      try {
        const sendImages = (input.images ?? []).map(({ data, mimeType }) => ({ data, mimeType }));
        await paseo.agents.ref(target.id).send(
          promptLines.join("\n"),
          sendImages.length > 0 ? { images: sendImages } : undefined,
        );
        deliveryStatus = "delivered";
        deliveredToAgentId = target.id;
        deliveryNote = `${
          target.usedFallback
            ? "Decision locked and sent to the workspace main agent"
            : "Decision locked and sent to the asking agent"
        }${compactNoteSuffix}.`;
        deliveryOk = true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        deliveryStatus = "failed";
        deliveryError = message;
        deliveryNote = `Decision saved, delivery failed: ${message}`;
        deliveryOk = false;
      }
    }

    // Step 3 (brief lock): record delivery outcome.
    await withFileLock(paths.branchJsonPath, async () => {
      const latest = await readBranchBriefSafe(paths);
      if (!latest.brief) return;
      const idx = latest.brief.questions.findIndex((q) => q.id === input.questionId);
      if (idx < 0) return;
      const updatedQuestions = [...latest.brief.questions];
      updatedQuestions[idx] = {
        ...updatedQuestions[idx],
        deliveryStatus,
        deliveryError,
        deliveredToAgentId: deliveredToAgentId ?? undefined,
      };
      await saveBranchBrief(
        cwd,
        {
          ...latest.brief,
          questions: updatedQuestions,
        },
        {
          briefId: paths.briefId,
          paths,
          skipHtml: true,
          advanceVerifiedCommit: false,
          preserveUpdatedAt: true,
          signal,
        },
      );
    });
  }

  const brief = await loadWorkspaceBriefWithAgent(paseo, input.workspaceId, cwd, signal, {
    briefId: paths.briefId,
  });
  return {
    brief,
    deliveryOk,
    deliveredToAgentId,
    deliveryNote,
    compacted,
  };
}

export async function handleCloseQuestion(
  input: RpcInput<typeof closeQuestionRpc>,
  paseo: PaseoServerApi,
  signal?: AbortSignal,
): Promise<RpcOutput<typeof closeQuestionRpc>> {
  const cwd = await resolveWorkspaceDirectory(paseo, input.workspaceId);
  const paths = await resolveBriefPaths(cwd, signal, input.briefId);

  const closedTitle = await withFileLock(paths.branchJsonPath, async () => {
    const readRes = await readBranchBriefSafe(paths);
    if (readRes.status === "invalid") {
      throw new Error(readRes.error);
    }
    if (!readRes.brief) {
      throw new Error("No branch brief exists for this workspace.");
    }

    const existing = readRes.brief;
    const idx = existing.questions.findIndex((q) => q.id === input.questionId);
    if (idx < 0) {
      throw new Error(`Question "${input.questionId}" was not found.`);
    }

    const target = existing.questions[idx];
    const now = new Date().toISOString();
    const nextQuestions = [...existing.questions];
    nextQuestions[idx] = {
      ...target,
      status: "closed",
      closedReason: input.reason.trim() || "Completed by user",
      closedAt: now,
    };

    const nextDecisions = existing.decisions.map((dec) => {
      if (!target.affectedDecisionIds.includes(dec.id) || dec.status !== "needs_call") {
        return dec;
      }
      return {
        ...dec,
        status: dec.statusBeforeCall ?? ("agreed" as const),
        statusBeforeCall: undefined,
        driftNote: dec.driftNote?.startsWith(`${target.id}:`) ? undefined : dec.driftNote,
        updatedAt: now,
        updatedByAgentTitle: "User",
      };
    });

    await saveBranchBrief(
      cwd,
      {
        ...existing,
        decisions: nextDecisions,
        questions: nextQuestions,
        updates: prependBriefUpdate(existing.updates ?? [], {
          at: now,
          by: "User",
          kind: "question_closed",
          summary: `Closed ${target.id} (${target.title}): ${input.reason.trim() || "Completed by user"}`,
          targetDecisionIds: target.affectedDecisionIds,
          targetNodeIds: target.affectedNodeIds,
        }),
        lastSeenByUserAt: now,
        updatedAt: now,
        updatedByAgentTitle: "User",
      },
      { briefId: paths.briefId, advanceVerifiedCommit: false, signal },
    );

    return `${target.id} closed.`;
  });

  const brief = await loadWorkspaceBriefWithAgent(paseo, input.workspaceId, cwd, signal, {
    briefId: paths.briefId,
  });
  return {
    brief,
    note: closedTitle,
  };
}

export async function handleUpdateDecisionStatus(
  input: RpcInput<typeof updateDecisionStatusRpc>,
  paseo: PaseoServerApi,
  signal?: AbortSignal,
): Promise<RpcOutput<typeof updateDecisionStatusRpc>> {
  const cwd = await resolveWorkspaceDirectory(paseo, input.workspaceId);
  const paths = await resolveBriefPaths(cwd, signal, input.briefId);

  const savedDecision = await withFileLock(paths.branchJsonPath, async () => {
    const readRes = await readBranchBriefSafe(paths);
    if (readRes.status === "invalid") {
      throw new Error(readRes.error);
    }
    if (!readRes.brief) {
      throw new Error("No branch brief exists for this workspace.");
    }

    const existing = readRes.brief;
    const now = new Date().toISOString();
    const idx = existing.decisions.findIndex((d) => d.id === input.decisionId);
    if (idx < 0) {
      throw new Error(`Decision "${input.decisionId}" was not found.`);
    }

    const prev = existing.decisions[idx];
    const customMessage = input.message?.trim() || undefined;
    const nextDriftNote =
      input.status === "agreed" || input.status === "built"
        ? undefined
        : (customMessage ?? input.driftNote ?? prev.driftNote);

    const nextDecisions = [...existing.decisions];
    nextDecisions[idx] = {
      ...prev,
      status: input.status,
      driftNote: nextDriftNote,
      // When the user sends a custom change note, allow the agent one clean rewrite of this decision.
      pendingRewriteForQuestionId: customMessage ? `user-note-${Date.now()}` : prev.pendingRewriteForQuestionId,
      history: [
        ...prev.history,
        {
          at: now,
          by: "User",
          action: "status_changed",
          previousStatus: prev.status,
          note: customMessage
            ? `${input.status}: ${customMessage}`
            : `User set status to ${input.status}`,
        },
      ],
      updatedAt: now,
      updatedByAgentTitle: "User",
    };

    await saveBranchBrief(
      cwd,
      {
        ...existing,
        decisions: nextDecisions,
        updates: prependBriefUpdate(existing.updates ?? [], {
          at: now,
          by: "User",
          kind: "user_note",
          summary: customMessage
            ? `Note on ${prev.id}: ${customMessage}`
            : `Set ${prev.id} to ${input.status}.`,
          targetDecisionIds: [prev.id],
          targetNodeIds: prev.affectsNodes,
        }),
        lastSeenByUserAt: now,
        updatedAt: now,
        updatedByAgentTitle: "User",
      },
      { briefId: paths.briefId, advanceVerifiedCommit: false, signal },
    );

    const ownerAgentId = getBriefOwnerAgentId(existing, paths.briefId) ?? undefined;
    return { prev, customMessage, ownerAgentId };
  });

  // Notify outside the file lock.
  let notifiedAgentId: string | null = null;
  let note = `Saved "${savedDecision.prev.id}" as ${input.status} (local only, no agent notified).`;

  if (input.notifyAgent) {
    const resolvedTarget = await resolveTargetAgentForReply(
      paseo,
      input.workspaceId,
      cwd,
      savedDecision.ownerAgentId,
    );
    const targetId = resolvedTarget.id;
    if (targetId) {
      const promptLines = [
        `Shared Brief note on ${savedDecision.prev.id} ("${savedDecision.prev.title}") [status: ${input.status}]:`,
        savedDecision.customMessage
          ? `User message: ${savedDecision.customMessage}`
          : `User set status to "${input.status}".`,
        `Current decision: ${savedDecision.prev.decision}`,
        "Address this and update the Shared Brief if the decision or architecture changes.",
      ];
      try {
        await paseo.agents.ref(targetId).send(promptLines.join("\n"));
        notifiedAgentId = targetId;
        note = savedDecision.customMessage
          ? `Sent note on ${savedDecision.prev.id} to the workspace agent.`
          : `Saved "${savedDecision.prev.id}" as ${input.status} and notified the active agent.`;
      } catch (error) {
        note = `Saved locally, but agent notify failed: ${error instanceof Error ? error.message : String(error)}`;
      }
    } else {
      note = `Saved "${savedDecision.prev.id}" locally. No workspace agent found to notify.`;
    }
  }

  const brief = await loadWorkspaceBriefWithAgent(paseo, input.workspaceId, cwd, signal, {
    briefId: paths.briefId,
  });
  return { brief, notifiedAgentId, note };
}

export async function handleOpenHtml(
  { workspaceId, briefId }: RpcInput<typeof openHtmlRpc>,
  paseo: PaseoServerApi,
  signal?: AbortSignal,
): Promise<RpcOutput<typeof openHtmlRpc>> {
  const cwd = await resolveWorkspaceDirectory(paseo, workspaceId);
  const paths = await resolveBriefPaths(cwd, signal, briefId);
  const [branchRes, repo] = await Promise.all([
    readBranchBriefSafe(paths),
    readRepoBaseline(paths),
  ]);
  const branch = branchRes.brief;
  const git = await computeGitBriefState(paths, branch, signal);
  const proofDataUrls = await buildProofDataUrlMap(paths.briefRoot, branch, repo);

  const html = renderBriefHtml({ branch, repo, git, proofDataUrls });
  await mkdir(path.dirname(paths.htmlPath), { recursive: true });
  await writeFile(paths.htmlPath, html, "utf8");

  const opener =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const openerArgs =
    process.platform === "win32" ? ["/c", "start", "", paths.htmlPath] : [paths.htmlPath];

  try {
    await execFileAsync(opener, openerArgs, { timeout: 5000, signal });
    return {
      opened: true,
      htmlPath: paths.htmlPath,
      message: `Opened ${paths.htmlPath} on host`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      opened: false,
      htmlPath: paths.htmlPath,
      message: `Saved HTML at ${paths.htmlPath}, but host open failed: ${message}`,
    };
  }
}

export async function handleExportProofPdf(
  { workspaceId, briefId, openAfterExport }: RpcInput<typeof exportProofPdfRpc>,
  paseo: PaseoServerApi,
  signal?: AbortSignal,
): Promise<RpcOutput<typeof exportProofPdfRpc>> {
  const cwd = await resolveWorkspaceDirectory(paseo, workspaceId);
  const paths = await resolveBriefPaths(cwd, signal, briefId);
  const [branchRes, repo] = await Promise.all([
    readBranchBriefSafe(paths),
    readRepoBaseline(paths),
  ]);
  const branch = branchRes.brief;
  if (!branch) {
    throw new Error("No Shared Brief found for this workspace.");
  }
  const proofDataUrls = await buildProofDataUrlMap(paths.briefRoot, branch, repo);
  return exportPrintableProofPdf({
    briefRoot: paths.briefRoot,
    branch,
    proofDataUrls,
    openAfterExport: openAfterExport ?? true,
    signal,
  });
}

export async function handleOpenExportedReport(
  { workspaceId, filePath, reveal }: RpcInput<typeof openExportedReportRpc>,
  paseo: PaseoServerApi,
  signal?: AbortSignal,
): Promise<RpcOutput<typeof openExportedReportRpc>> {
  const cwd = await resolveWorkspaceDirectory(paseo, workspaceId);
  const paths = await resolveBriefPaths(cwd, signal);
  return openExportedReportOnHost({
    briefRoot: paths.briefRoot,
    filePath,
    reveal,
    signal,
  });
}

export async function handleSubmitBatch(
  input: RpcInput<typeof submitBatchRpc>,
  paseo: PaseoServerApi,
  signal?: AbortSignal,
): Promise<RpcOutput<typeof submitBatchRpc>> {
  const questionAnswers = input.questionAnswers ?? [];
  const decisionNotes = input.decisionNotes ?? [];
  const nodeNotes = input.nodeNotes ?? [];
  const generalNote = input.generalNote?.trim() || undefined;
  const totalItems =
    questionAnswers.length + decisionNotes.length + nodeNotes.length + (generalNote ? 1 : 0);

  if (totalItems === 0) {
    throw new Error("Add at least one item before sending.");
  }

  const cwd = await resolveWorkspaceDirectory(paseo, input.workspaceId);
  const paths = await resolveBriefPaths(cwd, signal, input.briefId);

  interface PreparedQuestion {
    questionId: string;
    title: string;
    askedByAgentId?: string;
    answerSummary: string;
    affectedDecisionIds: string[];
  }
  interface PreparedDecision {
    decisionId: string;
    title: string;
    status: string;
    message: string;
    currentDecision: string;
  }
  interface PreparedNode {
    nodeId: string;
    label: string;
    role: string;
    message: string;
  }

  // Step 1 (under lock): persist all queued answers, decision notes, and update event atomically.
  const prepared = await withFileLock(paths.branchJsonPath, async () => {
    const readRes = await readBranchBriefSafe(paths);
    if (readRes.status === "invalid") {
      throw new Error(readRes.error);
    }
    if (!readRes.brief) {
      throw new Error("No branch brief exists for this workspace.");
    }

    const existing = readRes.brief;
    const now = new Date().toISOString();
    const nextQuestions = [...existing.questions];
    const nextDecisions = [...existing.decisions];
    const nodesById = new Map(existing.architecture.nodes.map((n) => [n.id, n]));

    const preparedQuestions: PreparedQuestion[] = [];
    const preparedDecisions: PreparedDecision[] = [];
    const preparedNodes: PreparedNode[] = [];
    const touchedDecisionIds = new Set<string>();
    const touchedNodeIds = new Set<string>();

    // Apply queued question answers.
    for (const qa of questionAnswers) {
      const qIdx = nextQuestions.findIndex((q) => q.id === qa.questionId);
      if (qIdx < 0) {
        throw new Error(`Question "${qa.questionId}" was not found.`);
      }
      const question = nextQuestions[qIdx];
      if (question.status !== "open") {
        throw new Error(`Question "${qa.questionId}" is already ${question.status}.`);
      }

      const selectedOption = qa.optionId
        ? question.options.find((opt) => opt.id === qa.optionId)
        : undefined;
      const note = qa.note?.trim() || undefined;
      const qaImages = qa.images ?? [];
      if (!selectedOption && !note && qaImages.length === 0) {
        throw new Error(`Question "${qa.questionId}" needs a selected option, note, or image.`);
      }

      const savedPaths = await persistAnswerImages(paths.briefRoot, qa.questionId, qaImages);

      const answerSummary = [
        selectedOption
          ? `${selectedOption.id}: ${selectedOption.label} (${selectedOption.summary})`
          : null,
        note ? `Note: ${note}` : null,
        savedPaths.length > 0
          ? `Attached ${savedPaths.length} image${savedPaths.length === 1 ? "" : "s"} (${savedPaths.join(", ")})`
          : null,
      ]
        .filter(Boolean)
        .join(" | ");

      const nextDecisionText = selectedOption
        ? note
          ? `${selectedOption.summary} (${note})`
          : selectedOption.summary
        : (note ?? `User attached ${savedPaths.length} reference image(s).`);

      nextQuestions[qIdx] = {
        ...question,
        status: "answered",
        answer: {
          optionId: selectedOption?.id,
          optionLabel: selectedOption?.label,
          note,
          imagePaths: savedPaths.length > 0 ? savedPaths : undefined,
          answeredAt: now,
        },
        deliveryStatus: input.sendToAgent ? "pending" : "saved_only",
        deliveryError: undefined,
      };

      const isOperationalCard = question.kind === "approval" || question.kind === "action";

      for (const decId of question.affectedDecisionIds) {
        const dIdx = nextDecisions.findIndex((d) => d.id === decId);
        if (dIdx < 0 || nextDecisions[dIdx].status === "superseded") continue;
        const prev = nextDecisions[dIdx];
        if (isOperationalCard) {
          nextDecisions[dIdx] = {
            ...prev,
            status: prev.status === "needs_call" ? (prev.statusBeforeCall ?? "agreed") : prev.status,
            statusBeforeCall: undefined,
            driftNote: prev.driftNote?.startsWith(`${question.id}:`) ? undefined : prev.driftNote,
            history: [
              ...prev.history,
              {
                at: now,
                by: "User",
                action: "resolved_question",
                previousStatus: prev.status,
                note: `${question.id} (${question.kind}): ${answerSummary}`,
              },
            ],
            updatedAt: now,
            updatedByAgentTitle: "User",
          };
        } else {
          nextDecisions[dIdx] = {
            ...prev,
            decision: nextDecisionText,
            status: "agreed",
            statusBeforeCall: undefined,
            pendingRewriteForQuestionId: question.id,
            driftNote: undefined,
            history: [
              ...prev.history,
              {
                at: now,
                by: "User",
                action: "resolved_question",
                previousStatus: prev.status,
                previousDecision: prev.decision,
                note: `${question.id}: ${answerSummary}`,
              },
            ],
            updatedAt: now,
            updatedByAgentTitle: "User",
          };
        }
        touchedDecisionIds.add(decId);
      }

      for (const nodeId of question.affectedNodeIds) {
        touchedNodeIds.add(nodeId);
      }

      preparedQuestions.push({
        questionId: question.id,
        title: question.title,
        askedByAgentId: question.askedByAgentId,
        answerSummary,
        affectedDecisionIds: question.affectedDecisionIds,
      });
    }

    // Apply queued decision notes.
    for (const dn of decisionNotes) {
      const dIdx = nextDecisions.findIndex((d) => d.id === dn.decisionId);
      if (dIdx < 0) {
        throw new Error(`Decision "${dn.decisionId}" was not found.`);
      }
      const prev = nextDecisions[dIdx];
      const msg = dn.message.trim();
      const nextDriftNote =
        dn.status === "agreed" || dn.status === "built" ? undefined : msg;

      nextDecisions[dIdx] = {
        ...prev,
        status: dn.status,
        driftNote: nextDriftNote,
        pendingRewriteForQuestionId: `user-batch-${Date.now()}`,
        history: [
          ...prev.history,
          {
            at: now,
            by: "User",
            action: "status_changed",
            previousStatus: prev.status,
            note: `${dn.status}: ${msg}`,
          },
        ],
        updatedAt: now,
        updatedByAgentTitle: "User",
      };
      touchedDecisionIds.add(prev.id);
      for (const nodeId of prev.affectsNodes) touchedNodeIds.add(nodeId);

      preparedDecisions.push({
        decisionId: prev.id,
        title: prev.title,
        status: dn.status,
        message: msg,
        currentDecision: prev.decision,
      });
    }

    // Validate queued architecture node notes.
    for (const nn of nodeNotes) {
      const node = nodesById.get(nn.nodeId);
      const msg = nn.message.trim();
      touchedNodeIds.add(nn.nodeId);
      preparedNodes.push({
        nodeId: nn.nodeId,
        label: node?.label ?? nn.nodeId,
        role: node?.role ?? "",
        message: msg,
      });
    }

    const summaryBits: string[] = [];
    if (preparedQuestions.length > 0) {
      summaryBits.push(
        `answered ${preparedQuestions.map((q) => q.questionId).join(", ")}`,
      );
    }
    if (preparedDecisions.length > 0) {
      summaryBits.push(
        `noted ${preparedDecisions.map((d) => d.decisionId).join(", ")}`,
      );
    }
    if (preparedNodes.length > 0) {
      summaryBits.push(
        `noted ${preparedNodes.map((n) => n.label).join(", ")}`,
      );
    }
    if (generalNote) {
      summaryBits.push("added general note");
    }

    await saveBranchBrief(
      cwd,
      {
        ...existing,
        decisions: nextDecisions,
        questions: nextQuestions,
        updates: prependBriefUpdate(existing.updates ?? [], {
          at: now,
          by: "User",
          kind: preparedQuestions.length > 0 ? "question_answered" : "user_note",
          summary: `Sent batch (${totalItems}): ${summaryBits.join("; ")}.`,
          targetDecisionIds: Array.from(touchedDecisionIds),
          targetNodeIds: Array.from(touchedNodeIds),
        }),
        lastSeenByUserAt: now,
        updatedAt: now,
        updatedByAgentTitle: "User",
      },
      { briefId: paths.briefId, paths, skipHtml: true, advanceVerifiedCommit: false, signal },
    );

    const activeGrillRound =
      existing.grillSession?.status === "active" || existing.grillSession?.status === "ready_to_lock"
        ? existing.grillSession.round
        : null;
    const remainingOpenQuestions = nextQuestions.filter((q) => q.status === "open").length;
    const ownerAgentId = getBriefOwnerAgentId(existing, paths.briefId) ?? undefined;
    return {
      preparedQuestions,
      preparedDecisions,
      preparedNodes,
      activeGrillRound,
      remainingOpenQuestions,
      ownerAgentId,
    };
  });

  // Step 2 (OUTSIDE the file lock): deliver ONE bundled prompt per target agent.
  const notifiedAgentIds: string[] = [];
  const questionOutcomes = new Map<
    string,
    { status: "delivered" | "failed" | "saved_only"; error?: string; agentId?: string }
  >();
  let deliveryOk = true;
  const errors: string[] = [];

  let compactedCount = 0;

  if (input.sendToAgent) {
    const defaultAgentId = (
      await resolveTargetAgentForReply(paseo, input.workspaceId, cwd, prepared.ownerAgentId)
    ).id;

    // Group questions by their asking agent (fall back to default workspace agent only if unrecorded).
    const buckets = new Map<
      string,
      {
        questions: PreparedQuestion[];
        decisions: PreparedDecision[];
        nodes: PreparedNode[];
        generalNote?: string;
      }
    >();

    const getBucket = (agentId: string) => {
      let bucket = buckets.get(agentId);
      if (!bucket) {
        bucket = { questions: [], decisions: [], nodes: [] };
        buckets.set(agentId, bucket);
      }
      return bucket;
    };

    for (const q of prepared.preparedQuestions) {
      const resolved = await resolveTargetAgentForReply(
        paseo,
        input.workspaceId,
        cwd,
        q.askedByAgentId,
      );
      if (resolved.id) {
        getBucket(resolved.id).questions.push(q);
      } else if (defaultAgentId) {
        getBucket(defaultAgentId).questions.push(q);
      } else {
        deliveryOk = false;
        errors.push(`${q.questionId}: ${resolved.reason}`);
        questionOutcomes.set(q.questionId, { status: "failed", error: resolved.reason });
      }
    }

    const hasNotes =
      prepared.preparedDecisions.length > 0 ||
      prepared.preparedNodes.length > 0 ||
      Boolean(generalNote);

    if (hasNotes) {
      // If all queued questions targeted a single agent, bundle notes into that exact same message!
      const primaryTargetId =
        buckets.size === 1 ? Array.from(buckets.keys())[0] : defaultAgentId;
      if (primaryTargetId) {
        const bucket = getBucket(primaryTargetId);
        bucket.decisions.push(...prepared.preparedDecisions);
        bucket.nodes.push(...prepared.preparedNodes);
        bucket.generalNote = generalNote;
      } else {
        deliveryOk = false;
        errors.push("No workspace agent found to receive notes.");
      }
    }

    for (const [agentId, bucket] of buckets.entries()) {
      let compactHintLine: string | null = null;
      if (input.compactBeforeSend) {
        const threshold = input.compactThresholdPercent ?? 25;
        const compactRes = await maybeCompactAgentBeforeSend(paseo, agentId, threshold);
        if (compactRes.compacted) {
          compactedCount += 1;
          compactHintLine = `Context was just compacted (was ${compactRes.percent}%). Call brief_get if you need the full Shared Brief before acting.`;
        }
      }

      const lines: string[] = [
        ...(compactHintLine ? [compactHintLine, ""] : []),
        `Shared Brief batch feedback (${
          bucket.questions.length +
          bucket.decisions.length +
          bucket.nodes.length +
          (bucket.generalNote ? 1 : 0)
        } item(s)):`,
        "",
      ];

      let num = 1;
      for (const q of bucket.questions) {
        lines.push(`${num}. Question ${q.questionId} ("${q.title}"):`);
        lines.push(`   Choice: ${q.answerSummary}`);
        if (q.affectedDecisionIds.length > 0) {
          lines.push(
            `   Affected decisions (${q.affectedDecisionIds.join(", ")}) were updated and unlocked for one clean STE refinement if needed.`,
          );
        }
        num += 1;
      }

      for (const d of bucket.decisions) {
        lines.push(`${num}. Decision ${d.decisionId} ("${d.title}") [status: ${d.status}]:`);
        lines.push(`   User note: ${d.message}`);
        lines.push(`   Current decision: ${d.currentDecision}`);
        num += 1;
      }

      for (const n of bucket.nodes) {
        lines.push(`${num}. Architecture part "${n.label}" (${n.nodeId}):`);
        lines.push(`   User note: ${n.message}`);
        num += 1;
      }

      if (bucket.generalNote) {
        lines.push(`${num}. General note: ${bucket.generalNote}`);
      }

      lines.push(
        "",
        prepared.activeGrillRound !== null
          ? `Grill-with-docs session (Round ${prepared.activeGrillRound}) is active${
              prepared.remainingOpenQuestions > 0
                ? ` (${prepared.remainingOpenQuestions} open question(s) still remain)`
                : ""
            }. Update the Shared Brief diagram and lock settled decisions as "agreed" via brief_update_branch, update GLOSSARY.md inline for settled terms, and write/update docs/adr/ ADRs for qualifying tradeoffs (preserving existing ADRs). Then recompute the design tree frontier: post all next-round frontier questions with brief_ask_question (anchored to diagram affectedNodeIds) and increment grillSession.round, OR if the frontier is empty set grillSession.status: "ready_to_lock" and wait for confirmation. Keep your chat reply to one line.`
          : "Address all items above together, then update the Shared Brief (and attach screenshot proofs in `.brief/proofs/` for visual checks).",
      );

      const batchImages: Array<{ data: string; mimeType: string }> = [];
      for (const q of bucket.questions) {
        const qaMatch = questionAnswers.find((x) => x.questionId === q.questionId);
        for (const img of qaMatch?.images ?? []) {
          batchImages.push({ data: img.data, mimeType: img.mimeType });
        }
      }
      if (bucket.generalNote !== undefined || bucket.decisions.length > 0 || bucket.nodes.length > 0 || buckets.size === 1) {
        for (const img of input.images ?? []) {
          batchImages.push({ data: img.data, mimeType: img.mimeType });
        }
      }

      try {
        await paseo.agents.ref(agentId).send(
          lines.join("\n"),
          batchImages.length > 0 ? { images: batchImages.slice(0, 8) } : undefined,
        );
        notifiedAgentIds.push(agentId);
        for (const q of bucket.questions) {
          questionOutcomes.set(q.questionId, { status: "delivered", agentId });
        }
      } catch (error) {
        deliveryOk = false;
        const message = error instanceof Error ? error.message : String(error);
        errors.push(message);
        for (const q of bucket.questions) {
          questionOutcomes.set(q.questionId, { status: "failed", error: message });
        }
      }
    }

    // Step 3 (brief lock): record per-question delivery status.
    if (questionOutcomes.size > 0) {
      await withFileLock(paths.branchJsonPath, async () => {
        const latest = await readBranchBriefSafe(paths);
        if (!latest.brief) return;
        const updatedQuestions = latest.brief.questions.map((q) => {
          const outcome = questionOutcomes.get(q.id);
          if (!outcome) return q;
          return {
            ...q,
            deliveryStatus: outcome.status,
            deliveryError: outcome.error,
            deliveredToAgentId: outcome.agentId,
          };
        });
        await saveBranchBrief(
          cwd,
          { ...latest.brief, questions: updatedQuestions },
          {
            briefId: paths.briefId,
            paths,
            skipHtml: true,
            advanceVerifiedCommit: false,
            preserveUpdatedAt: true,
            signal,
          },
        );
      });
    }
  }

  const brief = await loadWorkspaceBriefWithAgent(paseo, input.workspaceId, cwd, signal, {
    briefId: paths.briefId,
  });
  const compactSuffix =
    compactedCount > 0
      ? ` (compacted ${compactedCount} agent${compactedCount === 1 ? "" : "s"} first)`
      : "";
  const note = !input.sendToAgent
    ? `Saved ${totalItems} item(s) to Shared Brief.`
    : deliveryOk
      ? `Sent ${totalItems} item(s) in one message to the agent${compactSuffix}.`
      : `Saved ${totalItems} item(s), with delivery issues: ${errors.join(" | ")}`;

  return {
    brief,
    deliveryOk,
    sentCount: totalItems,
    notifiedAgentIds,
    note,
    compactedCount,
  };
}

export async function handleReadProofImage(
  input: RpcInput<typeof readProofImageRpc>,
  paseo: PaseoServerApi,
  signal?: AbortSignal,
): Promise<RpcOutput<typeof readProofImageRpc>> {
  const cwd = await resolveWorkspaceDirectory(paseo, input.workspaceId);
  const paths = await resolveBriefPaths(cwd, signal, input.briefId);
  const [branchRes, repo] = await Promise.all([
    readBranchBriefSafe(paths),
    readRepoBaseline(paths),
  ]);
  return readVerifiedProofImage(paths.briefRoot, input.imagePath, branchRes.brief, repo);
}

export async function handleRequestRefresh(
  input: RpcInput<typeof requestRefreshRpc>,
  paseo: PaseoServerApi,
): Promise<RpcOutput<typeof requestRefreshRpc>> {
  const cwd = await resolveWorkspaceDirectory(paseo, input.workspaceId);
  const paths = await resolveBriefPaths(cwd, undefined, input.briefId);
  const existing = (await readBranchBriefSafe(paths)).brief;
  const preferredAgentId =
    input.agentId ?? getBriefOwnerAgentId(existing, paths.briefId) ?? undefined;
  const resolved = await resolveTargetAgentForReply(
    paseo,
    input.workspaceId,
    cwd,
    preferredAgentId,
  );
  const targetId = resolved.id;
  if (!targetId) {
    return {
      sent: false,
      agentId: null,
      message: "No active non-advisor agent in this workspace. Open an agent first.",
    };
  }

  let prompt: string;
  if (input.focus === "proof") {
    const missingParts = existing
      ? existing.architecture.nodes
          .filter(
            (n) =>
              n.status !== "unchanged" &&
              n.proof.length === 0 &&
              !n.verifiedSummary &&
              !(existing.verification?.checks ?? []).some(
                (c) => c.partId === n.id && c.status === "pass",
              ),
          )
          .map((n) => n.label)
      : [];
    const missingLine =
      missingParts.length > 0
        ? ` Parts currently lacking concrete proof: ${missingParts.join(", ")}.`
        : "";
    prompt = `Testing and validation is priority #1. Run concrete checks (unit/integration/e2e/build/db checks, /statechart TLA+ or Lean 4 model checks for state machines, and screenshots saved under .brief/proofs/*.png for any UI changes), then update the Shared Brief Report tab via \`brief_update_branch\` with \`verification: { status, summary, checks[], statecharts[], tables[], screenshots[] }\` and per-part \`verifiedSummary\` + \`proof[]\`.${missingLine} Keep your chat reply to one line.`;
  } else if (input.includeRepoBaseline) {
    prompt =
      "Inspect this repository and update the repo baseline using `brief_update_repo_baseline` (ASD-STE100 English, max 15 nodes), then sync this branch's Shared Brief using `brief_update_branch` with verifyHead: true. Keep your chat reply to one line.";
  } else {
    prompt =
      "Check git diff, recent commits, and every locked decision. Update the Shared Brief using `brief_update_branch` with verifyHead: true (only mark a decision `built` with real existing file paths; flag drift honestly). Keep your chat reply to one line.";
  }

  await paseo.agents.ref(targetId).send(prompt);
  return {
    sent: true,
    agentId: targetId,
    message:
      input.focus === "proof"
        ? "Asked the workspace agent to run verification and populate the Report tab."
        : "Asked the workspace agent to verify and sync the Shared Brief.",
  };
}

export async function handleStartGrill(
  input: RpcInput<typeof startGrillRpc>,
  paseo: PaseoServerApi,
  signal?: AbortSignal,
): Promise<RpcOutput<typeof startGrillRpc>> {
  const cwd = await resolveWorkspaceDirectory(paseo, input.workspaceId);
  const paths = await resolveBriefPaths(cwd, signal, input.briefId);
  const preferredAgentId = input.agentId ?? parseAgentIdFromBriefId(paths.briefId) ?? undefined;
  const target = await pickWorkspaceBuilderAgent(paseo, input.workspaceId, preferredAgentId);
  const goal = input.goal?.trim() || undefined;
  const now = new Date().toISOString();

  await withFileLock(paths.branchJsonPath, async () => {
    const readRes = await readBranchBriefSafe(paths);
    if (readRes.status === "invalid") {
      throw new Error(readRes.error);
    }

    const existing = readRes.brief;
    const nextBrief = existing
      ? {
          ...existing,
          stage: "planning" as const,
          grillSession: {
            status: "active" as const,
            round: 1,
            goal: goal ?? existing.grillSession?.goal,
            frontierSummary: "Agent is mapping the diagram and Round 1 frontier questions.",
            startedAt: now,
            startedByAgentId: target?.id,
            startedByAgentTitle: target?.title,
          },
          updates: prependBriefUpdate(existing.updates ?? [], {
            at: now,
            by: "User",
            kind: "grill_started",
            summary: goal ? `Started grill-me session: ${goal}` : "Started grill-me session.",
            targetDecisionIds: [],
            targetNodeIds: [],
          }),
          lastSeenByUserAt: now,
          updatedAt: now,
          updatedByAgentTitle: "User",
        }
      : {
          version: 1 as const,
          repoName: paths.repoName,
          branch: paths.branchName,
          title: paths.branchName,
          summary: "Grill-me design session in progress.",
          stage: "planning" as const,
          grillSession: {
            status: "active" as const,
            round: 1,
            goal,
            frontierSummary: "Agent is mapping the diagram and Round 1 frontier questions.",
            startedAt: now,
            startedByAgentId: target?.id,
            startedByAgentTitle: target?.title,
          },
          nonGoals: [],
          results: [],
          architecture: { nodes: [], edges: [] },
          decisions: [],
          questions: [],
          updates: prependBriefUpdate([], {
            at: now,
            by: "User",
            kind: "grill_started",
            summary: goal ? `Started grill-me session: ${goal}` : "Started grill-me session.",
            targetDecisionIds: [],
            targetNodeIds: [],
          }),
          lastSeenByUserAt: now,
          updatedAt: now,
          ownerAgentId: target?.id,
          ownerAgentTitle: target?.title,
          updatedByAgentTitle: "User",
        };

    await saveBranchBrief(cwd, nextBrief, {
      briefId: paths.briefId,
      advanceVerifiedCommit: false,
      signal,
    });
  });

  let sent = false;
  let message = "Grill-me session started in Shared Brief.";

  if (!target) {
    message = "Grill-me started in Brief, but no active agent was found in this workspace. Open an agent first.";
  } else {
    const promptLines = [
      `Start a /grill-with-docs design interview (grilling + domain-modeling) through the Shared Brief${goal ? ` focused on: "${goal}"` : " for this branch"}.`,
      "",
      "Follow this brief-native grill-with-docs loop so I can stay on the diagram view while preserving ADRs and domain terms:",
      "1. Invoke the `grilling` and `domain-modeling` skills if available. Read existing `docs/adr/` ADRs, `GLOSSARY.md` / `GLOSSARY-MAP.md`, and codebase facts yourself first (never ask me facts you can verify, and never silently contradict an existing ADR). Call `brief_update_branch` first to map/update the architecture diagram (`nodes`, `edges`), `stage: \"planning\"`, and `grillSession: { status: \"active\", round: 1, goal, frontierSummary }`.",
      "2. Work the design tree in rounds. Post EVERY frontier question for Round 1 using `brief_ask_question` (with concrete options, one `recommended: true` choice, optional `cards[]`/`diagram`, and anchored to valid `affectedNodeIds` and `affectedDecisionIds`). Call out any conflicts with existing ADRs or glossary terms. Keep your chat reply to one short line pointing me to the Brief tab.",
      "3. After I answer a round from the Brief, immediately update the diagram and lock settled decisions as `agreed` via `brief_update_branch`, update `GLOSSARY.md` inline for resolved domain terms, and write/update ADRs in `docs/adr/` whenever a settled decision is hard to reverse, surprising without context, and resolves a real trade-off (attaching the ADR path in `proof[]`). Then increment `grillSession.round` and post the next frontier round.",
      "4. When the frontier is empty (every design branch resolved, nothing silently assumed, and all warranted ADRs/glossary updates recorded), update `brief_update_branch` with `grillSession: { status: \"ready_to_lock\", frontierSummary: \"All design branches resolved and ADRs/glossary updated. Review diagram and confirm to lock.\" }` and wait for me to confirm before implementing.",
    ];

    try {
      await paseo.agents.ref(target.id).send(promptLines.join("\n"));
      sent = true;
      message = `Started grill-me with ${target.title}. Round 1 questions will appear under the diagram.`;
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      message = `Grill-me state saved, but failed to notify agent: ${errMsg}`;
    }
  }

  const brief = await loadWorkspaceBriefWithAgent(paseo, input.workspaceId, cwd, signal, {
    briefId: paths.briefId,
  });
  return {
    brief,
    sent,
    agentId: target?.id ?? null,
    message,
  };
}

export async function handleCompleteGrill(
  input: RpcInput<typeof completeGrillRpc>,
  paseo: PaseoServerApi,
  signal?: AbortSignal,
): Promise<RpcOutput<typeof completeGrillRpc>> {
  const cwd = await resolveWorkspaceDirectory(paseo, input.workspaceId);
  const paths = await resolveBriefPaths(cwd, signal, input.briefId);
  const note = input.note?.trim() || undefined;
  const now = new Date().toISOString();

  const state = await withFileLock(paths.branchJsonPath, async () => {
    const readRes = await readBranchBriefSafe(paths);
    if (readRes.status === "invalid") {
      throw new Error(readRes.error);
    }
    if (!readRes.brief) {
      throw new Error("No branch brief exists for this workspace.");
    }
    const existing = readRes.brief;
    const prevGrill = existing.grillSession;
    const round = prevGrill?.round ?? 1;
    const nextStage = input.cancel
      ? existing.stage
      : input.startBuilding
        ? ("building" as const)
        : ("planning" as const);

    await saveBranchBrief(
      cwd,
      {
        ...existing,
        stage: nextStage,
        grillSession: prevGrill
          ? {
              ...prevGrill,
              status: "completed",
              completedAt: now,
              frontierSummary: input.cancel
                ? "Grill-me session closed."
                : "Shared understanding confirmed.",
            }
          : undefined,
        updates: prependBriefUpdate(existing.updates ?? [], {
          at: now,
          by: "User",
          kind: "grill_completed",
          summary: input.cancel
            ? `Ended grill-me session (Round ${round}).`
            : input.startBuilding
              ? `Confirmed grill-me (Round ${round}) and started building.`
              : `Confirmed grill-me (Round ${round}) and locked plan.`,
          targetDecisionIds: [],
          targetNodeIds: [],
        }),
        lastSeenByUserAt: now,
        updatedAt: now,
        updatedByAgentTitle: "User",
      },
      { briefId: paths.briefId, paths, skipHtml: true, advanceVerifiedCommit: false, signal },
    );

    return {
      round,
      preferredAgentId:
        input.agentId ??
        prevGrill?.startedByAgentId ??
        getBriefOwnerAgentId(existing, paths.briefId) ??
        undefined,
    };
  });

  let sent = false;
  let notifiedAgentId: string | null = null;
  let compacted = false;
  let message = input.cancel
    ? "Ended grill-me session."
    : "Shared understanding confirmed and locked.";

  if (!input.cancel || note) {
    const resolved = await resolveTargetAgentForReply(
      paseo,
      input.workspaceId,
      cwd,
      state.preferredAgentId,
    );
    const targetId = resolved.id;
    let targetTitle = "the agent";
    if (targetId) {
      try {
        const listed = await paseo.agents.list();
        const found = listed.entries.find((e) => e.agent.id === targetId)?.agent;
        if (found) {
          targetTitle = found.title?.trim() || found.provider;
        }
      } catch {
        // Keep generic title if listing fails.
      }
    }

    if (!targetId) {
      message = input.cancel
        ? "Ended grill-me session."
        : "Grill-me locked in Brief, but no workspace agent was found to notify.";
    } else {
      let compactHintLine: string | null = null;
      let compactWarning: string | null = null;
      if (!input.cancel && (input.forceCompact || input.compactBeforeSend)) {
        const compactRes = await maybeCompactAgentBeforeSend(
          paseo,
          targetId,
          input.compactThresholdPercent ?? 25,
          { force: input.forceCompact },
        );
        if (compactRes.compacted) {
          compacted = true;
          compactHintLine =
            compactRes.percent !== null
              ? `Context was just compacted (was ${compactRes.percent}%). Call brief_get if you need the full Shared Brief before acting.`
              : `Context was just compacted. Call brief_get if you need the full Shared Brief before acting.`;
        } else if (input.forceCompact && compactRes.skippedReason) {
          compactWarning =
            compactRes.skippedReason === "agent_busy"
              ? "agent was busy so /compact was skipped"
              : compactRes.error || "compact failed";
        }
      }

      const execMode = input.executionMode ?? "subagents";
      const buildInstruction =
        execMode === "subagents"
          ? "Ensure every warranted ADR in `docs/adr/` and resolved term in `GLOSSARY.md` is written and preserved, lock settled decisions as `agreed` with accurate diagram + `impactSummary` via `brief_update_branch` (`grillSession: { status: \"completed\" }`, `stage: \"building\"`), then execute using **subagent-driven development** (dispatch focused subagents per independent part in parallel or wave order, review each subagent's diff and verification evidence before integrating). Testing and validation is priority #1: prove every part works with real checks, `/statechart` formal verification where state machines are touched, and screenshots in `.brief/proofs/*.png`, and populate the Shared Brief Report tab (`verification: { status, summary, checks[], statecharts[], tables[], screenshots[] }`) before moving `stage` to `ready_to_test`."
          : "Ensure every warranted ADR in `docs/adr/` and resolved term in `GLOSSARY.md` is written and preserved, lock settled decisions as `agreed` with accurate diagram + `impactSummary` via `brief_update_branch` (`grillSession: { status: \"completed\" }`, `stage: \"building\"`), then start inline implementation in this session. Testing and validation is priority #1: prove every part works with real checks, `/statechart` formal verification where state machines are touched, and screenshots in `.brief/proofs/*.png`, and populate the Shared Brief Report tab (`verification: { status, summary, checks[], statecharts[], tables[], screenshots[] }`) before moving `stage` to `ready_to_test`.";

      const promptLines = input.cancel
        ? [
            `Grill-me session on the Shared Brief was ended by the user.${note ? ` Note: ${note}` : ""}`,
          ]
        : [
            ...(compactHintLine ? [compactHintLine, ""] : []),
            `Shared understanding confirmed on the Shared Brief (plan locked after Round ${state.round}).`,
            note ? `Final note: ${note}` : null,
            input.startBuilding
              ? buildInstruction
              : "Ensure every warranted ADR in `docs/adr/` and resolved term in `GLOSSARY.md` is written and preserved, lock settled decisions as `agreed` with accurate diagram + `impactSummary` via `brief_update_branch` (`grillSession: { status: \"completed\" }`, `stage: \"planning\"`), then pause before writing code until I say go.",
          ].filter((line): line is string => line !== null);

      try {
        await paseo.agents.ref(targetId).send(promptLines.join("\n"));
        sent = true;
        notifiedAgentId = targetId;
        const compactSuffix = compacted
          ? " (compacted first)"
          : compactWarning
            ? ` (${compactWarning})`
            : "";
        const modeSuffix = execMode === "subagents" ? " with subagents" : " inline";
        message = input.cancel
          ? `Ended grill-me session and notified ${targetTitle}.`
          : input.startBuilding
            ? `Plan locked! Told ${targetTitle} to start building${modeSuffix}${compactSuffix}.`
            : `Plan locked! Told ${targetTitle} to finalize the plan and wait${compactSuffix}.`;
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : String(error);
        message = `Grill-me locked, but failed to notify agent: ${errMsg}`;
      }
    }
  }

  const brief = await loadWorkspaceBriefWithAgent(paseo, input.workspaceId, cwd, signal, {
    briefId: paths.briefId,
  });
  return {
    brief,
    sent,
    agentId: notifiedAgentId,
    message,
    compacted,
  };
}

export async function handleWatchBrief(
  input: SubscriptionInput<typeof watchBriefSubscription>,
  context: {
    paseo: PaseoServerApi;
    signal: AbortSignal;
    push: (event: {
      workspaceId: string;
      reason: "updated" | "file_change" | "turn_end";
      timestamp: string;
    }) => Promise<void>;
  },
): Promise<void> {
  // Support multiple workspaces pointing to the same checkout cleanly.
  const watchedRoots = new Map<string, Set<string>>();
  const watchedRepoRoots = new Map<string, Set<string>>();
  const cleanups: Array<() => void> = [];
  let lookupFailed = false;

  const addRoot = (root: string, workspaceId: string) => {
    const set = watchedRoots.get(root) ?? new Set<string>();
    set.add(workspaceId);
    watchedRoots.set(root, set);
  };

  const addRepoRoot = (root: string, workspaceId: string) => {
    const set = watchedRepoRoots.get(root) ?? new Set<string>();
    set.add(workspaceId);
    watchedRepoRoots.set(root, set);
  };

  if (input.workspaceId) {
    try {
      const cwd = await resolveWorkspaceDirectory(context.paseo, input.workspaceId);
      const paths = await resolveBriefPaths(cwd, context.signal);
      addRoot(paths.briefRoot, input.workspaceId);
      if (paths.repoRoot) {
        addRepoRoot(paths.repoRoot, input.workspaceId);
      }
      cleanups.push(watchBriefDirectory(paths.briefRoot));
    } catch {
      lookupFailed = true;
    }
  } else {
    try {
      const { entries } = await context.paseo.workspaces.list();
      const watchedSet = new Set<string>();
      for (const workspace of entries) {
        if (!workspace.workspaceDirectory || workspace.archivingAt) continue;
        try {
          const paths = await resolveBriefPaths(workspace.workspaceDirectory, context.signal);
          addRoot(paths.briefRoot, workspace.id);
          if (paths.repoRoot) {
            addRepoRoot(paths.repoRoot, workspace.id);
          }
          if (!watchedSet.has(paths.briefRoot)) {
            watchedSet.add(paths.briefRoot);
            cleanups.push(watchBriefDirectory(paths.briefRoot));
          }
        } catch {
          // Skip invalid workspace.
        }
      }
    } catch {
      lookupFailed = true;
    }
  }

  if (lookupFailed && input.workspaceId) {
    return;
  }

  const unsub = onBriefChange((event) => {
    const resolved = path.resolve(event.cwd);
    const notified = new Set<string>();

    const directIds = watchedRoots.get(resolved);
    if (directIds) {
      for (const workspaceId of directIds) {
        notified.add(workspaceId);
        void context.push({
          workspaceId,
          reason: event.reason,
          timestamp: event.timestamp,
        });
      }
    }

    if (event.repoRoot) {
      const siblings = watchedRepoRoots.get(path.resolve(event.repoRoot));
      if (siblings) {
        for (const workspaceId of siblings) {
          if (notified.has(workspaceId)) continue;
          void context.push({
            workspaceId,
            reason: event.reason,
            timestamp: event.timestamp,
          });
        }
      }
    }
  });

  await new Promise<void>((resolve) => {
    if (context.signal.aborted) {
      resolve();
      return;
    }
    context.signal.addEventListener("abort", () => resolve(), { once: true });
  });

  unsub();
  for (const cleanup of cleanups) {
    cleanup();
  }
}
