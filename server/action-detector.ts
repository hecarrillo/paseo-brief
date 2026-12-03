import type { PaseoApi } from "@getpaseo/client";
import type { PluginHookAgent } from "@getpaseo/plugin/server";
import type { OpenQuestion, QuestionCommand } from "../shared/schema";
import {
  prependBriefUpdate,
  readBranchBriefSafe,
  resolveAgentBriefId,
  resolveBriefPaths,
  saveBranchBrief,
  withFileLock,
} from "./store";

export interface DetectedChatAction {
  kind: "action" | "approval";
  title: string;
  prompt: string;
  whyNow: string;
  commands: QuestionCommand[];
  options: OpenQuestion["options"];
  fingerprint: string;
}

const ACTION_HEADING_RE =
  /^(?:#{1,6}\s+|\*\*)([^*\n]{3,90}?)(?:\*\*)?:?\s*$/;

// Headings preceding a fenced shell command block (e.g., "Backfill Commands (for when you're ready to apply)").
const COMMAND_HEADING_RE =
  /^(?:(?:manual|remaining|pending|follow-?up)\s+)?(?:(?:backfill|deploy|migration|rollout|apply|run|followup|follow-?up)\s+commands?|commands?\s*\([^)]*(?:ready|apply|run|prod|dev)[^)]*\)|action\s+items?|next\s+steps?|manual\s+(?:steps?|actions?|follow-?ups?)|to\s+apply(?:\s+[^\n]{0,30})?|before\s+merging|when\s+you(?:'re|\s+are)\s+ready(?:\s+to\s+(?:apply|run|merge|deploy))?|ready\s+to\s+(?:apply|run|merge|deploy))(?:\s*(?:\([^)]*\)|for\s+(?:you|the\s+user)|when\s+ready))?\s*:?$/i;

// Strict anchored heading for prose-only action sections (must NOT match numbered feature summaries like "1. Action items ...").
const PROSE_ACTION_HEADING_RE =
  /^(?:(?:your|manual|remaining|pending|follow-?up)\s+)?(?:action\s+items?|next\s+steps?\s+for\s+you|manual\s+(?:steps?|actions?|follow-?ups?)|before\s+merging|waiting\s+on\s+you|needs?\s+your\s+(?:approval|sign-?off|action))(?:\s*(?:\([^)]*\)|for\s+(?:you|the\s+user)|required|needed))?\s*:?$/i;

const WAITING_PROSE_RE =
  /\b(waiting\s+(on|for)\s+(you|your\s+(word|approval|sign-?off|merge|ok|go-?ahead))|needs?\s+your\s+(approval|sign-?off|action|confirmation)|awaiting\s+your\s+(approval|sign-?off|go-?ahead)|when\s+you('?re|\s+are)\s+ready\s+to\s+(apply|run|deploy|merge)|for\s+when\s+you('?re|\s+are)\s+ready|once\s+you('?re|\s+are)\s+ready\s+to\s+(apply|run|deploy|merge)|ready\s+for\s+you\s+to\s+(run|apply|merge|deploy|approve))\b/i;

const META_DESCRIPTION_RE =
  /\b(never\s+write|auto-?captures?|detects?|renders?|surfaces?|surfaced|inbox\s*[→>-]|shows?\s+in\s+brief|triggers?\s+on|added\s+\S+\s+inside|grouped\s+every|now\s+groups?\s+every)\b/i;

const SHELL_LANG_RE = /^(sh|bash|shell|zsh|console|terminal|cmd|fish)?$/i;

const ACTIONABLE_COMMAND_RE =
  /(--apply\b|--execute\b|--prod\b|--write\b|\bbackfill\b|\bmigrate\b|\bdeploy\b|\bgh\s+pr\s+merge\b|\bgit\s+push\b|\bdrizzle-kit\s+push\b|\bprisma\s+migrate\b|\bkubectl\s+apply\b|\bterraform\s+apply\b|\bpsql\b|\bprod\b)/i;

const APPROVAL_HINT_RE =
  /\b(merge\s+pr|pull\s+request|approve|approval|sign-?off|deploy\s+to\s+prod|enable\s+flag|feature\s+flag)\b/i;

function truncateWords(text: string, maxWords: number, maxChars: number): string {
  const cleaned = text
    .replace(/[*`#_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const words = cleaned.split(/\s+/).filter(Boolean).slice(0, maxWords);
  let out = words.join(" ");
  if (out.length > maxChars) {
    out = out.slice(0, maxChars - 1).trimEnd();
  }
  return out;
}

function parseShellBlockIntoCommands(
  codeBody: string,
  fallbackLabel: string,
): QuestionCommand[] {
  const lines = codeBody.split(/\r?\n/);
  const result: QuestionCommand[] = [];

  let currentLabel: string | null = null;
  let currentCmds: string[] = [];

  const flush = () => {
    const cmd = currentCmds.join("\n").trim();
    if (!cmd) {
      currentCmds = [];
      return;
    }
    const label = truncateWords(
      (currentLabel ?? fallbackLabel).replace(/^#+\s*/, "").replace(/:+$/, ""),
      10,
      72,
    );
    result.push({
      label: label || fallbackLabel,
      command: cmd,
    });
    currentLabel = null;
    currentCmds = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (currentCmds.length > 0) flush();
      continue;
    }
    if (trimmed.startsWith("#")) {
      if (currentCmds.length > 0) flush();
      const commentText = trimmed.replace(/^#+\s*/, "").trim();
      if (commentText) {
        currentLabel = currentLabel ? `${currentLabel} ${commentText}` : commentText;
      }
      continue;
    }
    currentCmds.push(rawLine.trimEnd());
  }
  flush();

  return result.slice(0, 5);
}

interface ParsedFence {
  lang: string;
  body: string;
  startIdx: number;
  endIdx: number;
  precedingHeading: string | null;
  precedingContext: string;
}

function extractFencedBlocks(text: string): ParsedFence[] {
  const fences: ParsedFence[] = [];
  const re = /```([a-zA-Z0-9_-]*)[ \t]*\r?\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const startIdx = match.index;
    const endIdx = match.index + match[0].length;
    const before = text.slice(Math.max(0, startIdx - 500), startIdx);
    const beforeLines = before
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    let heading: string | null = null;
    for (let i = beforeLines.length - 1; i >= Math.max(0, beforeLines.length - 4); i -= 1) {
      const hm = ACTION_HEADING_RE.exec(beforeLines[i]);
      if (hm) {
        heading = hm[1].trim();
        break;
      }
    }
    fences.push({
      lang: (match[1] ?? "").trim(),
      body: match[2] ?? "",
      startIdx,
      endIdx,
      precedingHeading: heading,
      precedingContext: beforeLines.slice(-4).join(" "),
    });
  }
  return fences;
}

function extractHeadingActionSection(
  text: string,
): { heading: string; bullets: string[]; bodyText: string } | null {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    const hm = ACTION_HEADING_RE.exec(trimmed);
    if (!hm) continue;
    const heading = hm[1].trim();
    if (!PROSE_ACTION_HEADING_RE.test(heading)) continue;

    const bullets: string[] = [];
    const bodyLines: string[] = [];
    let inFence = false;
    for (let j = i + 1; j < Math.min(lines.length, i + 25); j += 1) {
      const l = lines[j].trim();
      if (l.startsWith("```")) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      if (!l) {
        if (bullets.length > 0 || bodyLines.length > 0) break;
        continue;
      }
      if (ACTION_HEADING_RE.test(l)) break;
      const bulletMatch = /^(?:[-*•]|\d+[.)])\s+(.+)$/.exec(l);
      if (bulletMatch) {
        bullets.push(bulletMatch[1].trim());
      } else {
        bodyLines.push(l);
      }
    }
    if (bullets.length > 0 || bodyLines.length > 0) {
      return { heading, bullets, bodyText: bodyLines.join(" ") };
    }
  }
  return null;
}

function makeFingerprint(title: string, commands: QuestionCommand[], prompt: string): string {
  const base =
    commands.length > 0
      ? commands.map((c) => c.command.replace(/\s+/g, " ").trim()).join("||")
      : `${title.toLowerCase()}::${prompt.toLowerCase().slice(0, 120)}`;
  return base.toLowerCase();
}

/**
 * Pure heuristic detector for human action items or runnable commands surfaced only in chat.
 * Returns null for routine summaries or non-actionable messages.
 */
export function extractChatActionItems(assistantText: string): DetectedChatAction | null {
  const trimmed = assistantText.trim();
  if (trimmed.length < 24) return null;

  const fences = extractFencedBlocks(trimmed);
  const actionableFences = fences.filter((fence) => {
    if (!SHELL_LANG_RE.test(fence.lang)) return false;
    const hasHeadingTrigger = Boolean(
      fence.precedingHeading && COMMAND_HEADING_RE.test(fence.precedingHeading),
    );
    const hasContextTrigger = WAITING_PROSE_RE.test(fence.precedingContext);
    const hasActionableCmd = ACTIONABLE_COMMAND_RE.test(fence.body);
    return (hasHeadingTrigger && fence.body.trim().length > 0) || (hasContextTrigger && hasActionableCmd);
  });

  if (actionableFences.length > 0) {
    const primary = actionableFences[0];
    const heading = primary.precedingHeading?.trim() || "Follow-up commands ready to run";
    const commands: QuestionCommand[] = [];
    for (const fence of actionableFences) {
      const label = fence.precedingHeading?.trim() || "Run command";
      commands.push(...parseShellBlockIntoCommands(fence.body, label));
      if (commands.length >= 5) break;
    }

    if (commands.length > 0) {
      const cleanTitle =
        truncateWords(heading.replace(/\([^)]*\)/g, "").trim(), 8, 68) ||
        "Follow-up commands ready";
      const kind: "action" | "approval" = APPROVAL_HINT_RE.test(`${heading} ${primary.body}`)
        ? "approval"
        : "action";
      const prompt = `Agent posted ${commands.length} command${commands.length === 1 ? "" : "s"} in chat for when you are ready. Review and run them or ask the agent to execute.`;
      const whyNow = "Agent surfaced follow-up commands in chat without a Brief card.";
      return {
        kind,
        title: cleanTitle,
        prompt,
        whyNow,
        commands: commands.slice(0, 5),
        options: [
          {
            id: "A",
            label: "Ask agent to run",
            summary: "Tell the agent to execute these commands now.",
            recommended: false,
          },
          {
            id: "B",
            label: "I will run manually",
            summary: "Keep manual control and run these commands yourself.",
            recommended: true,
          },
        ],
        fingerprint: makeFingerprint(cleanTitle, commands, prompt),
      };
    }
  }

  // Fallback 2: explicit Action Items / Manual Steps / Waiting on you section in prose.
  const section = extractHeadingActionSection(trimmed);
  if (section) {
    const cleanTitle =
      truncateWords(section.heading.replace(/\([^)]*\)/g, "").trim(), 8, 68) ||
      "Action items from agent";
    const rawDetail =
      section.bullets.length > 0
        ? section.bullets.slice(0, 2).join(" ")
        : section.bodyText;
    const summarySentence = truncateWords(rawDetail, 18, 130);
    if (summarySentence.length >= 8) {
      const prompt = `${summarySentence.replace(/[.!?]+$/, "")}. Check chat for full details or reply here.`;
      const kind: "action" | "approval" = APPROVAL_HINT_RE.test(
        `${section.heading} ${rawDetail}`,
      )
        ? "approval"
        : "action";
      const whyNow = "Agent listed follow-up action items in chat without a Brief card.";
      return {
        kind,
        title: cleanTitle,
        prompt,
        whyNow,
        commands: [],
        options: [
          {
            id: "A",
            label: "Approved / proceed",
            summary: "Approve these follow-up steps and tell the agent to continue.",
            recommended: true,
          },
          {
            id: "B",
            label: "I will handle manually",
            summary: "Acknowledge these steps and handle them outside the agent.",
            recommended: false,
          },
        ],
        fingerprint: makeFingerprint(cleanTitle, [], prompt),
      };
    }
  }

  // Fallback 3: direct "Waiting on you / Needs your approval" sentence outside headings,
  // excluding quoted mentions, inline code, UI labels, and meta descriptions.
  const proseOnly = trimmed
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]+`/g, " ")
    .replace(/\*\*[^*\n]{1,40}\*\*/g, " ")
    .replace(/"[^"\n]{1,80}"/g, " ")
    .replace(/'[^'\n]{1,80}'/g, " ")
    .replace(/→\s*Waiting\s+on\s+you/gi, " ");
  const sentences = proseOnly
    .split(/(?<=[.!?])\s+|\r?\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12 && WAITING_PROSE_RE.test(s) && !META_DESCRIPTION_RE.test(s));

  if (sentences.length > 0) {
    const first = truncateWords(sentences[0], 18, 130);
    const kind: "action" | "approval" = APPROVAL_HINT_RE.test(sentences[0])
      ? "approval"
      : "action";
    const title = kind === "approval" ? "Approval needed from chat" : "Action item from chat";
    const prompt = `${first.replace(/[.!?]+$/, "")}.`;
    const whyNow = "Agent stated it is waiting on you in chat without a Brief card.";
    return {
      kind,
      title,
      prompt,
      whyNow,
      commands: [],
      options: [
        {
          id: "A",
          label: kind === "approval" ? "Approve and proceed" : "Proceed now",
          summary: "Unblock the agent and tell it to proceed.",
          recommended: true,
        },
        {
          id: "B",
          label: "Hold for now",
          summary: "Wait before taking this step.",
          recommended: false,
        },
      ],
      fingerprint: makeFingerprint(title, [], prompt),
    };
  }

  return null;
}

function nextQuestionId(existing: OpenQuestion[]): string {
  let maxNum = 0;
  for (const q of existing) {
    const match = /^Q(\d+)$/i.exec(q.id);
    if (match) {
      const n = Number.parseInt(match[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  return `Q${maxNum + 1}`;
}

function questionFingerprint(q: OpenQuestion): string {
  return makeFingerprint(q.title, q.commands ?? [], q.prompt);
}

/**
 * Inspects a main agent's just-completed turn via Paseo's timeline API.
 * If the agent surfaced manual action items or runnable commands in chat without calling
 * `brief_ask_question`, auto-captures an open `action`/`approval` card on the Shared Brief.
 */
export async function captureTurnActionItems(
  agent: PluginHookAgent,
  turnId: string | null,
  paseo: PaseoApi,
  signal?: AbortSignal,
): Promise<{ captured: boolean; questionId?: string }> {
  // Only inspect main interactive agents (never background helpers, subagents, or advisors).
  if (
    agent.background ||
    agent.parentAgentId ||
    agent.title?.startsWith("[Advisor]") ||
    !agent.cwd
  ) {
    return { captured: false };
  }

  // Only auto-capture for workspaces that already have a Shared Brief for this agent.
  const listedAgents = await paseo.agents.list().catch(() => ({ entries: [] }));
  const resolvedSlot = await resolveAgentBriefId({
    cwd: agent.cwd,
    agentId: agent.id,
    parentAgentId: agent.parentAgentId ?? null,
    allAgents: listedAgents.entries.map((e) => e.agent),
    signal,
  });
  const paths = await resolveBriefPaths(agent.cwd, signal, resolvedSlot.briefId);
  const initialRead = await readBranchBriefSafe(paths);
  if (initialRead.status !== "ok" || !initialRead.brief) {
    return { captured: false };
  }

  // Fetch the latest turn from Paseo's timeline.
  let timelinePage: Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["timeline"]["refetch"]>>;
  try {
    timelinePage = await paseo.agents
      .ref(agent.id)
      .timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
  } catch {
    return { captured: false };
  }

  const entries = timelinePage.entries ?? [];
  if (entries.length === 0) {
    return { captured: false };
  }

  const turnEntries = turnId
    ? entries.filter((entry) => entry.turnId === turnId)
    : entries;
  if (turnEntries.length === 0) {
    return { captured: false };
  }

  // If this turn already called brief_ask_question, trust the agent's explicit card.
  const calledAskQuestion = turnEntries.some((entry) => {
    const item = entry.item as { type?: string; name?: string; toolName?: string };
    if (item.type !== "tool_call") return false;
    const toolName = String(item.name ?? item.toolName ?? "");
    return toolName.includes("brief_ask_question");
  });
  if (calledAskQuestion) {
    return { captured: false };
  }

  const assistantText = turnEntries
    .map((entry) => {
      const item = entry.item as { type?: string; text?: string };
      return item.type === "assistant_message" && typeof item.text === "string"
        ? item.text
        : "";
    })
    .filter(Boolean)
    .join("\n")
    .trim();

  if (!assistantText) {
    return { captured: false };
  }

  const detected = extractChatActionItems(assistantText);
  if (!detected) {
    return { captured: false };
  }

  return withFileLock(paths.branchJsonPath, async () => {
    const latestRead = await readBranchBriefSafe(paths);
    if (latestRead.status !== "ok" || !latestRead.brief) {
      return { captured: false };
    }
    const existing = latestRead.brief;

    // Skip if this turn or identical action is already open on the Brief.
    const duplicate = existing.questions.some(
      (q) =>
        (turnId && q.sourceTurnId === turnId) ||
        (q.status === "open" &&
          (questionFingerprint(q) === detected.fingerprint ||
            (q.title.toLowerCase() === detected.title.toLowerCase() &&
              (q.kind === "action" || q.kind === "approval")))),
    );
    if (duplicate) {
      return { captured: false };
    }

    const now = new Date().toISOString();
    const actor = agent.title?.trim() || `${agent.provider} (${agent.id.slice(0, 6)})`;
    const questionId = nextQuestionId(existing.questions);

    const newQuestion: OpenQuestion = {
      id: questionId,
      kind: detected.kind,
      title: detected.title,
      prompt: detected.prompt,
      whyNow: detected.whyNow,
      affectedDecisionIds: [],
      affectedNodeIds: [],
      options: detected.options,
      commands: detected.commands,
      cards: [],
      autoCaptured: true,
      sourceTurnId: turnId ?? undefined,
      status: "open",
      askedByAgentId: agent.id,
      askedByAgentTitle: actor,
      askedAt: now,
    };

    await saveBranchBrief(
      agent.cwd,
      {
        ...existing,
        questions: [...existing.questions, newQuestion],
        updates: prependBriefUpdate(existing.updates ?? [], {
          at: now,
          by: actor,
          kind: "question_asked",
          summary: `Auto-captured ${questionId} (${detected.kind}): ${detected.title}`,
          targetDecisionIds: [],
          targetNodeIds: [],
        }),
        updatedAt: now,
        updatedByAgentId: agent.id,
        updatedByAgentTitle: actor,
      },
      { briefId: paths.briefId, advanceVerifiedCommit: false, signal },
    );

    return { captured: true, questionId };
  });
}
