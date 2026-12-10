import {
  defineAgentTool,
  type AgentToolDefinition,
  type PluginServerContext,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  architectureEdgeSchema,
  architectureNodeSchema,
  briefVisualSchema,
  computeVerificationSummary,
  decisionProofSchema,
  decisionStatusSchema,
  entityNodeSchema,
  entityRelationSchema,
  glossaryEntrySchema,
  grillSessionStatusSchema,
  isScreenshotProof,
  mapVisualEdgeSchema,
  mapVisualGroupSchema,
  nodeDeliveryStageSchema,
  nodeStatusSchema,
  projectStageSchema,
  proofItemSchema,
  questionCommandSchema,
  questionKindSchema,
  questionOptionSchema,
  repoInvariantSchema,
  resultCardSchema,
  sequenceActorSchema,
  sequenceMessageSchema,
  stateNodeSchema,
  stateTransitionSchema,
  stepVisualItemSchema,
  tableVisualRowSchema,
  treeVisualNodeSchema,
  verificationCheckSchema,
  verificationReportStatusSchema,
  verificationStatechartSchema,
  verificationTableSchema,
  type ArchitectureEdge,
  type ArchitectureNode,
  type BranchBrief,
  type BriefUpdateKind,
  type BriefVisual,
  type Decision,
  type DecisionHistoryEntry,
  type GrillSession,
  type OpenQuestion,
  type RepoBaseline,
  type VerificationReport,
} from "../shared/schema";
import { sanitizeMermaidSource } from "../shared/diagram";
import { isPlaceholderSummary } from "../shared/share-copy";
import {
  STE_LIMITS,
  validateArchitecture,
  validateDecisions,
  validateQuestion,
  validateResultCards,
  validateShortLabel,
  validateSteText,
  validateVisuals,
} from "../shared/validation";
import {
  archiveBranchBriefOnSwitch,
  computeGitBriefState,
  listBriefIdsInDirectory,
  prependBriefUpdate,
  readBranchBriefSafe,
  readRepoBaselineSafe,
  resolveAgentBriefId,
  resolveBriefPaths,
  saveBranchBrief,
  saveRepoBaseline,
  withFileLock,
} from "./store";

export const SHARED_BRIEF_SYSTEM_PROMPT = [
  "SHARED BRIEF CONTRACT (common shared language with the human):",
  "- Treat the workspace Shared Brief (`brief_get`) as the ONLY context the human holds for this worktree. It sits in a 50/50 companion pane beside your chat, so keep it calm, scannable, and free of chat narration.",
  "- Never assume the human read earlier chat updates or recalls details across worktrees.",
  "- Update the Shared Brief (`brief_update_branch`, `brief_update_decision`, `brief_update_repo_baseline`) so tracked work parts (`architecture.nodes`), visuals (`visuals[]`), per-part completion %, proof, results cards, impact summary, and stage (`planning` | `building` | `ready_to_test` | `done`) stay true.",
  "- The first screen is the purpose `summary` plus the parts diagram. Use 3–9 parts, connect every part with one or more edges (1–3 word verb labels from the source part's view), and list nodes in flow order.",
  "- Keep `oneLiner` (one crisp sentence telling teammates what you are doing) and `releaseBlurb` (ready-to-paste product/team pitch of what users notice, before vs now, and any user action needed — plain words, no file paths or code jargon, never claim more than shipped) updated on `brief_update_branch`.",
  "- Choose the right visual kind in `visuals[]` (on `brief_update_branch`) and `visual` (on `brief_ask_question`) instead of forcing everything into a flowchart: `map` (components exchanging data across groups; never linear chains), `steps` (rollouts, migrations, pipelines, UI journeys), `tree` (root-cause trees, breakdowns), `table` (option comparisons, schema fields), `sequence` (calls over time), `states` (state machines), `entities` (data models), or `mermaid` (other allowlisted diagram types). Link elements back to tracked work parts with `partId`.",
  "- TESTING AND VALIDATION IS PRIORITY #1 WHEN IMPLEMENTING A PLAN. Never claim work is done or move stage to `ready_to_test` without proving it works. Populate the isolated Report tab via `brief_update_branch({ verification: { status, summary, checks[], statecharts[], tables[], screenshots[] } })` with every test command run, expected vs actual output, `/statechart` TLA+/Lean 4 or UI property-based statecharts (mermaid, invariants, shortest bug paths, bounds, regenerate command), result tables (before/after metrics, row counts, evals), and `.brief/proofs/*.png` screenshots for UI or visual changes so the user can verify correctness at a glance without asking.",
  "- On every changed/added architecture part (`architecture.upsertNodes`), set `deliveryStage` (`planned`=0% | `implementing`=25% | `implemented`=50% | `tested_dev`=75% | `prod_gated`=90% | `shipped_prod`=100%), `verifiedSummary` (1 crisp sentence proving what works), and real `proof[]` items (tests, checks, dry-run output, or `.brief/proofs/*.png` screenshots). NEVER report 100% unless live in prod and working for real users with no gates (implementation done = 50%, tested in dev = 75%). Use `results[]` cards for benchmark scores, eval findings, or concrete bug examples.",
  "- Set `stage: \"building\"` while implementing or running subagents, `stage: \"ready_to_test\"` once built and verified for user QA, and `stage: \"done\"` when confirmed complete.",
  "- When running a grill-me session, run `/grill-with-docs` (`grilling` + `domain-modeling`) through the Shared Brief so the user stays on the visual view AND ADRs/glossary are preserved: read existing `docs/adr/` and `GLOSSARY.md` first, map parts + visuals via `brief_update_branch` (`stage: \"planning\"`, `grillSession: { status: \"active\", round: 1, goal, frontierSummary }`), post the entire frontier with `brief_ask_question` anchored to `affectedNodeIds` (1-line chat pointer), update visuals + `agreed` decisions + `GLOSSARY.md` + `docs/adr/` ADRs after each round, and set `grillSession.status: \"ready_to_lock\"` when the frontier is empty.",
  "- Never rewrite locked decision title, text, or rationale directly. Call `brief_ask_question` to propose a change (answering unlocks one rewrite), or mark the old decision `superseded` and add a new decision after user approval.",
  "- Whenever you are waiting on the human OR finishing work that leaves manual follow-up steps for the human (design/schema fork, PR merge approval, deploy/flag/migration sign-off, backfill/--apply commands, or manual QA/actions), you MUST call `brief_ask_question` first (use `kind: \"approval\"` or `kind: \"action\"`, attach runnable snippets in `commands[]`, attach concrete findings/examples in `cards[]`, and attach a structured `visual` matching the fork — e.g. `table` for option tradeoffs, `sequence` for protocol flows, `states` for lifecycles, `steps` for rollout plans, `tree` for bug root causes). NEVER write \"Waiting on you\" or dump follow-up commands only in chat without an open card on the Shared Brief. Keep the chat reply to one short line.",
  "- If the user answers an open question in chat or the fork disappears, call `brief_close_question` so the card closes.",
  `- ASD-STE100 standard (enforced by tools): active voice, simple tenses, one idea per sentence, max ${STE_LIMITS.maxSentenceWords} words per sentence, max ${STE_LIMITS.maxNodeRoleWords} words per part role, max ${STE_LIMITS.maxSummarySentences} sentences for summary/decision, max ${STE_LIMITS.maxNodes} parts, no invented shorthand labels.`,
].join("\n");

/**
 * Flat, provider-safe input schema for structured visuals.
 * Avoids JSON Schema `oneOf` / `anyOf` / `const` emitted by `z.discriminatedUnion`,
 * which strict MCP tool converters (such as Gemini / Antigravity) drop silently.
 * Runtime execution parses through strict `briefVisualSchema` for full validation.
 */
const briefVisualInputSchema = z.object({
  kind: z
    .enum(["map", "steps", "tree", "table", "sequence", "states", "entities", "mermaid"])
    .describe("Visual kind: map | steps | tree | table | sequence | states | entities | mermaid"),
  id: z.string().min(1).optional(),
  title: z.string().min(1).optional(),
  caption: z.string().min(1).optional(),
  groups: z.array(mapVisualGroupSchema).optional().describe("Required for kind=map"),
  edges: z.array(mapVisualEdgeSchema).optional().describe("Optional edges for kind=map"),
  steps: z.array(stepVisualItemSchema).optional().describe("Required for kind=steps"),
  nodes: z.array(treeVisualNodeSchema).optional().describe("Required for kind=tree"),
  columns: z.array(z.string().min(1)).optional().describe("Required for kind=table (2-5 columns)"),
  rows: z.array(tableVisualRowSchema).optional().describe("Required for kind=table"),
  actors: z.array(sequenceActorSchema).optional().describe("Required for kind=sequence (2+ actors)"),
  messages: z.array(sequenceMessageSchema).optional().describe("Required for kind=sequence"),
  states: z.array(stateNodeSchema).optional().describe("Required for kind=states (2+ states)"),
  transitions: z.array(stateTransitionSchema).optional().describe("Required for kind=states"),
  initial: z.string().min(1).optional().describe("Optional initial state ID for kind=states"),
  entities: z.array(entityNodeSchema).optional().describe("Required for kind=entities (2+ entities)"),
  relations: z.array(entityRelationSchema).optional().describe("Optional relations for kind=entities"),
  source: z.string().min(1).optional().describe("Required Mermaid diagram source for kind=mermaid"),
  partIds: z.array(z.string().min(1)).optional().describe("Optional linked part IDs for kind=mermaid"),
});

function parseBriefVisualInput(
  raw: unknown,
  label: string,
): { ok: true; value: BriefVisual } | { ok: false; error: string } {
  const parsed = briefVisualSchema.safeParse(raw);
  if (parsed.success) {
    return { ok: true, value: parsed.data };
  }
  const issues = parsed.error.issues
    .slice(0, 4)
    .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
    .join("; ");
  return { ok: false, error: `${label} is invalid (${issues}).` };
}

const architectureNodeInputSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  role: z.string().min(1),
  layer: z.string().optional(),
  status: nodeStatusSchema.optional(),
  deliveryStage: nodeDeliveryStageSchema
    .optional()
    .describe("Real delivery stage: planned (0%) | implementing (25%) | implemented (50%, code + local tests) | tested_dev (75%, verified in dev/staging) | prod_gated (90%, in prod behind flag/gate) | shipped_prod (100%, live in prod for real users with no gates)"),
  completionPercent: z
    .number()
    .int()
    .min(0)
    .max(100)
    .optional()
    .describe("Optional fine-grained completion % (capped by deliveryStage: max 50% if only implemented locally, 75% in dev, 90% prod gated, 100% only when shipped_prod)"),
  verifiedSummary: z
    .string()
    .optional()
    .describe("1-2 short sentences proving what works for this part (e.g. tests, dry-run, live check)"),
  files: z.array(z.string()).optional(),
  proof: z
    .array(proofItemSchema)
    .optional()
    .describe("Proofs for this architecture part, including tests, checks, and screenshots in .brief/proofs/"),
});

const decisionInputSchema = z.object({
  id: z.string().min(1).describe("Stable short ID like D1, D2, or schema-soft-delete"),
  title: z.string().min(1).describe("Short title (max 10 words)"),
  decision: z.string().min(1).describe("STE statement of what was agreed (max 2 sentences, 20 words each)"),
  rationale: z.string().optional().describe("Why this was chosen (max 2 sentences, 20 words each)"),
  status: decisionStatusSchema.optional().describe("agreed | built | drifted | needs_call | superseded"),
  affectsNodes: z.array(z.string()).optional().describe("Existing architecture node IDs touched by this decision"),
  proof: z
    .array(decisionProofSchema)
    .optional()
    .describe("Real file paths, checks, or screenshot paths (.brief/proofs/*.png) proving this decision is built"),
  driftNote: z.string().optional().describe("Short STE note if drifted or needs_call"),
});

const WAITING_ON_USER_RE =
  /\b(waiting\s+(on|for)\s+(you|the\s+user|human|your\s+(word|approval|input|review|merge|sign-?off|ok|permission)|[A-Za-z]+'s\s+(word|approval|review|ok))|waits?\s+for\s+(you|the\s+user|human|your\s+(word|approval|input|review|merge|sign-?off|ok)|[A-Za-z]+'s\s+(word|approval|review|ok))|needs?\s+(your|user|human)\s+(approval|word|input|action|review|sign-?off|permission)|awaiting\s+(your|user|human)?\s*(approval|sign-?off|word|merge\s+approval))\b/i;

function mentionsWaitingOnUser(texts: Array<string | undefined>): boolean {
  return texts.some((t) => Boolean(t && WAITING_ON_USER_RE.test(t)));
}

function actorName(agent: { title: string | null; provider: string; id: string }): string {
  return agent.title?.trim() || `${agent.provider} (${agent.id.slice(0, 6)})`;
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

function checkDecisionLock(
  prev: Decision,
  next: { title?: string; decision?: string; rationale?: string; status?: Decision["status"] },
): string | null {
  const titleChanged = Boolean(next.title && next.title.trim() !== prev.title.trim());
  const textChanged = Boolean(next.decision && next.decision.trim() !== prev.decision.trim());
  const rationaleChanged = Boolean(
    next.rationale !== undefined &&
      (next.rationale ?? "").trim() !== (prev.rationale ?? "").trim(),
  );

  if (!titleChanged && !textChanged && !rationaleChanged) {
    return null;
  }

  // Unlocked once immediately after the user answered a question touching this decision.
  if (prev.pendingRewriteForQuestionId) {
    return null;
  }

  const changedFields = [
    titleChanged ? "title" : null,
    textChanged ? "decision" : null,
    rationaleChanged ? "rationale" : null,
  ]
    .filter(Boolean)
    .join(", ");

  return `Decision "${prev.id}" is locked. You cannot rewrite its ${changedFields} directly (even via status changes). Call brief_ask_question referencing "${prev.id}" to propose a change, or mark "${prev.id}" superseded without editing its text and add a new decision after user approval.`;
}

function buildDecisionHistoryUpdate(
  prev: Decision,
  next: Decision,
  now: string,
  actor: string,
  note?: string,
): DecisionHistoryEntry | null {
  const statusChanged = next.status !== prev.status;
  const titleChanged = next.title.trim() !== prev.title.trim();
  const textChanged = next.decision.trim() !== prev.decision.trim();
  const rationaleChanged = (next.rationale ?? "").trim() !== (prev.rationale ?? "").trim();
  const proofChanged = JSON.stringify(next.proof) !== JSON.stringify(prev.proof);

  if (!statusChanged && !titleChanged && !textChanged && !rationaleChanged && !proofChanged) {
    return null;
  }

  const action: DecisionHistoryEntry["action"] =
    titleChanged || textChanged || rationaleChanged
      ? "edited"
      : statusChanged
        ? "status_changed"
        : "proof_updated";

  return {
    at: now,
    by: actor,
    action,
    previousStatus: statusChanged ? prev.status : undefined,
    previousTitle: titleChanged ? prev.title : undefined,
    previousDecision: textChanged ? prev.decision : undefined,
    previousRationale: rationaleChanged ? prev.rationale : undefined,
    note:
      note ??
      (statusChanged
        ? `Status ${prev.status} -> ${next.status}`
        : proofChanged
          ? `${next.proof.length} proof item(s)`
          : undefined),
  };
}

export interface BriefToolSet {
  readOnlyTools: AgentToolDefinition[];
  allTools: AgentToolDefinition[];
}

export function createBriefTools(server: PluginServerContext): BriefToolSet {
  async function resolveToolBriefPaths(
    agent: {
      id: string;
      cwd: string;
      parentAgentId?: string | null;
      title?: string | null;
      provider: string;
    },
    paseo: { agents: { list: () => Promise<{ entries: Array<{ agent: { id: string; archivedAt?: string | null; parentAgentId?: string | null; labels?: Readonly<Record<string, string>> | null } }> }> } },
    signal?: AbortSignal,
    explicitBriefId?: string,
  ) {
    if (explicitBriefId) {
      const paths = await resolveBriefPaths(agent.cwd, signal, explicitBriefId);
      return { paths, briefId: paths.briefId, effectiveOwnerAgentId: agent.id };
    }
    const listed = await paseo.agents.list().catch(() => ({ entries: [] }));
    const allAgents = listed.entries.map((e) => e.agent);
    const resolved = await resolveAgentBriefId({
      cwd: agent.cwd,
      agentId: agent.id,
      parentAgentId: agent.parentAgentId ?? null,
      allAgents,
      signal,
    });
    const paths = await resolveBriefPaths(agent.cwd, signal, resolved.briefId);
    return {
      paths,
      briefId: paths.briefId,
      effectiveOwnerAgentId: resolved.effectiveOwnerAgentId,
    };
  }

  const briefGet = defineAgentTool({
    name: "brief_get",
    title: "Read Shared Brief",
    description:
      "Read this agent's Shared Brief (diagram, locked decisions, open questions) and shared repo baseline. When multiple agent tabs share a workspace, each tab gets its own isolated brief automatically.",
    input: z.object({
      briefId: z
        .string()
        .optional()
        .describe("Optional explicit briefId (e.g. 'branch' or 'agent:<id>') to inspect a sibling brief in this workspace"),
    }),
    async execute(input, { agent, paseo, signal }) {
      const { paths, briefId } = await resolveToolBriefPaths(agent, paseo, signal, input.briefId);
      const [branchRes, repoRes, allBriefIds] = await Promise.all([
        readBranchBriefSafe(paths),
        readRepoBaselineSafe(paths),
        listBriefIdsInDirectory(agent.cwd, signal),
      ]);
      const branch = branchRes.brief;
      const repo = repoRes.repo;
      const git = await computeGitBriefState(paths, branch, signal);

      const siblingBriefs: Array<{
        briefId: string;
        title: string;
        ownerAgentId: string | null;
        ownerAgentTitle: string | null;
        updatedAt: string;
      }> = [];
      for (const otherId of allBriefIds) {
        if (otherId === briefId) continue;
        try {
          const otherPaths = await resolveBriefPaths(agent.cwd, signal, otherId);
          const otherRes = await readBranchBriefSafe(otherPaths);
          if (otherRes.status === "ok" && otherRes.brief) {
            siblingBriefs.push({
              briefId: otherId,
              title: otherRes.brief.title,
              ownerAgentId: otherRes.brief.ownerAgentId ?? otherRes.brief.updatedByAgentId ?? null,
              ownerAgentTitle:
                otherRes.brief.ownerAgentTitle ?? otherRes.brief.updatedByAgentTitle ?? null,
              updatedAt: otherRes.brief.updatedAt,
            });
          }
        } catch {
          // Ignore unreadable sibling briefs.
        }
      }

      const payload = {
        cwd: paths.cwd,
        briefId,
        briefRoot: paths.briefRoot,
        htmlPath: paths.htmlPath,
        branchJsonPath: paths.branchJsonPath,
        repoJsonPath: paths.repoJsonPath,
        parseError: branchRes.error ?? repoRes.error,
        siblingBriefs,
        git,
        branch,
        repo,
      };

      const lines: string[] = [];
      if (branchRes.status === "invalid") {
        lines.push(`WARNING: ${branchRes.error}. Fix or inspect the file before writing.`);
      } else if (branch) {
        const openQs = branch.questions.filter((q) => q.status === "open").length;
        const activeDecisions = branch.decisions.filter((d) => d.status !== "superseded");
        const built = activeDecisions.filter((d) => d.status === "built").length;
        lines.push(
          `Shared brief [${briefId}]: "${branch.title}" (${branch.repoName}/${branch.branch}) — ${built}/${activeDecisions.length} built, ${openQs} open questions.`,
        );
        if (git.branchMismatch) {
          lines.push(
            `WARNING: Branch mismatch. Brief is for "${branch.branch}" but HEAD is on "${git.branch}".`,
          );
        }
        if (git.commitsSinceUpdate > 0 || git.dirtyFilesCount > 0) {
          lines.push(
            `Git delta: ${git.commitsSinceUpdate} commit(s) behind HEAD, ${git.dirtyFilesCount} uncommitted file(s).`,
          );
        }
      } else {
        lines.push(
          `No brief yet for slot [${briefId}] in ${paths.repoName}/${paths.branchName}.`,
        );
      }

      if (siblingBriefs.length > 0) {
        lines.push(
          `Isolated per-agent brief: ${siblingBriefs.length} other brief(s) exist in this workspace (${siblingBriefs.map((s) => `"${s.title}" [${s.briefId}]`).join(", ")}). Your writes stay scoped to [${briefId}] so tabs never overwrite each other.`,
        );
      }

      if (repoRes.status === "invalid") {
        lines.push(`WARNING: ${repoRes.error}.`);
      } else if (repo) {
        lines.push(
          `Repo baseline present for ${repo.repoName} (${repo.architecture.nodes.length} nodes, ${repo.invariants.length} rules).`,
        );
      }

      if (!paths.isGitRepo) {
        lines.push("Note: cwd is not inside a git repository.");
      }

      return {
        text: `${lines.join("\n")}\n\n${JSON.stringify(payload, null, 2)}`,
        structuredContent: payload,
      };
    },
  });

  const briefUpdateBranch = defineAgentTool({
    name: "brief_update_branch",
    title: "Update Branch Brief",
    description:
      "Create or update this worktree's Shared Brief and regenerate `.brief/board.html`. Upserts nodes, edges, and decisions. Protects locked decision text, requires proof for `built`, enforces ASD-STE100 limits and ID checks, and only advances lastVerifiedCommit when verifyHead is true (or on initial creation).",
    input: z.object({
      title: z.string().min(1).optional().describe("Short title (max 10 words)"),
      summary: z
        .string()
        .min(1)
        .optional()
        .describe("What this work is, for a reader who has never seen it. No status. (max 2 sentences, 20 words each)"),
      impactSummary: z
        .string()
        .min(1)
        .optional()
        .describe("Short STE summary of user or system impact shown in Brief Inbox (max 2 sentences, 20 words each)"),
      oneLiner: z
        .string()
        .min(1)
        .max(240)
        .optional()
        .describe("One crisp plain-English sentence to tell teammates what you are doing (no file paths or code jargon)."),
      releaseBlurb: z
        .string()
        .min(1)
        .max(2400)
        .optional()
        .describe("Ready-to-paste release blurb selling the feature for teammates (plain language, what users notice, before vs now, and any user action needed; no file paths or code jargon; never claim more than shipped)."),
      stage: projectStageSchema
        .optional()
        .describe("Delivery stage shown in Brief Inbox: planning | building | ready_to_test | done"),
      grillSession: z
        .object({
          status: grillSessionStatusSchema,
          round: z.number().int().min(1).optional(),
          goal: z.string().optional(),
          frontierSummary: z.string().optional(),
        })
        .optional()
        .describe("Track a brief-native grill-me session: active | ready_to_lock | completed"),
      nonGoals: z.array(z.string()).optional().describe("Out-of-scope items"),
      results: z
        .array(resultCardSchema)
        .optional()
        .describe("Key result/finding cards (eval scores, bug examples, dry-run metrics) shown prominently on the Brief. Each card supports title, metric, tone (neutral|good|warn|bad), summary, concrete example snippet, and optional nodeId linking to the diagram."),
      verification: z
        .object({
          status: verificationReportStatusSchema
            .optional()
            .describe("Overall verdict: unverified | partial | verified | failed"),
          summary: z
            .string()
            .optional()
            .describe("1-2 sentences on what was tested, where, and outcome."),
          checks: z
            .array(verificationCheckSchema)
            .optional()
            .describe("Test/validation checks upserted by id (or replaced when replaceVerification is true)."),
          tables: z
            .array(verificationTableSchema)
            .optional()
            .describe("Result tables (metrics, counts, matrices) for the Report tab."),
          statecharts: z
            .array(verificationStatechartSchema)
            .optional()
            .describe("Formal or property statecharts (/statechart TLA+/Lean 4 or UI property runs) upserted by id."),
          screenshots: z
            .array(proofItemSchema)
            .optional()
            .describe("Screenshot proofs (.brief/proofs/*.png) for the Report tab."),
          replaceVerification: z
            .boolean()
            .optional()
            .describe("Replace entire verification report instead of merging by id."),
        })
        .optional()
        .describe("Isolated Verification Report tab data: checks, statecharts, tables, and screenshots."),
      briefId: z
        .string()
        .optional()
        .describe("Optional explicit briefId (e.g. 'branch' when taking over an existing workspace brief); omit to target this tab's resolved brief."),
      visuals: z
        .array(briefVisualInputSchema)
        .optional()
        .describe("Optional structured visuals (max 4) rendered natively or as safe Mermaid. Pick the kind that fits: map (groups/edges) | steps (steps) | tree (nodes) | table (columns/rows) | sequence (actors/messages) | states (states/transitions) | entities (entities/relations) | mermaid (source). Link items to tracked parts with partId."),
      architecture: z
        .object({
          summary: z.string().optional(),
          upsertNodes: z.array(architectureNodeInputSchema).optional().describe("Nodes to add or update by id (preserves existing proof/files if omitted)"),
          removeNodeIds: z.array(z.string()).optional().describe("Node IDs to remove"),
          upsertEdges: z.array(architectureEdgeSchema).optional().describe("Edges to add or update by (from, to)"),
          removeEdges: z
            .array(z.object({ from: z.string(), to: z.string() }))
            .optional()
            .describe("Edges to remove by (from, to)"),
          nodes: z.array(architectureNodeInputSchema).optional().describe("Alias for upsertNodes (or full replacement when replaceArchitecture is true)"),
          edges: z.array(architectureEdgeSchema).optional().describe("Alias for upsertEdges (or full replacement when replaceArchitecture is true)"),
          replaceArchitecture: z
            .boolean()
            .optional()
            .describe("Set true only when intentionally replacing the entire node/edge list"),
        })
        .optional(),
      upsertDecisions: z
        .array(decisionInputSchema)
        .optional()
        .describe("Decisions to add or update by id. Cannot rewrite locked title/decision/rationale unless unlocked by an answered question."),
      changeNote: z
        .string()
        .min(1)
        .optional()
        .describe("Optional short STE summary of what changed in this update (shown in Latest updates)"),
      verifyHead: z
        .boolean()
        .default(false)
        .describe("Set true ONLY when you verified the full brief against current git HEAD; advances lastVerifiedCommit"),
      confirmBranchSwitch: z
        .boolean()
        .default(false)
        .describe("Required if git branch changed since the brief was written; archives the old branch brief first"),
      allowNonGit: z
        .boolean()
        .default(false)
        .describe("Only for non-git directories when the user explicitly requests a directory brief"),
    }),
    async execute(input, { agent, paseo, signal }) {
      const { paths, briefId, effectiveOwnerAgentId } = await resolveToolBriefPaths(
        agent,
        paseo,
        signal,
        input.briefId,
      );
      if (!paths.isGitRepo && !input.allowNonGit) {
        return {
          isError: true,
          text: `"${paths.cwd}" is not inside a git repository. Shared Briefs belong inside a git repo or worktree.`,
        };
      }

      return withFileLock(paths.branchJsonPath, async () => {
        const readRes = await readBranchBriefSafe(paths);
        if (readRes.status === "invalid") {
          return {
            isError: true,
            text: `${readRes.error}. Refusing to overwrite an invalid branch.json file.`,
          };
        }

        let existing = readRes.brief;
        const isInitialCreate = !existing;
        const now = new Date().toISOString();
        const actor = actorName(agent);

        if (existing && paths.isGitRepo && existing.branch !== paths.branchName) {
          if (!input.confirmBranchSwitch) {
            return {
              isError: true,
              text: `Branch mismatch: existing brief is for "${existing.branch}", but git HEAD is on "${paths.branchName}". Pass confirmBranchSwitch: true to archive the old brief and start a fresh brief for "${paths.branchName}".`,
            };
          }
          await archiveBranchBriefOnSwitch(paths, existing.branch);
          existing = null;
        }

        let nodes: ArchitectureNode[] = existing?.architecture.nodes
          ? [...existing.architecture.nodes]
          : [];
        let edges: ArchitectureEdge[] = existing?.architecture.edges
          ? [...existing.architecture.edges]
          : [];
        const touchedNodeIds = new Set<string>();
        let addedNodeScreenshots = 0;

        const normalizeNode = (
          item: z.infer<typeof architectureNodeInputSchema>,
          prev?: ArchitectureNode,
        ): ArchitectureNode => ({
          id: item.id,
          label: item.label,
          role: item.role,
          layer: item.layer ?? prev?.layer,
          status: item.status ?? prev?.status ?? "unchanged",
          deliveryStage: item.deliveryStage ?? prev?.deliveryStage,
          completionPercent: item.completionPercent ?? prev?.completionPercent,
          verifiedSummary: item.verifiedSummary ?? prev?.verifiedSummary,
          files: item.files ?? prev?.files ?? [],
          proof: item.proof ?? prev?.proof ?? [],
        });

        if (input.architecture) {
          const archIn = input.architecture;
          if (archIn.replaceArchitecture) {
            const incoming = archIn.nodes ?? archIn.upsertNodes ?? [];
            nodes = incoming.map((item) => {
              const prev = existing?.architecture.nodes.find((n) => n.id === item.id);
              const next = normalizeNode(item, prev);
              touchedNodeIds.add(next.id);
              addedNodeScreenshots += next.proof.filter(isScreenshotProof).length;
              return next;
            });
            edges = archIn.edges ?? archIn.upsertEdges ?? [];
          } else {
            const incomingNodes = archIn.upsertNodes ?? archIn.nodes ?? [];
            for (const item of incomingNodes) {
              const idx = nodes.findIndex((n) => n.id === item.id);
              const prev = idx >= 0 ? nodes[idx] : undefined;
              const next = normalizeNode(item, prev);
              const prevShots = prev ? prev.proof.filter(isScreenshotProof).length : 0;
              const nextShots = next.proof.filter(isScreenshotProof).length;
              if (nextShots > prevShots) {
                addedNodeScreenshots += nextShots - prevShots;
              }
              touchedNodeIds.add(next.id);
              if (idx >= 0) nodes[idx] = next;
              else nodes.push(next);
            }
            if (archIn.removeNodeIds?.length) {
              const drop = new Set(archIn.removeNodeIds);
              nodes = nodes.filter((n) => !drop.has(n.id));
              edges = edges.filter((e) => !drop.has(e.from) && !drop.has(e.to));
            }
            const incomingEdges = archIn.upsertEdges ?? archIn.edges ?? [];
            for (const edge of incomingEdges) {
              const idx = edges.findIndex((e) => e.from === edge.from && e.to === edge.to);
              if (idx >= 0) edges[idx] = edge;
              else edges.push(edge);
            }
            if (archIn.removeEdges?.length) {
              edges = edges.filter(
                (e) =>
                  !archIn.removeEdges?.some((rm) => rm.from === e.from && rm.to === e.to),
              );
            }
          }
        }

        const decisions: Decision[] = existing?.decisions ? [...existing.decisions] : [];
        const touchedDecisions: Decision[] = [];
        const addedDecisionIds: string[] = [];
        const statusChanges: string[] = [];
        let addedDecisionScreenshots = 0;

        if (input.upsertDecisions) {
          for (const item of input.upsertDecisions) {
            const idx = decisions.findIndex((d) => d.id === item.id);
            const prev = idx >= 0 ? decisions[idx] : undefined;

            if (prev) {
              const lockErr = checkDecisionLock(prev, item);
              if (lockErr) {
                return { isError: true, text: lockErr };
              }

              const nextStatus = item.status ?? prev.status;
              const nextProof = item.proof ?? prev.proof;
              if (nextStatus === "built" && nextProof.length === 0) {
                return {
                  isError: true,
                  text: `Decision "${prev.id}" cannot be marked "built" without at least one proof item (file path or verification check).`,
                };
              }

              const candidate: Decision = {
                ...prev,
                title: item.title,
                decision: item.decision,
                rationale: item.rationale ?? prev.rationale,
                status: nextStatus,
                pendingRewriteForQuestionId: undefined,
                affectsNodes: item.affectsNodes ?? prev.affectsNodes,
                proof: nextProof,
                driftNote: item.driftNote !== undefined ? item.driftNote : prev.driftNote,
                history: [...prev.history],
                updatedAt: now,
                updatedByAgentId: agent.id,
                updatedByAgentTitle: actor,
              };

              const histEntry = buildDecisionHistoryUpdate(
                prev,
                candidate,
                now,
                actor,
                item.driftNote,
              );
              if (histEntry) {
                candidate.history.push(histEntry);
              }
              if (candidate.status !== prev.status) {
                statusChanges.push(`${candidate.id} -> ${candidate.status}`);
              }
              const prevShots = prev.proof.filter(isScreenshotProof).length;
              const nextShots = candidate.proof.filter(isScreenshotProof).length;
              if (nextShots > prevShots) {
                addedDecisionScreenshots += nextShots - prevShots;
              }

              decisions[idx] = candidate;
              touchedDecisions.push(candidate);
            } else {
              const status = item.status ?? "agreed";
              const proof = item.proof ?? [];
              if (status === "built" && proof.length === 0) {
                return {
                  isError: true,
                  text: `Decision "${item.id}" cannot be created as "built" without at least one proof item.`,
                };
              }
              const created: Decision = {
                id: item.id,
                title: item.title,
                decision: item.decision,
                rationale: item.rationale,
                status,
                affectsNodes: item.affectsNodes ?? [],
                proof,
                driftNote: item.driftNote,
                history: [
                  {
                    at: now,
                    by: actor,
                    action: "created",
                    note: `Created as ${status}`,
                  },
                ],
                updatedAt: now,
                updatedByAgentId: agent.id,
                updatedByAgentTitle: actor,
              };
              addedDecisionIds.push(created.id);
              addedDecisionScreenshots += created.proof.filter(isScreenshotProof).length;
              decisions.push(created);
              touchedDecisions.push(created);
            }
          }
        }

        const nextTitle = input.title ?? existing?.title ?? paths.branchName;
        const nextSummary = input.summary ?? existing?.summary ?? "Active worktree branch brief.";

        // Validate changed fields + architecture + touched decisions (never fail on untouched legacy rows).
        const validationErrors: string[] = [];
        if (input.title || isInitialCreate) {
          validationErrors.push(
            ...validateShortLabel("title", nextTitle, STE_LIMITS.maxTitleWords, STE_LIMITS.maxTitleChars),
          );
        }
        if (input.summary || isInitialCreate) {
          validationErrors.push(
            ...validateSteText("summary", nextSummary, {
              maxSentences: STE_LIMITS.maxSummarySentences,
              maxWordsPerSentence: STE_LIMITS.maxSentenceWords,
            }),
          );
        }
        if (input.impactSummary) {
          validationErrors.push(
            ...validateSteText("impactSummary", input.impactSummary, {
              maxSentences: STE_LIMITS.maxSummarySentences,
              maxWordsPerSentence: STE_LIMITS.maxSentenceWords,
            }),
          );
        }
        if (input.grillSession?.frontierSummary) {
          validationErrors.push(
            ...validateSteText("grillSession.frontierSummary", input.grillSession.frontierSummary, {
              maxSentences: STE_LIMITS.maxSummarySentences,
              maxWordsPerSentence: STE_LIMITS.maxSentenceWords,
            }),
          );
        }
        if (input.architecture) {
          validationErrors.push(...validateArchitecture(nodes, edges));
        }
        if (touchedDecisions.length > 0) {
          validationErrors.push(
            ...validateDecisions(touchedDecisions, new Set(nodes.map((n) => n.id))),
          );
        }
        if (input.results && input.results.length > 0) {
          validationErrors.push(
            ...validateResultCards("results", input.results, new Set(nodes.map((n) => n.id)), 12),
          );
        }
        let parsedVisuals: BriefVisual[] | undefined;
        if (input.visuals) {
          parsedVisuals = [];
          for (let i = 0; i < input.visuals.length; i += 1) {
            const res = parseBriefVisualInput(input.visuals[i], `visuals[${i}]`);
            if (res.ok) {
              parsedVisuals.push(res.value);
            } else {
              validationErrors.push(res.error);
            }
          }
          if (parsedVisuals.length > 0) {
            validationErrors.push(
              ...validateVisuals(parsedVisuals, new Set(nodes.map((n) => n.id))),
            );
          }
        }

        if (validationErrors.length > 0) {
          return {
            isError: true,
            text: `Shared Brief validation failed (fix and retry):\n- ${validationErrors.join("\n- ")}`,
          };
        }

        let nextGrillSession: GrillSession | undefined = existing?.grillSession;
        const prevGrillStatus = existing?.grillSession?.status;
        if (input.grillSession) {
          const prevG = existing?.grillSession;
          const nextStatus = input.grillSession.status;
          nextGrillSession = {
            status: nextStatus,
            round: input.grillSession.round ?? prevG?.round ?? 1,
            goal: input.grillSession.goal?.trim() || prevG?.goal,
            frontierSummary:
              input.grillSession.frontierSummary?.trim() || prevG?.frontierSummary,
            startedAt: prevG?.startedAt ?? now,
            completedAt:
              nextStatus === "completed"
                ? (prevG?.completedAt ?? now)
                : undefined,
            startedByAgentId: prevG?.startedByAgentId ?? agent.id,
            startedByAgentTitle: prevG?.startedByAgentTitle ?? actor,
          };
        }

        let nextVerification: VerificationReport | undefined = existing?.verification;
        let addedVerificationChecks = 0;
        let addedVerificationStatecharts = 0;
        let addedVerificationScreenshots = 0;
        if (input.verification) {
          const vIn = input.verification;
          const prevV = vIn.replaceVerification ? undefined : existing?.verification;
          const mergedChecks = [...(prevV?.checks ?? [])];
          const incomingChecks = vIn.checks ?? [];
          if (vIn.replaceVerification) {
            mergedChecks.length = 0;
          }
          for (const chk of incomingChecks) {
            const normalizedCheck = { ...chk, ranAt: chk.ranAt ?? now };
            const idx = mergedChecks.findIndex((c) => c.id === chk.id);
            if (idx >= 0) {
              mergedChecks[idx] = normalizedCheck;
            } else {
              mergedChecks.push(normalizedCheck);
              addedVerificationChecks += 1;
            }
          }
          const mergedStatecharts = [...(prevV?.statecharts ?? [])];
          const incomingStatecharts = vIn.statecharts ?? [];
          if (vIn.replaceVerification) {
            mergedStatecharts.length = 0;
          }
          for (const sc of incomingStatecharts) {
            const normalizedSc = {
              ...sc,
              mermaid: sc.mermaid ? sanitizeMermaidSource(sc.mermaid) : undefined,
              drilldownMermaid: sc.drilldownMermaid
                ? sanitizeMermaidSource(sc.drilldownMermaid)
                : undefined,
              ranAt: sc.ranAt ?? now,
            };
            const idx = mergedStatecharts.findIndex((existingSc) => existingSc.id === sc.id);
            if (idx >= 0) {
              mergedStatecharts[idx] = normalizedSc;
            } else {
              mergedStatecharts.push(normalizedSc);
              addedVerificationStatecharts += 1;
            }
          }
          const nextTables = vIn.tables ?? prevV?.tables ?? [];
          const prevShots = prevV?.screenshots ?? [];
          const nextShots = vIn.screenshots ?? prevShots;
          if (vIn.screenshots && vIn.screenshots.length > prevShots.length) {
            addedVerificationScreenshots += vIn.screenshots.length - prevShots.length;
          }
          nextVerification = {
            status: vIn.status ?? prevV?.status,
            summary: vIn.summary?.trim() || prevV?.summary,
            updatedAt: now,
            checks: mergedChecks,
            tables: nextTables,
            screenshots: nextShots,
            statecharts: mergedStatecharts,
          };
        }

        const totalNewShots =
          addedNodeScreenshots + addedDecisionScreenshots + addedVerificationScreenshots;
        const summaryParts: string[] = [];
        if (input.changeNote?.trim()) {
          summaryParts.push(input.changeNote.trim());
        } else {
          if (isInitialCreate) {
            summaryParts.push(
              `Created brief with ${nodes.length} parts and ${decisions.length} decisions.`,
            );
          } else {
            if (input.grillSession) {
              if (input.grillSession.status === "ready_to_lock" && prevGrillStatus !== "ready_to_lock") {
                summaryParts.push(
                  `Grill-me round ${nextGrillSession?.round ?? 1} ready to lock.`,
                );
              } else if (input.grillSession.status === "completed" && prevGrillStatus !== "completed") {
                summaryParts.push("Completed grill-me session.");
              } else if (input.grillSession.status === "active" && prevGrillStatus !== "active") {
                summaryParts.push(`Started grill-me round ${nextGrillSession?.round ?? 1}.`);
              } else if (
                input.grillSession.round &&
                input.grillSession.round !== existing?.grillSession?.round
              ) {
                summaryParts.push(`Advanced grill-me to round ${input.grillSession.round}.`);
              }
            }
            if (statusChanges.length > 0) {
              summaryParts.push(`Updated ${statusChanges.slice(0, 4).join(", ")}.`);
            }
            if (addedDecisionIds.length > 0) {
              summaryParts.push(`Added ${addedDecisionIds.join(", ")}.`);
            }
            if (touchedNodeIds.size > 0) {
              summaryParts.push(
                `Updated ${touchedNodeIds.size} architecture part${touchedNodeIds.size === 1 ? "" : "s"}.`,
              );
            }
            if (addedVerificationChecks > 0) {
              summaryParts.push(
                `Recorded ${addedVerificationChecks} verification check${addedVerificationChecks === 1 ? "" : "s"}.`,
              );
            }
            if (addedVerificationStatecharts > 0) {
              summaryParts.push(
                `Added ${addedVerificationStatecharts} formal statechart${addedVerificationStatecharts === 1 ? "" : "s"}.`,
              );
            }
            if (totalNewShots > 0) {
              summaryParts.push(
                `Added ${totalNewShots} screenshot proof${totalNewShots === 1 ? "" : "s"}.`,
              );
            }
            if (input.verifyHead) {
              summaryParts.push(
                paths.headCommit
                  ? `Verified against ${paths.headCommit.slice(0, 7)}.`
                  : "Verified brief against workspace.",
              );
            }
            if (summaryParts.length === 0) {
              summaryParts.push("Synced Shared Brief.");
            }
          }
        }

        const updateKind: BriefUpdateKind = isInitialCreate
          ? "brief_created"
          : input.grillSession?.status === "completed" && prevGrillStatus !== "completed"
            ? "grill_completed"
            : input.grillSession?.status === "active" && prevGrillStatus !== "active"
              ? "grill_started"
              : totalNewShots > 0 && statusChanges.length === 0 && addedDecisionIds.length === 0
                ? "proof_added"
                : addedDecisionIds.length > 0
                  ? "decision_added"
                  : touchedDecisions.length > 0
                    ? "decision_updated"
                    : touchedNodeIds.size > 0
                      ? "architecture_updated"
                      : "brief_synced";

        const nextUpdates = prependBriefUpdate(existing?.updates ?? [], {
          at: now,
          by: actor,
          kind: updateKind,
          summary: summaryParts.join(" "),
          targetDecisionIds: touchedDecisions.map((d) => d.id),
          targetNodeIds: Array.from(touchedNodeIds),
          commit: input.verifyHead && paths.headCommit ? paths.headCommit : undefined,
        });

        const nextBrief: BranchBrief = {
          version: 1,
          repoName: existing?.repoName ?? paths.repoName,
          branch: paths.branchName,
          title: nextTitle,
          summary: nextSummary,
          impactSummary: input.impactSummary ?? existing?.impactSummary,
          oneLiner: input.oneLiner ?? existing?.oneLiner,
          releaseBlurb: input.releaseBlurb ?? existing?.releaseBlurb,
          stage: input.stage ?? existing?.stage,
          grillSession: nextGrillSession,
          nonGoals: input.nonGoals ?? existing?.nonGoals ?? [],
          results: input.results ?? existing?.results ?? [],
          verification: nextVerification,
          visuals: parsedVisuals ?? existing?.visuals,
          architecture: {
            summary: input.architecture?.summary ?? existing?.architecture.summary,
            nodes,
            edges,
          },
          decisions,
          questions: existing?.questions ?? [],
          updates: nextUpdates,
          lastVerifiedCommit: existing?.lastVerifiedCommit,
          lastSeenByUserAt: existing?.lastSeenByUserAt,
          updatedAt: now,
          ownerAgentId: existing?.ownerAgentId ?? effectiveOwnerAgentId,
          ownerAgentTitle: existing?.ownerAgentTitle ?? actor,
          updatedByAgentId: agent.id,
          updatedByAgentTitle: actor,
        };

        const saved = await saveBranchBrief(agent.cwd, nextBrief, {
          briefId,
          advanceVerifiedCommit: input.verifyHead || isInitialCreate || !existing,
          signal,
        });

        const openQuestions = saved.branch.questions.filter((q) => q.status === "open");
        const coveredDecisionIds = new Set(openQuestions.flatMap((q) => q.affectedDecisionIds));
        const unlinkedNeedsCallIds = touchedDecisions
          .filter((d) => d.status === "needs_call" && !coveredDecisionIds.has(d.id))
          .map((d) => d.id);
        const touchedNodeRoles = Array.from(touchedNodeIds).map(
          (id) => nodes.find((n) => n.id === id)?.role,
        );
        const waitingTexts = [
          input.summary,
          input.impactSummary,
          input.changeNote,
          ...touchedNodeRoles,
          ...touchedDecisions.map((d) => d.driftNote),
        ];
        const missingWaitingCard =
          unlinkedNeedsCallIds.length > 0 ||
          (openQuestions.length === 0 && mentionsWaitingOnUser(waitingTexts));

        const baseMsg = `Updated Shared Brief for ${saved.branch.repoName}/${saved.branch.branch} (${saved.branch.decisions.length} decisions, ${saved.branch.architecture.nodes.length} nodes). HTML rendered at ${saved.paths.htmlPath}.`;
        const reminderParts: string[] = [];
        if (unlinkedNeedsCallIds.length > 0) {
          reminderParts.push(
            `ACTION REQUIRED: Decision(s) ${unlinkedNeedsCallIds.join(", ")} are marked needs_call without an open brief_ask_question card. Call brief_ask_question referencing ${unlinkedNeedsCallIds.join(", ")} with concrete options so the user sees options in Brief Inbox.`,
          );
        } else if (missingWaitingCard) {
          reminderParts.push(
            `ACTION REQUIRED: Your update says you are waiting on the user, but there are 0 open cards on the Shared Brief. Call brief_ask_question (kind: "approval" or "action") right now so it surfaces in Brief Inbox and the user can unblock you in one click.`,
          );
        } else if (input.stage === "ready_to_test" && openQuestions.length === 0) {
          reminderParts.push(
            `NOTE: Stage is ready_to_test with 0 open cards. If any manual follow-up step, backfill/migration --apply command, deploy, flag toggle, or PR merge remains for the user, call brief_ask_question (kind: "action" or "approval", attaching runnable commands[]) before finishing your turn.`,
          );
        }

        // Non-blocking first-glance structure & verification hints (never break existing briefs).
        const savedNodes = saved.branch.architecture.nodes;
        const savedEdges = saved.branch.architecture.edges;
        const verSummary = computeVerificationSummary(saved.branch);
        if (
          (saved.branch.stage === "ready_to_test" || saved.branch.stage === "done") &&
          (verSummary.passCount === 0 || verSummary.missingProofPartIds.length > 0)
        ) {
          const missingLabels = verSummary.missingProofPartIds
            .map((id) => savedNodes.find((n) => n.id === id)?.label ?? id)
            .slice(0, 5);
          reminderParts.push(
            `VERIFICATION REQUIRED: Testing and validation is priority #1. ${
              verSummary.passCount === 0
                ? "Report tab has 0 passing verification checks."
                : `Unproven part(s): ${missingLabels.join(", ")}.`
            } Run real tests/checks and call brief_update_branch with verification.checks[], verification.tables[], and .brief/proofs/*.png screenshots so the user can review proof in the Report tab.`,
          );
        }
        if (isPlaceholderSummary(saved.branch.summary)) {
          reminderParts.push(
            `TIP: Replace the placeholder summary with 1-2 sentences explaining what this work is for a reader who has never seen it.`,
          );
        }
        if (savedNodes.length >= 3 && savedEdges.length === 0) {
          reminderParts.push(
            `TIP: ${savedNodes.length} parts have 0 edges. Add labeled architecture.upsertEdges (1-3 word verb phrases) so the parts diagram shows how they connect.`,
          );
        } else if (savedNodes.length >= 2 && savedEdges.length > 0) {
          const connected = new Set<string>();
          for (const e of savedEdges) {
            connected.add(e.from);
            connected.add(e.to);
          }
          const orphanLabels = savedNodes
            .filter((n) => !connected.has(n.id))
            .map((n) => n.label);
          if (orphanLabels.length > 0) {
            reminderParts.push(
              `TIP: Part(s) without an edge: ${orphanLabels.slice(0, 4).join(", ")}. Connect each part so the first-glance diagram shows how it fits.`,
            );
          }
        }
        if (savedNodes.length > 9) {
          reminderParts.push(
            `TIP: ${savedNodes.length} parts is dense for a first-glance diagram. Aim for 3-9 clear parts when possible.`,
          );
        }
        const reminder = reminderParts.length > 0 ? `\n\n${reminderParts.join("\n")}` : "";

        return {
          text: `${baseMsg}${reminder}`,
          structuredContent: {
            htmlPath: saved.paths.htmlPath,
            decisionsCount: saved.branch.decisions.length,
            nodesCount: saved.branch.architecture.nodes.length,
            updatedAt: saved.branch.updatedAt,
            missingWaitingCard,
          },
        };
      });
    },
  });

  const briefUpdateDecision = defineAgentTool({
    name: "brief_update_decision",
    title: "Update Locked Decision",
    description:
      "Update one decision's status, proof links, or drift note. Protects locked decision text, requires proof for `built`, and never advances lastVerifiedCommit.",
    input: z.object({
      id: z.string().min(1).describe("Decision ID"),
      status: decisionStatusSchema.optional(),
      title: z.string().min(1).optional(),
      decision: z.string().min(1).optional(),
      rationale: z.string().optional(),
      affectsNodes: z.array(z.string()).optional(),
      proof: z.array(decisionProofSchema).optional(),
      appendProof: z.array(decisionProofSchema).optional(),
      driftNote: z
        .string()
        .optional()
        .describe("Optional drift note; pass empty string to clear an existing drift note."),
    }),
    async execute(input, { agent, paseo, signal }) {
      const { paths, briefId } = await resolveToolBriefPaths(agent, paseo, signal);

      return withFileLock(paths.branchJsonPath, async () => {
        const readRes = await readBranchBriefSafe(paths);
        if (readRes.status === "invalid") {
          return { isError: true, text: `${readRes.error}. Refusing to overwrite.` };
        }
        if (!readRes.brief) {
          return {
            isError: true,
            text: "No branch brief exists yet. Call `brief_update_branch` first.",
          };
        }

        const existing = readRes.brief;
        const now = new Date().toISOString();
        const actor = actorName(agent);
        const decisions = [...existing.decisions];
        const idx = decisions.findIndex((d) => d.id === input.id);
        let touched: Decision;

        if (idx < 0) {
          if (!input.title || !input.decision) {
            return {
              isError: true,
              text: `Decision "${input.id}" does not exist. Provide title and decision to create it.`,
            };
          }
          const status = input.status ?? "agreed";
          const proof = input.proof ?? input.appendProof ?? [];
          if (status === "built" && proof.length === 0) {
            return {
              isError: true,
              text: `Decision "${input.id}" cannot be marked "built" without at least one proof item.`,
            };
          }
          touched = {
            id: input.id,
            title: input.title,
            decision: input.decision,
            rationale: input.rationale,
            status,
            affectsNodes: input.affectsNodes ?? [],
            proof,
            driftNote: input.driftNote ?? undefined,
            history: [{ at: now, by: actor, action: "created" }],
            updatedAt: now,
            updatedByAgentId: agent.id,
            updatedByAgentTitle: actor,
          };
          decisions.push(touched);
        } else {
          const prev = decisions[idx];
          const lockErr = checkDecisionLock(prev, input);
          if (lockErr) {
            return { isError: true, text: lockErr };
          }

          const nextStatus = input.status ?? prev.status;
          const nextProof = input.proof
            ? input.proof
            : input.appendProof
              ? [...prev.proof, ...input.appendProof]
              : prev.proof;

          if (nextStatus === "built" && nextProof.length === 0) {
            return {
              isError: true,
              text: `Decision "${prev.id}" cannot be marked "built" without at least one proof item.`,
            };
          }

          touched = {
            ...prev,
            title: input.title ?? prev.title,
            decision: input.decision ?? prev.decision,
            rationale: input.rationale ?? prev.rationale,
            status: nextStatus,
            pendingRewriteForQuestionId:
              input.title || input.decision || input.rationale
                ? undefined
                : prev.pendingRewriteForQuestionId,
            affectsNodes: input.affectsNodes ?? prev.affectsNodes,
            proof: nextProof,
            driftNote:
              input.driftNote === undefined
                ? prev.driftNote
                : input.driftNote.trim()
                  ? input.driftNote.trim()
                  : undefined,
            history: [...prev.history],
            updatedAt: now,
            updatedByAgentId: agent.id,
            updatedByAgentTitle: actor,
          };

          const histEntry = buildDecisionHistoryUpdate(
            prev,
            touched,
            now,
            actor,
            input.driftNote ?? undefined,
          );
          if (histEntry) {
            touched.history.push(histEntry);
          }

          decisions[idx] = touched;
        }

        const validationErrors = validateDecisions(
          [touched],
          new Set(existing.architecture.nodes.map((n) => n.id)),
        );
        if (validationErrors.length > 0) {
          return {
            isError: true,
            text: `Decision validation failed:\n- ${validationErrors.join("\n- ")}`,
          };
        }

        const nextShots = touched.proof.filter(isScreenshotProof).length;
        const updateSummary =
          idx < 0
            ? `Added ${touched.id} (${touched.status}).`
            : input.status && input.status !== existing.decisions[idx].status
              ? `${touched.id} marked ${touched.status}${nextShots > 0 ? ` (${nextShots} screenshot${nextShots === 1 ? "" : "s"})` : ""}.`
              : input.appendProof?.length || input.proof?.length
                ? `Updated proof on ${touched.id}${nextShots > 0 ? ` (${nextShots} screenshot${nextShots === 1 ? "" : "s"})` : ""}.`
                : `Updated ${touched.id}.`;

        const saved = await saveBranchBrief(
          agent.cwd,
          {
            ...existing,
            decisions,
            updates: prependBriefUpdate(existing.updates ?? [], {
              at: now,
              by: actor,
              kind:
                idx < 0
                  ? "decision_added"
                  : input.appendProof?.length || input.proof?.length
                    ? "proof_added"
                    : "decision_updated",
              summary: updateSummary,
              targetDecisionIds: [touched.id],
              targetNodeIds: touched.affectsNodes,
            }),
            updatedAt: now,
            updatedByAgentId: agent.id,
            updatedByAgentTitle: actor,
          },
          { briefId, advanceVerifiedCommit: false, signal },
        );

        const updated = saved.branch.decisions.find((d) => d.id === input.id);
        const hasOpenCard = saved.branch.questions.some(
          (q) => q.status === "open" && q.affectedDecisionIds.includes(input.id),
        );
        const needsCallReminder =
          updated?.status === "needs_call" && !hasOpenCard
            ? `\n\nACTION REQUIRED: Decision "${input.id}" is marked needs_call without an open brief_ask_question card. Call brief_ask_question referencing "${input.id}" with concrete options so the user sees options in Brief Inbox.`
            : "";
        return {
          text: `Decision ${input.id} is now "${updated?.status ?? "updated"}".${needsCallReminder}`,
          structuredContent: updated,
        };
      });
    },
  });

  const briefAskQuestion = defineAgentTool({
    name: "brief_ask_question",
    title: "Post Waiting-on-User Card",
    description:
      "Post a self-contained STE card to the Shared Brief WHENEVER you are waiting on the user OR leaving manual follow-up steps/commands — design/schema questions (kind: decision), PR merge/deploy/flag approvals (kind: approval), or manual actions/backfill commands (kind: action). Attach shell commands via commands[] so the user can copy or approve them from Brief Inbox.",
    input: z.object({
      id: z.string().min(1).optional().describe("Optional new question ID (auto-generated if omitted)"),
      kind: questionKindSchema
        .default("decision")
        .describe("decision (design/schema fork) | approval (PR merge, deploy, flag, sign-off) | action (manual step or runnable command needed from user)"),
      title: z.string().min(1).describe("Short headline (max 10 words)"),
      prompt: z.string().min(1).describe("Self-contained STE question or approval request (max 3 sentences, 20 words each)"),
      whyNow: z.string().min(1).describe("What triggered this or what is blocked (max 2 sentences, 20 words each)"),
      affectedDecisionIds: z.array(z.string()).default([]).describe("Existing decision IDs affected by this card"),
      affectedNodeIds: z.array(z.string()).default([]).describe("Existing diagram node IDs affected by this card"),
      options: z.array(questionOptionSchema).min(1).describe("Concrete options with STE summaries, impacts, and one recommended choice"),
      commands: z
        .array(questionCommandSchema)
        .optional()
        .describe("Optional runnable shell commands for kind=action or kind=approval (e.g. backfill, migration, deploy). Rendered as copyable code blocks."),
      cards: z
        .array(resultCardSchema)
        .optional()
        .describe("Optional findings/results/example cards shown right inside this prompt so the user sees concrete numbers, bugs, and examples without opening external files. Each card can link to a diagram nodeId."),
      visual: briefVisualInputSchema
        .optional()
        .describe("Optional structured visual rendered directly inside this prompt. Pick the right kind: table (columns/rows) | steps (steps) | tree (nodes) | map (groups/edges) | sequence (actors/messages) | states (states/transitions) | entities (entities/relations) | mermaid (source)."),
      diagram: z
        .string()
        .optional()
        .describe("Legacy Mermaid diagram string (prefer structured `visual` instead)."),
      flagDecisionsNeedsCall: z
        .boolean()
        .optional()
        .describe("Mark affected decisions as needs_call until resolved (defaults to true for kind=decision, false for approval/action)"),
      briefId: z
        .string()
        .optional()
        .describe("Optional explicit briefId (e.g. 'branch'); omit to target this tab's resolved brief."),
      allowNonGit: z.boolean().default(false),
    }),
    async execute(input, { agent, paseo, signal }) {
      const { paths, briefId, effectiveOwnerAgentId } = await resolveToolBriefPaths(
        agent,
        paseo,
        signal,
        input.briefId,
      );
      if (!paths.isGitRepo && !input.allowNonGit) {
        return {
          isError: true,
          text: `"${paths.cwd}" is not inside a git repository. Shared Brief questions belong inside a git repo or worktree.`,
        };
      }

      const posted = await withFileLock(paths.branchJsonPath, async () => {
        const readRes = await readBranchBriefSafe(paths);
        if (readRes.status === "invalid") {
          return { error: `${readRes.error}. Refusing to overwrite.` as string };
        }

        const existing = readRes.brief;
        if (existing && paths.isGitRepo && existing.branch !== paths.branchName) {
          return {
            error: `Branch mismatch: brief is for "${existing.branch}", but HEAD is on "${paths.branchName}". Sync or archive the brief for the current branch first.`,
          };
        }

        const now = new Date().toISOString();
        const actor = actorName(agent);

        const baseBrief: BranchBrief = existing ?? {
          version: 1,
          repoName: paths.repoName,
          branch: paths.branchName,
          title: paths.branchName,
          summary: "Active worktree branch brief.",
          nonGoals: [],
          results: [],
          architecture: { nodes: [], edges: [] },
          decisions: [],
          questions: [],
          updates: [],
          updatedAt: now,
          updatedByAgentId: agent.id,
          updatedByAgentTitle: actor,
        };

        const questionId = input.id ?? nextQuestionId(baseBrief.questions);
        if (baseBrief.questions.some((q) => q.id === questionId)) {
          return {
            error: `Question ID "${questionId}" already exists. Omit id to auto-generate the next unique ID, or use a new ID.`,
          };
        }

        const kind = input.kind ?? "decision";
        const shouldFlagDecisions =
          input.flagDecisionsNeedsCall ?? kind === "decision";

        let parsedVisual: BriefVisual | undefined;
        if (input.visual !== undefined) {
          const parsed = parseBriefVisualInput(input.visual, "visual");
          if (!parsed.ok) {
            return { error: `Question validation failed:\n- ${parsed.error}` };
          }
          parsedVisual = parsed.value;
        }

        const question: OpenQuestion = {
          id: questionId,
          kind,
          title: input.title,
          prompt: input.prompt,
          whyNow: input.whyNow,
          affectedDecisionIds: input.affectedDecisionIds,
          affectedNodeIds: input.affectedNodeIds,
          options: input.options,
          commands: input.commands ?? [],
          cards: input.cards ?? [],
          visual: parsedVisual,
          diagram: input.diagram?.trim() ? sanitizeMermaidSource(input.diagram) : undefined,
          status: "open",
          askedByAgentId: agent.id,
          askedByAgentTitle: actor,
          askedAt: now,
        };

        const validationErrors = validateQuestion(
          question,
          new Set(baseBrief.decisions.map((d) => d.id)),
          new Set(baseBrief.architecture.nodes.map((n) => n.id)),
        );
        if (validationErrors.length > 0) {
          return {
            error: `Question validation failed:\n- ${validationErrors.join("\n- ")}`,
          };
        }

        const questions = [...baseBrief.questions, question];
        const decisions = baseBrief.decisions.map((dec) => {
          if (
            shouldFlagDecisions &&
            input.affectedDecisionIds.includes(dec.id) &&
            dec.status !== "superseded"
          ) {
            return {
              ...dec,
              statusBeforeCall: dec.status === "needs_call" ? dec.statusBeforeCall : dec.status,
              status: "needs_call" as const,
              driftNote: `${questionId}: ${input.title}`,
              history: [
                ...dec.history,
                {
                  at: now,
                  by: actor,
                  action: "status_changed" as const,
                  previousStatus: dec.status,
                  note: `Flagged by ${questionId}`,
                },
              ],
              updatedAt: now,
              updatedByAgentId: agent.id,
              updatedByAgentTitle: actor,
            };
          }
          return dec;
        });

        const saved = await saveBranchBrief(
          agent.cwd,
          {
            ...baseBrief,
            decisions,
            questions,
            updates: prependBriefUpdate(baseBrief.updates ?? [], {
              at: now,
              by: actor,
              kind: "question_asked",
              summary: `Asked ${question.id}: ${question.title}`,
              targetDecisionIds: question.affectedDecisionIds,
              targetNodeIds: question.affectedNodeIds,
            }),
            updatedAt: now,
            ownerAgentId: baseBrief.ownerAgentId ?? effectiveOwnerAgentId,
            ownerAgentTitle: baseBrief.ownerAgentTitle ?? actor,
            updatedByAgentId: agent.id,
            updatedByAgentTitle: actor,
          },
          { briefId, advanceVerifiedCommit: false, signal },
        );

        return { question, saved };
      });

      if ("error" in posted) {
        return { isError: true, text: posted.error };
      }

      if (agent.workspaceId) {
        try {
          await server.notifications.send({
            title: `Brief (${posted.saved.branch.branch}): ${posted.question.title}`,
            body: posted.question.whyNow,
            key: `brief-question:${agent.workspaceId}:${posted.question.id}`,
            open: { type: "workspace", workspaceId: agent.workspaceId },
            data: {
              workspaceId: agent.workspaceId,
              questionId: posted.question.id,
              agentId: agent.id,
            },
          });
        } catch (error) {
          console.error("[paseo-brief] notification error:", error);
        }
      }

      return {
        text: `Posted ${posted.question.id} ("${posted.question.title}") to the Shared Brief. Send a 1-line chat pointer to the Brief tab.`,
        structuredContent: {
          question: posted.question,
          htmlPath: posted.saved.paths.htmlPath,
        },
      };
    },
  });

  const briefCloseQuestion = defineAgentTool({
    name: "brief_close_question",
    title: "Close Open Question",
    description:
      "Close or withdraw an open question (for example, after the user answered it in chat or the fork no longer applies) and restore affected needs_call decisions.",
    input: z.object({
      id: z.string().min(1).describe("Open question ID to close"),
      reason: z.string().min(1).describe("Short STE reason for closing the question"),
      resolutionNote: z.string().optional().describe("Optional summary of what was decided in chat"),
      keepNeedsCall: z
        .boolean()
        .default(false)
        .describe("Keep affected decisions in needs_call instead of restoring their prior status"),
    }),
    async execute(input, { agent, paseo, signal }) {
      const { paths, briefId } = await resolveToolBriefPaths(agent, paseo, signal);

      return withFileLock(paths.branchJsonPath, async () => {
        const readRes = await readBranchBriefSafe(paths);
        if (readRes.status === "invalid") {
          return { isError: true, text: `${readRes.error}. Refusing to overwrite.` };
        }
        if (!readRes.brief) {
          return { isError: true, text: "No branch brief exists for this worktree." };
        }

        const existing = readRes.brief;
        const idx = existing.questions.findIndex((q) => q.id === input.id);
        if (idx < 0) {
          return { isError: true, text: `Question "${input.id}" was not found.` };
        }

        const target = existing.questions[idx];
        if (target.status !== "open") {
          return {
            isError: true,
            text: `Question "${input.id}" is already ${target.status}.`,
          };
        }

        const now = new Date().toISOString();
        const actor = actorName(agent);

        const nextQuestions = [...existing.questions];
        nextQuestions[idx] = {
          ...target,
          status: "closed",
          closedReason: input.reason,
          closedAt: now,
          answer: input.resolutionNote
            ? { note: input.resolutionNote, answeredAt: now }
            : target.answer,
        };

        const nextDecisions = existing.decisions.map((dec) => {
          if (
            input.keepNeedsCall ||
            !target.affectedDecisionIds.includes(dec.id) ||
            dec.status !== "needs_call"
          ) {
            return dec;
          }
          const restored = dec.statusBeforeCall ?? "agreed";
          return {
            ...dec,
            status: restored,
            statusBeforeCall: undefined,
            driftNote: undefined,
            history: [
              ...dec.history,
              {
                at: now,
                by: actor,
                action: "status_changed" as const,
                previousStatus: dec.status,
                note: `Closed ${target.id}: ${input.reason}`,
              },
            ],
            updatedAt: now,
            updatedByAgentId: agent.id,
            updatedByAgentTitle: actor,
          };
        });

        await saveBranchBrief(
          agent.cwd,
          {
            ...existing,
            decisions: nextDecisions,
            questions: nextQuestions,
            updates: prependBriefUpdate(existing.updates ?? [], {
              at: now,
              by: actor,
              kind: "question_closed",
              summary: `Closed ${target.id}: ${input.reason}`,
              targetDecisionIds: target.affectedDecisionIds,
              targetNodeIds: target.affectedNodeIds,
            }),
            updatedAt: now,
            updatedByAgentId: agent.id,
            updatedByAgentTitle: actor,
          },
          { briefId, advanceVerifiedCommit: false, signal },
        );

        return {
          text: `Closed question ${target.id} (${input.reason}).`,
          structuredContent: nextQuestions[idx],
        };
      });
    },
  });

  const briefUpdateRepoBaseline = defineAgentTool({
    name: "brief_update_repo_baseline",
    title: "Update Repo Architecture Baseline",
    description:
      "Create or update the shared repo baseline (`<main-repo>/.brief/repo.json`), inherited by every worktree of this repo. Enforces STE limits and ID checks.",
    input: z.object({
      summary: z.string().min(1).optional(),
      architecture: z
        .object({
          summary: z.string().optional(),
          nodes: z.array(architectureNodeSchema).optional(),
          edges: z.array(architectureEdgeSchema).optional(),
        })
        .optional(),
      invariants: z.array(repoInvariantSchema).optional(),
      glossary: z.array(glossaryEntrySchema).optional(),
      allowNonGit: z.boolean().default(false),
    }),
    async execute(input, { agent, paseo, signal }) {
      const { paths } = await resolveToolBriefPaths(agent, paseo, signal);
      if (!paths.isGitRepo && !input.allowNonGit) {
        return {
          isError: true,
          text: `"${paths.cwd}" is not inside a git repository. Repo baselines belong inside a git repo.`,
        };
      }

      return withFileLock(paths.repoJsonPath, async () => {
        const readRes = await readRepoBaselineSafe(paths);
        if (readRes.status === "invalid") {
          return {
            isError: true,
            text: `${readRes.error}. Refusing to overwrite an invalid repo.json file.`,
          };
        }

        const existing = readRes.repo;
        const now = new Date().toISOString();
        const actor = actorName(agent);

        const nodes = input.architecture?.nodes ?? existing?.architecture.nodes ?? [];
        const edges = input.architecture?.edges ?? existing?.architecture.edges ?? [];
        const summary = input.summary ?? existing?.summary ?? `${paths.repoName} system map.`;

        const validationErrors = [
          ...validateSteText("summary", summary, {
            maxSentences: STE_LIMITS.maxSummarySentences,
            maxWordsPerSentence: STE_LIMITS.maxSentenceWords,
          }),
          ...validateArchitecture(nodes, edges),
        ];
        if (validationErrors.length > 0) {
          return {
            isError: true,
            text: `Repo baseline validation failed:\n- ${validationErrors.join("\n- ")}`,
          };
        }

        const nextBaseline: RepoBaseline = {
          version: 1,
          repoName: existing?.repoName ?? paths.repoName,
          summary,
          architecture: {
            summary: input.architecture?.summary ?? existing?.architecture.summary,
            nodes,
            edges,
          },
          invariants: input.invariants ?? existing?.invariants ?? [],
          glossary: input.glossary ?? existing?.glossary ?? [],
          updatedAt: now,
          updatedByAgentTitle: actor,
        };

        const saved = await saveRepoBaseline(agent.cwd, nextBaseline, signal);
        return {
          text: `Updated repo baseline for ${saved.repo.repoName} at ${saved.paths.repoJsonPath}.`,
          structuredContent: {
            repoJsonPath: saved.paths.repoJsonPath,
            nodesCount: saved.repo.architecture.nodes.length,
            invariantsCount: saved.repo.invariants.length,
            updatedAt: saved.repo.updatedAt,
          },
        };
      });
    },
  });

  return {
    readOnlyTools: [briefGet],
    allTools: [
      briefGet,
      briefUpdateBranch,
      briefUpdateDecision,
      briefAskQuestion,
      briefCloseQuestion,
      briefUpdateRepoBaseline,
    ],
  };
}
