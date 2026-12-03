import type { PluginHostProps } from "@getpaseo/plugin/client";
import type {
  DecisionStatus,
  NodeStatus,
  ProjectStage,
  QuestionKind,
  ResultCardTone,
} from "../shared/schema";

export type Theme = PluginHostProps["theme"];

/** Spacing scale (4/8/12/16/24) shared across BriefPanel, QuestionCard, visuals, and Inbox. */
export const SPACE = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
} as const;

/** Strict four-size typography scale for calm hierarchy at 50% width. */
export const TYPE = {
  title: 20,
  heading: 15,
  body: 13,
  meta: 11,
} as const;

export const RADIUS = {
  sm: 6,
  md: 8,
  full: 999,
} as const;

export const DOT_SIZE = 6;

export function formatShortTime(iso?: string | null): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso.slice(0, 16);
  const diffMin = Math.floor((Date.now() - ts) / 60_000);
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return iso.slice(0, 10);
}

/**
 * Strips raw user prompt text that occasionally gets stored as an agent's display title,
 * returning a clean short label instead of leaking conversational prompts into chrome.
 */
export function cleanAuthorLabel(raw?: string | null): string | null {
  const text = raw?.trim();
  if (!text) return null;
  if (text === "User" || text === "Agent") return text;
  // Raw prompts tend to be long lowercase sentences or contain question marks/newlines.
  if (text.length > 36 || text.includes("\n") || text.includes("?")) {
    return "Agent";
  }
  return text;
}

export function decisionStatusColor(status: DecisionStatus, theme: Theme): string {
  switch (status) {
    case "built":
      return theme.colors.statusSuccess;
    case "agreed":
      return theme.colors.accent;
    case "drifted":
      return theme.colors.statusWarning;
    case "needs_call":
      return theme.colors.statusDanger;
    case "superseded":
      return theme.colors.foregroundMuted;
  }
}

export function decisionStatusLabel(status: DecisionStatus): string {
  switch (status) {
    case "built":
      return "Built";
    case "agreed":
      return "Agreed";
    case "drifted":
      return "Drifted";
    case "needs_call":
      return "Needs call";
    case "superseded":
      return "Superseded";
  }
}

export function nodeStatusColor(status: NodeStatus, theme: Theme): string {
  switch (status) {
    case "added":
      return theme.colors.statusSuccess;
    case "changed":
      return theme.colors.accent;
    case "at_risk":
      return theme.colors.statusWarning;
    case "removed":
      return theme.colors.statusDanger;
    default:
      return theme.colors.foregroundMuted;
  }
}

export function toneColor(tone: ResultCardTone | undefined, theme: Theme): string {
  switch (tone) {
    case "good":
      return theme.colors.statusSuccess;
    case "warn":
      return theme.colors.statusWarning;
    case "bad":
      return theme.colors.statusDanger;
    default:
      return theme.colors.foregroundMuted;
  }
}

export function questionKindLabel(kind?: QuestionKind): string {
  switch (kind) {
    case "approval":
      return "Approval";
    case "action":
      return "Action";
    default:
      return "Decision";
  }
}

export function questionKindColor(kind: QuestionKind | undefined, theme: Theme): string {
  switch (kind) {
    case "approval":
      return theme.colors.statusSuccess;
    case "action":
      return theme.colors.statusWarning;
    default:
      return theme.colors.accent;
  }
}

export function stageLabel(stage?: ProjectStage): string {
  switch (stage) {
    case "planning":
      return "Planning";
    case "building":
      return "Building";
    case "ready_to_test":
      return "Ready to test";
    case "done":
      return "Done";
    default:
      return "Active";
  }
}
