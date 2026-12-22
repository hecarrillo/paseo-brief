import type {
  ArchitectureMap,
  ArchitectureNode,
  BranchBrief,
  BriefVisual,
  BriefVisualKind,
  EntitiesVisual,
  MapVisual,
  OpenQuestion,
  SequenceVisual,
  StatesVisual,
} from "./schema";

export const VISUAL_KIND_LABEL: Record<BriefVisualKind, string> = {
  map: "Topology",
  steps: "Lifecycle",
  tree: "Breakdown",
  table: "Tradeoffs",
  sequence: "Flow Mechanics",
  states: "State Machine",
  entities: "Data Model",
  mermaid: "Diagram",
};

const ALLOWED_MERMAID_HEADER_RE =
  /^(?:flowchart|graph|sequenceDiagram|stateDiagram-v2|stateDiagram|erDiagram|classDiagram|xychart-beta)\b/;

function findMermaidHeaderLine(cleaned: string): string | null {
  const lines = cleaned.split(/\r?\n/);
  let idx = 0;
  while (idx < lines.length && lines[idx].trim().length === 0) idx += 1;
  // Support Mermaid YAML frontmatter blocks emitted by /statechart (---\ntitle: ...\n---).
  if (idx < lines.length && lines[idx].trim() === "---") {
    idx += 1;
    while (idx < lines.length && lines[idx].trim() !== "---") idx += 1;
    if (idx < lines.length && lines[idx].trim() === "---") idx += 1;
  }
  while (idx < lines.length) {
    const trimmed = lines[idx].trim();
    if (trimmed.length > 0 && !trimmed.startsWith("%%")) {
      return trimmed;
    }
    idx += 1;
  }
  return null;
}

export function isAllowedMermaidHeader(raw: string): boolean {
  const cleaned = sanitizeMermaidSource(raw);
  const firstLine = findMermaidHeaderLine(cleaned);
  if (!firstLine) return false;
  return ALLOWED_MERMAID_HEADER_RE.test(firstLine);
}

const RESERVED_IDS = new Set([
  "end",
  "subgraph",
  "graph",
  "flowchart",
  "class",
  "classdef",
  "style",
  "click",
  "linkstyle",
  "direction",
]);

function safeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_]/g, "_");
  if (!cleaned || /^[0-9]/.test(cleaned) || RESERVED_IDS.has(cleaned.toLowerCase())) {
    return `n_${cleaned || "node"}`;
  }
  return cleaned;
}

function escapeMermaidNodeLabel(raw: string): string {
  return raw
    .replaceAll('"', "'")
    .replaceAll("[", "(")
    .replaceAll("]", ")")
    .replaceAll("{", "(")
    .replaceAll("}", ")")
    .replaceAll("|", "/")
    .replaceAll("<", "")
    .replaceAll(">", "")
    .replaceAll(";", ",")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Strip characters that break Mermaid edge labels inside `-->|label|` or `== label ==>`.
 * Never emit unquoted parentheses, brackets, braces, or `&` inside pipe edge labels.
 */
function escapeMermaidEdgeLabel(raw: string): string {
  return raw
    .replaceAll('"', "")
    .replaceAll("'", "")
    .replaceAll("|", "/")
    .replaceAll("&", " and ")
    .replace(/\(([^)]*)\)/g, " - $1")
    .replaceAll("(", "")
    .replaceAll(")", "")
    .replaceAll("[", "")
    .replaceAll("]", "")
    .replaceAll("{", "")
    .replaceAll("}", "")
    .replaceAll("<", "")
    .replaceAll(">", "")
    .replaceAll("=", "-")
    .replaceAll(";", ",")
    .replaceAll("#", "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Sanitizes agent-authored Mermaid source so common syntax traps (unquoted parentheses/ampersands
 * inside `|...|` edge labels, invalid `==>|label|` arrows, unquoted node labels with parens,
 * or double-escaped `\\n`) never break Mermaid parsing and fall back to raw code blocks.
 */
export function sanitizeMermaidSource(raw: string): string {
  let body = raw.trim();
  // Strip outer markdown fence if provided.
  body = body
    .replace(/^```(?:mermaid|[a-zA-Z0-9_-]*)?[ \t]*\r?\n/, "")
    .replace(/\r?\n```[ \t]*$/, "")
    .trim();

  // Unescape accidental literal `\n` when the whole diagram was serialized on one line.
  if (!body.includes("\n") && body.includes("\\n")) {
    body = body.replaceAll("\\n", "\n");
  }

  const lines = body.split(/\r?\n/);
  const firstNonEmpty = lines.find((l) => l.trim().length > 0)?.trim() ?? "";
  const isFlowchart = /^(?:flowchart|graph)\b/i.test(firstNonEmpty);

  if (!isFlowchart) {
    return body;
  }

  return lines
    .map((line) => {
      let out = line;

      // 1. Convert invalid thick-arrow pipe syntax `==>|label|` into valid `== label ==>`.
      out = out.replace(/==>\|([^|\n]+)\|/g, (_m, label: string) => {
        const clean = escapeMermaidEdgeLabel(label);
        return clean ? `== ${clean} ==>` : "==>";
      });

      // 2. Convert dotted pipe syntax `-.->|label|` into universally valid `-. label .->`.
      out = out.replace(/-\.->\|([^|\n]+)\|/g, (_m, label: string) => {
        const clean = escapeMermaidEdgeLabel(label);
        return clean ? `-. ${clean} .->` : "-.->";
      });

      // 3. Sanitize remaining pipe edge labels (`-->|...|`, `---|...|`, `<-->|...|`, `~~>|...|`).
      out = out.replace(
        /((?:<)?(?:-->|---|-\.-|~~>))\|([^|\n]+)\|/g,
        (_m, arrow: string, label: string) => {
          const clean = escapeMermaidEdgeLabel(label);
          return clean ? `${arrow}|${clean}|` : arrow;
        },
      );

      // 3. Auto-quote unquoted square-bracket node labels that contain parens/slashes/ampersands
      //    e.g. `MCP[v2 POST /mcp (Engine)]` -> `MCP["v2 POST /mcp (Engine)"]`
      out = out.replace(
        /\b([A-Za-z_][A-Za-z0-9_-]*)\[([^"\]\n][^\n\]]*)\]/g,
        (full, id: string, inner: string) => {
          // Skip subgraph headers like `subgraph g_1 [Title]`
          if (id === "subgraph") return full;
          if (/[()&/:;,]/.test(inner)) {
            const safeInner = inner.replaceAll('"', "'").trim();
            return `${id}["${safeInner}"]`;
          }
          return full;
        },
      );

      return out;
    })
    .join("\n");
}

export function normalizeMermaidFence(raw: string): string | null {
  const sanitized = sanitizeMermaidSource(raw);
  if (!sanitized) return null;
  return `\`\`\`mermaid\n${sanitized}\n\`\`\``;
}

export function buildMermaidSource(
  arch: ArchitectureMap,
  options?: {
    direction?: "LR" | "TD";
    questionNodeIds?: ReadonlySet<string>;
    selectedNodeId?: string | null;
    nodeCompletionById?: ReadonlyMap<string, number | null>;
  },
): string | null {
  if (arch.nodes.length === 0) {
    return null;
  }

  const direction = options?.direction ?? (arch.nodes.length > 5 ? "TD" : "LR");
  const questionNodeIds = options?.questionNodeIds ?? new Set<string>();
  const selectedNodeId = options?.selectedNodeId ?? null;
  const nodeCompletionById = options?.nodeCompletionById;

  const formatNodeTitle = (node: ArchitectureNode): string => {
    // Keep Mermaid box text clean so long component labels never clip inside Mermaid SVG boxes;
    // completion % and delivery stage are shown cleanly in the Layer Map and Architecture & Proof rows.
    return escapeMermaidNodeLabel(node.label);
  };

  const idMap = new Map<string, string>();
  const usedIds = new Set<string>();
  for (const node of arch.nodes) {
    let candidate = safeId(node.id);
    let suffix = 2;
    while (usedIds.has(candidate)) {
      candidate = `${safeId(node.id)}_${suffix}`;
      suffix += 1;
    }
    usedIds.add(candidate);
    idMap.set(node.id, candidate);
  }

  const lines: string[] = [`flowchart ${direction}`];

  const layers = new Map<string, ArchitectureNode[]>();
  for (const node of arch.nodes) {
    const layer = node.layer?.trim() || "";
    const list = layers.get(layer) ?? [];
    list.push(node);
    layers.set(layer, list);
  }

  const hasMultipleLayers =
    layers.size > 1 || (layers.size === 1 && !layers.has(""));

  if (hasMultipleLayers) {
    let groupIdx = 0;
    for (const [layerName, nodes] of layers.entries()) {
      groupIdx += 1;
      const title = escapeMermaidNodeLabel(layerName || "Components");
      lines.push(`  subgraph g_${groupIdx} [${title}]`);
      for (const node of nodes) {
        const mId = idMap.get(node.id) ?? safeId(node.id);
        lines.push(`    ${mId}["${formatNodeTitle(node)}"]`);
      }
      lines.push("  end");
    }
  } else {
    for (const node of arch.nodes) {
      const mId = idMap.get(node.id) ?? safeId(node.id);
      lines.push(`  ${mId}["${formatNodeTitle(node)}"]`);
    }
  }

  for (const edge of arch.edges) {
    // Skip edges referencing missing nodes so Mermaid never creates phantom nodes.
    const fromId = idMap.get(edge.from);
    const toId = idMap.get(edge.to);
    if (!fromId || !toId) continue;
    const label = escapeMermaidEdgeLabel(edge.label);
    if (edge.changed) {
      // Thick Mermaid arrows require `== label ==>` (never `==>|label|`).
      if (label) {
        lines.push(`  ${fromId} == ${label} ==> ${toId}`);
      } else {
        lines.push(`  ${fromId} ==> ${toId}`);
      }
    } else if (label) {
      lines.push(`  ${fromId} -->|${label}| ${toId}`);
    } else {
      lines.push(`  ${fromId} --> ${toId}`);
    }
  }

  lines.push("  classDef added stroke:#22c55e,stroke-width:2px");
  lines.push("  classDef changed stroke:#3b82f6,stroke-width:2px");
  lines.push("  classDef atRisk stroke:#f59e0b,stroke-width:2px");
  lines.push("  classDef removed stroke:#ef4444,stroke-width:2px");
  lines.push("  classDef selected stroke:#60a5fa,stroke-width:3px");

  for (const node of arch.nodes) {
    const mId = idMap.get(node.id);
    if (!mId) continue;
    if (selectedNodeId === node.id) {
      lines.push(`  class ${mId} selected`);
    } else if (questionNodeIds.has(node.id) || node.status === "at_risk") {
      lines.push(`  class ${mId} atRisk`);
    } else if (node.status === "added") {
      lines.push(`  class ${mId} added`);
    } else if (node.status === "changed") {
      lines.push(`  class ${mId} changed`);
    } else if (node.status === "removed") {
      lines.push(`  class ${mId} removed`);
    }
  }

  return lines.join("\n");
}

export function buildMermaidMarkdown(
  arch: ArchitectureMap,
  options?: {
    direction?: "LR" | "TD";
    questionNodeIds?: ReadonlySet<string>;
    selectedNodeId?: string | null;
    nodeCompletionById?: ReadonlyMap<string, number | null>;
  },
): string | null {
  const source = buildMermaidSource(arch, options);
  if (!source) return null;
  return `\`\`\`mermaid\n${source}\n\`\`\``;
}

export function deriveMapVisualFromArchitecture(arch: ArchitectureMap): MapVisual | null {
  if (arch.nodes.length === 0) return null;
  const groupsMap = new Map<string, MapVisual["groups"][number]>();
  for (const node of arch.nodes) {
    const groupLabel = node.layer?.trim() || "Components";
    const groupKey = groupLabel.toLowerCase();
    let group = groupsMap.get(groupKey);
    if (!group) {
      group = {
        id: safeId(groupKey),
        label: groupLabel,
        items: [],
      };
      groupsMap.set(groupKey, group);
    }
    group.items.push({
      id: node.id,
      label: node.label,
      detail: node.role,
      partId: node.id,
      status: node.status,
    });
  }
  return {
    id: "derived-map",
    kind: "map",
    groups: [...groupsMap.values()],
    edges: arch.edges.map((e) => ({
      from: e.from,
      to: e.to,
      label: e.label || undefined,
      changed: e.changed,
    })),
  };
}

/**
 * Always keep the full parts picture in slot 1 so the user immediately sees
 * how the project's parts connect. An agent-authored `map` visual only replaces
 * the derived parts diagram when its `partId`s cover every architecture node.
 */
export function resolveBriefVisuals(
  brief: Pick<BranchBrief, "visuals" | "architecture">,
): BriefVisual[] {
  const explicit = brief.visuals ?? [];
  const derived = deriveMapVisualFromArchitecture(brief.architecture);
  const archNodeIds = new Set(brief.architecture.nodes.map((n) => n.id));

  if (explicit.length === 0) {
    return derived ? [derived] : [];
  }

  if (!derived || archNodeIds.size === 0) {
    return explicit;
  }

  const fullCoverMapIdx = explicit.findIndex((vis) => {
    if (vis.kind !== "map") return false;
    const covered = new Set<string>();
    for (const g of vis.groups) {
      for (const item of g.items) {
        if (item.partId && archNodeIds.has(item.partId)) covered.add(item.partId);
        else if (archNodeIds.has(item.id)) covered.add(item.id);
      }
    }
    return covered.size >= archNodeIds.size;
  });

  if (fullCoverMapIdx >= 0) {
    const primary = explicit[fullCoverMapIdx];
    const rest = explicit.filter((_, i) => i !== fullCoverMapIdx);
    return [primary, ...rest];
  }

  return [derived, ...explicit];
}

export function resolveQuestionVisual(
  question: Pick<OpenQuestion, "visual" | "diagram" | "affectedNodeIds">,
): BriefVisual | null {
  if (question.visual) {
    return question.visual;
  }
  if (question.diagram?.trim()) {
    return {
      kind: "mermaid",
      source: question.diagram.trim(),
      partIds: question.affectedNodeIds ?? [],
    };
  }
  return null;
}

function escapeSequenceText(raw: string): string {
  return raw
    .replaceAll("\n", " ")
    .replaceAll(";", ",")
    .replaceAll(":", " -")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildSequenceMermaid(visual: SequenceVisual): string {
  const lines: string[] = ["sequenceDiagram"];
  const idMap = new Map<string, string>();
  const used = new Set<string>();
  for (const actor of visual.actors) {
    let cid = safeId(actor.id);
    let idx = 2;
    while (used.has(cid)) {
      cid = `${safeId(actor.id)}_${idx}`;
      idx += 1;
    }
    used.add(cid);
    idMap.set(actor.id, cid);
    lines.push(`  participant ${cid} as ${escapeSequenceText(actor.label)}`);
  }
  for (const msg of visual.messages) {
    const fromId = idMap.get(msg.from);
    const toId = idMap.get(msg.to);
    if (!fromId || !toId) continue;
    const arrow = msg.dashed ? "-->>" : "->>";
    lines.push(`  ${fromId}${arrow}${toId}: ${escapeSequenceText(msg.label)}`);
  }
  return lines.join("\n");
}

function escapeStateLabel(raw: string): string {
  return raw
    .replaceAll('"', "'")
    .replaceAll("\n", " ")
    .replaceAll(":", " -")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildStatesMermaid(visual: StatesVisual): string {
  const lines: string[] = ["stateDiagram-v2"];
  const idMap = new Map<string, string>();
  const used = new Set<string>();
  for (const st of visual.states) {
    let cid = safeId(st.id);
    let idx = 2;
    while (used.has(cid)) {
      cid = `${safeId(st.id)}_${idx}`;
      idx += 1;
    }
    used.add(cid);
    idMap.set(st.id, cid);
    if (st.label && st.label.trim() && st.label.trim() !== st.id) {
      lines.push(`  state "${escapeStateLabel(st.label)}" as ${cid}`);
    }
  }
  if (visual.initial && idMap.has(visual.initial)) {
    lines.push(`  [*] --> ${idMap.get(visual.initial)}`);
  }
  for (const tr of visual.transitions) {
    const fromId = tr.from === "[*]" ? "[*]" : idMap.get(tr.from);
    const toId = tr.to === "[*]" ? "[*]" : idMap.get(tr.to);
    if (!fromId || !toId) continue;
    const label = tr.label?.trim() ? escapeStateLabel(tr.label) : "";
    lines.push(label ? `  ${fromId} --> ${toId}: ${label}` : `  ${fromId} --> ${toId}`);
  }
  return lines.join("\n");
}

function safeErEntityId(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/^[^a-zA-Z]+/, "");
  return cleaned || "ENTITY";
}

function normalizeErCardinality(raw?: string): string {
  const trimmed = (raw ?? "").trim();
  if (/^[|}o][|o]--[|o][|{o]$/.test(trimmed)) {
    return trimmed;
  }
  switch (trimmed.toLowerCase()) {
    case "1:1":
    case "one-to-one":
      return "||--||";
    case "1:n":
    case "1:*":
    case "one-to-many":
      return "||--o{";
    case "n:1":
    case "*:1":
    case "many-to-one":
      return "}o--||";
    case "n:m":
    case "m:n":
    case "*:*":
    case "many-to-many":
      return "}o--o{";
    default:
      return "||--o{";
  }
}

export function buildEntitiesMermaid(visual: EntitiesVisual): string {
  const lines: string[] = ["erDiagram"];
  const idMap = new Map<string, string>();
  const used = new Set<string>();
  for (const ent of visual.entities) {
    let cid = safeErEntityId(ent.label || ent.id);
    let idx = 2;
    while (used.has(cid)) {
      cid = `${safeErEntityId(ent.label || ent.id)}_${idx}`;
      idx += 1;
    }
    used.add(cid);
    idMap.set(ent.id, cid);
    if (ent.fields.length > 0) {
      lines.push(`  ${cid} {`);
      for (const field of ent.fields.slice(0, 8)) {
        const parts = field.trim().split(/\s+/);
        if (parts.length >= 2) {
          const typeToken = parts[0].replace(/[^a-zA-Z0-9_[\]]/g, "") || "string";
          const nameToken = parts[1].replace(/[^a-zA-Z0-9_]/g, "_") || "field";
          lines.push(`    ${typeToken} ${nameToken}`);
        } else {
          const nameToken = field.replace(/[^a-zA-Z0-9_]/g, "_") || "field";
          lines.push(`    string ${nameToken}`);
        }
      }
      lines.push("  }");
    }
  }
  for (const rel of visual.relations) {
    const fromId = idMap.get(rel.from);
    const toId = idMap.get(rel.to);
    if (!fromId || !toId) continue;
    const card = normalizeErCardinality(rel.cardinality);
    const label = escapeMermaidNodeLabel(rel.label?.trim() || "links");
    lines.push(`  ${fromId} ${card} ${toId} : "${label}"`);
  }
  return lines.join("\n");
}

export function buildMapMermaid(
  visual: MapVisual,
  options?: { direction?: "LR" | "TD"; selectedPartId?: string | null },
): string {
  const nodes: ArchitectureNode[] = [];
  for (const group of visual.groups) {
    for (const item of group.items) {
      nodes.push({
        id: item.id,
        label: item.label,
        role: item.detail ?? item.label,
        layer: visual.groups.length > 1 ? group.label : undefined,
        status: item.status ?? "unchanged",
        files: [],
        proof: [],
      });
    }
  }
  return (
    buildMermaidSource(
      {
        nodes,
        edges: visual.edges.map((e) => ({
          from: e.from,
          to: e.to,
          label: e.label ?? "",
          changed: Boolean(e.changed),
        })),
      },
      {
        direction: options?.direction,
        selectedNodeId: options?.selectedPartId ?? null,
      },
    ) ?? ""
  );
}

export function buildVisualMermaidSource(
  visual: BriefVisual,
  options?: { direction?: "LR" | "TD"; selectedPartId?: string | null },
): string | null {
  switch (visual.kind) {
    case "sequence":
      return buildSequenceMermaid(visual);
    case "states":
      return buildStatesMermaid(visual);
    case "entities":
      return buildEntitiesMermaid(visual);
    case "map":
      return buildMapMermaid(visual, options) || null;
    case "mermaid": {
      const cleaned = sanitizeMermaidSource(visual.source);
      return cleaned || null;
    }
    default:
      return null;
  }
}

export function buildVisualMermaidMarkdown(
  visual: BriefVisual,
  options?: { direction?: "LR" | "TD"; selectedPartId?: string | null },
): string | null {
  const source = buildVisualMermaidSource(visual, options);
  if (!source) return null;
  return `\`\`\`mermaid\n${source}\n\`\`\``;
}

export function extractVisualPartIds(visual: BriefVisual): string[] {
  const seen = new Set<string>();
  const add = (id?: string) => {
    if (id?.trim()) seen.add(id.trim());
  };
  switch (visual.kind) {
    case "map":
      for (const g of visual.groups) for (const item of g.items) add(item.partId);
      break;
    case "steps":
      for (const s of visual.steps) add(s.partId);
      break;
    case "tree":
      for (const n of visual.nodes) add(n.partId);
      break;
    case "table":
      for (const r of visual.rows) add(r.partId);
      break;
    case "sequence":
      for (const a of visual.actors) add(a.partId);
      for (const m of visual.messages) add(m.partId);
      break;
    case "states":
      for (const s of visual.states) add(s.partId);
      for (const t of visual.transitions) add(t.partId);
      break;
    case "entities":
      for (const e of visual.entities) add(e.partId);
      break;
    case "mermaid":
      for (const p of visual.partIds) add(p);
      break;
  }
  return [...seen];
}

export function visualToPlainLines(visual: BriefVisual): string[] {
  switch (visual.kind) {
    case "map":
      return visual.groups.flatMap((g) => [
        `${g.label}: ${g.items.map((i) => i.label).join(", ")}`,
      ]);
    case "steps":
      return visual.steps.map(
        (s, idx) => `${idx + 1}. [${s.status}] ${s.label}${s.detail ? ` — ${s.detail}` : ""}`,
      );
    case "tree":
      return visual.nodes.map(
        (n) => `${n.parentId ? "  • " : "• "}${n.label}${n.detail ? ` — ${n.detail}` : ""}`,
      );
    case "table":
      return [
        visual.columns.join(" | "),
        ...visual.rows.map((r) => r.cells.join(" | ")),
      ];
    case "sequence":
      return visual.messages.map(
        (m) => `${m.from} ${m.dashed ? "-->" : "->"} ${m.to}: ${m.label}`,
      );
    case "states":
      return visual.transitions.map(
        (t) => `${t.from} -> ${t.to}${t.label ? `: ${t.label}` : ""}`,
      );
    case "entities":
      return visual.entities.map(
        (e) => `${e.label || e.id}${e.fields.length ? ` (${e.fields.join(", ")})` : ""}`,
      );
    case "mermaid":
      return visual.source.split(/\r?\n/).slice(0, 12);
  }
}
