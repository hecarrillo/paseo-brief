import {
  NODE_DELIVERY_PERCENT,
  type ArchitectureEdge,
  type ArchitectureNode,
  type Decision,
  type OpenQuestion,
  type ResultCard,
} from "./schema";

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

export function validateSteText(
  field: string,
  text: string,
  options: { maxSentences: number; maxWordsPerSentence: number },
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
  return errors;
}

export function validateShortLabel(
  field: string,
  text: string,
  maxWords: number,
  maxChars: number,
): string[] {
  const errors: string[] = [];
  const words = countWords(text);
  if (words > maxWords) {
    errors.push(`${field}: ${words} words exceeds max ${maxWords}: "${text}"`);
  }
  if (text.trim().length > maxChars) {
    errors.push(`${field}: ${text.trim().length} chars exceeds max ${maxChars}: "${text}"`);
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
    errors.push(
      ...validateShortLabel(`edge "${edge.from}->${edge.to}" label`, edge.label, 6, 40),
    );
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
    if (card.nodeId && validNodeIds.size > 0 && !validNodeIds.has(card.nodeId)) {
      errors.push(`${label}: unknown nodeId "${card.nodeId}".`);
    }
  }
  return errors;
}

export function validateQuestion(
  question: Pick<
    OpenQuestion,
    | "id"
    | "title"
    | "prompt"
    | "whyNow"
    | "affectedDecisionIds"
    | "affectedNodeIds"
    | "options"
    | "cards"
  >,
  validDecisionIds: ReadonlySet<string>,
  validNodeIds: ReadonlySet<string>,
): string[] {
  const errors: string[] = [];
  errors.push(
    ...validateShortLabel(
      `question "${question.id}" title`,
      question.title,
      STE_LIMITS.maxTitleWords,
      STE_LIMITS.maxTitleChars,
    ),
  );
  errors.push(
    ...validateSteText(`question "${question.id}" whyNow`, question.whyNow, {
      maxSentences: 2,
      maxWordsPerSentence: STE_LIMITS.maxSentenceWords,
    }),
  );
  errors.push(
    ...validateSteText(`question "${question.id}" prompt`, question.prompt, {
      maxSentences: STE_LIMITS.maxPromptSentences,
      maxWordsPerSentence: STE_LIMITS.maxSentenceWords,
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
      ...validateShortLabel(`option "${opt.id}" label`, opt.label, 8, 60),
    );
    errors.push(
      ...validateSteText(`option "${opt.id}" summary`, opt.summary, {
        maxSentences: 2,
        maxWordsPerSentence: STE_LIMITS.maxSentenceWords,
      }),
    );
    if (opt.impact) {
      errors.push(
        ...validateSteText(`option "${opt.id}" impact`, opt.impact, {
          maxSentences: 2,
          maxWordsPerSentence: STE_LIMITS.maxSentenceWords,
        }),
      );
    }
  }

  if (question.cards && question.cards.length > 0) {
    errors.push(
      ...validateResultCards(`question "${question.id}" cards`, question.cards, validNodeIds, 8),
    );
  }

  return errors;
}
