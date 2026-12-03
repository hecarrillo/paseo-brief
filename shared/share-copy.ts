import type { BranchBrief } from "./schema";

const PLACEHOLDER_SUMMARIES = new Set([
  "active worktree branch brief.",
  "active worktree branch brief",
  "shared brief",
  "shared brief.",
]);

export function isPlaceholderSummary(text?: string | null): boolean {
  if (!text) return true;
  const normalized = text.trim().toLowerCase();
  if (!normalized) return true;
  return PLACEHOLDER_SUMMARIES.has(normalized);
}

/**
 * Resolve the primary purpose sentence shown directly under the brief title.
 * Prefers `summary` (what the project is), falling back to `architecture.summary`
 * then `impactSummary` only when `summary` is empty or a placeholder.
 */
export function resolveBriefPurpose(
  brief: Pick<BranchBrief, "summary" | "impactSummary" | "architecture">,
): string {
  if (!isPlaceholderSummary(brief.summary)) {
    return brief.summary.trim();
  }
  const archSummary = brief.architecture?.summary?.trim();
  if (archSummary && !isPlaceholderSummary(archSummary)) {
    return archSummary;
  }
  const impact = brief.impactSummary?.trim();
  if (impact && !isPlaceholderSummary(impact)) {
    return impact;
  }
  return brief.summary?.trim() || "";
}

export interface ProjectShareCopy {
  oneLiner: string;
  releaseBlurb: string;
  oneLinerAutoDrafted: boolean;
  releaseBlurbAutoDrafted: boolean;
}

function cleanSentence(raw?: string | null): string {
  if (!raw) return "";
  return raw.replace(/\s+/g, " ").trim();
}

function ensurePeriod(text: string): string {
  if (!text) return "";
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/**
 * Return copy-ready `oneLiner` and `releaseBlurb` for any brief.
 * Uses explicit agent-written copy when present, and falls back to a clean,
 * plain-English draft built from the brief's title, summary, parts, and results
 * so every project is immediately copyable.
 */
export function buildProjectShareCopy(
  brief: Pick<
    BranchBrief,
    | "title"
    | "summary"
    | "impactSummary"
    | "oneLiner"
    | "releaseBlurb"
    | "stage"
    | "architecture"
    | "results"
  >,
): ProjectShareCopy {
  const purpose = resolveBriefPurpose(brief);
  const impact = cleanSentence(brief.impactSummary);
  const title = cleanSentence(brief.title);

  const explicitOneLiner = cleanSentence(brief.oneLiner);
  const fallbackOneLiner = impact
    ? `${title}: ${ensurePeriod(impact)}`
    : purpose
      ? `${title}: ${ensurePeriod(purpose)}`
      : title;

  const explicitBlurb = brief.releaseBlurb?.trim() ?? "";
  let fallbackBlurb = "";
  if (!explicitBlurb) {
    const lines: string[] = [];
    lines.push(`**${title}**`);
    const lead = impact || purpose;
    if (lead) {
      lines.push(ensurePeriod(lead));
    }

    const activeNodes = (brief.architecture?.nodes ?? []).filter(
      (n) => n.status !== "unchanged" || Boolean(n.verifiedSummary?.trim()),
    );
    const highlightNodes = (activeNodes.length > 0 ? activeNodes : brief.architecture?.nodes ?? []).slice(0, 5);
    if (highlightNodes.length > 0) {
      lines.push("");
      for (const node of highlightNodes) {
        const detail = cleanSentence(node.verifiedSummary || node.role);
        if (detail) {
          lines.push(`- **${node.label}:** ${ensurePeriod(detail)}`);
        }
      }
    }

    const topResults = (brief.results ?? []).slice(0, 2);
    if (topResults.length > 0) {
      lines.push("");
      for (const card of topResults) {
        const metric = card.metric?.trim() ? ` (${card.metric.trim()})` : "";
        lines.push(`- **${card.title}${metric}:** ${ensurePeriod(cleanSentence(card.summary))}`);
      }
    }

    lines.push("");
    if (brief.stage === "done" || brief.stage === "ready_to_test") {
      lines.push("No action is needed from users.");
    } else if (brief.stage === "planning") {
      lines.push("Status: currently in design and planning.");
    } else {
      lines.push("Status: currently in progress.");
    }

    fallbackBlurb = lines.join("\n").trim();
  }

  return {
    oneLiner: explicitOneLiner || fallbackOneLiner,
    releaseBlurb: explicitBlurb || fallbackBlurb,
    oneLinerAutoDrafted: !explicitOneLiner,
    releaseBlurbAutoDrafted: !explicitBlurb,
  };
}
