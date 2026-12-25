import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import {
  branchBriefSchema,
  briefSummarySchema,
  decisionSchema,
  decisionStatusSchema,
  gitBriefStateSchema,
  grillSessionSchema,
  grillSessionStatusSchema,
  mapVisualSchema,
  openQuestionSchema,
  projectStageSchema,
  proofItemSchema,
  qaHandoffSchema,
  qaHandoffStatusSchema,
  repoBaselineSchema,
  resultCardSchema,
  verificationCheckSchema,
  verificationReportStatusSchema,
  verificationStatechartKindSchema,
  verificationStatechartStatusSchema,
  verificationTableSchema,
} from "./schema";

export const inboxAgentRefSchema = z.object({
  id: z.string(),
  title: z.string(),
  provider: z.string(),
  status: z.string(),
  isRunning: z.boolean(),
});
export type InboxAgentRef = z.infer<typeof inboxAgentRefSchema>;

export const projectSubagentRefSchema = z.object({
  id: z.string(),
  title: z.string(),
  provider: z.string(),
  status: z.string(),
  isRunning: z.boolean(),
  parentAgentId: z.string().nullable(),
  parentAgentTitle: z.string().nullable(),
  workspaceId: z.string().nullable(),
  branchName: z.string().nullable(),
  updatedAt: z.string(),
});
export type ProjectSubagentRef = z.infer<typeof projectSubagentRefSchema>;

export const briefTabOptionSchema = z.object({
  briefId: z.string(),
  title: z.string(),
  ownerAgentId: z.string().nullable(),
  ownerAgentTitle: z.string().nullable(),
  isRunning: z.boolean(),
  openQuestions: z.number().int().nonnegative(),
  grillReadyToLock: z.boolean().default(false),
  completionPercent: z.number().int().min(0).max(100).nullable().optional(),
  updatedAt: z.string().nullable(),
});
export type BriefTabOption = z.infer<typeof briefTabOptionSchema>;

export const projectAdrChangeStatusSchema = z.enum(["added", "modified", "existing"]);
export type ProjectAdrChangeStatus = z.infer<typeof projectAdrChangeStatusSchema>;

export const projectAdrSchema = z.object({
  id: z.string(),
  fileName: z.string(),
  relativePath: z.string(),
  title: z.string(),
  status: z.string().optional(),
  date: z.string().optional(),
  summary: z.string(),
  content: z.string(),
  changeStatus: projectAdrChangeStatusSchema.default("existing"),
  referencedInBrief: z.boolean().default(false),
  updatedAt: z.string().optional(),
});
export type ProjectAdr = z.infer<typeof projectAdrSchema>;

export const workspaceBriefPayloadSchema = z.object({
  workspaceId: z.string(),
  briefId: z.string().default("branch"),
  workspaceDir: z.string(),
  htmlPath: z.string(),
  htmlExists: z.boolean(),
  parseError: z.string().nullable(),
  primaryAgentId: z.string().nullable().optional(),
  primaryAgentTitle: z.string().nullable().optional(),
  primaryAgentContextPercent: z.number().int().min(0).max(100).nullable().optional(),
  questionAgentContextPercents: z
    .record(z.string(), z.number().int().min(0).max(100).nullable())
    .optional(),
  availableBriefs: z.array(briefTabOptionSchema).default([]),
  subagents: z.array(projectSubagentRefSchema).default([]),
  adrs: z.array(projectAdrSchema).default([]),
  branch: branchBriefSchema.nullable(),
  repo: repoBaselineSchema.nullable(),
  git: gitBriefStateSchema,
  summary: briefSummarySchema,
});
export type WorkspaceBriefPayload = z.infer<typeof workspaceBriefPayloadSchema>;

export const inboxChildWorkspaceSchema = z.object({
  workspaceId: z.string(),
  title: z.string(),
  branchName: z.string(),
  repoName: z.string(),
  isRunning: z.boolean(),
  openQuestions: z.number().int().nonnegative(),
  needsCallDecisions: z.number().int().nonnegative(),
  driftedDecisions: z.number().int().nonnegative(),
  primaryAgentId: z.string().nullable(),
  primaryAgentTitle: z.string().nullable(),
});
export type InboxChildWorkspace = z.infer<typeof inboxChildWorkspaceSchema>;

export const inboxQuestionItemSchema = z.object({
  workspaceId: z.string(),
  briefId: z.string().default("branch"),
  workspaceName: z.string(),
  projectName: z.string().optional(),
  hostId: z.string().optional(),
  hostLabel: z.string().optional(),
  repoName: z.string(),
  branchName: z.string(),
  agentId: z.string().nullable(),
  agentTitle: z.string().nullable(),
  agentContextPercent: z.number().int().min(0).max(100).nullable().optional(),
  nodeLabels: z.record(z.string(), z.string()).optional(),
  question: openQuestionSchema,
  affectedDecisions: z.array(decisionSchema),
});
export type InboxQuestionItem = z.infer<typeof inboxQuestionItemSchema>;

export const inboxPendingDecisionSchema = z.object({
  workspaceId: z.string(),
  briefId: z.string().default("branch"),
  workspaceName: z.string(),
  projectName: z.string().optional(),
  hostId: z.string().optional(),
  hostLabel: z.string().optional(),
  repoName: z.string(),
  branchName: z.string(),
  agentId: z.string().nullable(),
  agentTitle: z.string().nullable(),
  decision: decisionSchema,
});
export type InboxPendingDecision = z.infer<typeof inboxPendingDecisionSchema>;

export const inboxReadyGrillSchema = z.object({
  workspaceId: z.string(),
  briefId: z.string().default("branch"),
  workspaceName: z.string(),
  projectName: z.string().optional(),
  hostId: z.string().optional(),
  hostLabel: z.string().optional(),
  repoName: z.string(),
  branchName: z.string(),
  projectTitle: z.string(),
  agentId: z.string().nullable(),
  agentTitle: z.string().nullable(),
  agentContextPercent: z.number().int().min(0).max(100).nullable().optional(),
  grill: grillSessionSchema,
  settledDecisionsCount: z.number().int().nonnegative(),
  nodesCount: z.number().int().nonnegative(),
  results: z.array(resultCardSchema).default([]),
});
export type InboxReadyGrill = z.infer<typeof inboxReadyGrillSchema>;

export const inboxQaItemSchema = z.object({
  workspaceId: z.string(),
  briefId: z.string().default("branch"),
  workspaceName: z.string(),
  projectName: z.string().optional(),
  hostId: z.string().optional(),
  hostLabel: z.string().optional(),
  repoName: z.string(),
  branchName: z.string(),
  projectTitle: z.string(),
  agentId: z.string().nullable(),
  agentTitle: z.string().nullable(),
  qa: qaHandoffSchema,
  updatedAt: z.string(),
});
export type InboxQaItem = z.infer<typeof inboxQaItemSchema>;

export const projectDeliveryStatusSchema = z.enum([
  "needs_input",
  "blocked",
  "building",
  "ready_to_test",
  "in_progress",
  "done",
  "no_brief",
]);
export type ProjectDeliveryStatus = z.infer<typeof projectDeliveryStatusSchema>;

export const inboxProjectItemSchema = z.object({
  workspaceId: z.string(),
  briefId: z.string().default("branch"),
  workspaceName: z.string(),
  projectName: z.string().optional(),
  hostId: z.string().optional(),
  hostLabel: z.string().optional(),
  repoName: z.string(),
  branchName: z.string(),
  title: z.string(),
  summaryText: z.string().optional(),
  impactSummary: z.string(),
  oneLiner: z.string().optional(),
  releaseBlurb: z.string().optional(),
  qaHandoff: qaHandoffSchema.optional(),
  partLabels: z.array(z.string()).default([]),
  overview: mapVisualSchema.optional(),
  status: projectDeliveryStatusSchema,
  statusLabel: z.string(),
  isBuilding: z.boolean(),
  isSubagentDriven: z.boolean(),
  runningAgentsCount: z.number().int().nonnegative(),
  runningSubagentsCount: z.number().int().nonnegative(),
  activeAgentTitles: z.array(z.string()),
  primaryAgentId: z.string().nullable(),
  primaryAgentTitle: z.string().nullable(),
  primaryAgentContextPercent: z.number().int().min(0).max(100).nullable().optional(),
  siblingBriefsCount: z.number().int().min(1).default(1),
  agents: z.array(inboxAgentRefSchema),
  subagents: z.array(projectSubagentRefSchema).default([]),
  childWorkspaces: z.array(inboxChildWorkspaceSchema).default([]),
  mergedWorkspacesCount: z.number().int().min(1).default(1),
  grillStatus: grillSessionStatusSchema.nullable(),
  grillRound: z.number().int().positive().nullable(),
  pendingPermissionsCount: z.number().int().nonnegative(),
  screenshotProofCount: z.number().int().nonnegative(),
  explicitStage: projectStageSchema.nullable(),
  pendingItemSummary: z.string().nullable(),
  latestUpdateSummary: z.string().nullable(),
  latestUpdateAt: z.string().nullable(),
  activityAt: z.string().nullable(),
  summary: briefSummarySchema,
});
export type InboxProjectItem = z.infer<typeof inboxProjectItemSchema>;

export const inboxAttentionWorkspaceSchema = z.object({
  workspaceId: z.string(),
  workspaceName: z.string(),
  repoName: z.string(),
  branchName: z.string(),
  summary: briefSummarySchema,
});
export type InboxAttentionWorkspace = z.infer<typeof inboxAttentionWorkspaceSchema>;

export const getBriefRpc = defineRpc({
  name: "brief.get",
  input: z.object({
    workspaceId: z.string().min(1),
    briefId: z.string().optional(),
    agentId: z.string().optional(),
  }),
  output: workspaceBriefPayloadSchema,
});

export const listBriefSummariesRpc = defineRpc({
  name: "brief.summaries",
  input: z.object({}),
  output: z.object({
    summaries: z.record(z.string(), briefSummarySchema),
    totalWaiting: z.number().int().nonnegative().optional(),
  }),
});

export const getInboxRpc = defineRpc({
  name: "brief.inbox",
  input: z.object({}),
  output: z.object({
    host: z
      .object({
        id: z.string(),
        label: z.string(),
      })
      .optional(),
    knownHosts: z
      .array(
        z.object({
          id: z.string(),
          label: z.string(),
          status: z.string(),
        }),
      )
      .default([]),
    projects: z.array(inboxProjectItemSchema),
    openQuestions: z.array(inboxQuestionItemSchema),
    readyGrills: z.array(inboxReadyGrillSchema).default([]),
    qaReadyItems: z.array(inboxQaItemSchema).default([]),
    pendingDecisions: z.array(inboxPendingDecisionSchema),
    failedDeliveries: z.array(inboxQuestionItemSchema),
    attentionWorkspaces: z.array(inboxAttentionWorkspaceSchema),
  }),
});

export const resolveQaRpc = defineRpc({
  name: "brief.resolve-qa",
  input: z.object({
    workspaceId: z.string().min(1),
    briefId: z.string().optional(),
    status: qaHandoffStatusSchema,
    note: z.string().optional(),
    notifyAgent: z.boolean().default(true),
  }),
  output: z.object({
    brief: workspaceBriefPayloadSchema,
    status: qaHandoffStatusSchema,
    notifiedAgentId: z.string().nullable(),
    note: z.string(),
  }),
});

export const setProjectStageRpc = defineRpc({
  name: "brief.set-project-stage",
  input: z.object({
    workspaceId: z.string().min(1),
    briefId: z.string().optional(),
    stage: projectStageSchema,
  }),
  output: z.object({
    brief: workspaceBriefPayloadSchema,
    stage: projectStageSchema,
    note: z.string(),
  }),
});

export const markSeenRpc = defineRpc({
  name: "brief.mark-seen",
  input: z.object({
    workspaceId: z.string().min(1),
    briefId: z.string().optional(),
  }),
  output: z.object({
    seenAt: z.string(),
  }),
});

export const attachedImageInputSchema = z.object({
  data: z.string().min(1),
  mimeType: z.string().min(1),
  name: z.string().optional(),
});
export type AttachedImageInput = z.infer<typeof attachedImageInputSchema>;

export const answerQuestionRpc = defineRpc({
  name: "brief.answer-question",
  input: z.object({
    workspaceId: z.string().min(1),
    briefId: z.string().optional(),
    questionId: z.string().min(1),
    optionId: z.string().optional(),
    note: z.string().optional(),
    images: z.array(attachedImageInputSchema).max(6).optional(),
    sendToAgent: z.boolean().default(true),
    targetAgentId: z.string().optional(),
    retryDelivery: z.boolean().default(false),
    compactBeforeSend: z.boolean().default(false),
    compactThresholdPercent: z.number().int().min(1).max(99).default(25),
  }),
  output: z.object({
    brief: workspaceBriefPayloadSchema,
    deliveryOk: z.boolean(),
    deliveredToAgentId: z.string().nullable(),
    deliveryNote: z.string(),
    compacted: z.boolean().optional(),
  }),
});

export const closeQuestionRpc = defineRpc({
  name: "brief.close-question",
  input: z.object({
    workspaceId: z.string().min(1),
    briefId: z.string().optional(),
    questionId: z.string().min(1),
    reason: z.string().min(1).default("Completed by user"),
  }),
  output: z.object({
    brief: workspaceBriefPayloadSchema,
    note: z.string(),
  }),
});

export const updateDecisionStatusRpc = defineRpc({
  name: "brief.update-decision-status",
  input: z.object({
    workspaceId: z.string().min(1),
    briefId: z.string().optional(),
    decisionId: z.string().min(1),
    status: decisionStatusSchema,
    driftNote: z.string().optional(),
    message: z.string().optional(),
    notifyAgent: z.boolean().default(true),
  }),
  output: z.object({
    brief: workspaceBriefPayloadSchema,
    notifiedAgentId: z.string().nullable(),
    note: z.string(),
  }),
});

export const openHtmlRpc = defineRpc({
  name: "brief.open-html",
  input: z.object({
    workspaceId: z.string().min(1),
    briefId: z.string().optional(),
  }),
  output: z.object({
    opened: z.boolean(),
    htmlPath: z.string(),
    message: z.string(),
  }),
});

export const exportProofPdfRpc = defineRpc({
  name: "brief.export-proof-pdf",
  input: z.object({
    workspaceId: z.string().min(1),
    briefId: z.string().optional(),
    openAfterExport: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    fileName: z.string(),
    pdfPath: z.string().nullable(),
    pdfBase64: z.string().nullable(),
    htmlPath: z.string(),
    localUrl: z.string().nullable(),
    tailscaleUrl: z.string().nullable(),
    opened: z.boolean(),
    includedScreenshots: z.number().int().nonnegative(),
    includedChecks: z.number().int().nonnegative(),
    excludedChecks: z.number().int().nonnegative(),
    message: z.string(),
  }),
});

export const openExportedReportRpc = defineRpc({
  name: "brief.open-exported-report",
  input: z.object({
    workspaceId: z.string().min(1),
    filePath: z.string().min(1),
    reveal: z.boolean().optional(),
  }),
  output: z.object({
    opened: z.boolean(),
    message: z.string(),
  }),
});

export const requestRefreshRpc = defineRpc({
  name: "brief.request-refresh",
  input: z.object({
    workspaceId: z.string().min(1),
    briefId: z.string().optional(),
    agentId: z.string().optional(),
    includeRepoBaseline: z.boolean().default(false),
    focus: z.enum(["sync", "proof"]).default("sync"),
  }),
  output: z.object({
    sent: z.boolean(),
    agentId: z.string().nullable(),
    message: z.string(),
  }),
});

export const readProofImageRpc = defineRpc({
  name: "brief.read-proof-image",
  input: z.object({
    workspaceId: z.string().min(1),
    briefId: z.string().optional(),
    imagePath: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
    dataUrl: z.string().nullable(),
    mimeType: z.string().nullable(),
    error: z.string().nullable(),
  }),
});

export const batchQuestionAnswerInputSchema = z.object({
  questionId: z.string().min(1),
  optionId: z.string().optional(),
  note: z.string().optional(),
  images: z.array(attachedImageInputSchema).max(6).optional(),
});

export const batchDecisionNoteInputSchema = z.object({
  decisionId: z.string().min(1),
  status: decisionStatusSchema,
  message: z.string().min(1),
});

export const batchNodeNoteInputSchema = z.object({
  nodeId: z.string().min(1),
  message: z.string().min(1),
});

export const submitBatchRpc = defineRpc({
  name: "brief.submit-batch",
  input: z.object({
    workspaceId: z.string().min(1),
    briefId: z.string().optional(),
    questionAnswers: z.array(batchQuestionAnswerInputSchema).default([]),
    decisionNotes: z.array(batchDecisionNoteInputSchema).default([]),
    nodeNotes: z.array(batchNodeNoteInputSchema).default([]),
    generalNote: z.string().optional(),
    images: z.array(attachedImageInputSchema).max(6).optional(),
    sendToAgent: z.boolean().default(true),
    compactBeforeSend: z.boolean().default(false),
    compactThresholdPercent: z.number().int().min(1).max(99).default(25),
  }),
  output: z.object({
    brief: workspaceBriefPayloadSchema,
    deliveryOk: z.boolean(),
    sentCount: z.number().int().nonnegative(),
    notifiedAgentIds: z.array(z.string()),
    note: z.string(),
    compactedCount: z.number().int().nonnegative().optional(),
  }),
});

export const startGrillRpc = defineRpc({
  name: "brief.start-grill",
  input: z.object({
    workspaceId: z.string().min(1),
    briefId: z.string().optional(),
    goal: z.string().optional(),
    agentId: z.string().optional(),
  }),
  output: z.object({
    brief: workspaceBriefPayloadSchema,
    sent: z.boolean(),
    agentId: z.string().nullable(),
    message: z.string(),
  }),
});

export const completeGrillRpc = defineRpc({
  name: "brief.complete-grill",
  input: z.object({
    workspaceId: z.string().min(1),
    briefId: z.string().optional(),
    startBuilding: z.boolean().default(true),
    executionMode: z.enum(["subagents", "inline"]).default("subagents"),
    cancel: z.boolean().default(false),
    note: z.string().optional(),
    agentId: z.string().optional(),
    compactBeforeSend: z.boolean().default(false),
    forceCompact: z.boolean().default(false),
    compactThresholdPercent: z.number().int().min(1).max(99).default(25),
  }),
  output: z.object({
    brief: workspaceBriefPayloadSchema,
    sent: z.boolean(),
    agentId: z.string().nullable(),
    message: z.string(),
    compacted: z.boolean().optional(),
  }),
});

export const monitorCheckStatusSchema = z.enum(["ok", "warn", "error", "unknown"]);
export type MonitorCheckStatus = z.infer<typeof monitorCheckStatusSchema>;

export const monitorRowSchema = z.object({
  label: z.string(),
  status: monitorCheckStatusSchema,
  value: z.string(),
  detail: z.string().optional(),
});
export type MonitorRow = z.infer<typeof monitorRowSchema>;

export const monitorAlertSchema = z.object({
  severity: z.enum(["critical", "warning", "info"]),
  title: z.string(),
  detail: z.string().optional(),
  monitorId: z.string().optional(),
  repoName: z.string().optional(),
});
export type MonitorAlert = z.infer<typeof monitorAlertSchema>;

export const monitorResultSchema = z.object({
  id: z.string(),
  title: z.string(),
  repoName: z.string(),
  repoPath: z.string(),
  status: monitorCheckStatusSchema,
  headline: z.string(),
  checkedAt: z.string(),
  durationMs: z.number().int().nonnegative(),
  rows: z.array(monitorRowSchema).default([]),
  alerts: z.array(monitorAlertSchema).default([]),
  tables: z.array(verificationTableSchema).default([]),
  rawOutput: z.string().optional(),
  error: z.string().optional(),
});
export type MonitorResult = z.infer<typeof monitorResultSchema>;

export const getMonitorsRpc = defineRpc({
  name: "brief.monitors",
  input: z.object({
    refresh: z.boolean().default(false),
  }),
  output: z.object({
    monitors: z.array(monitorResultSchema),
    criticalAlerts: z.array(monitorAlertSchema),
    checkedAt: z.string().nullable(),
  }),
});

export const inboxCitationStatechartSchema = z.object({
  id: z.string(),
  title: z.string(),
  kind: verificationStatechartKindSchema,
  status: verificationStatechartStatusSchema,
  statesExplored: z.number().int().min(0).optional(),
  invariantsPassed: z.number().int().min(0).default(0),
  invariantsTotal: z.number().int().min(0).default(0),
  bugPathsCount: z.number().int().min(0).default(0),
});
export type InboxCitationStatechart = z.infer<typeof inboxCitationStatechartSchema>;

export const inboxCitationProofSchema = z.object({
  label: z.string(),
  detail: z.string().optional(),
  path: z.string().optional(),
  source: z.string().optional(),
});
export type InboxCitationProof = z.infer<typeof inboxCitationProofSchema>;

export const inboxCitationSchema = z.object({
  workspaceId: z.string(),
  briefId: z.string().optional(),
  agentId: z.string().optional(),
  agentTitle: z.string().optional(),
  agentProvider: z.string().optional(),
  agentStatus: z.string().optional(),
  agents: z.array(inboxAgentRefSchema).default([]),
  label: z.string(),
  repoBranch: z.string().optional(),
  stage: z.string().optional(),
  completionPercent: z.number().int().min(0).max(100).nullable().optional(),
  verificationStatus: verificationReportStatusSchema.default("unverified"),
  verificationSummary: z.string().optional(),
  checks: z.array(verificationCheckSchema).default([]),
  statecharts: z.array(inboxCitationStatechartSchema).default([]),
  proofs: z.array(inboxCitationProofSchema).default([]),
  screenshots: z.array(proofItemSchema).default([]),
  recentCommits: z.array(z.string()).default([]),
});
export type InboxCitation = z.infer<typeof inboxCitationSchema>;

export const inboxRecentChangeSchema = z.object({
  workspaceId: z.string(),
  briefId: z.string(),
  title: z.string(),
  repoBranch: z.string(),
  agentId: z.string().nullable().optional(),
  agentTitle: z.string().nullable(),
  stageLabel: z.string(),
  verificationStatus: verificationReportStatusSchema.optional(),
  summary: z.string(),
  updatedAt: z.string().nullable(),
});
export type InboxRecentChange = z.infer<typeof inboxRecentChangeSchema>;

export const getInboxIndexSummaryRpc = defineRpc({
  name: "brief.inbox-index",
  input: z.object({
    refresh: z.boolean().default(false),
  }),
  output: z.object({
    indexedAt: z.string(),
    workspaceCount: z.number().int().nonnegative(),
    agentCount: z.number().int().nonnegative(),
    recentChanges: z.array(inboxRecentChangeSchema),
  }),
});

export const askInboxRpc = defineRpc({
  name: "brief.ask-inbox",
  input: z.object({
    question: z.string().min(1).max(2000),
    history: z
      .array(
        z.object({
          role: z.enum(["user", "assistant"]),
          text: z.string(),
        }),
      )
      .max(12)
      .default([]),
    provider: z.enum(["claude", "codex"]).optional(),
    model: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    answer: z.string(),
    citations: z.array(inboxCitationSchema).default([]),
    provider: z.string(),
    model: z.string(),
    durationMs: z.number().int().nonnegative(),
    indexedWorkspaces: z.number().int().nonnegative(),
    indexedAgents: z.number().int().nonnegative(),
    error: z.string().optional(),
  }),
});

export const watchBriefSubscription = defineSubscription({
  name: "brief.watch",
  input: z.object({
    workspaceId: z.string().optional(),
  }),
  event: z.object({
    workspaceId: z.string(),
    reason: z.enum(["updated", "file_change", "turn_end"]),
    timestamp: z.string(),
  }),
});
