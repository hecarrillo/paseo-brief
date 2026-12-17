import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { watch, type FSWatcher } from "node:fs";
import { access, mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { WorkspaceBriefPayload } from "../shared/contracts";
import {
  branchBriefSchema,
  getProofScreenshotPath,
  repoBaselineSchema,
  summarizeBranchBrief,
  type ArchitectureNode,
  type BranchBrief,
  type BriefSummary,
  type BriefUpdateEvent,
  type Decision,
  type GitBriefState,
  type ProofItem,
  type RepoBaseline,
  type VerificationReport,
} from "../shared/schema";
import { discoverProjectAdrs } from "./adrs";
import { renderBriefHtml } from "./html";

const execFileAsync = promisify(execFile);

export const BRIEF_DIR_NAME = ".brief";
export const AGENTS_BRIEF_SUBDIR = "agents";
export const BRANCH_FILE_NAME = "branch.json";
export const REPO_FILE_NAME = "repo.json";
export const HTML_FILE_NAME = "board.html";
export const DEFAULT_BRIEF_ID = "branch";

export function sanitizeBriefAgentId(agentId: string): string {
  const cleaned = agentId.trim().replace(/[^a-zA-Z0-9._-]/g, "_");
  if (!cleaned || cleaned === "." || cleaned === ".." || cleaned.includes("..")) {
    throw new Error(`Invalid agent brief ID: "${agentId}"`);
  }
  return cleaned.slice(0, 120);
}

export function agentBriefId(agentId: string): string {
  return `agent:${sanitizeBriefAgentId(agentId)}`;
}

export function parseAgentIdFromBriefId(briefId?: string | null): string | null {
  if (!briefId || briefId === DEFAULT_BRIEF_ID) return null;
  if (briefId.startsWith("agent:")) {
    const raw = briefId.slice("agent:".length).trim();
    return raw.length > 0 ? raw : null;
  }
  return null;
}

export function normalizeBriefId(briefId?: string | null): string {
  if (!briefId || briefId.trim() === "" || briefId === DEFAULT_BRIEF_ID) {
    return DEFAULT_BRIEF_ID;
  }
  if (briefId.startsWith("agent:")) {
    return agentBriefId(briefId.slice("agent:".length));
  }
  return DEFAULT_BRIEF_ID;
}

export interface BriefChangeEvent {
  cwd: string;
  repoRoot: string | null;
  reason: "updated" | "file_change" | "turn_end";
  timestamp: string;
}

const emitter = new EventEmitter();
emitter.setMaxListeners(100);

// Per-path write mutex to prevent lost updates from concurrent writers.
const writeLocks = new Map<string, Promise<unknown>>();

export async function withFileLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const resolved = path.resolve(key);
  const previous = writeLocks.get(resolved) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => gate);
  writeLocks.set(resolved, chained);

  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (writeLocks.get(resolved) === chained) {
      writeLocks.delete(resolved);
    }
  }
}

// Short-lived summary & payload cache keyed by canonical briefRoot (aligned with invalidation).
const SUMMARY_CACHE_TTL_MS = 45_000;
const summaryCache = new Map<string, { summary: BriefSummary; fetchedAt: number }>();
const workspaceBriefCache = new Map<
  string,
  { payload: WorkspaceBriefPayload; fetchedAt: number }
>();
const cwdToBriefRootCache = new Map<string, string>();

// Live tracker for Paseo subagents (agents with parentAgentId) currently executing a turn.
interface TrackedSubagentRun {
  agentId: string;
  workspaceId: string | null;
  cwd: string;
  parentAgentId: string;
  title: string | null;
  provider: string;
  startedAt: number;
}
const activeSubagentRuns = new Map<string, TrackedSubagentRun>();

export function trackSubagentTurnStart(agent: {
  id: string;
  workspaceId: string | null;
  cwd: string;
  parentAgentId: string | null;
  title: string | null;
  provider: string;
}): void {
  if (!agent.parentAgentId) return;
  activeSubagentRuns.set(agent.id, {
    agentId: agent.id,
    workspaceId: agent.workspaceId,
    cwd: path.resolve(agent.cwd),
    parentAgentId: agent.parentAgentId,
    title: agent.title,
    provider: agent.provider,
    startedAt: Date.now(),
  });
}

export function trackSubagentTurnEnd(agentId: string): void {
  activeSubagentRuns.delete(agentId);
}

export function getTrackedSubagentRunsForWorkspace(
  workspaceId: string,
  workspaceDir?: string,
): TrackedSubagentRun[] {
  const now = Date.now();
  const resolvedDir = workspaceDir ? path.resolve(workspaceDir) : null;
  const matches: TrackedSubagentRun[] = [];
  for (const [id, run] of activeSubagentRuns.entries()) {
    // Expire stale entries after 30 minutes in case a close event was missed.
    if (now - run.startedAt > 30 * 60_000) {
      activeSubagentRuns.delete(id);
      continue;
    }
    if (
      run.workspaceId === workspaceId ||
      (resolvedDir && run.cwd === resolvedDir)
    ) {
      matches.push(run);
    }
  }
  return matches;
}

let inboxCacheVersion = 0;

export function getInboxCacheVersion(): number {
  return inboxCacheVersion;
}

export function invalidateSummaryCache(briefRoot?: string): void {
  inboxCacheVersion += 1;
  if (!briefRoot) {
    summaryCache.clear();
    workspaceBriefCache.clear();
    return;
  }
  const resolved = path.resolve(briefRoot);
  summaryCache.delete(resolved);
  for (const key of Array.from(workspaceBriefCache.keys())) {
    if (key === resolved || key.startsWith(`${resolved}::`)) {
      workspaceBriefCache.delete(key);
    }
  }
}

export async function getCachedWorkspaceBrief(
  workspaceId: string,
  cwd: string,
  signal?: AbortSignal,
  briefId?: string | null,
): Promise<WorkspaceBriefPayload> {
  const normalizedBriefId = normalizeBriefId(briefId);
  const resolvedCwd = path.resolve(cwd);
  const knownRoot = cwdToBriefRootCache.get(resolvedCwd);
  if (knownRoot) {
    const cached = workspaceBriefCache.get(`${knownRoot}::${normalizedBriefId}`);
    if (cached && Date.now() - cached.fetchedAt < SUMMARY_CACHE_TTL_MS) {
      return { ...cached.payload, workspaceId };
    }
  }
  const payload = await loadWorkspaceBrief(workspaceId, resolvedCwd, signal, normalizedBriefId);
  const root = path.resolve(payload.workspaceDir);
  const now = Date.now();
  cwdToBriefRootCache.set(resolvedCwd, root);
  if (normalizedBriefId === DEFAULT_BRIEF_ID) {
    summaryCache.set(root, { summary: payload.summary, fetchedAt: now });
  }
  workspaceBriefCache.set(`${root}::${normalizedBriefId}`, { payload, fetchedAt: now });
  return payload;
}

export async function getCachedSummary(
  workspaceId: string,
  cwd: string,
  signal?: AbortSignal,
): Promise<BriefSummary> {
  const resolvedCwd = path.resolve(cwd);
  const knownRoot = cwdToBriefRootCache.get(resolvedCwd);
  if (knownRoot) {
    const cached = summaryCache.get(knownRoot);
    if (cached && Date.now() - cached.fetchedAt < SUMMARY_CACHE_TTL_MS) {
      return cached.summary;
    }
  }
  const payload = await getCachedWorkspaceBrief(workspaceId, resolvedCwd, signal);
  return payload.summary;
}

interface DirWatcherEntry {
  watcher: FSWatcher;
  agentsWatcher: FSWatcher | null;
  mode: "brief" | "root";
  refs: number;
  debounceTimer: NodeJS.Timeout | null;
}

const dirWatchers = new Map<string, DirWatcherEntry>();

export function onBriefChange(listener: (event: BriefChangeEvent) => void): () => void {
  emitter.on("change", listener);
  return () => {
    emitter.off("change", listener);
  };
}

export function emitBriefChange(
  briefRoot: string,
  reason: "updated" | "file_change" | "turn_end" = "updated",
  repoRoot: string | null = null,
): void {
  const resolved = path.resolve(briefRoot);
  invalidateSummaryCache(resolved);
  if (repoRoot) {
    invalidateSummaryCache();
  }
  emitter.emit("change", {
    cwd: resolved,
    repoRoot: repoRoot ? path.resolve(repoRoot) : null,
    reason,
    timestamp: new Date().toISOString(),
  } satisfies BriefChangeEvent);
}

function tryWatchAgentsSubdir(
  agentsDir: string,
  onEvent: () => void,
): FSWatcher | null {
  try {
    const w = watch(agentsDir, { persistent: false }, (_eventType, filename) => {
      if (!filename || filename.endsWith(".json")) {
        onEvent();
      }
    });
    w.on("error", () => {});
    return w;
  } catch {
    return null;
  }
}

function attachWatcher(resolvedCwd: string, refs: number): DirWatcherEntry | null {
  const targetDir = path.join(resolvedCwd, BRIEF_DIR_NAME);
  const agentsDir = path.join(targetDir, AGENTS_BRIEF_SUBDIR);

  const scheduleEmit = (promote: boolean) => {
    const entry = dirWatchers.get(resolvedCwd);
    if (!entry) return;
    if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
    entry.debounceTimer = setTimeout(() => {
      entry.debounceTimer = null;
      if (promote && entry.mode === "root") {
        const currentRefs = entry.refs;
        entry.watcher.close();
        entry.agentsWatcher?.close();
        const promoted = attachWatcher(resolvedCwd, currentRefs);
        if (promoted) {
          dirWatchers.set(resolvedCwd, promoted);
        }
      } else if (entry.mode === "brief" && !entry.agentsWatcher) {
        entry.agentsWatcher = tryWatchAgentsSubdir(agentsDir, () => scheduleEmit(false));
      }
      emitBriefChange(resolvedCwd, "file_change");
    }, 150);
  };

  try {
    const watcher = watch(targetDir, { persistent: false }, (_eventType, filename) => {
      if (
        !filename ||
        filename === BRANCH_FILE_NAME ||
        filename === REPO_FILE_NAME ||
        filename === AGENTS_BRIEF_SUBDIR
      ) {
        scheduleEmit(false);
      }
    });
    watcher.on("error", () => {});
    const agentsWatcher = tryWatchAgentsSubdir(agentsDir, () => scheduleEmit(false));
    return { watcher, agentsWatcher, mode: "brief", refs, debounceTimer: null };
  } catch {
    try {
      const watcher = watch(resolvedCwd, { persistent: false }, (_eventType, filename) => {
        if (filename === BRIEF_DIR_NAME) {
          scheduleEmit(true);
        }
      });
      watcher.on("error", () => {});
      return { watcher, agentsWatcher: null, mode: "root", refs, debounceTimer: null };
    } catch {
      return null;
    }
  }
}

export function watchBriefDirectory(cwd: string): () => void {
  const resolvedCwd = path.resolve(cwd);
  const existing = dirWatchers.get(resolvedCwd);
  if (existing) {
    existing.refs += 1;
    return () => releaseBriefWatcher(resolvedCwd);
  }

  const entry = attachWatcher(resolvedCwd, 1);
  if (!entry) return () => {};
  dirWatchers.set(resolvedCwd, entry);
  return () => releaseBriefWatcher(resolvedCwd);
}

function releaseBriefWatcher(resolvedCwd: string): void {
  const entry = dirWatchers.get(resolvedCwd);
  if (!entry) return;
  entry.refs -= 1;
  if (entry.refs <= 0) {
    if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
    entry.watcher.close();
    entry.agentsWatcher?.close();
    dirWatchers.delete(resolvedCwd);
  }
}

export function closeAllWatchers(): void {
  for (const entry of dirWatchers.values()) {
    if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
    entry.watcher.close();
    entry.agentsWatcher?.close();
  }
  dirWatchers.clear();
}

// Always pass --no-optional-locks so background reads never contend with agent git index.lock.
async function runGit(
  cwd: string,
  args: string[],
  signal?: AbortSignal,
): Promise<{ ok: true; stdout: string } | { ok: false; error: string }> {
  try {
    const { stdout } = await execFileAsync("git", ["--no-optional-locks", ...args], {
      cwd,
      timeout: 5000,
      signal,
    });
    return { ok: true, stdout: stdout.trim() };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export interface BriefPaths {
  cwd: string;
  briefId: string;
  briefRoot: string;
  branchDir: string;
  agentsDir: string;
  branchJsonPath: string;
  htmlPath: string;
  repoDir: string;
  repoJsonPath: string;
  gitCommonDir: string | null;
  gitDir: string | null;
  gitTopLevel: string | null;
  repoRoot: string | null;
  repoName: string;
  branchName: string;
  headCommit: string | null;
  isGitRepo: boolean;
  isLinkedWorktree: boolean;
  gitError: string | null;
}

function resolveSlotPaths(
  branchDir: string,
  briefId?: string | null,
): { briefId: string; agentsDir: string; branchJsonPath: string; htmlPath: string } {
  const normalized = normalizeBriefId(briefId);
  const agentsDir = path.join(branchDir, AGENTS_BRIEF_SUBDIR);
  const agentId = parseAgentIdFromBriefId(normalized);
  if (agentId) {
    return {
      briefId: normalized,
      agentsDir,
      branchJsonPath: path.join(agentsDir, `${agentId}.json`),
      htmlPath: path.join(agentsDir, `${agentId}.html`),
    };
  }
  return {
    briefId: DEFAULT_BRIEF_ID,
    agentsDir,
    branchJsonPath: path.join(branchDir, BRANCH_FILE_NAME),
    htmlPath: path.join(branchDir, HTML_FILE_NAME),
  };
}

export async function resolveBriefPaths(
  cwd: string,
  signal?: AbortSignal,
  briefId?: string | null,
): Promise<BriefPaths> {
  const resolvedCwd = path.resolve(cwd);
  const revParse = await runGit(
    resolvedCwd,
    [
      "rev-parse",
      "--show-toplevel",
      "--git-dir",
      "--git-common-dir",
      "--abbrev-ref",
      "HEAD",
    ],
    signal,
  );

  if (!revParse.ok) {
    const repoName = path.basename(resolvedCwd);
    const branchDir = path.join(resolvedCwd, BRIEF_DIR_NAME);
    const slot = resolveSlotPaths(branchDir, briefId);
    return {
      cwd: resolvedCwd,
      briefId: slot.briefId,
      briefRoot: resolvedCwd,
      branchDir,
      agentsDir: slot.agentsDir,
      branchJsonPath: slot.branchJsonPath,
      htmlPath: slot.htmlPath,
      repoDir: branchDir,
      repoJsonPath: path.join(branchDir, REPO_FILE_NAME),
      gitCommonDir: null,
      gitDir: null,
      gitTopLevel: null,
      repoRoot: null,
      repoName,
      branchName: repoName,
      headCommit: null,
      isGitRepo: false,
      isLinkedWorktree: false,
      gitError: null,
    };
  }

  const lines = revParse.stdout.split(/\r?\n/);
  const gitTopLevel = lines[0] ? path.resolve(resolvedCwd, lines[0]) : resolvedCwd;
  const gitDir = lines[1] ? path.resolve(resolvedCwd, lines[1]) : null;
  const gitCommonDir = lines[2] ? path.resolve(resolvedCwd, lines[2]) : null;
  const branchRaw = lines[3] ?? "";

  const headRes = await runGit(gitTopLevel, ["rev-parse", "HEAD"], signal);
  const headCommit = headRes.ok ? headRes.stdout : null;

  const isLinkedWorktree = Boolean(gitDir && gitCommonDir && gitDir !== gitCommonDir);

  let repoRoot = gitTopLevel;
  const worktreesRes = await runGit(gitTopLevel, ["worktree", "list", "--porcelain"], signal);
  if (worktreesRes.ok) {
    const firstWorktreeLine = worktreesRes.stdout
      .split(/\r?\n/)
      .find((line) => line.startsWith("worktree "));
    if (firstWorktreeLine) {
      const candidate = firstWorktreeLine.slice("worktree ".length).trim();
      if (candidate && !candidate.includes(`${path.sep}.git${path.sep}`)) {
        repoRoot = path.resolve(candidate);
      }
    }
  } else if (gitCommonDir && path.basename(gitCommonDir) === ".git") {
    repoRoot = path.dirname(gitCommonDir);
  }

  const repoName = path.basename(repoRoot);
  const branchName = branchRaw && branchRaw !== "HEAD" ? branchRaw : path.basename(gitTopLevel);

  const branchDir = path.join(gitTopLevel, BRIEF_DIR_NAME);
  const repoDir = path.join(repoRoot, BRIEF_DIR_NAME);
  const slot = resolveSlotPaths(branchDir, briefId);

  return {
    cwd: resolvedCwd,
    briefId: slot.briefId,
    briefRoot: gitTopLevel,
    branchDir,
    agentsDir: slot.agentsDir,
    branchJsonPath: slot.branchJsonPath,
    htmlPath: slot.htmlPath,
    repoDir,
    repoJsonPath: path.join(repoDir, REPO_FILE_NAME),
    gitCommonDir,
    gitDir,
    gitTopLevel,
    repoRoot,
    repoName,
    branchName,
    headCommit,
    isGitRepo: true,
    isLinkedWorktree,
    gitError: null,
  };
}

/** Lists all existing brief slots in a workspace directory ("branch" plus any ".brief/agents/*.json"). */
export async function listBriefIdsInDirectory(
  cwd: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const base = await resolveBriefPaths(cwd, signal, DEFAULT_BRIEF_ID);
  const ids: string[] = [];
  if (await fileExists(base.branchJsonPath)) {
    ids.push(DEFAULT_BRIEF_ID);
  }
  try {
    const entries = await readdir(base.agentsDir);
    for (const file of entries.sort()) {
      if (!file.endsWith(".json")) continue;
      const stem = file.slice(0, -".json".length);
      if (!stem || stem.includes("..")) continue;
      ids.push(agentBriefId(stem));
    }
  } catch {
    // No per-agent briefs directory yet.
  }
  return ids;
}

export interface AgentDirectoryEntryLike {
  id: string;
  archivedAt?: string | null;
  parentAgentId?: string | null;
  labels?: Readonly<Record<string, string>> | null;
}

/**
 * Resolves which brief slot an agent reads/writes in a directory:
 * - Same-project delegated subagents follow their root parent agent's brief.
 * - If `.brief/agents/<agentId>.json` exists, always use it.
 * - If `.brief/branch.json` belongs to another active (non-archived) agent, isolate to
 *   `agent:<agentId>` so parallel tabs in the same workspace never overwrite each other.
 * - First/sole agent in a fresh workspace uses `"branch"` (100% backwards-compatible).
 */
export async function resolveAgentBriefId(params: {
  cwd: string;
  agentId: string;
  parentAgentId?: string | null;
  allAgents?: readonly AgentDirectoryEntryLike[];
  signal?: AbortSignal;
}): Promise<{ briefId: string; effectiveOwnerAgentId: string }> {
  const { cwd, agentId, parentAgentId, allAgents = [], signal } = params;

  const byId = new Map<string, AgentDirectoryEntryLike>();
  for (const a of allAgents) {
    byId.set(a.id, a);
  }

  // Subagents walk up to their root interactive owner agent.
  let effectiveAgentId = agentId;
  let currParent = parentAgentId ?? null;
  const seen = new Set<string>([agentId]);
  for (let hop = 0; hop < 6 && currParent; hop += 1) {
    if (seen.has(currParent)) break;
    seen.add(currParent);
    effectiveAgentId = currParent;
    const parentObj = byId.get(currParent);
    if (!parentObj) break;
    currParent =
      parentObj.parentAgentId ??
      parentObj.labels?.["paseo.parent-agent-id"] ??
      parentObj.labels?.parentAgentId ??
      null;
  }

  const candidateAgentBriefId = agentBriefId(effectiveAgentId);
  const agentPaths = await resolveBriefPaths(cwd, signal, candidateAgentBriefId);
  if (await fileExists(agentPaths.branchJsonPath)) {
    return { briefId: candidateAgentBriefId, effectiveOwnerAgentId: effectiveAgentId };
  }

  const defaultPaths = await resolveBriefPaths(cwd, signal, DEFAULT_BRIEF_ID);
  const defaultRead = await readBranchBriefSafe(defaultPaths);

  if (defaultRead.status === "missing") {
    // Check if another per-agent brief already exists in `.brief/agents/`.
    const existingIds = await listBriefIdsInDirectory(cwd, signal);
    if (existingIds.length > 0) {
      return { briefId: candidateAgentBriefId, effectiveOwnerAgentId: effectiveAgentId };
    }
    return { briefId: DEFAULT_BRIEF_ID, effectiveOwnerAgentId: effectiveAgentId };
  }

  if (defaultRead.status === "ok" && defaultRead.brief) {
    const existingOwner =
      defaultRead.brief.ownerAgentId ?? defaultRead.brief.updatedByAgentId ?? null;
    if (existingOwner === effectiveAgentId) {
      return { briefId: DEFAULT_BRIEF_ID, effectiveOwnerAgentId: effectiveAgentId };
    }
    if (existingOwner) {
      const ownerRecord = byId.get(existingOwner);
      const ownerStillActive = ownerRecord ? !ownerRecord.archivedAt : false;
      if (ownerStillActive) {
        // Another live tab owns branch.json -> isolate this tab to its own per-agent brief!
        return { briefId: candidateAgentBriefId, effectiveOwnerAgentId: effectiveAgentId };
      }
      // Owner is archived or gone: adopt branch.json only on a linked feature worktree with
      // matching branch (smooth handoff); on shared/main checkouts, isolate to a fresh agent brief.
      const branchMatches =
        defaultPaths.isLinkedWorktree &&
        defaultRead.brief.branch === defaultPaths.branchName;
      if (branchMatches) {
        return { briefId: DEFAULT_BRIEF_ID, effectiveOwnerAgentId: effectiveAgentId };
      }
      return { briefId: candidateAgentBriefId, effectiveOwnerAgentId: effectiveAgentId };
    }
    // Unowned legacy branch.json: adopt it.
    return { briefId: DEFAULT_BRIEF_ID, effectiveOwnerAgentId: effectiveAgentId };
  }

  // If branch.json is invalid/corrupt, keep default so errors surface visibly.
  return { briefId: DEFAULT_BRIEF_ID, effectiveOwnerAgentId: effectiveAgentId };
}

export async function ensureGitExclude(gitCommonDir: string | null): Promise<void> {
  if (!gitCommonDir) return;
  const infoDir = path.join(gitCommonDir, "info");
  const excludePath = path.join(infoDir, "exclude");
  try {
    await mkdir(infoDir, { recursive: true });
    let existing = "";
    try {
      existing = await readFile(excludePath, "utf8");
    } catch {
      existing = "";
    }
    const lines = existing.split(/\r?\n/).map((line) => line.trim());
    if (lines.includes(".brief/") || lines.includes(".brief")) {
      return;
    }
    const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
    await writeFile(excludePath, `${existing}${prefix}.brief/\n`, "utf8");
  } catch {
    // Non-fatal if git info/exclude is read-only.
  }
}

async function atomicWrite(filePath: string, content: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tempPath, content, "utf8");
  await rename(tempPath, filePath);
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export type ReadBranchResult =
  | { status: "missing"; brief: null; error: null }
  | { status: "ok"; brief: BranchBrief; error: null }
  | { status: "invalid"; brief: null; error: string };

export type ReadRepoResult =
  | { status: "missing"; repo: null; error: null }
  | { status: "ok"; repo: RepoBaseline; error: null }
  | { status: "invalid"; repo: null; error: string };

export async function readBranchBriefSafe(paths: BriefPaths): Promise<ReadBranchResult> {
  let raw: string;
  try {
    raw = await readFile(paths.branchJsonPath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") {
      return { status: "missing", brief: null, error: null };
    }
    return {
      status: "invalid",
      brief: null,
      error: `Could not read ${paths.branchJsonPath}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  try {
    const parsed = JSON.parse(raw);
    const brief = branchBriefSchema.parse(parsed);
    return { status: "ok", brief, error: null };
  } catch (error) {
    return {
      status: "invalid",
      brief: null,
      error: `Invalid branch.json: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function readRepoBaselineSafe(paths: BriefPaths): Promise<ReadRepoResult> {
  let raw: string;
  try {
    raw = await readFile(paths.repoJsonPath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") {
      return { status: "missing", repo: null, error: null };
    }
    return {
      status: "invalid",
      repo: null,
      error: `Could not read ${paths.repoJsonPath}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  try {
    const parsed = JSON.parse(raw);
    const repo = repoBaselineSchema.parse(parsed);
    return { status: "ok", repo, error: null };
  } catch (error) {
    return {
      status: "invalid",
      repo: null,
      error: `Invalid repo.json: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function readBranchBrief(paths: BriefPaths): Promise<BranchBrief | null> {
  const res = await readBranchBriefSafe(paths);
  return res.status === "ok" ? res.brief : null;
}

export async function readRepoBaseline(paths: BriefPaths): Promise<RepoBaseline | null> {
  const res = await readRepoBaselineSafe(paths);
  return res.status === "ok" ? res.repo : null;
}

const MAX_UPDATES = 40;

export function prependBriefUpdate(
  existing: BriefUpdateEvent[],
  event: Omit<BriefUpdateEvent, "id"> & { id?: string },
): BriefUpdateEvent[] {
  const next: BriefUpdateEvent = {
    id: event.id ?? `U-${Date.now()}-${randomUUID().slice(0, 6)}`,
    at: event.at,
    by: event.by,
    kind: event.kind,
    summary: event.summary,
    targetDecisionIds: event.targetDecisionIds,
    targetNodeIds: event.targetNodeIds,
    commit: event.commit,
  };
  return [next, ...existing].slice(0, MAX_UPDATES);
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const MAX_RPC_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_HTML_EMBED_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_HTML_EMBED_IMAGES = 20;

export function resolveProofPath(briefRoot: string, rawPath: string): string {
  const trimmed = rawPath.trim();
  return path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(briefRoot, trimmed);
}

function collectReferencedProofImagePaths(
  briefRoot: string,
  branch: BranchBrief | null,
  repo: RepoBaseline | null,
): Set<string> {
  const allowed = new Set<string>();
  const addItems = (items: ProofItem[]) => {
    for (const item of items) {
      const img = getProofScreenshotPath(item);
      if (img) {
        allowed.add(resolveProofPath(briefRoot, img));
      }
    }
  };

  if (branch) {
    for (const node of branch.architecture.nodes) addItems(node.proof);
    for (const dec of branch.decisions) addItems(dec.proof);
    if (branch.verification) {
      addItems(branch.verification.screenshots);
      for (const check of branch.verification.checks) {
        if (check.screenshotPath?.trim()) {
          allowed.add(resolveProofPath(briefRoot, check.screenshotPath));
        }
      }
      for (const sc of branch.verification.statecharts ?? []) {
        if (sc.imagePath?.trim()) {
          allowed.add(resolveProofPath(briefRoot, sc.imagePath));
        }
      }
    }
  }
  if (repo) {
    for (const node of repo.architecture.nodes) addItems(node.proof);
  }
  return allowed;
}

function isInsideProofsDir(briefRoot: string, resolvedPath: string): boolean {
  const proofsDir = path.resolve(briefRoot, BRIEF_DIR_NAME, "proofs");
  const rel = path.relative(proofsDir, resolvedPath);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export async function readVerifiedProofImage(
  briefRoot: string,
  rawImagePath: string,
  branch: BranchBrief | null,
  repo: RepoBaseline | null,
  maxBytes: number = MAX_RPC_IMAGE_BYTES,
): Promise<{
  ok: boolean;
  dataUrl: string | null;
  mimeType: string | null;
  error: string | null;
}> {
  const trimmed = rawImagePath.trim();
  if (!trimmed) {
    return { ok: false, dataUrl: null, mimeType: null, error: "Empty image path." };
  }

  const resolved = resolveProofPath(briefRoot, trimmed);
  const ext = path.extname(resolved).toLowerCase();
  const mimeType = IMAGE_MIME_BY_EXT[ext];
  if (!mimeType) {
    return {
      ok: false,
      dataUrl: null,
      mimeType: null,
      error: `Unsupported image format "${ext || "none"}".`,
    };
  }

  const referenced = collectReferencedProofImagePaths(briefRoot, branch, repo);
  if (!referenced.has(resolved) && !isInsideProofsDir(briefRoot, resolved)) {
    return {
      ok: false,
      dataUrl: null,
      mimeType: null,
      error: "Image path is not listed in the Shared Brief proofs.",
    };
  }

  try {
    const info = await stat(resolved);
    if (!info.isFile()) {
      return { ok: false, dataUrl: null, mimeType: null, error: "Proof image is not a regular file." };
    }
    if (info.size > maxBytes) {
      return {
        ok: false,
        dataUrl: null,
        mimeType: null,
        error: `Image is too large (${Math.round(info.size / 1024)} KB).`,
      };
    }
    const buf = await readFile(resolved);
    return {
      ok: true,
      dataUrl: `data:${mimeType};base64,${buf.toString("base64")}`,
      mimeType,
      error: null,
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    return {
      ok: false,
      dataUrl: null,
      mimeType: null,
      error: code === "ENOENT" ? "Screenshot file not found on disk." : "Could not read screenshot file.",
    };
  }
}

export async function buildProofDataUrlMap(
  briefRoot: string,
  branch: BranchBrief | null,
  repo: RepoBaseline | null,
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const rawPaths = new Set<string>();
  const collect = (items: ProofItem[]) => {
    for (const item of items) {
      const img = getProofScreenshotPath(item);
      if (img) rawPaths.add(img);
    }
  };
  if (branch) {
    for (const node of branch.architecture.nodes) collect(node.proof);
    for (const dec of branch.decisions) collect(dec.proof);
    if (branch.verification) {
      collect(branch.verification.screenshots);
      for (const check of branch.verification.checks) {
        if (check.screenshotPath?.trim()) rawPaths.add(check.screenshotPath.trim());
      }
      for (const sc of branch.verification.statecharts ?? []) {
        if (sc.imagePath?.trim()) rawPaths.add(sc.imagePath.trim());
      }
    }
  }
  if (repo) {
    for (const node of repo.architecture.nodes) collect(node.proof);
  }

  let count = 0;
  for (const rawPath of rawPaths) {
    if (count >= MAX_HTML_EMBED_IMAGES) break;
    const loaded = await readVerifiedProofImage(
      briefRoot,
      rawPath,
      branch,
      repo,
      MAX_HTML_EMBED_IMAGE_BYTES,
    );
    if (loaded.ok && loaded.dataUrl) {
      result[rawPath] = loaded.dataUrl;
      count += 1;
    }
  }
  return result;
}

async function verifyProofItems(briefRoot: string, items: ProofItem[]): Promise<ProofItem[]> {
  if (items.length === 0) return items;
  return Promise.all(
    items.map(async (item) => {
      let verifiedExists = item.verifiedExists;
      let imageVerifiedExists = item.imageVerifiedExists;

      if (item.path?.trim()) {
        verifiedExists = await fileExists(resolveProofPath(briefRoot, item.path));
      }
      const imgPath = getProofScreenshotPath(item);
      if (imgPath) {
        if (item.path?.trim() === imgPath && verifiedExists !== undefined) {
          imageVerifiedExists = verifiedExists;
        } else {
          imageVerifiedExists = await fileExists(resolveProofPath(briefRoot, imgPath));
        }
      }
      return {
        ...item,
        verifiedExists,
        imageVerifiedExists,
      };
    }),
  );
}

async function verifyDecisionProofs(briefRoot: string, decisions: Decision[]): Promise<Decision[]> {
  return Promise.all(
    decisions.map(async (dec) => {
      if (dec.proof.length === 0) return dec;
      return { ...dec, proof: await verifyProofItems(briefRoot, dec.proof) };
    }),
  );
}

async function verifyNodeProofs(
  briefRoot: string,
  nodes: ArchitectureNode[],
): Promise<ArchitectureNode[]> {
  return Promise.all(
    nodes.map(async (node) => {
      if (node.proof.length === 0) return node;
      return { ...node, proof: await verifyProofItems(briefRoot, node.proof) };
    }),
  );
}

async function verifyVerificationReport(
  briefRoot: string,
  verification?: VerificationReport,
): Promise<VerificationReport | undefined> {
  if (!verification) return undefined;
  const [screenshots, checks, statecharts] = await Promise.all([
    verifyProofItems(briefRoot, verification.screenshots),
    Promise.all(
      verification.checks.map(async (check) => {
        if (!check.screenshotPath?.trim()) return check;
        const exists = await fileExists(resolveProofPath(briefRoot, check.screenshotPath));
        return { ...check, screenshotVerifiedExists: exists };
      }),
    ),
    Promise.all(
      (verification.statecharts ?? []).map(async (sc) => {
        if (!sc.imagePath?.trim()) return sc;
        const exists = await fileExists(resolveProofPath(briefRoot, sc.imagePath));
        return { ...sc, imageVerifiedExists: exists };
      }),
    ),
  ]);
  return {
    ...verification,
    screenshots,
    checks,
    statecharts,
  };
}

export async function computeGitBriefState(
  paths: BriefPaths,
  branch: BranchBrief | null,
  signal?: AbortSignal,
): Promise<GitBriefState> {
  let commitsSinceUpdate = 0;
  let dirtyFilesCount = 0;
  let gitError: string | null = paths.gitError;

  if (paths.isGitRepo) {
    if (paths.headCommit && branch?.lastVerifiedCommit) {
      if (branch.lastVerifiedCommit !== paths.headCommit) {
        const countRes = await runGit(
          paths.briefRoot,
          ["rev-list", "--count", `${branch.lastVerifiedCommit}..HEAD`],
          signal,
        );
        if (countRes.ok) {
          const parsed = Number.parseInt(countRes.stdout, 10);
          commitsSinceUpdate = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
        } else {
          gitError = `Could not compare HEAD against verified commit ${branch.lastVerifiedCommit.slice(0, 7)}.`;
        }
      }
    }

    const statusRes = await runGit(
      paths.briefRoot,
      ["status", "--porcelain", "--untracked-files=normal"],
      signal,
    );
    if (statusRes.ok) {
      dirtyFilesCount = statusRes.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.includes(".brief/")).length;
    } else if (!gitError) {
      gitError = "Could not inspect git working tree status.";
    }
  }

  const branchMismatch = Boolean(
    paths.isGitRepo && branch && branch.branch && branch.branch !== paths.branchName,
  );

  return {
    isGitRepo: paths.isGitRepo,
    isLinkedWorktree: paths.isLinkedWorktree,
    branch: paths.branchName,
    briefBranch: branch?.branch ?? null,
    branchMismatch,
    headCommit: paths.headCommit,
    commitsSinceUpdate,
    dirtyFilesCount,
    gitError,
    repoRoot: paths.repoRoot,
    gitTopLevel: paths.gitTopLevel,
  };
}

export async function loadWorkspaceBrief(
  workspaceId: string,
  cwd: string,
  signal?: AbortSignal,
  briefId?: string | null,
): Promise<WorkspaceBriefPayload> {
  const paths = await resolveBriefPaths(cwd, signal, briefId);
  const [branchRes, repoRes] = await Promise.all([
    readBranchBriefSafe(paths),
    readRepoBaselineSafe(paths),
  ]);

  let branch = branchRes.brief;
  if (branch) {
    const [checkedDecisions, checkedNodes, checkedVerification] = await Promise.all([
      verifyDecisionProofs(paths.briefRoot, branch.decisions),
      verifyNodeProofs(paths.briefRoot, branch.architecture.nodes),
      verifyVerificationReport(paths.briefRoot, branch.verification),
    ]);
    branch = {
      ...branch,
      architecture: { ...branch.architecture, nodes: checkedNodes },
      decisions: checkedDecisions,
      verification: checkedVerification,
    };
  }

  let repo = repoRes.repo;
  if (repo) {
    repo = {
      ...repo,
      architecture: {
        ...repo.architecture,
        nodes: await verifyNodeProofs(paths.repoRoot ?? paths.briefRoot, repo.architecture.nodes),
      },
    };
  }

  const parseError = branchRes.error ?? repoRes.error;
  const [git, htmlExists, adrs] = await Promise.all([
    computeGitBriefState(paths, branch, signal),
    fileExists(paths.htmlPath),
    discoverProjectAdrs({
      briefRoot: paths.briefRoot,
      repoRoot: paths.repoRoot,
      isGitRepo: paths.isGitRepo,
      branchName: paths.branchName,
      branch,
      signal,
    }),
  ]);
  const summary = summarizeBranchBrief(branch, Boolean(repo), git, parseError);

  return {
    workspaceId,
    briefId: paths.briefId,
    workspaceDir: paths.briefRoot,
    htmlPath: paths.htmlPath,
    htmlExists,
    parseError,
    availableBriefs: [],
    subagents: [],
    adrs,
    branch,
    repo,
    git,
    summary,
  };
}

export async function archiveBranchBriefOnSwitch(paths: BriefPaths, oldBranch: string): Promise<string> {
  const safeBranch = oldBranch.replace(/[^a-zA-Z0-9._-]/g, "_");
  const baseName = paths.briefId === DEFAULT_BRIEF_ID ? "branch" : sanitizeBriefAgentId(paths.briefId);
  const archivePath = path.join(paths.branchDir, `${baseName}.${safeBranch}.json`);
  const raw = await readFile(paths.branchJsonPath, "utf8");
  await atomicWrite(archivePath, raw);
  return archivePath;
}

export function scheduleBriefHtmlRefresh(paths: BriefPaths, brief: BranchBrief): void {
  void (async () => {
    try {
      const repo = await readRepoBaseline(paths);
      const [checkedDecisions, checkedNodes, checkedVerification] = await Promise.all([
        verifyDecisionProofs(paths.briefRoot, brief.decisions),
        verifyNodeProofs(paths.briefRoot, brief.architecture.nodes),
        verifyVerificationReport(paths.briefRoot, brief.verification),
      ]);
      const withProof: BranchBrief = {
        ...brief,
        architecture: { ...brief.architecture, nodes: checkedNodes },
        decisions: checkedDecisions,
        verification: checkedVerification,
      };
      const git = await computeGitBriefState(paths, withProof);
      const proofDataUrls = await buildProofDataUrlMap(paths.briefRoot, withProof, repo);
      const html = renderBriefHtml({ branch: withProof, repo, git, proofDataUrls });
      await atomicWrite(paths.htmlPath, html);
    } catch {
      // Best-effort offline HTML regeneration.
    }
  })();
}

export async function saveBranchBrief(
  cwd: string,
  brief: BranchBrief,
  options?: {
    briefId?: string | null;
    paths?: BriefPaths;
    advanceVerifiedCommit?: boolean;
    preserveUpdatedAt?: boolean;
    skipHtml?: boolean;
    signal?: AbortSignal;
  },
): Promise<{ paths: BriefPaths; branch: BranchBrief; repo: RepoBaseline | null; git: GitBriefState }> {
  const paths = options?.paths ?? (await resolveBriefPaths(cwd, options?.signal, options?.briefId));
  await ensureGitExclude(paths.gitCommonDir);

  const verifiedCommit = options?.advanceVerifiedCommit
    ? (paths.headCommit ?? brief.lastVerifiedCommit)
    : brief.lastVerifiedCommit;

  const validated = branchBriefSchema.parse({
    ...brief,
    repoName: brief.repoName || paths.repoName,
    branch: brief.branch || paths.branchName,
    lastVerifiedCommit: verifiedCommit,
    updatedAt: options?.preserveUpdatedAt ? brief.updatedAt : new Date().toISOString(),
  });

  await atomicWrite(paths.branchJsonPath, `${JSON.stringify(validated, null, 2)}\n`);

  if (options?.skipHtml) {
    emitBriefChange(paths.briefRoot, "updated");
    scheduleBriefHtmlRefresh(paths, validated);
    const fastGit: GitBriefState = {
      isGitRepo: paths.isGitRepo,
      isLinkedWorktree: paths.isLinkedWorktree,
      branch: paths.branchName,
      briefBranch: validated.branch,
      branchMismatch: Boolean(paths.isGitRepo && validated.branch && validated.branch !== paths.branchName),
      headCommit: paths.headCommit,
      commitsSinceUpdate: 0,
      dirtyFilesCount: 0,
      gitError: paths.gitError,
      repoRoot: paths.repoRoot,
      gitTopLevel: paths.gitTopLevel,
    };
    return { paths, branch: validated, repo: null, git: fastGit };
  }

  const repo = await readRepoBaseline(paths);
  const [checkedDecisions, checkedNodes, checkedVerification] = await Promise.all([
    verifyDecisionProofs(paths.briefRoot, validated.decisions),
    verifyNodeProofs(paths.briefRoot, validated.architecture.nodes),
    verifyVerificationReport(paths.briefRoot, validated.verification),
  ]);
  const withProof: BranchBrief = {
    ...validated,
    architecture: { ...validated.architecture, nodes: checkedNodes },
    decisions: checkedDecisions,
    verification: checkedVerification,
  };
  const git = await computeGitBriefState(paths, withProof, options?.signal);
  const proofDataUrls = await buildProofDataUrlMap(paths.briefRoot, withProof, repo);
  const html = renderBriefHtml({ branch: withProof, repo, git, proofDataUrls });
  await atomicWrite(paths.htmlPath, html);
  emitBriefChange(paths.briefRoot, "updated");

  return { paths, branch: withProof, repo, git };
}

export async function saveRepoBaseline(
  cwd: string,
  baseline: RepoBaseline,
  signal?: AbortSignal,
): Promise<{ paths: BriefPaths; repo: RepoBaseline }> {
  const paths = await resolveBriefPaths(cwd, signal);
  await ensureGitExclude(paths.gitCommonDir);
  const validated = repoBaselineSchema.parse({
    ...baseline,
    repoName: baseline.repoName || paths.repoName,
    updatedAt: new Date().toISOString(),
  });
  await atomicWrite(paths.repoJsonPath, `${JSON.stringify(validated, null, 2)}\n`);

  const branchRes = await readBranchBriefSafe(paths);
  const branch = branchRes.brief;
  const git = await computeGitBriefState(paths, branch, signal);
  const proofDataUrls = await buildProofDataUrlMap(paths.briefRoot, branch, validated);
  const html = renderBriefHtml({ branch, repo: validated, git, proofDataUrls });
  await atomicWrite(paths.htmlPath, html);
  emitBriefChange(paths.briefRoot, "updated", paths.repoRoot);

  return { paths, repo: validated };
}
