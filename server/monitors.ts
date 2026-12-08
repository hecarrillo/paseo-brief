import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  monitorAlertSchema,
  monitorCheckStatusSchema,
  monitorRowSchema,
  type MonitorAlert,
  type MonitorCheckStatus,
  type MonitorResult,
} from "../shared/contracts";
import { verificationTableSchema } from "../shared/schema";
import { resolveBriefPaths } from "./store";

const execFileAsync = promisify(execFile);

type PaseoServerApi = Parameters<Parameters<PluginServerContext["handle"]>[1]>[1]["paseo"];

const monitorDefinitionSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  repoName: z.string().min(1).optional(),
  cwd: z.string().min(1).default("."),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  format: z.enum(["json", "text"]).default("json"),
  timeoutMs: z.number().int().min(1000).max(120_000).default(35_000),
  ttlSeconds: z.number().int().min(10).max(3600).default(300),
  criticalOnError: z.boolean().default(true),
});

const monitorConfigFileSchema = z.object({
  monitors: z.array(monitorDefinitionSchema).default([]),
});

const jsonMonitorOutputSchema = z.object({
  status: monitorCheckStatusSchema,
  headline: z.string().min(1),
  rows: z.array(monitorRowSchema).default([]),
  alerts: z.array(monitorAlertSchema).default([]),
  tables: z.array(verificationTableSchema).default([]),
  rawOutput: z.string().optional(),
});

interface DiscoveredMonitor {
  key: string;
  configPath: string;
  repoPath: string;
  repoName: string;
  def: z.infer<typeof monitorDefinitionSchema>;
}

interface CachedMonitorEntry {
  result: MonitorResult;
  expiresAt: number;
}

const monitorCache = new Map<string, CachedMonitorEntry>();
const inFlightMonitors = new Map<string, Promise<MonitorResult>>();

function buildAugmentedPath(): string {
  const home = os.homedir();
  const extras = [
    path.join(home, ".local", "bin"),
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

function redactSecrets(text: string): string {
  return text
    .replace(/\b(?:postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?):\/\/[^\s"'`]+/gi, "[REDACTED_DB_URL]")
    .replace(/\bBearer\s+[A-Za-z0-9._-]{12,}/gi, "Bearer [REDACTED]")
    .replace(/\b(?:sk|pk|ghp|gho|xoxb|xoxp)-[A-Za-z0-9_-]{12,}/g, "[REDACTED_TOKEN]");
}

function expandHome(rawPath: string): string {
  if (rawPath === "~") return os.homedir();
  if (rawPath.startsWith("~/")) return path.join(os.homedir(), rawPath.slice(2));
  return rawPath;
}

async function readMonitorConfig(configPath: string): Promise<DiscoveredMonitor[]> {
  try {
    const raw = await readFile(configPath, "utf8");
    const parsed = monitorConfigFileSchema.parse(JSON.parse(raw));
    const configDir = path.dirname(configPath);
    // If config sits inside `<repo>/.brief/monitors.json`, baseDir is `<repo>`.
    const baseDir = path.basename(configDir) === ".brief" ? path.dirname(configDir) : configDir;

    return parsed.monitors.map((def) => {
      const expandedCwd = expandHome(def.cwd);
      const repoPath = path.isAbsolute(expandedCwd)
        ? path.resolve(expandedCwd)
        : path.resolve(baseDir, expandedCwd);
      const repoName = def.repoName?.trim() || path.basename(repoPath) || "repo";
      return {
        key: `${repoPath}::${def.id}`,
        configPath,
        repoPath,
        repoName,
        def,
      };
    });
  } catch {
    return [];
  }
}

async function discoverMonitors(
  paseo: PaseoServerApi,
  extraMonitorPaths: readonly string[] = [],
): Promise<DiscoveredMonitor[]> {
  const candidateConfigPaths = new Set<string>();
  candidateConfigPaths.add(path.join(os.homedir(), ".paseo", "brief-monitors.json"));

  const candidateDirs = new Set<string>();
  for (const raw of extraMonitorPaths) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    candidateDirs.add(path.resolve(expandHome(trimmed)));
  }

  try {
    const listed = await paseo.workspaces.list();
    for (const entry of listed.entries) {
      if (!entry.workspaceDirectory) continue;
      candidateDirs.add(path.resolve(entry.workspaceDirectory));
    }
  } catch {
    // Ignore workspace listing failures; still check global config & explicit paths.
  }

  // Also check git main repo root for each worktree so a single `<main-repo>/.brief/monitors.json` works across worktrees.
  await Promise.all(
    [...candidateDirs].map(async (dir) => {
      candidateConfigPaths.add(path.join(dir, ".brief", "monitors.json"));
      try {
        const paths = await resolveBriefPaths(dir);
        if (paths.repoRoot) {
          candidateConfigPaths.add(path.join(paths.repoRoot, ".brief", "monitors.json"));
        }
      } catch {
        // Ignore non-git or inaccessible directories.
      }
    }),
  );

  const byKey = new Map<string, DiscoveredMonitor>();
  const allDiscovered = await Promise.all(
    [...candidateConfigPaths].map((cfg) => readMonitorConfig(cfg)),
  );
  for (const list of allDiscovered) {
    for (const item of list) {
      if (!byKey.has(item.key)) {
        byKey.set(item.key, item);
      }
    }
  }
  return [...byKey.values()];
}

function extractJsonObject(stdout: string): unknown | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Some scripts print dotenv/log lines before the final JSON line; scan from last `{`.
    const lastBrace = trimmed.lastIndexOf("\n{");
    if (lastBrace >= 0) {
      try {
        return JSON.parse(trimmed.slice(lastBrace + 1));
      } catch {
        return null;
      }
    }
    const firstBrace = trimmed.indexOf("{");
    const lastClose = trimmed.lastIndexOf("}");
    if (firstBrace >= 0 && lastClose > firstBrace) {
      try {
        return JSON.parse(trimmed.slice(firstBrace, lastClose + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function executeMonitor(item: DiscoveredMonitor): Promise<MonitorResult> {
  const startedAt = Date.now();
  const checkedAt = new Date().toISOString();
  const { def, repoName, repoPath } = item;

  let stdout = "";
  let stderr = "";
  let exitCode = 0;
  let execError: string | null = null;

  try {
    const res = await execFileAsync(def.command, def.args, {
      cwd: repoPath,
      timeout: def.timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      env: {
        ...process.env,
        PATH: buildAugmentedPath(),
      },
    });
    stdout = res.stdout ?? "";
    stderr = res.stderr ?? "";
  } catch (err) {
    const e = err as {
      code?: number | string;
      stdout?: string;
      stderr?: string;
      message?: string;
      killed?: boolean;
    };
    stdout = e.stdout ?? "";
    stderr = e.stderr ?? "";
    exitCode = typeof e.code === "number" ? e.code : 1;
    execError = e.killed
      ? `Check timed out after ${Math.round(def.timeoutMs / 1000)}s.`
      : (e.message ?? "Monitor command failed.");
  }

  const durationMs = Math.max(0, Date.now() - startedAt);
  const safeStdout = redactSecrets(stdout).trim();
  const safeStderr = redactSecrets(stderr).trim();
  const combinedRaw = [safeStdout, safeStderr].filter(Boolean).join("\n").slice(0, 6000);

  if (def.format === "json") {
    const rawJson = extractJsonObject(stdout);
    const parsed = rawJson ? jsonMonitorOutputSchema.safeParse(rawJson) : null;
    if (parsed?.success) {
      const data = parsed.data;
      const alerts: MonitorAlert[] = data.alerts.map((a) => ({
        ...a,
        title: redactSecrets(a.title),
        detail: a.detail ? redactSecrets(a.detail) : undefined,
        monitorId: def.id,
        repoName,
      }));
      return {
        id: def.id,
        title: def.title,
        repoName,
        repoPath,
        status: data.status,
        headline: redactSecrets(data.headline),
        checkedAt,
        durationMs,
        rows: data.rows.map((r) => ({
          ...r,
          value: redactSecrets(r.value),
          detail: r.detail ? redactSecrets(r.detail) : undefined,
        })),
        alerts,
        tables: data.tables,
        rawOutput: data.rawOutput ? redactSecrets(data.rawOutput).slice(0, 6000) : undefined,
      };
    }

    const fallbackMsg = redactSecrets(safeStderr || safeStdout || execError || "Monitor returned invalid JSON.");
    const status: MonitorCheckStatus = exitCode === 0 ? "warn" : "error";
    return {
      id: def.id,
      title: def.title,
      repoName,
      repoPath,
      status,
      headline: fallbackMsg.split("\n")[0]?.slice(0, 180) || "Monitor check failed.",
      checkedAt,
      durationMs,
      rows: [],
      alerts:
        status === "error" && def.criticalOnError
          ? [
              {
                severity: "critical",
                title: `${def.title} failed`,
                detail: fallbackMsg.slice(0, 260),
                monitorId: def.id,
                repoName,
              },
            ]
          : [],
      tables: [],
      rawOutput: combinedRaw || undefined,
      error: fallbackMsg.slice(0, 400),
    };
  }

  // Plain-text command monitor
  const lines = safeStdout
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const status: MonitorCheckStatus = exitCode === 0 ? "ok" : "error";
  const headline =
    exitCode === 0
      ? lines[lines.length - 1]?.slice(0, 180) || "All checks passed."
      : lines[0]?.slice(0, 180) || redactSecrets(execError ?? "Check exited with an error.").slice(0, 180);

  return {
    id: def.id,
    title: def.title,
    repoName,
    repoPath,
    status,
    headline,
    checkedAt,
    durationMs,
    rows: lines.slice(0, 20).map((line, i) => ({
      label: `Line ${i + 1}`,
      status: /\b(drift|fail|error|missing)\b/i.test(line)
        ? "error"
        : /\b(warn|pending|behind)\b/i.test(line)
          ? "warn"
          : "ok",
      value: line.slice(0, 180),
    })),
    alerts:
      status === "error" && def.criticalOnError
        ? [
            {
              severity: "critical",
              title: `${def.title} reported an issue`,
              detail: headline,
              monitorId: def.id,
              repoName,
            },
          ]
        : [],
    tables: [],
    rawOutput: combinedRaw || undefined,
    error: status === "error" ? redactSecrets(execError ?? safeStderr).slice(0, 400) || undefined : undefined,
  };
}

async function runMonitorWithCache(
  item: DiscoveredMonitor,
  forceRefresh: boolean,
): Promise<MonitorResult> {
  const now = Date.now();
  if (!forceRefresh) {
    const cached = monitorCache.get(item.key);
    if (cached && cached.expiresAt > now) {
      return cached.result;
    }
  }
  const existing = inFlightMonitors.get(item.key);
  if (existing) return existing;

  const promise = executeMonitor(item)
    .then((result) => {
      monitorCache.set(item.key, {
        result,
        expiresAt: Date.now() + item.def.ttlSeconds * 1000,
      });
      return result;
    })
    .finally(() => {
      inFlightMonitors.delete(item.key);
    });

  inFlightMonitors.set(item.key, promise);
  return promise;
}

export function getCachedMonitorsSnapshot(): MonitorResult[] {
  return [...monitorCache.values()].map((e) => e.result);
}

export async function handleGetMonitors(
  input: { refresh?: boolean },
  paseo: PaseoServerApi,
  extraMonitorPaths: readonly string[] = [],
): Promise<{
  monitors: MonitorResult[];
  criticalAlerts: MonitorAlert[];
  checkedAt: string | null;
}> {
  const discovered = await discoverMonitors(paseo, extraMonitorPaths);
  if (discovered.length === 0) {
    return { monitors: [], criticalAlerts: [], checkedAt: null };
  }

  const monitors = await Promise.all(
    discovered.map((item) => runMonitorWithCache(item, Boolean(input.refresh))),
  );

  // Order error/warn monitors first so urgent issues sit at the top.
  const rank: Record<MonitorCheckStatus, number> = { error: 0, warn: 1, unknown: 2, ok: 3 };
  monitors.sort((a, b) => rank[a.status] - rank[b.status] || a.title.localeCompare(b.title));

  const criticalAlerts: MonitorAlert[] = [];
  for (const m of monitors) {
    for (const alert of m.alerts) {
      if (alert.severity === "critical" || alert.severity === "warning") {
        criticalAlerts.push(alert);
      }
    }
  }
  // Critical first, then warning
  criticalAlerts.sort((a, b) => {
    const sRank = { critical: 0, warning: 1, info: 2 };
    return sRank[a.severity] - sRank[b.severity];
  });

  const latestChecked = monitors.reduce<string | null>(
    (acc, m) => (!acc || m.checkedAt > acc ? m.checkedAt : acc),
    null,
  );

  return {
    monitors,
    criticalAlerts,
    checkedAt: latestChecked,
  };
}
