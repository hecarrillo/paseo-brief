import { execFile, spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type {
  InboxCitation,
  InboxRecentChange,
  MonitorResult,
} from "../shared/contracts";
import {
  computeBriefProgress,
  computeVerificationSummary,
  type BranchBrief,
} from "../shared/schema";
import { resolveBriefPurpose } from "../shared/share-copy";
import { getCachedMonitorsSnapshot } from "./monitors";
import {
  DEFAULT_BRIEF_ID,
  listBriefIdsInDirectory,
  readBranchBriefSafe,
  resolveBriefPaths,
} from "./store";

const execFileAsync = promisify(execFile);

type PaseoServerApi = Parameters<Parameters<PluginServerContext["handle"]>[1]>[1]["paseo"];

export interface IndexedAgentEntry {
  id: string;
  title: string;
  provider: string;
  status: string;
  workspaceId: string | null;
  cwd: string;
  updatedAt: string;
}

export interface IndexedBriefEntry {
  workspaceId: string;
  briefId: string;
  workspaceName: string;
  repoName: string;
  branchName: string;
  title: string;
  purpose: string;
  oneLiner: string | null;
  stage: string;
  completionPercent: number | null;
  verificationStatus: string;
  passingChecks: number;
  failingChecks: number;
  ownerAgentId: string | null;
  ownerAgentTitle: string | null;
  agents: Array<{ id: string; title: string; provider: string; status: string }>;
  parts: Array<{
    id: string;
    label: string;
    status: string;
    deliveryStage: string | null;
    verifiedSummary: string | null;
    files: string[];
  }>;
  decisions: Array<{
    id: string;
    title: string;
    status: string;
    updatedBy: string | null;
  }>;
  openQuestions: Array<{
    id: string;
    title: string;
    kind: string;
    askedBy: string | null;
  }>;
  recentUpdates: Array<{
    at: string;
    by: string;
    kind: string;
    summary: string;
  }>;
  recentCommits: string[];
  dirtyFiles: string[];
  updatedAt: string | null;
}

export interface InboxIndexSnapshot {
  indexedAt: string;
  workspaces: IndexedBriefEntry[];
  agents: IndexedAgentEntry[];
  monitors: MonitorResult[];
}

interface GitSnapshotCacheEntry {
  commits: string[];
  dirtyFiles: string[];
  expiresAt: number;
}

const gitSnapshotCache = new Map<string, GitSnapshotCacheEntry>();
let cachedIndex: { snapshot: InboxIndexSnapshot; expiresAt: number } | null = null;

function buildAugmentedPath(): string {
  const home = os.homedir();
  const extras = [
    path.join(home, ".local", "bin"),
    path.join(home, ".nvm", "versions", "node", process.version, "bin"),
    path.join(home, ".bun", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ];
  const current = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const merged: string[] = [];
  for (const dir of [...current, ...extras]) {
    if (dir && !merged.includes(dir)) merged.push(dir);
  }
  return merged.join(path.delimiter);
}

async function readQuickGitActivity(cwd: string): Promise<{ commits: string[]; dirtyFiles: string[] }> {
  const now = Date.now();
  const cached = gitSnapshotCache.get(cwd);
  if (cached && cached.expiresAt > now) {
    return { commits: cached.commits, dirtyFiles: cached.dirtyFiles };
  }

  let commits: string[] = [];
  let dirtyFiles: string[] = [];
  try {
    const [logRes, statusRes] = await Promise.all([
      execFileAsync("git", ["log", "--format=%h %ad %s", "--date=short", "-n", "6"], {
        cwd,
        timeout: 2500,
        maxBuffer: 256 * 1024,
      }).catch(() => ({ stdout: "" })),
      execFileAsync("git", ["status", "--porcelain"], {
        cwd,
        timeout: 2500,
        maxBuffer: 256 * 1024,
      }).catch(() => ({ stdout: "" })),
    ]);
    commits = logRes.stdout
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 6);
    dirtyFiles = statusRes.stdout
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 12);
  } catch {
    // Non-git or unavailable
  }

  gitSnapshotCache.set(cwd, { commits, dirtyFiles, expiresAt: now + 45_000 });
  return { commits, dirtyFiles };
}

function summarizeBriefEntry(
  workspaceId: string,
  briefId: string,
  workspaceName: string,
  repoName: string,
  branchName: string,
  brief: BranchBrief | null,
  wsAgents: IndexedAgentEntry[],
  gitActivity: { commits: string[]; dirtyFiles: string[] },
): IndexedBriefEntry {
  const progress = brief ? computeBriefProgress(brief) : null;
  const verification = brief ? computeVerificationSummary(brief) : null;

  return {
    workspaceId,
    briefId,
    workspaceName,
    repoName: brief?.repoName || repoName,
    branchName: brief?.branch || branchName,
    title: brief?.title || workspaceName,
    purpose: brief ? resolveBriefPurpose(brief) : "",
    oneLiner: brief?.oneLiner?.trim() || null,
    stage: brief?.stage ?? "planning",
    completionPercent: progress?.completionPercent ?? null,
    verificationStatus: verification?.status ?? "unverified",
    passingChecks: verification?.passCount ?? 0,
    failingChecks: verification?.failCount ?? 0,
    ownerAgentId: brief?.ownerAgentId ?? brief?.updatedByAgentId ?? wsAgents[0]?.id ?? null,
    ownerAgentTitle: brief?.ownerAgentTitle ?? brief?.updatedByAgentTitle ?? wsAgents[0]?.title ?? null,
    agents: wsAgents.map((a) => ({
      id: a.id,
      title: a.title,
      provider: a.provider,
      status: a.status,
    })),
    parts: (brief?.architecture.nodes ?? []).slice(0, 12).map((n) => ({
      id: n.id,
      label: n.label,
      status: n.status,
      deliveryStage: n.deliveryStage ?? null,
      verifiedSummary: n.verifiedSummary ?? null,
      files: n.files.slice(0, 6),
    })),
    decisions: (brief?.decisions ?? [])
      .filter((d) => d.status !== "superseded")
      .slice(0, 14)
      .map((d) => ({
        id: d.id,
        title: d.title,
        status: d.status,
        updatedBy: d.updatedByAgentTitle ?? null,
      })),
    openQuestions: (brief?.questions ?? [])
      .filter((q) => q.status === "open")
      .slice(0, 10)
      .map((q) => ({
        id: q.id,
        title: q.title,
        kind: q.kind,
        askedBy: q.askedByAgentTitle ?? null,
      })),
    recentUpdates: (brief?.updates ?? []).slice(0, 8).map((u) => ({
      at: u.at,
      by: u.by,
      kind: u.kind,
      summary: u.summary,
    })),
    recentCommits: gitActivity.commits,
    dirtyFiles: gitActivity.dirtyFiles,
    updatedAt: brief?.updatedAt ?? wsAgents[0]?.updatedAt ?? null,
  };
}

export async function buildInboxIndex(
  paseo: PaseoServerApi,
  forceRefresh = false,
): Promise<InboxIndexSnapshot> {
  const now = Date.now();
  if (!forceRefresh && cachedIndex && cachedIndex.expiresAt > now) {
    return cachedIndex.snapshot;
  }

  const [{ entries: workspaceEntries }, { entries: agentEntries }] = await Promise.all([
    paseo.workspaces.list().catch(() => ({ entries: [] })),
    paseo.agents.list().catch(() => ({ entries: [] })),
  ]);

  const indexedAgents: IndexedAgentEntry[] = agentEntries
    .filter((e) => !e.agent.archivedAt)
    .map((e) => ({
      id: e.agent.id,
      title: e.agent.title || e.agent.provider,
      provider: e.agent.provider,
      status: e.agent.status,
      workspaceId: e.agent.workspaceId ?? null,
      cwd: e.agent.cwd,
      updatedAt: e.agent.updatedAt,
    }));

  const agentsByWorkspace = new Map<string, IndexedAgentEntry[]>();
  const agentsByCwd = new Map<string, IndexedAgentEntry[]>();
  for (const agent of indexedAgents) {
    if (agent.workspaceId) {
      const list = agentsByWorkspace.get(agent.workspaceId) ?? [];
      list.push(agent);
      agentsByWorkspace.set(agent.workspaceId, list);
    }
    const normCwd = path.resolve(agent.cwd);
    const cwdList = agentsByCwd.get(normCwd) ?? [];
    cwdList.push(agent);
    agentsByCwd.set(normCwd, cwdList);
  }

  const workspaceResults: IndexedBriefEntry[] = [];
  await Promise.all(
    workspaceEntries.map(async (ws) => {
      const dir = ws.workspaceDirectory;
      if (!dir) return;
      const wsName = ws.title || ws.name || path.basename(dir);
      const normDir = path.resolve(dir);
      const wsAgents = [
        ...(agentsByWorkspace.get(ws.id) ?? []),
        ...(agentsByCwd.get(normDir) ?? []).filter(
          (a) => !(agentsByWorkspace.get(ws.id) ?? []).some((x) => x.id === a.id),
        ),
      ];
      const [briefIds, gitActivity, defaultPaths] = await Promise.all([
        listBriefIdsInDirectory(dir).catch(() => [] as string[]),
        readQuickGitActivity(dir),
        resolveBriefPaths(dir).catch(() => null),
      ]);
      const repoName = defaultPaths?.repoName || path.basename(dir);
      const branchName = defaultPaths?.branchName || "workspace";

      if (briefIds.length === 0) {
        if (wsAgents.length > 0 || gitActivity.dirtyFiles.length > 0) {
          workspaceResults.push(
            summarizeBriefEntry(
              ws.id,
              DEFAULT_BRIEF_ID,
              wsName,
              repoName,
              branchName,
              null,
              wsAgents,
              gitActivity,
            ),
          );
        }
        return;
      }

      for (const bid of briefIds) {
        try {
          const paths = await resolveBriefPaths(dir, undefined, bid);
          const readRes = await readBranchBriefSafe(paths);
          if (readRes.status === "ok" && readRes.brief) {
            workspaceResults.push(
              summarizeBriefEntry(
                ws.id,
                bid,
                wsName,
                repoName,
                branchName,
                readRes.brief,
                wsAgents,
                gitActivity,
              ),
            );
          }
        } catch {
          // Ignore unreadable briefs.
        }
      }
    }),
  );

  workspaceResults.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));

  const snapshot: InboxIndexSnapshot = {
    indexedAt: new Date().toISOString(),
    workspaces: workspaceResults,
    agents: indexedAgents,
    monitors: getCachedMonitorsSnapshot(),
  };

  cachedIndex = { snapshot, expiresAt: now + 20_000 };

  // Best-effort persist compact index cache on disk for fast inspection/debugging.
  void (async () => {
    try {
      const cacheDir = path.join(os.homedir(), ".paseo", "cache");
      await mkdir(cacheDir, { recursive: true });
      await writeFile(
        path.join(cacheDir, "paseo-brief-index.json"),
        `${JSON.stringify(snapshot, null, 2)}\n`,
        "utf8",
      );
    } catch {
      // Ignore cache write errors.
    }
  })();

  return snapshot;
}

export async function handleGetInboxIndexSummary(
  input: { refresh?: boolean },
  paseo: PaseoServerApi,
): Promise<{
  indexedAt: string;
  workspaceCount: number;
  agentCount: number;
  recentChanges: InboxRecentChange[];
}> {
  const snapshot = await buildInboxIndex(paseo, Boolean(input.refresh));
  const recentChanges: InboxRecentChange[] = snapshot.workspaces.slice(0, 12).map((w) => ({
    workspaceId: w.workspaceId,
    briefId: w.briefId,
    title: w.title,
    repoBranch: `${w.repoName}/${w.branchName}`,
    agentTitle: w.ownerAgentTitle ?? w.agents[0]?.title ?? null,
    stageLabel: w.stage,
    summary:
      w.recentUpdates[0]?.summary ||
      w.oneLiner ||
      w.purpose ||
      w.recentCommits[0] ||
      "Active workspace",
    updatedAt: w.updatedAt,
  }));

  return {
    indexedAt: snapshot.indexedAt,
    workspaceCount: snapshot.workspaces.length,
    agentCount: snapshot.agents.length,
    recentChanges,
  };
}

function buildCompactContextDigest(snapshot: InboxIndexSnapshot): string {
  const lines: string[] = [];
  lines.push(`# Workspace & Agent Index (indexed at ${snapshot.indexedAt})`);
  lines.push(`Total briefs/workspaces: ${snapshot.workspaces.length}, Active agents: ${snapshot.agents.length}`);

  if (snapshot.monitors.length > 0) {
    lines.push("\n## Environment & Ledger Health Monitors");
    for (const m of snapshot.monitors) {
      lines.push(`- [${m.status.toUpperCase()}] ${m.title} (${m.repoName}): ${m.headline}`);
      for (const r of m.rows.slice(0, 8)) {
        lines.push(`  - ${r.label}: ${r.value} (${r.status})${r.detail ? ` — ${r.detail}` : ""}`);
      }
      for (const a of m.alerts.slice(0, 5)) {
        lines.push(`  - ALERT [${a.severity}]: ${a.title}${a.detail ? ` — ${a.detail}` : ""}`);
      }
    }
  }

  lines.push("\n## Workspaces, Briefs, and Agents");
  for (const w of snapshot.workspaces.slice(0, 28)) {
    const agentList =
      w.agents.length > 0
        ? w.agents.map((a) => `${a.title} (${a.provider}, ${a.status}, id=${a.id})`).join("; ")
        : "none";
    lines.push(
      `\n### ${w.title} | ref: workspaceId=${w.workspaceId} briefId=${w.briefId} | repo=${w.repoName}/${w.branchName}`,
    );
    lines.push(
      `Stage: ${w.stage}${w.completionPercent !== null ? ` (${w.completionPercent}%)` : ""} | Verification: ${w.verificationStatus} (${w.passingChecks} pass, ${w.failingChecks} fail) | Updated: ${w.updatedAt ?? "unknown"}`,
    );
    if (w.purpose) lines.push(`Purpose: ${w.purpose}`);
    if (w.oneLiner) lines.push(`One-liner: ${w.oneLiner}`);
    lines.push(`Owner agent: ${w.ownerAgentTitle ?? "none"}${w.ownerAgentId ? ` (${w.ownerAgentId})` : ""} | Workspace agents: ${agentList}`);
    if (w.parts.length > 0) {
      const partSummary = w.parts
        .map(
          (p) =>
            `${p.label} [${p.deliveryStage ?? p.status}]${p.files.length > 0 ? ` files: ${p.files.slice(0, 3).join(", ")}` : ""}${p.verifiedSummary ? ` — ${p.verifiedSummary}` : ""}`,
        )
        .join(" | ");
      lines.push(`Parts: ${partSummary}`);
    }
    if (w.decisions.length > 0) {
      lines.push(
        `Decisions: ${w.decisions
          .slice(0, 8)
          .map((d) => `${d.title} (${d.status}${d.updatedBy ? `, by ${d.updatedBy}` : ""})`)
          .join("; ")}`,
      );
    }
    if (w.openQuestions.length > 0) {
      lines.push(
        `Open questions: ${w.openQuestions
          .slice(0, 5)
          .map((q) => `${q.title} [${q.kind}]`)
          .join("; ")}`,
      );
    }
    if (w.recentUpdates.length > 0) {
      lines.push(
        `Recent brief updates: ${w.recentUpdates
          .slice(0, 4)
          .map((u) => `[${u.by}] ${u.summary}`)
          .join(" | ")}`,
      );
    }
    if (w.recentCommits.length > 0) {
      lines.push(`Recent git commits: ${w.recentCommits.slice(0, 4).join(" | ")}`);
    }
    if (w.dirtyFiles.length > 0) {
      lines.push(`Dirty files: ${w.dirtyFiles.slice(0, 6).join(", ")}`);
    }
  }

  return lines.join("\n").slice(0, 48_000);
}

function runHeadlessProcess(
  command: string,
  args: string[],
  stdinText: string,
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        PATH: buildAugmentedPath(),
      },
    });

    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGTERM");
      reject(new Error(`Headless ${command} timed out after ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: code ?? 1 });
    });

    child.stdin.write(stdinText);
    child.stdin.end();
  });
}

function extractCitations(
  rawText: string,
  snapshot: InboxIndexSnapshot,
): { cleanText: string; citations: InboxCitation[] } {
  const byWsBrief = new Map<string, IndexedBriefEntry>();
  const byWs = new Map<string, IndexedBriefEntry>();
  for (const w of snapshot.workspaces) {
    byWsBrief.set(`${w.workspaceId}::${w.briefId}`, w);
    if (!byWs.has(w.workspaceId)) byWs.set(w.workspaceId, w);
  }

  const seen = new Set<string>();
  const citations: InboxCitation[] = [];

  const cleanText = rawText.replace(
    /\[\[cite:([^|\]]+)(?:\|([^|\]]*))?(?:\|([^|\]]*))?(?:\|([^\]]*))?\]\]/g,
    (_full, rawWsId: string, rawBriefId?: string, rawAgentId?: string, rawLabel?: string) => {
      const wsId = rawWsId.trim();
      const briefId = rawBriefId?.trim() || DEFAULT_BRIEF_ID;
      const entry = byWsBrief.get(`${wsId}::${briefId}`) ?? byWs.get(wsId);
      const label = rawLabel?.trim() || entry?.title || wsId;
      if (entry) {
        const key = `${entry.workspaceId}::${entry.briefId}`;
        if (!seen.has(key)) {
          seen.add(key);
          citations.push({
            workspaceId: entry.workspaceId,
            briefId: entry.briefId,
            agentId: rawAgentId?.trim() || entry.ownerAgentId || undefined,
            label,
            repoBranch: `${entry.repoName}/${entry.branchName}`,
          });
        }
      }
      return `**${label}**`;
    },
  );

  // Fallback: match explicitly mentioned project titles or repo/branch pairs so user still gets jump pills.
  if (citations.length === 0) {
    const lower = cleanText.toLowerCase();
    for (const w of snapshot.workspaces) {
      if (citations.length >= 5) break;
      const branchNeedle = w.branchName.toLowerCase();
      const titleNeedle = w.title.toLowerCase();
      const matched =
        (titleNeedle.length >= 6 && lower.includes(titleNeedle)) ||
        (branchNeedle.length >= 6 && branchNeedle !== "main" && branchNeedle !== "dev" && lower.includes(branchNeedle));
      if (matched) {
        const key = `${w.workspaceId}::${w.briefId}`;
        if (!seen.has(key)) {
          seen.add(key);
          citations.push({
            workspaceId: w.workspaceId,
            briefId: w.briefId,
            agentId: w.ownerAgentId ?? undefined,
            label: w.title,
            repoBranch: `${w.repoName}/${w.branchName}`,
          });
        }
      }
    }
  }

  return { cleanText: cleanText.trim(), citations };
}

export async function handleAskInbox(
  input: {
    question: string;
    history?: Array<{ role: "user" | "assistant"; text: string }>;
    provider?: "claude" | "codex";
    model?: string;
  },
  paseo: PaseoServerApi,
  defaults: { provider: "claude" | "codex"; model: string },
): Promise<{
  ok: boolean;
  answer: string;
  citations: InboxCitation[];
  provider: string;
  model: string;
  durationMs: number;
  indexedWorkspaces: number;
  indexedAgents: number;
  error?: string;
}> {
  const startedAt = Date.now();
  const provider = input.provider ?? defaults.provider ?? "claude";
  const model = input.model?.trim() || defaults.model || (provider === "claude" ? "sonnet" : "default");

  const snapshot = await buildInboxIndex(paseo, false);
  const digest = buildCompactContextDigest(snapshot);

  const systemPrompt = [
    "You are the headless Paseo Brief Inbox assistant.",
    "Answer the user's question strictly from the Workspace, Agent, Git, and Environment Health Index provided.",
    "Be direct, concise, and factual. Name the exact agent title, project title, repo/branch, and changed files/commits when known.",
    "When referencing a specific workspace or project from the index, include an inline citation tag using its exact IDs: [[cite:workspaceId|briefId|agentId|Short Project Title]].",
    "If the index does not show who made a change, say so plainly instead of guessing.",
  ].join("\n");

  const historyBlock =
    input.history && input.history.length > 0
      ? `\n\n## Prior Q&A\n${input.history
          .slice(-6)
          .map((h) => `${h.role === "user" ? "User" : "Assistant"}: ${h.text}`)
          .join("\n")}`
      : "";

  const userPayload = `${digest}${historyBlock}\n\n## User Question\n${input.question.trim()}`;

  try {
    let stdout = "";
    let stderr = "";
    let exitCode = 0;

    if (provider === "codex") {
      const args = ["exec", "--sandbox", "read-only"];
      if (model && model !== "default") {
        args.push("--model", model);
      }
      args.push("-");
      const res = await runHeadlessProcess(
        "codex",
        args,
        `${systemPrompt}\n\n${userPayload}`,
        45_000,
      );
      stdout = res.stdout;
      stderr = res.stderr;
      exitCode = res.exitCode;
    } else {
      const args = [
        "-p",
        "--model",
        model === "default" ? "sonnet" : model,
        "--output-format",
        "text",
        "--no-session-persistence",
        "--tools",
        "",
        "--system-prompt",
        systemPrompt,
      ];
      const res = await runHeadlessProcess("claude", args, userPayload, 45_000);
      stdout = res.stdout;
      stderr = res.stderr;
      exitCode = res.exitCode;
    }

    const durationMs = Math.max(0, Date.now() - startedAt);
    if (exitCode !== 0 && !stdout.trim()) {
      const errMsg = stderr.trim() || `${provider} exited with status ${exitCode}.`;
      return {
        ok: false,
        answer: "",
        citations: [],
        provider,
        model,
        durationMs,
        indexedWorkspaces: snapshot.workspaces.length,
        indexedAgents: snapshot.agents.length,
        error: errMsg.slice(0, 400),
      };
    }

    const { cleanText, citations } = extractCitations(stdout, snapshot);
    return {
      ok: true,
      answer: cleanText || "No response returned.",
      citations,
      provider,
      model,
      durationMs,
      indexedWorkspaces: snapshot.workspaces.length,
      indexedAgents: snapshot.agents.length,
    };
  } catch (err) {
    const durationMs = Math.max(0, Date.now() - startedAt);
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      answer: "",
      citations: [],
      provider,
      model,
      durationMs,
      indexedWorkspaces: snapshot.workspaces.length,
      indexedAgents: snapshot.agents.length,
      error: msg.slice(0, 400),
    };
  }
}
