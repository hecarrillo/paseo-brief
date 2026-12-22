import { z } from "zod";

export const decisionStatusSchema = z.enum([
  "agreed",
  "built",
  "drifted",
  "needs_call",
  "superseded",
]);
export type DecisionStatus = z.infer<typeof decisionStatusSchema>;

export const nodeStatusSchema = z.enum([
  "unchanged",
  "changed",
  "added",
  "removed",
  "at_risk",
]);
export type NodeStatus = z.infer<typeof nodeStatusSchema>;

export const nodeDeliveryStageSchema = z.enum([
  "planned",
  "implementing",
  "implemented",
  "tested_dev",
  "prod_gated",
  "shipped_prod",
]);
export type NodeDeliveryStage = z.infer<typeof nodeDeliveryStageSchema>;

export const NODE_DELIVERY_PERCENT: Record<NodeDeliveryStage, number> = {
  planned: 0,
  implementing: 25,
  implemented: 50,
  tested_dev: 75,
  prod_gated: 90,
  shipped_prod: 100,
};

export const NODE_DELIVERY_LABEL: Record<NodeDeliveryStage, string> = {
  planned: "Planned",
  implementing: "Building",
  implemented: "Implemented",
  tested_dev: "Tested in dev",
  prod_gated: "Prod (gated)",
  shipped_prod: "Live in prod",
};

export const proofKindSchema = z.enum(["file", "screenshot", "check", "url"]);
export type ProofKind = z.infer<typeof proofKindSchema>;

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)$/i;

export function isImageFilePath(filePath?: string | null): boolean {
  if (!filePath) return false;
  return IMAGE_EXT_RE.test(filePath.trim());
}

export const decisionProofSchema = z.object({
  label: z.string().min(1),
  kind: proofKindSchema.optional(),
  path: z.string().optional(),
  imagePath: z.string().optional(),
  detail: z.string().optional(),
  capturedAt: z.string().optional(),
  verifiedExists: z.boolean().optional(),
  imageVerifiedExists: z.boolean().optional(),
});
export const proofItemSchema = decisionProofSchema;
export type DecisionProof = z.infer<typeof decisionProofSchema>;
export type ProofItem = DecisionProof;

export function getProofScreenshotPath(proof: ProofItem): string | null {
  if (proof.imagePath?.trim()) return proof.imagePath.trim();
  if (proof.path?.trim() && (proof.kind === "screenshot" || isImageFilePath(proof.path))) {
    return proof.path.trim();
  }
  return null;
}

export function isScreenshotProof(proof: ProofItem): boolean {
  return Boolean(getProofScreenshotPath(proof));
}

export const decisionHistoryEntrySchema = z.object({
  at: z.string(),
  by: z.string(),
  action: z.enum([
    "created",
    "status_changed",
    "resolved_question",
    "edited",
    "proof_updated",
  ]),
  previousStatus: decisionStatusSchema.optional(),
  previousTitle: z.string().optional(),
  previousDecision: z.string().optional(),
  previousRationale: z.string().optional(),
  note: z.string().optional(),
});
export type DecisionHistoryEntry = z.infer<typeof decisionHistoryEntrySchema>;

export const decisionSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  decision: z.string().min(1),
  rationale: z.string().optional(),
  status: decisionStatusSchema.default("agreed"),
  statusBeforeCall: decisionStatusSchema.optional(),
  pendingRewriteForQuestionId: z.string().optional(),
  affectsNodes: z.array(z.string()).default([]),
  proof: z.array(decisionProofSchema).default([]),
  driftNote: z.string().optional(),
  history: z.array(decisionHistoryEntrySchema).default([]),
  updatedAt: z.string(),
  updatedByAgentId: z.string().optional(),
  updatedByAgentTitle: z.string().optional(),
});
export type Decision = z.infer<typeof decisionSchema>;

export const architectureNodeSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  role: z.string().min(1),
  layer: z.string().optional(),
  status: nodeStatusSchema.default("unchanged"),
  deliveryStage: nodeDeliveryStageSchema.optional(),
  completionPercent: z.number().int().min(0).max(100).optional(),
  verifiedSummary: z.string().optional(),
  files: z.array(z.string()).default([]),
  proof: z.array(proofItemSchema).default([]),
});
export type ArchitectureNode = z.infer<typeof architectureNodeSchema>;

export const resultCardToneSchema = z.enum(["neutral", "good", "warn", "bad"]);
export type ResultCardTone = z.infer<typeof resultCardToneSchema>;

export const resultCardSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1),
  metric: z.string().min(1).optional(),
  tone: resultCardToneSchema.default("neutral"),
  summary: z.string().min(1),
  example: z.string().min(1).optional(),
  nodeId: z.string().min(1).optional(),
});
export type ResultCard = z.infer<typeof resultCardSchema>;

export const verificationCheckScopeSchema = z.enum([
  "unit",
  "integration",
  "e2e",
  "manual",
  "db",
  "build",
  "live",
  "other",
]);
export type VerificationCheckScope = z.infer<typeof verificationCheckScopeSchema>;

export const verificationCheckEnvSchema = z.enum(["local", "dev", "staging", "prod"]);
export type VerificationCheckEnv = z.infer<typeof verificationCheckEnvSchema>;

export const verificationCheckStatusSchema = z.enum(["pass", "fail", "warn", "skipped"]);
export type VerificationCheckStatus = z.infer<typeof verificationCheckStatusSchema>;

export const verificationCheckSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  scope: verificationCheckScopeSchema.default("other"),
  env: verificationCheckEnvSchema.default("local"),
  status: verificationCheckStatusSchema,
  command: z.string().min(1).optional(),
  expected: z.string().min(1).optional(),
  actual: z.string().min(1).optional(),
  partId: z.string().min(1).optional(),
  screenshotPath: z.string().min(1).optional(),
  screenshotVerifiedExists: z.boolean().optional(),
  ranAt: z.string().optional(),
});
export type VerificationCheck = z.infer<typeof verificationCheckSchema>;

export const verificationTableSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1),
  columns: z.array(z.string().min(1)).min(1),
  rows: z.array(z.array(z.string())).default([]),
  note: z.string().min(1).optional(),
  partId: z.string().min(1).optional(),
});
export type VerificationTable = z.infer<typeof verificationTableSchema>;

export const verificationStatechartKindSchema = z.enum(["tla", "lean", "property"]);
export type VerificationStatechartKind = z.infer<typeof verificationStatechartKindSchema>;

export const verificationStatechartStatusSchema = z.enum([
  "pass",
  "fail",
  "partial",
  "unverified",
]);
export type VerificationStatechartStatus = z.infer<typeof verificationStatechartStatusSchema>;

export const verificationInvariantSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  status: z.enum(["pass", "fail", "skipped"]),
});
export type VerificationInvariant = z.infer<typeof verificationInvariantSchema>;

export const verificationBugPathSchema = z.object({
  rule: z.string().min(1),
  summary: z.string().optional(),
  steps: z.array(z.string().min(1)).default([]),
  replayed: z.boolean().optional(),
});
export type VerificationBugPath = z.infer<typeof verificationBugPathSchema>;

export const verificationStatechartStateSchema = z.object({
  id: z.string().min(1),
  label: z.string().optional(),
  partId: z.string().min(1).optional(),
});

export const verificationStatechartTransitionSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  label: z.string().optional(),
  partId: z.string().min(1).optional(),
});

export const verificationStatechartSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  kind: verificationStatechartKindSchema.default("tla"),
  status: verificationStatechartStatusSchema,
  summary: z.string().optional(),
  partId: z.string().min(1).optional(),
  mermaid: z.string().min(1).optional(),
  drilldownMermaid: z.string().min(1).optional(),
  initial: z.string().min(1).optional(),
  states: z.array(verificationStatechartStateSchema).default([]),
  transitions: z.array(verificationStatechartTransitionSchema).default([]),
  imagePath: z.string().min(1).optional(),
  imageVerifiedExists: z.boolean().optional(),
  command: z.string().min(1).optional(),
  bounds: z.string().optional(),
  omissions: z.string().optional(),
  statesExplored: z.number().int().min(0).optional(),
  axioms: z.array(z.string()).default([]),
  invariants: z.array(verificationInvariantSchema).default([]),
  bugPaths: z.array(verificationBugPathSchema).default([]),
  ranAt: z.string().optional(),
});
export type VerificationStatechart = z.infer<typeof verificationStatechartSchema>;

export const verificationReportStatusSchema = z.enum([
  "unverified",
  "partial",
  "verified",
  "failed",
]);
export type VerificationReportStatus = z.infer<typeof verificationReportStatusSchema>;

export const verificationReportSchema = z.object({
  status: verificationReportStatusSchema.optional(),
  summary: z.string().optional(),
  updatedAt: z.string().optional(),
  checks: z.array(verificationCheckSchema).default([]),
  tables: z.array(verificationTableSchema).default([]),
  screenshots: z.array(proofItemSchema).default([]),
  statecharts: z.array(verificationStatechartSchema).default([]),
});
export type VerificationReport = z.infer<typeof verificationReportSchema>;

export const architectureEdgeSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  label: z.string().default("").describe("1-3 word verb phrase from the source part's view"),
  changed: z.boolean().default(false),
});
export type ArchitectureEdge = z.infer<typeof architectureEdgeSchema>;

export const architectureSchema = z.object({
  summary: z.string().optional(),
  nodes: z.array(architectureNodeSchema).default([]),
  edges: z.array(architectureEdgeSchema).default([]),
});
export type ArchitectureMap = z.infer<typeof architectureSchema>;

const visualMetaFields = {
  id: z.string().min(1).optional(),
  title: z.string().min(1).optional(),
  caption: z.string().min(1).optional(),
  paradigm: z.string().min(1).optional(),
};

export const mapVisualItemSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  detail: z.string().optional(),
  partId: z.string().min(1).optional(),
  status: nodeStatusSchema.optional(),
});
export type MapVisualItem = z.infer<typeof mapVisualItemSchema>;

export const mapVisualGroupSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  items: z.array(mapVisualItemSchema).min(1),
});
export type MapVisualGroup = z.infer<typeof mapVisualGroupSchema>;

export const mapVisualEdgeSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  label: z.string().optional(),
  changed: z.boolean().optional(),
});
export type MapVisualEdge = z.infer<typeof mapVisualEdgeSchema>;

export const mapVisualSchema = z.object({
  ...visualMetaFields,
  kind: z.literal("map"),
  groups: z.array(mapVisualGroupSchema).min(1),
  edges: z.array(mapVisualEdgeSchema).default([]),
});
export type MapVisual = z.infer<typeof mapVisualSchema>;

export const stepVisualItemSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  detail: z.string().optional(),
  status: z.enum(["pending", "active", "done", "blocked", "risk"]).default("pending"),
  partId: z.string().min(1).optional(),
});
export type StepVisualItem = z.infer<typeof stepVisualItemSchema>;

export const stepsVisualSchema = z.object({
  ...visualMetaFields,
  kind: z.literal("steps"),
  steps: z.array(stepVisualItemSchema).min(1),
});
export type StepsVisual = z.infer<typeof stepsVisualSchema>;

export const treeVisualNodeSchema = z.object({
  id: z.string().min(1),
  parentId: z.string().min(1).optional(),
  label: z.string().min(1),
  detail: z.string().optional(),
  tone: resultCardToneSchema.optional(),
  partId: z.string().min(1).optional(),
});
export type TreeVisualNode = z.infer<typeof treeVisualNodeSchema>;

export const treeVisualSchema = z.object({
  ...visualMetaFields,
  kind: z.literal("tree"),
  nodes: z.array(treeVisualNodeSchema).min(1),
});
export type TreeVisual = z.infer<typeof treeVisualSchema>;

export const tableVisualRowSchema = z.object({
  id: z.string().min(1).optional(),
  cells: z.array(z.string()).min(1),
  tone: resultCardToneSchema.optional(),
  partId: z.string().min(1).optional(),
});
export type TableVisualRow = z.infer<typeof tableVisualRowSchema>;

export const tableVisualSchema = z.object({
  ...visualMetaFields,
  kind: z.literal("table"),
  columns: z.array(z.string().min(1)).min(2).max(5),
  rows: z.array(tableVisualRowSchema).min(1),
});
export type TableVisual = z.infer<typeof tableVisualSchema>;

export const sequenceActorSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  partId: z.string().min(1).optional(),
});
export type SequenceActor = z.infer<typeof sequenceActorSchema>;

export const sequenceMessageSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  label: z.string().min(1),
  dashed: z.boolean().optional(),
  partId: z.string().min(1).optional(),
});
export type SequenceMessage = z.infer<typeof sequenceMessageSchema>;

export const sequenceVisualSchema = z.object({
  ...visualMetaFields,
  kind: z.literal("sequence"),
  actors: z.array(sequenceActorSchema).min(2),
  messages: z.array(sequenceMessageSchema).min(1),
});
export type SequenceVisual = z.infer<typeof sequenceVisualSchema>;

export const stateNodeSchema = z.object({
  id: z.string().min(1),
  label: z.string().optional(),
  partId: z.string().min(1).optional(),
});
export type StateNode = z.infer<typeof stateNodeSchema>;

export const stateTransitionSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  label: z.string().optional(),
  partId: z.string().min(1).optional(),
});
export type StateTransition = z.infer<typeof stateTransitionSchema>;

export const statesVisualSchema = z.object({
  ...visualMetaFields,
  kind: z.literal("states"),
  states: z.array(stateNodeSchema).min(2),
  transitions: z.array(stateTransitionSchema).min(1),
  initial: z.string().min(1).optional(),
});
export type StatesVisual = z.infer<typeof statesVisualSchema>;

export const entityNodeSchema = z.object({
  id: z.string().min(1),
  label: z.string().optional(),
  structure: z.string().min(1).optional(),
  owner: z.string().min(1).optional(),
  fields: z.array(z.string().min(1)).default([]),
  partId: z.string().min(1).optional(),
});
export type EntityNode = z.infer<typeof entityNodeSchema>;

export const entityRelationSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  cardinality: z.string().optional(),
  label: z.string().optional(),
});
export type EntityRelation = z.infer<typeof entityRelationSchema>;

export const entitiesVisualSchema = z.object({
  ...visualMetaFields,
  kind: z.literal("entities"),
  entities: z.array(entityNodeSchema).min(2),
  relations: z.array(entityRelationSchema).default([]),
});
export type EntitiesVisual = z.infer<typeof entitiesVisualSchema>;

export const mermaidVisualSchema = z.object({
  ...visualMetaFields,
  kind: z.literal("mermaid"),
  source: z.string().min(1),
  partIds: z.array(z.string().min(1)).default([]),
});
export type MermaidVisual = z.infer<typeof mermaidVisualSchema>;

export const briefVisualSchema = z.discriminatedUnion("kind", [
  mapVisualSchema,
  stepsVisualSchema,
  treeVisualSchema,
  tableVisualSchema,
  sequenceVisualSchema,
  statesVisualSchema,
  entitiesVisualSchema,
  mermaidVisualSchema,
]);
export type BriefVisual = z.infer<typeof briefVisualSchema>;
export type BriefVisualKind = BriefVisual["kind"];

export const questionOptionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  summary: z.string().min(1),
  impact: z.string().optional(),
  paradigm: z.string().min(1).optional(),
  dataStructure: z.string().min(1).optional(),
  recommended: z.boolean().default(false),
});
export type QuestionOption = z.infer<typeof questionOptionSchema>;

export const questionAnswerSchema = z.object({
  optionId: z.string().optional(),
  optionLabel: z.string().optional(),
  note: z.string().optional(),
  imagePaths: z.array(z.string()).optional(),
  answeredAt: z.string(),
});
export type QuestionAnswer = z.infer<typeof questionAnswerSchema>;

export const questionDeliveryStatusSchema = z.enum([
  "pending",
  "delivered",
  "failed",
  "saved_only",
]);
export type QuestionDeliveryStatus = z.infer<typeof questionDeliveryStatusSchema>;

export const questionKindSchema = z.enum(["decision", "approval", "action"]);
export type QuestionKind = z.infer<typeof questionKindSchema>;

export const questionCommandSchema = z.object({
  label: z.string().min(1),
  command: z.string().min(1),
});
export type QuestionCommand = z.infer<typeof questionCommandSchema>;

export const openQuestionSchema = z.object({
  id: z.string().min(1),
  kind: questionKindSchema.default("decision"),
  title: z.string().min(1),
  prompt: z.string().min(1),
  whyNow: z.string().min(1),
  affectedDecisionIds: z.array(z.string()).default([]),
  affectedNodeIds: z.array(z.string()).default([]),
  options: z.array(questionOptionSchema).default([]),
  commands: z.array(questionCommandSchema).default([]),
  cards: z.array(resultCardSchema).default([]),
  visual: briefVisualSchema.optional(),
  diagram: z.string().optional(),
  autoCaptured: z.boolean().optional(),
  sourceTurnId: z.string().optional(),
  status: z.enum(["open", "answered", "closed"]).default("open"),
  askedByAgentId: z.string().optional(),
  askedByAgentTitle: z.string().optional(),
  askedAt: z.string(),
  answer: questionAnswerSchema.optional(),
  deliveryStatus: questionDeliveryStatusSchema.optional(),
  deliveryError: z.string().optional(),
  deliveredToAgentId: z.string().optional(),
  closedReason: z.string().optional(),
  closedAt: z.string().optional(),
});
export type OpenQuestion = z.infer<typeof openQuestionSchema>;

function extractQuestionOrderNumber(q: Pick<OpenQuestion, "id" | "title">): number | null {
  const idMatch = q.id.trim().match(/^(?:q|question)[-_ ]?(\d+)$/i);
  if (idMatch) return Number.parseInt(idMatch[1], 10);
  const titleMatch =
    q.title.trim().match(/^(?:q|question)\s*(\d+)\b/i) ??
    q.title.trim().match(/^(\d+)[.)\-:\s]/);
  if (titleMatch) return Number.parseInt(titleMatch[1], 10);
  return null;
}

/**
 * Sort questions in their natural asking order (Q1, Q2, Q3... or oldest-first)
 * even when an agent calls `brief_ask_question` in parallel or legacy briefs stored them newest-first.
 */
export function compareQuestionsInOrder(
  a: Pick<OpenQuestion, "id" | "title" | "askedAt">,
  b: Pick<OpenQuestion, "id" | "title" | "askedAt">,
): number {
  const numA = extractQuestionOrderNumber(a);
  const numB = extractQuestionOrderNumber(b);
  if (numA !== null && numB !== null && numA !== numB) {
    return numA - numB;
  }
  const timeCmp = a.askedAt.localeCompare(b.askedAt);
  if (timeCmp !== 0) return timeCmp;
  return a.id.localeCompare(b.id, undefined, { numeric: true, sensitivity: "base" });
}

export const briefUpdateKindSchema = z.enum([
  "brief_created",
  "brief_synced",
  "decision_added",
  "decision_updated",
  "proof_added",
  "architecture_updated",
  "question_asked",
  "question_answered",
  "question_closed",
  "user_note",
  "grill_started",
  "grill_completed",
  "qa_flagged",
  "qa_resolved",
]);
export type BriefUpdateKind = z.infer<typeof briefUpdateKindSchema>;

export const briefUpdateEventSchema = z.object({
  id: z.string().min(1),
  at: z.string(),
  by: z.string(),
  kind: briefUpdateKindSchema,
  summary: z.string().min(1),
  targetDecisionIds: z.array(z.string()).default([]),
  targetNodeIds: z.array(z.string()).default([]),
  commit: z.string().optional(),
});
export type BriefUpdateEvent = z.infer<typeof briefUpdateEventSchema>;

export const projectStageSchema = z.enum([
  "planning",
  "building",
  "ready_to_test",
  "done",
]);
export type ProjectStage = z.infer<typeof projectStageSchema>;

export const grillSessionStatusSchema = z.enum([
  "active",
  "ready_to_lock",
  "completed",
]);
export type GrillSessionStatus = z.infer<typeof grillSessionStatusSchema>;

export const grillSessionSchema = z.object({
  status: grillSessionStatusSchema,
  round: z.number().int().min(1).default(1),
  goal: z.string().optional(),
  frontierSummary: z.string().optional(),
  startedAt: z.string(),
  completedAt: z.string().optional(),
  startedByAgentId: z.string().optional(),
  startedByAgentTitle: z.string().optional(),
});
export type GrillSession = z.infer<typeof grillSessionSchema>;

export const qaHandoffStatusSchema = z.enum(["ready", "passed", "issues_found"]);
export type QaHandoffStatus = z.infer<typeof qaHandoffStatusSchema>;

export const qaHandoffSchema = z.object({
  status: qaHandoffStatusSchema.default("ready"),
  env: z.string().min(1).default("dev"),
  branch: z.string().min(1).optional(),
  url: z.string().min(1).optional(),
  featureFlag: z.string().min(1).optional(),
  gatedTo: z.string().min(1).optional(),
  prUrl: z.string().min(1).optional(),
  testSteps: z.array(z.string().min(1)).default([]),
  notes: z.string().optional(),
  flaggedAt: z.string().optional(),
  resolvedAt: z.string().optional(),
  resolutionNote: z.string().optional(),
});
export type QaHandoff = z.infer<typeof qaHandoffSchema>;

export function isBriefQaReady(branch: Pick<BranchBrief, "stage" | "qaHandoff">): boolean {
  if (branch.qaHandoff?.status === "ready") return true;
  if (branch.qaHandoff?.status === "passed" || branch.qaHandoff?.status === "issues_found") {
    return false;
  }
  return branch.stage === "ready_to_test";
}

export const branchBriefSchema = z.object({
  version: z.literal(1).default(1),
  repoName: z.string().min(1),
  branch: z.string().min(1),
  title: z.string().min(1),
  summary: z.string().min(1),
  impactSummary: z.string().optional(),
  oneLiner: z.string().optional(),
  releaseBlurb: z.string().optional(),
  stage: projectStageSchema.optional(),
  grillSession: grillSessionSchema.optional(),
  qaHandoff: qaHandoffSchema.optional(),
  nonGoals: z.array(z.string()).default([]),
  results: z.array(resultCardSchema).default([]),
  verification: verificationReportSchema.optional(),
  visuals: z.array(briefVisualSchema).optional(),
  architecture: architectureSchema.default({ nodes: [], edges: [] }),
  decisions: z.array(decisionSchema).default([]),
  questions: z.array(openQuestionSchema).default([]),
  updates: z.array(briefUpdateEventSchema).default([]),
  lastVerifiedCommit: z.string().optional(),
  lastSeenByUserAt: z.string().optional(),
  updatedAt: z.string(),
  ownerAgentId: z.string().optional(),
  ownerAgentTitle: z.string().optional(),
  updatedByAgentId: z.string().optional(),
  updatedByAgentTitle: z.string().optional(),
});
export type BranchBrief = z.infer<typeof branchBriefSchema>;

export const repoInvariantSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  detail: z.string().min(1),
});
export type RepoInvariant = z.infer<typeof repoInvariantSchema>;

export const glossaryEntrySchema = z.object({
  term: z.string().min(1),
  meaning: z.string().min(1),
});
export type GlossaryEntry = z.infer<typeof glossaryEntrySchema>;

export const repoBaselineSchema = z.object({
  version: z.literal(1).default(1),
  repoName: z.string().min(1),
  summary: z.string().min(1),
  architecture: architectureSchema.default({ nodes: [], edges: [] }),
  invariants: z.array(repoInvariantSchema).default([]),
  glossary: z.array(glossaryEntrySchema).default([]),
  updatedAt: z.string(),
  updatedByAgentTitle: z.string().optional(),
});
export type RepoBaseline = z.infer<typeof repoBaselineSchema>;

export const gitBriefStateSchema = z.object({
  isGitRepo: z.boolean(),
  isLinkedWorktree: z.boolean(),
  branch: z.string().nullable(),
  briefBranch: z.string().nullable(),
  branchMismatch: z.boolean(),
  headCommit: z.string().nullable(),
  commitsSinceUpdate: z.number().int().nonnegative(),
  dirtyFilesCount: z.number().int().nonnegative(),
  gitError: z.string().nullable(),
  repoRoot: z.string().nullable(),
  gitTopLevel: z.string().nullable(),
});
export type GitBriefState = z.infer<typeof gitBriefStateSchema>;

export const briefSummarySchema = z.object({
  hasBrief: z.boolean(),
  hasRepoBaseline: z.boolean(),
  parseError: z.string().nullable(),
  openQuestions: z.number().int().nonnegative(),
  failedDeliveries: z.number().int().nonnegative(),
  needsCallDecisions: z.number().int().nonnegative(),
  driftedDecisions: z.number().int().nonnegative(),
  grillReadyToLock: z.boolean().optional(),
  qaReady: z.boolean().optional(),
  qaEnv: z.string().optional(),
  qaGatedTo: z.string().optional(),
  builtDecisions: z.number().int().nonnegative(),
  totalActiveDecisions: z.number().int().nonnegative(),
  completionPercent: z.number().int().min(0).max(100).nullable().optional(),
  provenPartsCount: z.number().int().nonnegative().optional(),
  totalActivePartsCount: z.number().int().nonnegative().optional(),
  verificationStatus: verificationReportStatusSchema.optional(),
  passingChecksCount: z.number().int().nonnegative().optional(),
  failingChecksCount: z.number().int().nonnegative().optional(),
  commitsSinceUpdate: z.number().int().nonnegative(),
  dirtyFilesCount: z.number().int().nonnegative(),
  branchMismatch: z.boolean(),
  isStale: z.boolean(),
  hasUnseenChanges: z.boolean(),
  updatedAt: z.string().nullable(),
});
export type BriefSummary = z.infer<typeof briefSummarySchema>;

export interface NodeProgressSummary {
  completionPercent: number | null;
  deliveryStage: NodeDeliveryStage | null;
  deliveryLabel: string | null;
  isActivePart: boolean;
  isProven: boolean;
  combinedProofs: ProofItem[];
  verifiedSummary: string | null;
}

export function deliveryStageForPercent(pct: number): NodeDeliveryStage {
  if (pct >= 100) return "shipped_prod";
  if (pct >= 90) return "prod_gated";
  if (pct >= 75) return "tested_dev";
  if (pct >= 50) return "implemented";
  if (pct > 0) return "implementing";
  return "planned";
}

export function computeNodeProgress(
  node: ArchitectureNode,
  linkedDecisions: readonly Decision[],
  options?: { branchDone?: boolean },
): NodeProgressSummary {
  const activeLinked = linkedDecisions.filter((d) => d.status !== "superseded");
  const builtLinked = activeLinked.filter((d) => d.status === "built");

  // Combine node proofs + proofs attached to linked active decisions (deduped).
  const seenProof = new Set<string>();
  const combinedProofs: ProofItem[] = [];
  const pushProof = (p: ProofItem) => {
    const key = `${p.label}|${p.path ?? ""}|${p.imagePath ?? ""}|${p.detail ?? ""}`;
    if (seenProof.has(key)) return;
    seenProof.add(key);
    combinedProofs.push(p);
  };
  for (const p of node.proof) pushProof(p);
  for (const dec of activeLinked) {
    for (const p of dec.proof) pushProof(p);
  }

  const verifiedSummary =
    node.verifiedSummary?.trim() ||
    combinedProofs.find((p) => p.detail)?.detail ||
    null;

  // Unchanged parts stay neutral unless explicitly given a deliveryStage or completionPercent.
  const isActivePart =
    node.status !== "unchanged" ||
    node.deliveryStage !== undefined ||
    node.completionPercent !== undefined;

  let completionPercent: number | null = null;
  let deliveryStage: NodeDeliveryStage | null = null;

  if (node.deliveryStage) {
    deliveryStage = node.deliveryStage;
    const stageCap = NODE_DELIVERY_PERCENT[node.deliveryStage];
    completionPercent =
      typeof node.completionPercent === "number"
        ? Math.min(stageCap, Math.max(0, Math.round(node.completionPercent)))
        : stageCap;
  } else if (typeof node.completionPercent === "number") {
    // Without an explicit post-dev deliveryStage (or user marking branch Done),
    // local implementation is capped at 50% (75% = tested in dev, 100% = live in prod, no gates).
    const cap = options?.branchDone ? 100 : 50;
    completionPercent = Math.min(cap, Math.max(0, Math.round(node.completionPercent)));
    deliveryStage = deliveryStageForPercent(completionPercent);
  } else if (isActivePart) {
    if (options?.branchDone) {
      completionPercent = 100;
      deliveryStage = "shipped_prod";
    } else if (activeLinked.length > 0) {
      // All linked decisions built locally = 50% (implementation done; dev testing = 75%, prod = 100%).
      completionPercent = Math.round((builtLinked.length / activeLinked.length) * 50);
      deliveryStage = deliveryStageForPercent(completionPercent);
    } else {
      completionPercent =
        combinedProofs.length > 0 || Boolean(node.verifiedSummary) ? 50 : 0;
      deliveryStage = deliveryStageForPercent(completionPercent);
    }
  }

  const isProven =
    combinedProofs.length > 0 ||
    Boolean(node.verifiedSummary) ||
    (activeLinked.length > 0 && builtLinked.length === activeLinked.length);

  return {
    completionPercent,
    deliveryStage,
    deliveryLabel: deliveryStage ? NODE_DELIVERY_LABEL[deliveryStage] : null,
    isActivePart,
    isProven,
    combinedProofs,
    verifiedSummary,
  };
}

export function computeBriefProgress(branch: BranchBrief): {
  completionPercent: number | null;
  provenPartsCount: number;
  totalActivePartsCount: number;
} {
  const decisionsByNode = new Map<string, Decision[]>();
  for (const dec of branch.decisions) {
    if (dec.status === "superseded") continue;
    for (const nodeId of dec.affectsNodes) {
      const list = decisionsByNode.get(nodeId) ?? [];
      list.push(dec);
      decisionsByNode.set(nodeId, list);
    }
  }

  const branchDone = branch.stage === "done";
  let sumPct = 0;
  let pctCount = 0;
  let provenPartsCount = 0;
  let totalActivePartsCount = 0;

  for (const node of branch.architecture.nodes) {
    const progress = computeNodeProgress(node, decisionsByNode.get(node.id) ?? [], {
      branchDone,
    });
    if (progress.isActivePart) {
      totalActivePartsCount += 1;
      if (progress.isProven) provenPartsCount += 1;
    }
    if (progress.completionPercent !== null) {
      sumPct += progress.completionPercent;
      pctCount += 1;
    }
  }

  let completionPercent: number | null = null;
  if (pctCount > 0) {
    completionPercent = Math.round(sumPct / pctCount);
  } else if (branchDone) {
    completionPercent = 100;
  } else {
    const activeDecisions = branch.decisions.filter((d) => d.status !== "superseded");
    if (activeDecisions.length > 0) {
      const built = activeDecisions.filter((d) => d.status === "built").length;
      // Built in code without prod/dev stage = max 50%.
      completionPercent = Math.round((built / activeDecisions.length) * 50);
    }
  }

  return { completionPercent, provenPartsCount, totalActivePartsCount };
}

export interface VerificationSummary {
  status: VerificationReportStatus;
  summary: string | null;
  totalActiveParts: number;
  provenActiveParts: number;
  missingProofPartIds: string[];
  checks: VerificationCheck[];
  passCount: number;
  failCount: number;
  warnCount: number;
  skippedCount: number;
  tables: VerificationTable[];
  statecharts: VerificationStatechart[];
  passingStatecharts: number;
  failingStatecharts: number;
  screenshots: Array<{
    item: ProofItem;
    sourceLabel: string;
    partId?: string;
  }>;
  evidenceCount: number;
}

export function computeVerificationSummary(branch: BranchBrief): VerificationSummary {
  const report = branch.verification;
  const checks = report?.checks ?? [];
  const passCount = checks.filter((c) => c.status === "pass").length;
  const failCount = checks.filter((c) => c.status === "fail").length;
  const warnCount = checks.filter((c) => c.status === "warn").length;
  const skippedCount = checks.filter((c) => c.status === "skipped").length;
  const statecharts = report?.statecharts ?? [];
  const passingStatecharts = statecharts.filter((sc) => sc.status === "pass").length;
  const failingStatecharts = statecharts.filter(
    (sc) => sc.status === "fail" || sc.bugPaths.length > 0,
  ).length;

  const tables: VerificationTable[] = [...(report?.tables ?? [])];
  for (const visual of branch.visuals ?? []) {
    if (visual.kind === "table") {
      tables.push({
        id: visual.id,
        title: visual.title?.trim() || "Table",
        columns: visual.columns,
        rows: visual.rows.map((r) => r.cells),
        note: visual.caption,
        partId: visual.rows.find((r) => r.partId)?.partId,
      });
    }
  }

  const seenImg = new Set<string>();
  const screenshots: VerificationSummary["screenshots"] = [];
  const pushShot = (item: ProofItem, sourceLabel: string, partId?: string) => {
    const p = getProofScreenshotPath(item);
    if (!p || seenImg.has(p)) return;
    seenImg.add(p);
    screenshots.push({ item, sourceLabel, partId });
  };

  for (const shot of report?.screenshots ?? []) {
    pushShot(shot, "Report");
  }
  for (const check of checks) {
    if (check.screenshotPath) {
      pushShot(
        {
          label: check.name,
          kind: "screenshot",
          imagePath: check.screenshotPath,
          detail: check.actual || check.expected,
          capturedAt: check.ranAt,
          imageVerifiedExists: check.screenshotVerifiedExists,
        },
        check.partId ? `Check · ${check.partId}` : "Check",
        check.partId,
      );
    }
  }
  for (const sc of statecharts) {
    if (sc.imagePath) {
      pushShot(
        {
          label: sc.title,
          kind: "screenshot",
          imagePath: sc.imagePath,
          detail: sc.summary || sc.bounds,
          capturedAt: sc.ranAt,
          imageVerifiedExists: sc.imageVerifiedExists,
        },
        `Statechart · ${sc.kind.toUpperCase()}`,
        sc.partId,
      );
    }
  }

  const nodeLabelById = new Map(branch.architecture.nodes.map((n) => [n.id, n.label]));
  for (const node of branch.architecture.nodes) {
    for (const p of node.proof) {
      pushShot(p, node.label, node.id);
    }
  }
  for (const dec of branch.decisions) {
    if (dec.status === "superseded") continue;
    for (const p of dec.proof) {
      const partId = dec.affectsNodes[0];
      pushShot(p, dec.title, partId);
    }
  }

  const decisionsByNode = new Map<string, Decision[]>();
  for (const dec of branch.decisions) {
    if (dec.status === "superseded") continue;
    for (const nodeId of dec.affectsNodes) {
      const list = decisionsByNode.get(nodeId) ?? [];
      list.push(dec);
      decisionsByNode.set(nodeId, list);
    }
  }
  const checksByPart = new Map<string, VerificationCheck[]>();
  for (const check of checks) {
    if (!check.partId) continue;
    const list = checksByPart.get(check.partId) ?? [];
    list.push(check);
    checksByPart.set(check.partId, list);
  }
  const statechartsByPart = new Map<string, VerificationStatechart[]>();
  for (const sc of statecharts) {
    if (!sc.partId) continue;
    const list = statechartsByPart.get(sc.partId) ?? [];
    list.push(sc);
    statechartsByPart.set(sc.partId, list);
  }

  const branchDone = branch.stage === "done";
  let totalActiveParts = 0;
  let provenActiveParts = 0;
  const missingProofPartIds: string[] = [];

  for (const node of branch.architecture.nodes) {
    const progress = computeNodeProgress(node, decisionsByNode.get(node.id) ?? [], {
      branchDone,
    });
    if (!progress.isActivePart) continue;
    totalActiveParts += 1;
    const partChecks = checksByPart.get(node.id) ?? [];
    const partStatecharts = statechartsByPart.get(node.id) ?? [];
    const hasPassingCheck =
      partChecks.some((c) => c.status === "pass") ||
      partStatecharts.some((sc) => sc.status === "pass" && sc.bugPaths.length === 0);
    const hasConcreteProof =
      progress.combinedProofs.length > 0 || hasPassingCheck || Boolean(node.verifiedSummary);
    if (hasConcreteProof) {
      provenActiveParts += 1;
    } else if (
      node.deliveryStage === "implemented" ||
      node.deliveryStage === "tested_dev" ||
      node.deliveryStage === "prod_gated" ||
      node.deliveryStage === "shipped_prod" ||
      branch.stage === "ready_to_test" ||
      branch.stage === "done"
    ) {
      missingProofPartIds.push(node.id);
    }
  }

  let status: VerificationReportStatus;
  if (failCount > 0 || failingStatecharts > 0 || report?.status === "failed") {
    status = "failed";
  } else if (report?.status) {
    status = report.status;
  } else if (
    (passCount > 0 ||
      passingStatecharts > 0 ||
      screenshots.length > 0 ||
      tables.length > 0 ||
      branch.results.length > 0) &&
    missingProofPartIds.length === 0 &&
    warnCount === 0
  ) {
    status = totalActiveParts === 0 || provenActiveParts >= totalActiveParts ? "verified" : "partial";
  } else if (
    passCount > 0 ||
    warnCount > 0 ||
    statecharts.length > 0 ||
    screenshots.length > 0 ||
    tables.length > 0 ||
    branch.results.length > 0 ||
    provenActiveParts > 0
  ) {
    status = "partial";
  } else {
    status = "unverified";
  }

  const evidenceCount =
    checks.length + statecharts.length + tables.length + screenshots.length + branch.results.length;

  void nodeLabelById;

  return {
    status,
    summary: report?.summary?.trim() || null,
    totalActiveParts,
    provenActiveParts,
    missingProofPartIds,
    checks,
    passCount,
    failCount,
    warnCount,
    skippedCount,
    tables,
    statecharts,
    passingStatecharts,
    failingStatecharts,
    screenshots,
    evidenceCount,
  };
}

export function summarizeBranchBrief(
  branch: BranchBrief | null,
  hasRepoBaseline: boolean,
  git: GitBriefState,
  parseError: string | null = null,
): BriefSummary {
  if (!branch) {
    return {
      hasBrief: false,
      hasRepoBaseline,
      parseError,
      openQuestions: 0,
      failedDeliveries: 0,
      needsCallDecisions: 0,
      driftedDecisions: 0,
      grillReadyToLock: false,
      qaReady: false,
      builtDecisions: 0,
      totalActiveDecisions: 0,
      completionPercent: null,
      provenPartsCount: 0,
      totalActivePartsCount: 0,
      verificationStatus: "unverified",
      passingChecksCount: 0,
      failingChecksCount: 0,
      commitsSinceUpdate: 0,
      dirtyFilesCount: git.dirtyFilesCount,
      branchMismatch: false,
      isStale: false,
      hasUnseenChanges: false,
      updatedAt: null,
    };
  }

  const activeDecisions = branch.decisions.filter((d) => d.status !== "superseded");
  const progress = computeBriefProgress(branch);
  const verification = computeVerificationSummary(branch);
  // Do not mark active dirty worktrees stale on uncommitted edits alone; track committed drift,
  // missing verification, branch mismatch, or git lookup errors.
  const isStale =
    git.commitsSinceUpdate > 0 ||
    git.branchMismatch ||
    (git.isGitRepo && !branch.lastVerifiedCommit) ||
    Boolean(git.gitError);
  const hasUnseenChanges = Boolean(
    !branch.lastSeenByUserAt || branch.updatedAt > branch.lastSeenByUserAt,
  );

  return {
    hasBrief: true,
    hasRepoBaseline,
    parseError,
    openQuestions: branch.questions.filter((q) => q.status === "open").length,
    failedDeliveries: branch.questions.filter(
      (q) => q.status === "answered" && q.deliveryStatus === "failed",
    ).length,
    needsCallDecisions: activeDecisions.filter((d) => d.status === "needs_call").length,
    driftedDecisions: activeDecisions.filter((d) => d.status === "drifted").length,
    grillReadyToLock: branch.grillSession?.status === "ready_to_lock",
    qaReady: isBriefQaReady(branch),
    qaEnv: branch.qaHandoff?.env ?? (branch.stage === "ready_to_test" ? "dev" : undefined),
    qaGatedTo: branch.qaHandoff?.gatedTo,
    builtDecisions: activeDecisions.filter((d) => d.status === "built").length,
    totalActiveDecisions: activeDecisions.length,
    completionPercent: progress.completionPercent,
    provenPartsCount: progress.provenPartsCount,
    totalActivePartsCount: progress.totalActivePartsCount,
    verificationStatus: verification.status,
    passingChecksCount: verification.passCount,
    failingChecksCount: verification.failCount,
    commitsSinceUpdate: git.commitsSinceUpdate,
    dirtyFilesCount: git.dirtyFilesCount,
    branchMismatch: git.branchMismatch,
    isStale,
    hasUnseenChanges,
    updatedAt: branch.updatedAt,
  };
}
