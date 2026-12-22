import {
  NODE_DELIVERY_PERCENT,
  type ArchitectureEdge,
  type ArchitectureNode,
  type BriefVisual,
  type Decision,
  type MapVisual,
  type OpenQuestion,
  type ResultCard,
  type VerificationReport,
} from "./schema";
import { isAllowedMermaidHeader } from "./diagram";

export const STE_LIMITS = {
  maxNodes: 15,
  maxNodeLabelWords: 6,
  maxNodeLabelChars: 42,
  maxNodeRoleWords: 15,
  maxTitleWords: 10,
  maxTitleChars: 80,
  maxSummarySentences: 2,
  maxDecisionSentences: 2,
  maxPromptSentences: 3,
  maxSentenceWords: 20,
} as const;

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

export function splitSentences(text: string): string[] {
  return text
    .replace(/\n+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const URL_RE = /https?:\/\/\S+/g;
const METHOD_CALL_RE =
  /(?<![A-Za-z0-9_/-])\b[a-z][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*\([^()\n]{0,40}\)/g;
const SOURCE_PATH_RE =
  /(?:^|[\s(`"'])(?:src|app|packages|server|client|lib|scripts|migrations|db)\/[A-Za-z0-9_./-]+/g;
const CODE_FILE_RE =
  /\b[A-Za-z0-9_-]+\.(?:tsx?|jsx?|mjs|cjs|py|go|rs|sql)\b/gi;
const SNAKE_SYMBOL_RE = /(?<![A-Za-z0-9_/:-])\b[a-z][a-z0-9]*_[a-z0-9_]+\b/g;
const MIGRATION_NUM_RE = /\b(?:migration\s+)?0\d{3}\b/gi;
const SQL_MAINT_CMD_RE = /\b(?:VACUUM(?:\s+FULL)?|REINDEX|ANALYZE)\b/g;

/**
 * Deterministic Software-Architect presentation guard.
 * Blocks methods/function calls, source file paths, raw snake_case DB/code symbols,
 * sequential migration numbers, and low-level SQL commands from leaking into
 * architect-facing plans, briefs, decisions, and options.
 */
export function validateNoImplementationJargon(
  field: string,
  text: string,
  options?: { allowSnakeCase?: boolean },
): string[] {
  const sanitized = text.replace(URL_RE, " ");
  const found: string[] = [];

  const collect = (re: RegExp, kind: string) => {
    re.lastIndex = 0;
    const matches = sanitized.match(re);
    if (matches && matches.length > 0) {
      const sample = matches
        .slice(0, 2)
        .map((m) => m.trim().replace(/^[(`"']+/, ""))
        .join(", ");
      found.push(`${kind} (${sample})`);
    }
  };

  collect(METHOD_CALL_RE, "function/method call");
  collect(SOURCE_PATH_RE, "source file path");
  collect(CODE_FILE_RE, "code file name");
  if (!options?.allowSnakeCase) {
    collect(SNAKE_SYMBOL_RE, "raw code/column symbol");
  }
  collect(MIGRATION_NUM_RE, "migration number");
  collect(SQL_MAINT_CMD_RE, "low-level SQL command");

  if (found.length === 0) return [];
  return [
    `${field}: contains implementation jargon — ${found.join("; ")}. Write for a Software Architect in terms of data models, data structures, and design paradigms (keep methods, file paths, and migration numbers in proof[] or files[]).`,
  ];
}

export function validateSteText(
  field: string,
  text: string,
  options: { maxSentences: number; maxWordsPerSentence: number; allowImplementationJargon?: boolean },
): string[] {
  const errors: string[] = [];
  const sentences = splitSentences(text);
  if (sentences.length > options.maxSentences) {
    errors.push(
      `${field}: ${sentences.length} sentences exceeds limit of ${options.maxSentences}.`,
    );
  }
  for (const sentence of sentences) {
    const words = countWords(sentence);
    if (words > options.maxWordsPerSentence) {
      errors.push(
        `${field}: sentence has ${words} words (max ${options.maxWordsPerSentence}): "${sentence}"`,
      );
    }
  }
  if (!options.allowImplementationJargon) {
    errors.push(...validateNoImplementationJargon(field, text));
  }
  return errors;
}

export function validateShortLabel(
  field: string,
  text: string,
  maxWords: number,
  maxChars: number,
  options?: { allowImplementationJargon?: boolean },
): string[] {
  const errors: string[] = [];
  const words = countWords(text);
  if (words > maxWords) {
    errors.push(`${field}: ${words} words exceeds max ${maxWords}: "${text}"`);
  }
  if (text.trim().length > maxChars) {
    errors.push(`${field}: ${text.trim().length} chars exceeds max ${maxChars}: "${text}"`);
  }
  if (!options?.allowImplementationJargon) {
    errors.push(...validateNoImplementationJargon(field, text));
  }
  return errors;
}

export function validateArchitecture(
  nodes: ArchitectureNode[],
  edges: ArchitectureEdge[],
): string[] {
  const errors: string[] = [];
  if (nodes.length > STE_LIMITS.maxNodes) {
    errors.push(`architecture.nodes: ${nodes.length} nodes exceeds max ${STE_LIMITS.maxNodes}.`);
  }

  const nodeIds = new Set<string>();
  for (const node of nodes) {
    if (nodeIds.has(node.id)) {
      errors.push(`architecture.nodes: duplicate node id "${node.id}".`);
    }
    nodeIds.add(node.id);
    errors.push(
      ...validateShortLabel(
        `node "${node.id}" label`,
        node.label,
        STE_LIMITS.maxNodeLabelWords,
        STE_LIMITS.maxNodeLabelChars,
      ),
    );
    errors.push(
      ...validateSteText(`node "${node.id}" role`, node.role, {
        maxSentences: 1,
        maxWordsPerSentence: STE_LIMITS.maxNodeRoleWords,
      }),
    );
    if (node.verifiedSummary) {
      errors.push(
        ...validateSteText(`node "${node.id}" verifiedSummary`, node.verifiedSummary, {
          maxSentences: 2,
          maxWordsPerSentence: 25,
          allowImplementationJargon: true,
        }),
      );
    }
    if (typeof node.completionPercent === "number") {
      const allowedMax = node.deliveryStage ? NODE_DELIVERY_PERCENT[node.deliveryStage] : 50;
      if (node.completionPercent > allowedMax) {
        errors.push(
          `node "${node.id}" completionPercent (${node.completionPercent}%) exceeds ${
            node.deliveryStage ? `deliveryStage "${node.deliveryStage}" max (${allowedMax}%)` : "local implementation max (50%)"
          }. Rubric: implemented=50%, tested_dev=75%, prod_gated=90%, shipped_prod=100% (live in prod for real users with no gates). Set deliveryStage explicitly if deployed.`,
        );
      }
    }
  }

  for (const edge of edges) {
    if (!nodeIds.has(edge.from)) {
      errors.push(`architecture.edges: unknown "from" node id "${edge.from}".`);
    }
    if (!nodeIds.has(edge.to)) {
      errors.push(`architecture.edges: unknown "to" node id "${edge.to}".`);
    }
    if (edge.label.trim().length > 0) {
      errors.push(
        ...validateShortLabel(`edge "${edge.from}->${edge.to}" label`, edge.label, 6, 40),
      );
    }
  }

  return errors;
}

export function validateDecisions(
  decisions: Decision[],
  validNodeIds: ReadonlySet<string>,
): string[] {
  const errors: string[] = [];
  for (const dec of decisions) {
    errors.push(
      ...validateShortLabel(
        `decision "${dec.id}" title`,
        dec.title,
        STE_LIMITS.maxTitleWords,
        STE_LIMITS.maxTitleChars,
      ),
    );
    errors.push(
      ...validateSteText(`decision "${dec.id}" statement`, dec.decision, {
        maxSentences: STE_LIMITS.maxDecisionSentences,
        maxWordsPerSentence: STE_LIMITS.maxSentenceWords,
      }),
    );
    if (dec.rationale) {
      errors.push(
        ...validateSteText(`decision "${dec.id}" rationale`, dec.rationale, {
          maxSentences: 2,
          maxWordsPerSentence: STE_LIMITS.maxSentenceWords,
        }),
      );
    }
    if (validNodeIds.size > 0) {
      for (const nodeId of dec.affectsNodes) {
        if (!validNodeIds.has(nodeId)) {
          errors.push(`decision "${dec.id}": unknown node id "${nodeId}" in affectsNodes.`);
        }
      }
    }
  }
  return errors;
}

export function validateResultCards(
  field: string,
  cards: readonly ResultCard[],
  validNodeIds: ReadonlySet<string>,
  maxCards = 12,
  options?: { enforceArchitectLanguage?: boolean },
): string[] {
  const errors: string[] = [];
  if (cards.length > maxCards) {
    errors.push(`${field}: ${cards.length} cards exceeds max ${maxCards}.`);
  }
  for (let i = 0; i < cards.length; i += 1) {
    const card = cards[i];
    const label = `${field}[${i}] ("${card.title}")`;
    if (card.title.trim().length > 90) {
      errors.push(`${label}: title exceeds 90 chars.`);
    }
    if (card.metric && card.metric.trim().length > 48) {
      errors.push(`${label}: metric exceeds 48 chars.`);
    }
    if (card.summary.trim().length > 320) {
      errors.push(`${label}: summary exceeds 320 chars (keep it concise).`);
    }
    if (options?.enforceArchitectLanguage) {
      errors.push(...validateNoImplementationJargon(`${label} title`, card.title));
      errors.push(...validateNoImplementationJargon(`${label} summary`, card.summary));
    }
    if (card.nodeId && validNodeIds.size > 0 && !validNodeIds.has(card.nodeId)) {
      errors.push(`${label}: unknown nodeId "${card.nodeId}".`);
    }
  }
  return errors;
}

const HUMAN_VERIFICATION_PUNT_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  {
    re: /\bmanual\s+(?:checks?|tests?|qa|testing|verification|smoke\s*tests?)\b/i,
    reason: "asking the human to perform manual checks/QA",
  },
  {
    re: /\b(?:run|perform|execute)\s+(?:these|the|its|\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:manual\s+)?(?:checks?|tests?|smoke\s*tests?)\b/i,
    reason: "asking the human to run verification checks",
  },
  {
    re: /\b(?:run|test|verify|check)\s+(?:them|it|this|once|the\s+[a-z0-9_-]+\s+(?:flow|page|screen|upload|ui|feature))\s+in\s+(?:the\s+)?(?:web\s+app|browser|ui|app)\b/i,
    reason: "asking the human to test inside the app/browser",
  },
  {
    re: /\b(?:i|we)\s+ran\s+(?:them|the\s+checks?|all\s+checks?|the\s+tests?)\b/i,
    reason: "option expecting the human to run agent checks",
  },
  {
    re: /\b(?:you|please)\s+(?:run|test|verify|check)\s+(?:the\s+(?:[a-z0-9_-]+\s+)?(?:checks?|tests?|smoke\s*tests?|fix|flow|feature|page|app)|them|it|this)\b/i,
    reason: "delegating verification execution to the human",
  },
  {
    re: /\bno\s+record\s+shows\s+that\s+a\s+person\s+ran\b/i,
    reason: "demanding human confirmation instead of running E2E validation",
  },
];

/**
 * Deterministic E2E ownership guard.
 * Blocks agents from punting browser clicks, file uploads, smoke tests, or manual checks
 * onto the human as an Action/Approval card instead of executing E2E validation themselves.
 */
export function validateNoHumanVerificationPunt(
  question: Pick<OpenQuestion, "id" | "title" | "prompt" | "whyNow" | "options">,
): string[] {
  const texts = [
    question.title,
    question.prompt,
    question.whyNow,
    ...question.options.flatMap((opt) => [opt.label, opt.summary]),
  ];
  const matched = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    for (const { re, reason } of HUMAN_VERIFICATION_PUNT_PATTERNS) {
      if (re.test(text)) {
        matched.add(reason);
      }
    }
  }
  if (matched.size === 0) return [];
  return [
    `question "${question.id}": blocked — ${[...matched].join("; ")}. Agents must NOT ask the human to run manual checks or browser/app tests. Spend the majority of your token budget running E2E validation yourself (browser automation, Playwright, live HTTP/API/MCP probes, or CLI runs), save screenshots in .brief/proofs/, and record proof in verification.checks[]. Only post action/approval cards for steps an agent genuinely cannot execute (prod migrations, secret rotation, billing/OAuth consent, or final prod release approval after E2E passes).`,
  ];
}

const RUNTIME_E2E_SCOPES = new Set(["e2e", "live", "integration", "db"]);

/**
 * Deterministic E2E verification gate before moving a brief to ready_to_test, done,
 * or flagging qaHandoff ready. Requires real passing runtime/E2E evidence (not just
 * build/typecheck/unit tests or manual checklists) and zero failing checks.
 */
export function validateE2eVerificationGate(
  verification: VerificationReport | undefined,
  targetLabel: string,
): string[] {
  const checks = verification?.checks ?? [];
  const statecharts = verification?.statecharts ?? [];

  const failingChecks = checks.filter((c) => c.status === "fail");
  const failingCharts = statecharts.filter((sc) => sc.status === "fail");
  if (failingChecks.length > 0 || failingCharts.length > 0) {
    return [
      `Cannot set ${targetLabel} while verification has ${failingChecks.length} failing check(s) and ${failingCharts.length} failing statechart(s). Fix every failure and re-run E2E validation first.`,
    ];
  }

  const hasPassingRuntimeCheck = checks.some(
    (c) =>
      c.status === "pass" &&
      RUNTIME_E2E_SCOPES.has(c.scope) &&
      Boolean(c.actual?.trim() || c.screenshotPath?.trim()),
  );
  const hasPassingStatechart = statecharts.some((sc) => sc.status === "pass");

  if (!hasPassingRuntimeCheck && !hasPassingStatechart) {
    return [
      `Cannot set ${targetLabel} without passing E2E/runtime verification proof in the Report tab (verification.checks[]). Spend the majority of your token budget validating end-to-end yourself (scope: "e2e" | "live" | "integration" | "db" with concrete "actual" output or a .brief/proofs/*.png screenshot, or a passing formal statechart). Typecheck, build, unit tests, or manual checklists alone do not satisfy E2E verification.`,
    ];
  }

  return [];
}

export function validateQuestion(
  question: Pick<
    OpenQuestion,
    | "id"
    | "kind"
    | "title"
    | "prompt"
    | "whyNow"
    | "affectedDecisionIds"
    | "affectedNodeIds"
    | "options"
    | "cards"
    | "visual"
    | "diagram"
  >,
  validDecisionIds: ReadonlySet<string>,
  validNodeIds: ReadonlySet<string>,
): string[] {
  const errors: string[] = [];
  const isOperationalCard = question.kind === "action" || question.kind === "approval";

  errors.push(
    ...validateShortLabel(
      `question "${question.id}" title`,
      question.title,
      STE_LIMITS.maxTitleWords,
      STE_LIMITS.maxTitleChars,
      { allowImplementationJargon: isOperationalCard },
    ),
  );
  errors.push(
    ...validateSteText(`question "${question.id}" whyNow`, question.whyNow, {
      maxSentences: 2,
      maxWordsPerSentence: STE_LIMITS.maxSentenceWords,
      allowImplementationJargon: isOperationalCard,
    }),
  );
  errors.push(
    ...validateSteText(`question "${question.id}" prompt`, question.prompt, {
      maxSentences: STE_LIMITS.maxPromptSentences,
      maxWordsPerSentence: STE_LIMITS.maxSentenceWords,
      allowImplementationJargon: isOperationalCard,
    }),
  );

  for (const decId of question.affectedDecisionIds) {
    if (!validDecisionIds.has(decId)) {
      errors.push(`question "${question.id}": unknown decision id "${decId}".`);
    }
  }
  if (validNodeIds.size > 0) {
    for (const nodeId of question.affectedNodeIds) {
      if (!validNodeIds.has(nodeId)) {
        errors.push(`question "${question.id}": unknown node id "${nodeId}".`);
      }
    }
  }

  for (const opt of question.options) {
    errors.push(
      ...validateShortLabel(`option "${opt.id}" label`, opt.label, 8, 60, {
        allowImplementationJargon: isOperationalCard,
      }),
    );
    errors.push(
      ...validateSteText(`option "${opt.id}" summary`, opt.summary, {
        maxSentences: 2,
        maxWordsPerSentence: STE_LIMITS.maxSentenceWords,
        allowImplementationJargon: isOperationalCard,
      }),
    );
    if (opt.impact) {
      errors.push(
        ...validateSteText(`option "${opt.id}" impact`, opt.impact, {
          maxSentences: 2,
          maxWordsPerSentence: STE_LIMITS.maxSentenceWords,
          allowImplementationJargon: isOperationalCard,
        }),
      );
    }
  }

  if (question.cards && question.cards.length > 0) {
    errors.push(
      ...validateResultCards(`question "${question.id}" cards`, question.cards, validNodeIds, 8, {
        enforceArchitectLanguage: !isOperationalCard,
      }),
    );
  }

  if (!isOperationalCard && !question.visual && !question.diagram?.trim()) {
    errors.push(
      `question "${question.id}": architectural decision cards must include a structured visual showing the data model or mechanics (kind: "entities" | "states" | "sequence" | "map" | "table").`,
    );
  }

  errors.push(...validateNoHumanVerificationPunt(question));

  if (question.visual) {
    errors.push(
      ...validateVisual(`question "${question.id}" visual`, question.visual, validNodeIds, {
        enforceArchitectLanguage: !isOperationalCard,
      }),
    );
  }

  return errors;
}

function isLinearChainMap(visual: MapVisual): boolean {
  const itemIds = new Set<string>();
  for (const g of visual.groups) {
    for (const item of g.items) itemIds.add(item.id);
  }
  if (itemIds.size < 3 || visual.edges.length < 2) return false;

  const inDeg = new Map<string, number>();
  const outDeg = new Map<string, number>();
  const nextOf = new Map<string, string>();
  for (const id of itemIds) {
    inDeg.set(id, 0);
    outDeg.set(id, 0);
  }
  for (const e of visual.edges) {
    if (!itemIds.has(e.from) || !itemIds.has(e.to) || e.from === e.to) return false;
    outDeg.set(e.from, (outDeg.get(e.from) ?? 0) + 1);
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
    nextOf.set(e.from, e.to);
  }

  // Every node must have in-degree <= 1 and out-degree <= 1, with exactly one connected chain.
  const activeNodes = [...itemIds].filter(
    (id) => (inDeg.get(id) ?? 0) > 0 || (outDeg.get(id) ?? 0) > 0,
  );
  if (activeNodes.length < 3 || activeNodes.length !== itemIds.size) return false;

  const starts = activeNodes.filter((id) => (inDeg.get(id) ?? 0) === 0);
  const ends = activeNodes.filter((id) => (outDeg.get(id) ?? 0) === 0);
  if (starts.length !== 1 || ends.length !== 1) return false;
  for (const id of activeNodes) {
    if ((inDeg.get(id) ?? 0) > 1 || (outDeg.get(id) ?? 0) > 1) return false;
  }

  let cur: string | undefined = starts[0];
  let visited = 0;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    visited += 1;
    cur = nextOf.get(cur);
  }
  return visited === activeNodes.length;
}

export function validateVisual(
  field: string,
  visual: BriefVisual,
  validNodeIds: ReadonlySet<string>,
  options?: { enforceArchitectLanguage?: boolean },
): string[] {
  const errors: string[] = [];
  const checkPartId = (label: string, partId?: string) => {
    if (partId && validNodeIds.size > 0 && !validNodeIds.has(partId)) {
      errors.push(`${label}: unknown partId "${partId}".`);
    }
  };
  const checkJargon = (label: string, text?: string, allowSnakeCase = false) => {
    if (options?.enforceArchitectLanguage && text) {
      errors.push(...validateNoImplementationJargon(label, text, { allowSnakeCase }));
    }
  };

  if (visual.title && visual.title.trim().length > 90) {
    errors.push(`${field}: title exceeds 90 chars.`);
  }
  if (visual.caption && visual.caption.trim().length > 220) {
    errors.push(`${field}: caption exceeds 220 chars.`);
  }
  checkJargon(`${field} title`, visual.title);
  checkJargon(`${field} caption`, visual.caption);

  switch (visual.kind) {
    case "map": {
      if (visual.groups.length > 6) {
        errors.push(`${field}: ${visual.groups.length} groups exceeds max 6.`);
      }
      const itemIds = new Set<string>();
      for (const group of visual.groups) {
        for (const item of group.items) {
          if (itemIds.has(item.id)) {
            errors.push(`${field}: duplicate map item id "${item.id}".`);
          }
          itemIds.add(item.id);
          checkPartId(`${field} item "${item.id}"`, item.partId);
        }
      }
      if (itemIds.size > 15) {
        errors.push(`${field}: ${itemIds.size} map items exceeds max 15.`);
      }
      for (const edge of visual.edges) {
        if (!itemIds.has(edge.from)) {
          errors.push(`${field}: edge references unknown item "${edge.from}".`);
        }
        if (!itemIds.has(edge.to)) {
          errors.push(`${field}: edge references unknown item "${edge.to}".`);
        }
      }
      if (isLinearChainMap(visual)) {
        errors.push(
          `${field}: map edges form one linear chain; use kind "steps" instead of "map".`,
        );
      }
      break;
    }
    case "steps": {
      if (visual.steps.length > 12) {
        errors.push(`${field}: ${visual.steps.length} steps exceeds max 12.`);
      }
      for (const step of visual.steps) {
        checkPartId(`${field} step "${step.id}"`, step.partId);
      }
      break;
    }
    case "tree": {
      if (visual.nodes.length > 20) {
        errors.push(`${field}: ${visual.nodes.length} tree nodes exceeds max 20.`);
      }
      const ids = new Set<string>();
      for (const node of visual.nodes) {
        if (ids.has(node.id)) {
          errors.push(`${field}: duplicate tree node id "${node.id}".`);
        }
        ids.add(node.id);
        checkPartId(`${field} tree node "${node.id}"`, node.partId);
      }
      for (const node of visual.nodes) {
        if (node.parentId) {
          if (node.parentId === node.id) {
            errors.push(`${field}: tree node "${node.id}" cannot be its own parent.`);
          } else if (!ids.has(node.parentId)) {
            errors.push(`${field}: tree node "${node.id}" references unknown parentId "${node.parentId}".`);
          }
        }
      }
      break;
    }
    case "table": {
      if (visual.rows.length > 15) {
        errors.push(`${field}: ${visual.rows.length} rows exceeds max 15.`);
      }
      for (let i = 0; i < visual.rows.length; i += 1) {
        const row = visual.rows[i];
        if (row.cells.length !== visual.columns.length) {
          errors.push(
            `${field} row[${i}]: ${row.cells.length} cells does not match ${visual.columns.length} columns.`,
          );
        }
        for (let c = 0; c < row.cells.length; c += 1) {
          checkJargon(`${field} row[${i}] col[${c}]`, row.cells[c]);
        }
        checkPartId(`${field} row[${i}]`, row.partId);
      }
      break;
    }
    case "sequence": {
      if (visual.actors.length > 8) {
        errors.push(`${field}: ${visual.actors.length} actors exceeds max 8.`);
      }
      if (visual.messages.length > 20) {
        errors.push(`${field}: ${visual.messages.length} messages exceeds max 20.`);
      }
      const actorIds = new Set<string>();
      for (const actor of visual.actors) {
        actorIds.add(actor.id);
        checkJargon(`${field} actor "${actor.id}"`, actor.label);
        checkPartId(`${field} actor "${actor.id}"`, actor.partId);
      }
      for (const msg of visual.messages) {
        if (!actorIds.has(msg.from)) {
          errors.push(`${field}: message references unknown actor "${msg.from}".`);
        }
        if (!actorIds.has(msg.to)) {
          errors.push(`${field}: message references unknown actor "${msg.to}".`);
        }
        checkJargon(`${field} message "${msg.label}"`, msg.label);
        checkPartId(`${field} message "${msg.label}"`, msg.partId);
      }
      break;
    }
    case "states": {
      if (visual.states.length > 12) {
        errors.push(`${field}: ${visual.states.length} states exceeds max 12.`);
      }
      if (visual.transitions.length > 24) {
        errors.push(`${field}: ${visual.transitions.length} transitions exceeds max 24.`);
      }
      const stateIds = new Set<string>();
      for (const st of visual.states) {
        stateIds.add(st.id);
        checkJargon(`${field} state "${st.id}"`, st.label);
        checkPartId(`${field} state "${st.id}"`, st.partId);
      }
      if (visual.initial && !stateIds.has(visual.initial)) {
        errors.push(`${field}: initial state "${visual.initial}" is not in states.`);
      }
      for (const tr of visual.transitions) {
        if (tr.from !== "[*]" && !stateIds.has(tr.from)) {
          errors.push(`${field}: transition references unknown state "${tr.from}".`);
        }
        if (tr.to !== "[*]" && !stateIds.has(tr.to)) {
          errors.push(`${field}: transition references unknown state "${tr.to}".`);
        }
        checkJargon(`${field} transition "${tr.from}->${tr.to}"`, tr.label);
        checkPartId(`${field} transition "${tr.from}->${tr.to}"`, tr.partId);
      }
      break;
    }
    case "entities": {
      if (visual.entities.length > 10) {
        errors.push(`${field}: ${visual.entities.length} entities exceeds max 10.`);
      }
      if (visual.relations.length > 20) {
        errors.push(`${field}: ${visual.relations.length} relations exceeds max 20.`);
      }
      const entityIds = new Set<string>();
      for (const ent of visual.entities) {
        entityIds.add(ent.id);
        checkJargon(`${field} entity "${ent.id}"`, ent.label);
        for (const f of ent.fields) {
          checkJargon(`${field} entity "${ent.id}" field`, f, true);
        }
        checkPartId(`${field} entity "${ent.id}"`, ent.partId);
      }
      for (const rel of visual.relations) {
        if (!entityIds.has(rel.from)) {
          errors.push(`${field}: relation references unknown entity "${rel.from}".`);
        }
        if (!entityIds.has(rel.to)) {
          errors.push(`${field}: relation references unknown entity "${rel.to}".`);
        }
        checkJargon(`${field} relation "${rel.from}->${rel.to}"`, rel.label);
      }
      break;
    }
    case "mermaid": {
      if (!isAllowedMermaidHeader(visual.source)) {
        errors.push(
          `${field}: mermaid diagram must start with an allowed type (flowchart, graph, sequenceDiagram, stateDiagram-v2, erDiagram, classDiagram, xychart-beta).`,
        );
      }
      for (const partId of visual.partIds) {
        checkPartId(`${field} partIds`, partId);
      }
      break;
    }
  }

  return errors;
}

export function validateVisuals(
  visuals: readonly BriefVisual[],
  validNodeIds: ReadonlySet<string>,
): string[] {
  const errors: string[] = [];
  if (visuals.length > 4) {
    errors.push(`visuals: ${visuals.length} visuals exceeds max 4.`);
  }
  for (let i = 0; i < visuals.length; i += 1) {
    errors.push(
      ...validateVisual(`visuals[${i}]`, visuals[i], validNodeIds, {
        enforceArchitectLanguage: true,
      }),
    );
  }
  return errors;
}
