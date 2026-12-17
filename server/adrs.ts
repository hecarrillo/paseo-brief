import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { ProjectAdr, ProjectAdrChangeStatus } from "../shared/contracts";
import type { BranchBrief } from "../shared/schema";

const execFileAsync = promisify(execFile);

const ADR_DIRS = ["docs/adr", "docs/adrs", "adr"] as const;
const MAX_ADR_FILES = 80;
const MAX_ADR_CONTENT_CHARS = 16_000;

async function runGitSafe(
  cwd: string,
  args: string[],
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      timeout: 3_000,
      maxBuffer: 1024 * 1024,
      signal,
    });
    return stdout;
  } catch {
    return null;
  }
}

async function resolveGitBaseRef(
  cwd: string,
  currentBranch: string | null,
  signal?: AbortSignal,
): Promise<string | null> {
  const candidates = ["origin/dev", "origin/main", "dev", "main"];
  for (const ref of candidates) {
    const shortName = ref.replace(/^origin\//, "");
    if (currentBranch && shortName === currentBranch) continue;
    const out = await runGitSafe(cwd, ["rev-parse", "--verify", "--quiet", ref], signal);
    if (out && out.trim().length > 0) {
      return ref;
    }
  }
  return null;
}

async function detectChangedAdrPaths(
  cwd: string,
  currentBranch: string | null,
  signal?: AbortSignal,
): Promise<Map<string, ProjectAdrChangeStatus>> {
  const changed = new Map<string, ProjectAdrChangeStatus>();

  const baseRef = await resolveGitBaseRef(cwd, currentBranch, signal);
  if (baseRef) {
    const diffOut = await runGitSafe(
      cwd,
      ["diff", "--name-status", `${baseRef}...HEAD`, "--", ...ADR_DIRS],
      signal,
    );
    if (diffOut) {
      for (const rawLine of diffOut.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        const parts = line.split(/\t+/);
        if (parts.length < 2) continue;
        const code = parts[0].charAt(0).toUpperCase();
        const relPath = (parts[parts.length - 1] ?? "").replace(/\\/g, "/");
        if (!relPath.endsWith(".md")) continue;
        if (code === "A" || code === "C") {
          changed.set(relPath, "added");
        } else if (code === "M" || code === "R") {
          if (!changed.has(relPath)) changed.set(relPath, "modified");
        }
      }
    }
  }

  const statusOut = await runGitSafe(
    cwd,
    ["status", "--porcelain", "--untracked-files=all", "--", ...ADR_DIRS],
    signal,
  );
  if (statusOut) {
    for (const rawLine of statusOut.split(/\r?\n/)) {
      if (rawLine.length < 4) continue;
      const xy = rawLine.slice(0, 2);
      const pathPart = rawLine.slice(3).trim();
      const relPath = (pathPart.includes(" -> ") ? pathPart.split(" -> ").pop()! : pathPart)
        .replace(/^"|"$/g, "")
        .replace(/\\/g, "/");
      if (!relPath.endsWith(".md")) continue;
      if (xy.includes("?") || xy.includes("A")) {
        changed.set(relPath, "added");
      } else if (xy.includes("M") || xy.includes("R")) {
        if (changed.get(relPath) !== "added") {
          changed.set(relPath, "modified");
        }
      }
    }
  }

  return changed;
}

function collectBriefReferencedPaths(branch: BranchBrief | null): Set<string> {
  const refs = new Set<string>();
  if (!branch) return refs;

  const addRef = (raw?: string) => {
    if (!raw) return;
    const normalized = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (!normalized) return;
    refs.add(normalized);
    const base = path.posix.basename(normalized);
    if (base) refs.add(base);
  };

  for (const dec of branch.decisions) {
    for (const p of dec.proof) {
      addRef(p.path);
      addRef(p.label);
    }
  }
  for (const node of branch.architecture.nodes) {
    for (const f of node.files) addRef(f);
    for (const p of node.proof) {
      addRef(p.path);
      addRef(p.label);
    }
  }
  return refs;
}

function humanizeFileName(fileName: string): string {
  return fileName
    .replace(/\.md$/i, "")
    .replace(/^\d+[-_]?/, "")
    .replace(/[-_]+/g, " ")
    .replace(/^\w/, (c) => c.toUpperCase());
}

function extractAdrId(fileName: string): string {
  const numMatch = /^(\d{1,5})[-_]/.exec(fileName);
  if (numMatch) return `ADR-${numMatch[1]}`;
  return fileName.replace(/\.md$/i, "");
}

function parseAdrMarkdown(fileName: string, rawContent: string): {
  title: string;
  status?: string;
  date?: string;
  summary: string;
} {
  const lines = rawContent.split(/\r?\n/);
  let title = humanizeFileName(fileName);
  let status: string | undefined;
  let date: string | undefined;
  const summaryLines: string[] = [];

  let inFrontmatter = false;
  let pastHeading = false;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();

    if (i === 0 && trimmed === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === "---") {
        inFrontmatter = false;
        continue;
      }
      const fmStatus = /^status\s*:\s*(.+)$/i.exec(trimmed);
      if (fmStatus && !status) status = fmStatus[1].trim().replace(/^["']|["']$/g, "");
      const fmDate = /^date\s*:\s*(.+)$/i.exec(trimmed);
      if (fmDate && !date) date = fmDate[1].trim().replace(/^["']|["']$/g, "");
      const fmTitle = /^title\s*:\s*(.+)$/i.exec(trimmed);
      if (fmTitle) title = fmTitle[1].trim().replace(/^["']|["']$/g, "");
      continue;
    }

    if (!pastHeading && /^#\s+/.test(trimmed)) {
      title = trimmed.replace(/^#+\s+/, "").trim();
      pastHeading = true;
      continue;
    }

    const statusMatch = /^(?:\*\*)?status(?:\*\*)?\s*:\s*(?:\*\*)?([^*\n]+?)(?:\*\*)?$/i.exec(trimmed);
    if (statusMatch && !status) {
      status = statusMatch[1].trim();
      continue;
    }

    const dateMatch = /^(?:\*\*)?date(?:\*\*)?\s*:\s*(?:\*\*)?([^*\n]+?)(?:\*\*)?$/i.exec(trimmed);
    if (dateMatch && !date) {
      date = dateMatch[1].trim();
      continue;
    }

    if (!trimmed) {
      if (summaryLines.length > 0) break;
      continue;
    }

    if (trimmed.startsWith("#") || trimmed.startsWith("```") || trimmed.startsWith("|")) {
      if (summaryLines.length > 0) break;
      continue;
    }

    summaryLines.push(trimmed);
    if (summaryLines.join(" ").length >= 220) break;
  }

  const rawSummary = summaryLines.join(" ").replace(/\s+/g, " ").trim();
  const summary =
    rawSummary.length > 220 ? `${rawSummary.slice(0, 217).trimEnd()}...` : rawSummary;

  return { title, status, date, summary };
}

export async function discoverProjectAdrs(options: {
  briefRoot: string;
  repoRoot: string | null;
  isGitRepo: boolean;
  branchName: string | null;
  branch: BranchBrief | null;
  signal?: AbortSignal;
}): Promise<ProjectAdr[]> {
  const roots = [options.briefRoot];
  if (options.repoRoot && path.resolve(options.repoRoot) !== path.resolve(options.briefRoot)) {
    roots.push(options.repoRoot);
  }

  let foundRoot: string | null = null;
  let foundRelDir: string | null = null;
  let entries: string[] = [];

  for (const root of roots) {
    for (const relDir of ADR_DIRS) {
      const fullDir = path.join(root, relDir);
      try {
        const names = await readdir(fullDir);
        const mdFiles = names.filter(
          (name) =>
            name.endsWith(".md") &&
            !/^(readme|index|template)\.md$/i.test(name),
        );
        if (mdFiles.length > 0) {
          foundRoot = root;
          foundRelDir = relDir;
          entries = mdFiles.slice(0, MAX_ADR_FILES);
          break;
        }
      } catch {
        // Directory does not exist.
      }
    }
    if (foundRoot) break;
  }

  if (!foundRoot || !foundRelDir || entries.length === 0) {
    return [];
  }

  const [changedMap, briefRefs] = await Promise.all([
    options.isGitRepo
      ? detectChangedAdrPaths(foundRoot, options.branchName, options.signal)
      : Promise.resolve(new Map<string, ProjectAdrChangeStatus>()),
    Promise.resolve(collectBriefReferencedPaths(options.branch)),
  ]);

  const adrs = await Promise.all(
    entries.map(async (fileName): Promise<ProjectAdr | null> => {
      const relativePath = `${foundRelDir}/${fileName}`;
      const fullPath = path.join(foundRoot!, relativePath);
      try {
        const [raw, info] = await Promise.all([readFile(fullPath, "utf8"), stat(fullPath)]);
        const parsed = parseAdrMarkdown(fileName, raw);
        const changeStatus: ProjectAdrChangeStatus = changedMap.get(relativePath) ?? "existing";
        const referencedInBrief =
          briefRefs.has(relativePath) || briefRefs.has(fileName);
        const content =
          raw.length > MAX_ADR_CONTENT_CHARS
            ? `${raw.slice(0, MAX_ADR_CONTENT_CHARS)}\n\n_(Truncated — open ${relativePath} for full text)_`
            : raw;

        return {
          id: extractAdrId(fileName),
          fileName,
          relativePath,
          title: parsed.title,
          status: parsed.status,
          date: parsed.date,
          summary: parsed.summary,
          content,
          changeStatus,
          referencedInBrief,
          updatedAt: info.mtime.toISOString(),
        };
      } catch {
        return null;
      }
    }),
  );

  const valid = adrs.filter((item): item is ProjectAdr => item !== null);
  const rank = (item: ProjectAdr) => {
    if (item.changeStatus === "added") return 0;
    if (item.changeStatus === "modified") return 1;
    if (item.referencedInBrief) return 2;
    return 3;
  };

  valid.sort((a, b) => {
    const rDiff = rank(a) - rank(b);
    if (rDiff !== 0) return rDiff;
    const mDiff = (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
    if (mDiff !== 0) return mDiff;
    return b.fileName.localeCompare(a.fileName, undefined, { numeric: true });
  });

  return valid;
}
