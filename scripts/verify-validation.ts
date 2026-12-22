import {
  validateNoImplementationJargon,
  validateQuestion,
  validateVisual,
} from "../shared/validation";
import type { BriefVisual } from "../shared/schema";

interface CaseResult {
  name: string;
  ok: boolean;
  detail?: string;
}

const results: CaseResult[] = [];

function expectFail(name: string, errors: string[], substring?: string) {
  const hasMatch =
    errors.length > 0 &&
    (!substring || errors.some((e) => e.toLowerCase().includes(substring.toLowerCase())));
  results.push({
    name,
    ok: hasMatch,
    detail: hasMatch
      ? undefined
      : `expected failure${substring ? ` matching "${substring}"` : ""}, got: ${JSON.stringify(errors)}`,
  });
}

function expectPass(name: string, errors: string[]) {
  results.push({
    name,
    ok: errors.length === 0,
    detail: errors.length === 0 ? undefined : `expected pass, got: ${JSON.stringify(errors)}`,
  });
}

// 1. Negative cases: implementation jargon must be rejected in architect-facing text
expectFail(
  "blocks function/method calls like after()",
  validateNoImplementationJargon("prompt", "Refresh stale counts inside after()."),
  "function/method call",
);
expectFail(
  "blocks dotted method calls like db.select()",
  validateNoImplementationJargon("prompt", "Run db.select() to hydrate cache."),
  "function/method call",
);
expectFail(
  "blocks source file paths like src/lib/counts.ts",
  validateNoImplementationJargon("prompt", "Update src/lib/counts.ts for caching."),
  "source file path",
);
expectFail(
  "blocks code file names like route.ts",
  validateNoImplementationJargon("prompt", "Add lazy refresh inside route.ts."),
  "code file name",
);
expectFail(
  "blocks raw snake_case symbols like user_counts",
  validateNoImplementationJargon("prompt", "Read user_counts from the account row."),
  "raw code/column symbol",
);
expectFail(
  "blocks sequential migration numbers like 0042",
  validateNoImplementationJargon("prompt", "Revert migration 0042 before applying."),
  "migration number",
);
expectFail(
  "blocks low-level SQL maintenance commands like VACUUM",
  validateNoImplementationJargon("prompt", "Run VACUUM and rebuild the index."),
  "low-level SQL command",
);

// 2. Positive cases: clean Software Architect prose must pass
expectPass(
  "allows Big-O and clean architectural mechanics",
  validateNoImplementationJargon(
    "prompt",
    "Store a per-account Count Snapshot for O(1) reads (5 ms cold or warm) using Stale-While-Revalidate.",
  ),
);
expectPass(
  "ignores snake_case inside URLs",
  validateNoImplementationJargon(
    "prompt",
    "Review the reference design at https://example.com/data_model_spec.",
  ),
);

// 3. Decision card validation: visual required + jargon rejected on kind: "decision"
const sampleEntitiesVisual: BriefVisual = {
  id: "v-model",
  kind: "entities",
  title: "Count Snapshot Data Model",
  paradigm: "Stale-While-Revalidate Snapshot",
  entities: [
    {
      id: "account",
      label: "Account",
      structure: "Primary Record",
      owner: "Identity Domain",
      fields: ["id: UUID", "countSnapshot: Map<Category, Int>", "snapshotUpdatedAt: Timestamp"],
    },
    {
      id: "activity",
      label: "Activity Record",
      structure: "Append-Only Log",
      owner: "Workspace Domain",
      fields: ["id: UUID", "accountId: UUID", "category: Enum"],
    },
  ],
  relations: [{ from: "account", to: "activity", label: "summarizes", cardinality: "1:N" }],
};

expectPass("validates native entities visual", validateVisual("visual", sampleEntitiesVisual, new Set()));

expectFail(
  "requires visual on kind: decision",
  validateQuestion(
    {
      id: "q1",
      kind: "decision",
      title: "Choose snapshot storage model",
      prompt: "Select how the system stores and refreshes per-account counts.",
      whyNow: "The read model must lock before work starts.",
      affectedDecisionIds: [],
      affectedNodeIds: [],
      cards: [],
      options: [
        {
          id: "a",
          label: "Embedded Count Snapshot",
          summary: "Store counts on the Account record and refresh asynchronously on stale reads.",
          recommended: true,
          paradigm: "Stale-While-Revalidate",
          dataStructure: "Denormalized Map<Category, Int>",
        },
        {
          id: "b",
          label: "Materialized Index",
          summary: "Maintain a separate read-optimized projection updated by domain events.",
          recommended: false,
          paradigm: "CQRS Projection",
          dataStructure: "Indexed Key-Value Table",
        },
      ],
    },
    new Set(),
    new Set(),
  ),
  "visual",
);

expectPass(
  "passes clean architect decision card with entities visual",
  validateQuestion(
    {
      id: "q2",
      kind: "decision",
      title: "Choose snapshot storage model",
      prompt: "Select how the system stores and refreshes per-account counts.",
      whyNow: "The read model must lock before work starts.",
      affectedDecisionIds: [],
      affectedNodeIds: [],
      cards: [],
      visual: sampleEntitiesVisual,
      options: [
        {
          id: "a",
          label: "Embedded Count Snapshot",
          summary: "Store counts on the Account record and refresh asynchronously on stale reads.",
          recommended: true,
          paradigm: "Stale-While-Revalidate",
          dataStructure: "Denormalized Map<Category, Int>",
        },
        {
          id: "b",
          label: "Materialized Index",
          summary: "Maintain a separate read-optimized projection updated by domain events.",
          recommended: false,
          paradigm: "CQRS Projection",
          dataStructure: "Indexed Key-Value Table",
        },
      ],
    },
    new Set(),
    new Set(),
  ),
);

expectFail(
  "rejects jargon inside decision options",
  validateQuestion(
    {
      id: "q3",
      kind: "decision",
      title: "Choose snapshot storage model",
      prompt: "Select how the system stores and refreshes per-account counts.",
      whyNow: "The read model must lock before work starts.",
      affectedDecisionIds: [],
      affectedNodeIds: [],
      cards: [],
      visual: sampleEntitiesVisual,
      options: [
        {
          id: "a",
          label: "Store user_counts + after()",
          summary: "Refresh user_counts inside after() after migration 0042.",
          recommended: true,
        },
        {
          id: "b",
          label: "Rebuild with VACUUM",
          summary: "Run VACUUM on activity_logs instead.",
          recommended: false,
        },
      ],
    },
    new Set(),
    new Set(),
  ),
  "implementation jargon",
);

// 4. Operational cards (approval / action) remain exempt from jargon & required-visual checks
expectPass(
  "exempts operational action card with migration commands",
  validateQuestion(
    {
      id: "q4",
      kind: "action",
      title: "Apply migration 0042 on staging",
      prompt: "Run the database migration and verify user_counts backfill.",
      whyNow: "Staging requires the schema update before Dev QA.",
      affectedDecisionIds: [],
      affectedNodeIds: [],
      cards: [],
      options: [
        { id: "done", label: "Applied", summary: "Migration 0042 applied cleanly.", recommended: true },
        { id: "hold", label: "Hold", summary: "Pause rollout until review completes.", recommended: false },
      ],
    },
    new Set(),
    new Set(),
  ),
);

let failures = 0;
for (const r of results) {
  if (r.ok) {
    console.log(`  [OK]   ${r.name}`);
  } else {
    failures += 1;
    console.error(`  [FAIL] ${r.name}: ${r.detail}`);
  }
}

if (failures > 0) {
  console.error(`\n${failures} validation assertion(s) failed.`);
  process.exit(1);
}

console.log(`\nALL_${results.length}_ARCHITECT_VALIDATION_ASSERTIONS_PASSED`);
