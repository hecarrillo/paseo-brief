import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { access, readFile, stat, writeFile } from "node:fs/promises";
import http, { type IncomingMessage, type Server, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const PREFERRED_PORT = 47821;
const TAILSCALE_MOUNT_PATH = "/paseo-brief";
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_TOKENS = 120;
const REGISTRY_FILE = path.join(os.tmpdir(), "paseo-brief-report-links.json");

interface ExportTokenRecord {
  token: string;
  filePath: string;
  fileName: string;
  contentType: string;
  createdAt: number;
  expiresAt: number;
}

interface TailscaleInfo {
  bin: string;
  dnsName: string | null;
  ip: string | null;
  httpsCapable: boolean;
}

let activeServer: Server | null = null;
let activePort: number | null = null;
let activeBindHost: string | null = null;
let tailscaleServeConfiguredPort: number | null = null;
let tailscaleBaseUrl: string | null = null;
let startingPromise: Promise<void> | null = null;

const tokenMap = new Map<string, ExportTokenRecord>();
let registryLoaded = false;

async function loadRegistryOnce(): Promise<void> {
  if (registryLoaded) return;
  registryLoaded = true;
  try {
    const raw = await readFile(REGISTRY_FILE, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;
    const now = Date.now();
    for (const item of parsed) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as ExportTokenRecord).token === "string" &&
        typeof (item as ExportTokenRecord).filePath === "string" &&
        typeof (item as ExportTokenRecord).fileName === "string" &&
        typeof (item as ExportTokenRecord).contentType === "string" &&
        typeof (item as ExportTokenRecord).expiresAt === "number" &&
        (item as ExportTokenRecord).expiresAt > now
      ) {
        tokenMap.set((item as ExportTokenRecord).token, item as ExportTokenRecord);
      }
    }
  } catch {
    // No persisted registry yet.
  }
}

async function persistRegistry(): Promise<void> {
  try {
    const now = Date.now();
    const list = [...tokenMap.values()]
      .filter((r) => r.expiresAt > now)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, MAX_TOKENS);
    await writeFile(REGISTRY_FILE, JSON.stringify(list), "utf8");
  } catch {
    // Non-fatal; in-memory registry still serves requests.
  }
}

async function findTailscaleBinary(): Promise<string | null> {
  const candidates =
    process.platform === "darwin"
      ? [
          "/usr/local/bin/tailscale",
          "/opt/homebrew/bin/tailscale",
          "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
          "tailscale",
        ]
      : ["tailscale", "/usr/bin/tailscale", "/usr/local/bin/tailscale"];

  for (const candidate of candidates) {
    if (candidate === "tailscale") {
      try {
        await execFileAsync("tailscale", ["version"], { timeout: 2_000 });
        return "tailscale";
      } catch {
        continue;
      }
    }
    try {
      await access(candidate);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

async function inspectTailscale(): Promise<TailscaleInfo | null> {
  const bin = await findTailscaleBinary();
  if (!bin) return null;
  try {
    const { stdout } = await execFileAsync(bin, ["status", "--json"], { timeout: 4_000 });
    const status = JSON.parse(stdout) as {
      BackendState?: string;
      TailscaleIPs?: string[];
      Self?: {
        DNSName?: string;
        TailscaleIPs?: string[];
        Capabilities?: string[];
      };
    };
    if (status.BackendState !== "Running") return null;
    const rawDns = status.Self?.DNSName?.trim() ?? "";
    const dnsName = rawDns ? rawDns.replace(/\.+$/, "") : null;
    const ips = status.Self?.TailscaleIPs ?? status.TailscaleIPs ?? [];
    const ipv4 = ips.find((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip)) ?? ips[0] ?? null;
    const caps = status.Self?.Capabilities ?? [];
    const httpsCapable = caps.some(
      (c) => c === "https" || c.toLowerCase().includes("https"),
    );
    return { bin, dnsName, ip: ipv4, httpsCapable };
  } catch {
    return null;
  }
}

function handleHttpRequest(req: IncomingMessage, res: ServerResponse): void {
  const method = req.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") {
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Method Not Allowed");
    return;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad Request");
    return;
  }

  // Strip optional /paseo-brief prefix if proxied with path preserved.
  const pathname = parsedUrl.pathname.replace(/^\/paseo-brief(?=\/|$)/, "");
  if (pathname === "/health" || pathname === "/healthz") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  const match = /^\/r\/([A-Za-z0-9_-]{8,64})(?:\/[^/]*)?$/.exec(pathname);
  if (!match) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Report not found");
    return;
  }

  const token = match[1];
  const record = tokenMap.get(token);
  if (!record || record.expiresAt <= Date.now()) {
    tokenMap.delete(token);
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Report link expired or not found. Export the PDF again from Paseo.");
    return;
  }

  const ext = path.extname(record.filePath).toLowerCase();
  if (ext !== ".pdf" && ext !== ".html") {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden file type");
    return;
  }

  const forceDownload = parsedUrl.searchParams.get("download") === "1";
  const safeFileName = record.fileName.replace(/["\\\r\n]/g, "_");
  const disposition = forceDownload
    ? `attachment; filename="${safeFileName}"`
    : `inline; filename="${safeFileName}"`;

  void (async () => {
    try {
      const info = await stat(record.filePath);
      if (!info.isFile()) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Report file missing on disk.");
        return;
      }
      const bytes = await readFile(record.filePath);
      res.writeHead(200, {
        "Content-Type": record.contentType,
        "Content-Length": String(bytes.byteLength),
        "Content-Disposition": disposition,
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
      });
      if (method === "HEAD") {
        res.end();
      } else {
        res.end(bytes);
      }
    } catch {
      if (!res.headersSent) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Could not read report file.");
      }
    }
  })();
}

function listenOn(host: string, port: number): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handleHttpRequest);
    const onError = (err: Error) => {
      server.removeListener("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      const addr = server.address();
      const boundPort = typeof addr === "object" && addr ? addr.port : port;
      resolve({ server, port: boundPort });
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

async function ensureServerRunning(): Promise<{
  port: number;
  localOrigin: string;
  tailscaleOrigin: string | null;
}> {
  await loadRegistryOnce();

  if (startingPromise) {
    await startingPromise;
  }

  if (!activeServer || activePort === null) {
    startingPromise = (async () => {
      // Try preferred port on loopback first so `tailscale serve` config stays stable across restarts.
      try {
        const bound = await listenOn("127.0.0.1", PREFERRED_PORT);
        activeServer = bound.server;
        activePort = bound.port;
        activeBindHost = "127.0.0.1";
      } catch {
        const bound = await listenOn("127.0.0.1", 0);
        activeServer = bound.server;
        activePort = bound.port;
        activeBindHost = "127.0.0.1";
      }
    })();
    try {
      await startingPromise;
    } finally {
      startingPromise = null;
    }
  }

  const port = activePort!;
  const localOrigin = `http://127.0.0.1:${port}`;

  // Configure tailnet-only HTTPS via `tailscale serve --bg --set-path /paseo-brief http://127.0.0.1:<port>`.
  // Deterministic, private to the tailnet (never public Funnel), preserves all existing serve mounts.
  if (tailscaleServeConfiguredPort !== port || !tailscaleBaseUrl) {
    const ts = await inspectTailscale();
    if (ts?.dnsName) {
      try {
        await execFileAsync(
          ts.bin,
          [
            "serve",
            "--bg",
            "--set-path",
            TAILSCALE_MOUNT_PATH,
            `http://127.0.0.1:${port}`,
          ],
          { timeout: 6_000 },
        );
        tailscaleServeConfiguredPort = port;
        tailscaleBaseUrl = `https://${ts.dnsName}${TAILSCALE_MOUNT_PATH}`;
      } catch {
        // Fallback: if `tailscale serve` is unavailable, check if a direct tailnet IP bind works.
        if (ts.ip && activeBindHost === "127.0.0.1") {
          try {
            const tsBound = await listenOn(ts.ip, 0);
            activeServer?.close();
            activeServer = tsBound.server;
            activePort = tsBound.port;
            activeBindHost = ts.ip;
            tailscaleServeConfiguredPort = tsBound.port;
            tailscaleBaseUrl = `http://${ts.ip}:${tsBound.port}`;
          } catch {
            tailscaleBaseUrl = null;
          }
        }
      }
    }
  }

  return {
    port: activePort!,
    localOrigin: activeBindHost === "127.0.0.1" ? localOrigin : `http://${activeBindHost}:${activePort!}`,
    tailscaleOrigin: tailscaleBaseUrl,
  };
}

export interface PublishedReportUrls {
  localUrl: string;
  tailscaleUrl: string | null;
}

/**
 * Registers an exported proof report (.pdf or .html) on the deterministic built-in HTTP server
 * and returns both a localhost URL and a tailnet-only HTTPS Tailscale URL (if Tailscale is running).
 */
export async function publishExportedReport(params: {
  filePath: string;
  fileName: string;
  contentType: string;
}): Promise<PublishedReportUrls> {
  const { localOrigin, tailscaleOrigin } = await ensureServerRunning();

  // Reuse an existing live token for the exact same file path if one exists.
  const now = Date.now();
  const resolved = path.resolve(params.filePath);
  let token: string | null = null;
  for (const existing of tokenMap.values()) {
    if (existing.filePath === resolved && existing.expiresAt > now + 60_000) {
      token = existing.token;
      existing.fileName = params.fileName;
      existing.contentType = params.contentType;
      existing.expiresAt = now + TOKEN_TTL_MS;
      break;
    }
  }

  if (!token) {
    token = crypto.randomBytes(12).toString("base64url");
    tokenMap.set(token, {
      token,
      filePath: resolved,
      fileName: params.fileName,
      contentType: params.contentType,
      createdAt: now,
      expiresAt: now + TOKEN_TTL_MS,
    });
  }

  // Prune expired or overflowing tokens.
  if (tokenMap.size > MAX_TOKENS) {
    const sorted = [...tokenMap.values()].sort((a, b) => a.createdAt - b.createdAt);
    for (const item of sorted.slice(0, tokenMap.size - MAX_TOKENS)) {
      tokenMap.delete(item.token);
    }
  }
  await persistRegistry();

  const encodedName = encodeURIComponent(params.fileName);
  const route = `/r/${token}/${encodedName}`;
  return {
    localUrl: `${localOrigin}${route}`,
    tailscaleUrl: tailscaleOrigin ? `${tailscaleOrigin}${route}` : null,
  };
}

/** Stops the in-process report HTTP server cleanly on plugin reload/shutdown. */
export function closeReportServer(): void {
  if (activeServer) {
    try {
      activeServer.close();
    } catch {
      // Ignore close errors.
    }
  }
  activeServer = null;
  activePort = null;
  activeBindHost = null;
  tailscaleServeConfiguredPort = null;
}
