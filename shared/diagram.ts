import type { ArchitectureMap, ArchitectureNode } from "./schema";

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
