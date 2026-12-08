import {
  computeVerificationSummary,
  getProofScreenshotPath,
  isScreenshotProof,
  summarizeBranchBrief,
  type ArchitectureMap,
  type ArchitectureNode,
  type BranchBrief,
  type BriefUpdateEvent,
  type BriefVisual,
  type Decision,
  type GitBriefState,
  type OpenQuestion,
  type ProofItem,
  type RepoBaseline,
  type ResultCard,
} from "../shared/schema";
import { VISUAL_KIND_LABEL, visualToPlainLines } from "../shared/diagram";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function formatStatusLabel(status: Decision["status"]): string {
  switch (status) {
    case "agreed":
      return "Agreed";
    case "built":
      return "Built";
    case "drifted":
      return "Drifted";
    case "needs_call":
      return "Needs call";
    case "superseded":
      return "Superseded";
  }
}

function formatTimestamp(iso: string): string {
  return iso.slice(0, 16).replace("T", " ");
}

function nodeStrokeColor(status: ArchitectureNode["status"], hasQuestion: boolean): string {
  if (hasQuestion || status === "at_risk") return "var(--warn)";
  switch (status) {
    case "added":
      return "var(--ok)";
    case "changed":
      return "var(--accent)";
    case "removed":
      return "var(--danger)";
    case "unchanged":
      return "var(--border)";
  }
}

interface PositionedNode {
  node: ArchitectureNode;
  x: number;
  y: number;
  w: number;
  h: number;
  col: number;
}

function renderVisualsHtml(visuals: readonly BriefVisual[]): string {
  if (visuals.length === 0) return "";
  return visuals
    .map((vis) => {
      const heading = vis.title?.trim() || VISUAL_KIND_LABEL[vis.kind];
      const caption = vis.caption?.trim()
        ? `<p class="muted small">${escapeHtml(vis.caption)}</p>`
        : "";
      let body = "";
      if (vis.kind === "table") {
        const thead = `<tr>${vis.columns.map((c) => `<th>${escapeHtml(c)}</th>`).join("")}</tr>`;
        const tbody = vis.rows
          .map(
            (r) =>
              `<tr>${r.cells.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`,
          )
          .join("");
        body = `<table style="width:100%;border-collapse:collapse;font-size:12px;"><thead>${thead}</thead><tbody>${tbody}</tbody></table>`;
      } else {
        const lines = visualToPlainLines(vis);
        body = `<ul style="margin:6px 0 0 18px;padding:0;display:flex;flex-direction:column;gap:4px;">${lines
          .map((line) => `<li class="small">${escapeHtml(line)}</li>`)
          .join("")}</ul>`;
      }
      return `<section class="block card">
        <div class="row-between" style="margin-bottom:4px;">
          <h2>${escapeHtml(heading)}</h2>
          <span class="muted small">${escapeHtml(VISUAL_KIND_LABEL[vis.kind])}</span>
        </div>
        ${caption}
        ${body}
      </section>`;
    })
    .join("");
}

function renderSvgDiagram(
  arch: ArchitectureMap,
  sectionPrefix: string,
  decisionsByNode: Map<string, string[]>,
  questionNodes: Set<string>,
): string {
  if (arch.nodes.length === 0) {
    return `<p class="muted small">No diagram yet.</p>`;
  }

  const layers = new Map<string, ArchitectureNode[]>();
  for (const node of arch.nodes) {
    const layer = node.layer?.trim() || "Components";
    const list = layers.get(layer) ?? [];
    list.push(node);
    layers.set(layer, list);
  }

  const layerEntries = Array.from(layers.entries());
  const boxW = 196;
  const boxH = 54;
  const colGap = 86;
  const rowGap = 24;
  const padX = 24;
  const headerY = 26;
  const startY = 46;

  const positions = new Map<string, PositionedNode>();
  let maxRows = 1;

  layerEntries.forEach(([, nodes], colIdx) => {
    if (nodes.length > maxRows) maxRows = nodes.length;
    nodes.forEach((node, rowIdx) => {
      positions.set(node.id, {
        node,
        x: padX + colIdx * (boxW + colGap),
        y: startY + rowIdx * (boxH + rowGap),
        w: boxW,
        h: boxH,
        col: colIdx,
      });
    });
  });

  const svgW = Math.max(
    420,
    padX * 2 + layerEntries.length * boxW + Math.max(0, layerEntries.length - 1) * colGap,
  );
  const svgH = Math.max(150, startY + maxRows * boxH + Math.max(0, maxRows - 1) * rowGap + 28);

  const layerHeaders = layerEntries
    .map(([layerName], colIdx) => {
      const x = padX + colIdx * (boxW + colGap);
      return `<text x="${x}" y="${headerY}" class="svg-layer">${escapeHtml(layerName.toUpperCase())}</text>`;
    })
    .join("");

  const edgesSvg = arch.edges
    .map((edge) => {
      const from = positions.get(edge.from);
      const to = positions.get(edge.to);
      if (!from || !to) return "";

      let pathD = "";
      let labelX = 0;
      let labelY = 0;

      if (from.col < to.col) {
        const x1 = from.x + from.w;
        const y1 = from.y + from.h / 2;
        const x2 = to.x;
        const y2 = to.y + to.h / 2;
        const cx = (x1 + x2) / 2;
        pathD = `M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}`;
        labelX = cx;
        labelY = (y1 + y2) / 2 - 6;
      } else if (from.col > to.col) {
        const x1 = from.x;
        const y1 = from.y + from.h / 2;
        const x2 = to.x + to.w;
        const y2 = to.y + to.h / 2;
        const cx = (x1 + x2) / 2;
        const dip = Math.max(y1, y2) + 34;
        pathD = `M ${x1} ${y1} Q ${cx} ${dip}, ${x2} ${y2}`;
        labelX = cx;
        labelY = dip - 10;
      } else {
        const goingDown = from.y < to.y;
        const x1 = from.x + from.w / 2;
        const y1 = goingDown ? from.y + from.h : from.y;
        const x2 = to.x + to.w / 2;
        const y2 = goingDown ? to.y : to.y + to.h;
        pathD = `M ${x1} ${y1} L ${x2} ${y2}`;
        labelX = x1 + 6;
        labelY = (y1 + y2) / 2;
      }

      const stroke = edge.changed ? "var(--accent)" : "var(--muted)";
      const marker = edge.changed ? "url(#arrow-accent)" : "url(#arrow-muted)";
      return `<g class="svg-edge">
        <path d="${pathD}" fill="none" stroke="${stroke}" stroke-width="${edge.changed ? 2 : 1.4}" marker-end="${marker}" opacity="${edge.changed ? 0.95 : 0.6}" />
        <text x="${labelX}" y="${labelY}" text-anchor="middle" class="svg-edge-label">${escapeHtml(truncate(edge.label, 24))}</text>
      </g>`;
    })
    .join("");

  const nodesSvg = Array.from(positions.values())
    .map((pos) => {
      const hasQuestion = questionNodes.has(pos.node.id);
      const stroke = nodeStrokeColor(pos.node.status, hasQuestion);
      const linked = decisionsByNode.get(pos.node.id) ?? [];
      return `<g class="svg-node" data-node-id="${escapeHtml(pos.node.id)}" data-section="${escapeHtml(sectionPrefix)}" role="button" tabindex="0" aria-label="${escapeHtml(pos.node.label)}">
        <rect x="${pos.x}" y="${pos.y}" width="${pos.w}" height="${pos.h}" rx="10" fill="var(--surface2)" stroke="${stroke}" stroke-width="2" />
        <text x="${pos.x + 12}" y="${pos.y + 23}" class="svg-node-title">${escapeHtml(truncate(pos.node.label, 22))}</text>
        <text x="${pos.x + 12}" y="${pos.y + 41}" class="svg-node-sub">${escapeHtml(
          linked.length > 0 ? linked.join(", ") : pos.node.status,
        )}</text>
      </g>`;
    })
    .join("");

  const inspectorData = arch.nodes.map((node) => ({
    id: node.id,
    label: node.label,
    role: node.role,
    layer: node.layer ?? "",
    status: node.status,
    files: node.files,
    decisions: decisionsByNode.get(node.id) ?? [],
  }));

  return `<div class="diagram-wrap">
    <svg viewBox="0 0 ${svgW} ${svgH}" width="100%" class="arch-svg" aria-label="Architecture diagram">
      <defs>
        <marker id="arrow-accent" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--accent)" />
        </marker>
        <marker id="arrow-muted" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--muted)" />
        </marker>
      </defs>
      ${layerHeaders}
      ${edgesSvg}
      ${nodesSvg}
    </svg>
    <div class="node-inspector" id="inspector-${escapeHtml(sectionPrefix)}" hidden></div>
    <script type="application/json" id="nodes-data-${escapeHtml(sectionPrefix)}">${safeJsonForScript(inspectorData)}</script>
  </div>`;
}

function renderResultCardsHtml(cards: ResultCard[]): string {
  if (!cards || cards.length === 0) return "";
  return `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:8px;margin:8px 0;">
    ${cards
      .map((c) => {
        const toneColor =
          c.tone === "good"
            ? "#22c55e"
            : c.tone === "warn"
              ? "#f59e0b"
              : c.tone === "bad"
                ? "#ef4444"
                : "var(--border)";
        return `<div style="border:1px solid ${toneColor};border-left-width:3px;border-radius:8px;padding:10px;background:var(--surface2);">
          <div class="row-between" style="gap:6px;margin-bottom:4px;">
            <strong>${escapeHtml(c.title)}</strong>
            ${c.metric ? `<span class="pill" style="border-color:${toneColor};">${escapeHtml(c.metric)}</span>` : ""}
          </div>
          <p class="small" style="margin:0 0 6px 0;">${escapeHtml(c.summary)}</p>
          ${c.example ? `<pre style="margin:0;padding:6px 8px;border-radius:6px;background:var(--surface0);font-size:11px;overflow-x:auto;white-space:pre-wrap;"><code>${escapeHtml(c.example)}</code></pre>` : ""}
        </div>`;
      })
      .join("")}
  </div>`;
}

function renderQuestionAccordion(
  question: OpenQuestion,
  decisionsById: Map<string, Decision>,
  openByDefault: boolean,
): string {
  const affectedHtml = question.affectedDecisionIds
    .map((id) => {
      const dec = decisionsById.get(id);
      return `<details class="inline-peek">
        <summary><span class="mono accent">${escapeHtml(id)}</span> ${escapeHtml(dec?.title ?? "")}</summary>
        ${dec ? `<p>${escapeHtml(dec.decision)}</p>` : ""}
      </details>`;
    })
    .join("");

  const commandsHtml = (question.commands ?? [])
    .map(
      (cmd) => `<div style="margin:8px 0;border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--surface2);">
        <div style="padding:5px 10px;border-bottom:1px solid var(--border);font-size:11px;font-weight:600;color:var(--muted);">${escapeHtml(cmd.label)}</div>
        <pre style="margin:0;padding:8px 10px;overflow-x:auto;font-size:12px;line-height:1.45;"><code>${escapeHtml(cmd.command)}</code></pre>
      </div>`,
    )
    .join("");

  const optionsHtml = question.options
    .map(
      (opt) => `<div class="opt ${opt.recommended ? "opt-rec" : ""}">
        <div class="row-between">
          <strong>${escapeHtml(opt.id)}. ${escapeHtml(opt.label)}</strong>
          ${opt.recommended ? `<span class="pill pill-agreed">Recommended</span>` : ""}
        </div>
        <p>${escapeHtml(opt.summary)}</p>
        ${opt.impact ? `<p class="muted small">Impact: ${escapeHtml(opt.impact)}</p>` : ""}
      </div>`,
    )
    .join("");

  const statusPill =
    question.status === "open"
      ? `<span class="pill pill-needs_call">Needs call</span>`
      : question.status === "closed"
        ? `<span class="pill pill-superseded">Closed</span>`
        : question.deliveryStatus === "failed"
          ? `<span class="pill pill-drifted">Reply failed</span>`
          : `<span class="pill pill-built">Answered</span>`;

  return `<details class="q-acc ${question.status === "open" ? "q-open" : ""}" ${openByDefault ? "open" : ""}>
    <summary class="acc-sum">
      <span class="row-left">
        <span class="dot ${question.status === "open" ? "dot-warn" : "dot-built"}"></span>
        <span class="mono warn">${escapeHtml(question.id)}</span>
        <strong>${escapeHtml(question.title)}</strong>
      </span>
      ${statusPill}
    </summary>
    <div class="acc-body">
      <p class="warn small">${escapeHtml(question.whyNow)}</p>
      <p>${escapeHtml(question.prompt)}</p>
      ${renderResultCardsHtml(question.cards ?? [])}
      ${
        question.diagram
          ? `<div style="margin:8px 0;border:1px solid var(--border);border-radius:8px;padding:8px 10px;background:var(--surface2);">
              <div class="muted small" style="margin-bottom:4px;">Diagram</div>
              <pre style="margin:0;overflow-x:auto;font-size:11px;"><code>${escapeHtml(question.diagram)}</code></pre>
            </div>`
          : ""
      }
      ${commandsHtml}
      ${affectedHtml}
      ${optionsHtml ? `<div class="opt-list">${optionsHtml}</div>` : ""}
      ${
        question.answer
          ? `<p class="ok small"><strong>Chosen:</strong> ${escapeHtml(
              question.answer.optionLabel ?? question.answer.note ?? "",
            )}</p>`
          : ""
      }
      ${
        question.closedReason
          ? `<p class="muted small">Closed: ${escapeHtml(question.closedReason)}</p>`
          : ""
      }
      ${
        question.deliveryStatus === "failed" && question.deliveryError
          ? `<p class="danger small">Delivery failed: ${escapeHtml(question.deliveryError)}</p>`
          : ""
      }
      <p class="muted small">Asked ${escapeHtml(formatTimestamp(question.askedAt))}${
        question.askedByAgentTitle ? ` by ${escapeHtml(question.askedByAgentTitle)}` : ""
      }</p>
    </div>
  </details>`;
}

function renderProofBlock(
  proofs: ProofItem[],
  proofDataUrls: Record<string, string>,
): string {
  if (proofs.length === 0) return "";

  const shotCards: string[] = [];
  const fileLines: string[] = [];

  for (const item of proofs) {
    const imgPath = getProofScreenshotPath(item);
    if (imgPath) {
      const dataUrl = proofDataUrls[imgPath];
      const missing = item.imageVerifiedExists === false;
      shotCards.push(`<div class="shot-card">
        ${
          dataUrl
            ? `<img src="${escapeHtml(dataUrl)}" alt="${escapeHtml(item.label)}" class="shot-img" data-zoom-title="${escapeHtml(item.label)}" data-zoom-detail="${escapeHtml(item.detail ?? "")}" />`
            : `<div class="shot-missing">${missing ? "Missing screenshot" : "Screenshot preview unavailable"}</div>`
        }
        <div class="shot-cap">
          <div class="small"><span class="${missing ? "warn" : "ok"}">${missing ? "?" : "✓"}</span> <strong>${escapeHtml(item.label)}</strong></div>
          ${item.detail ? `<div class="muted small">${escapeHtml(item.detail)}</div>` : ""}
          <code class="shot-path">${escapeHtml(imgPath)}</code>
        </div>
      </div>`);
      if (item.path && item.path.trim() !== imgPath) {
        const existsFlag =
          item.verifiedExists === false
            ? `<span class="warn">? missing</span>`
            : `<span class="ok">✓</span>`;
        fileLines.push(`<div class="small">${existsFlag} <strong>${escapeHtml(item.label)}</strong> <code>${escapeHtml(item.path)}</code></div>`);
      }
    } else {
      const existsFlag =
        item.verifiedExists === false
          ? `<span class="warn">? missing</span>`
          : `<span class="ok">✓</span>`;
      fileLines.push(`<div class="small">
        ${existsFlag} <strong>${escapeHtml(item.label)}</strong>
        ${item.path ? `<code>${escapeHtml(item.path)}</code>` : ""}
        ${item.detail ? `<span class="muted"> — ${escapeHtml(item.detail)}</span>` : ""}
      </div>`);
    }
  }

  return `${
    shotCards.length > 0 ? `<div class="shot-grid">${shotCards.join("")}</div>` : ""
  }${fileLines.length > 0 ? `<div class="proof-list">${fileLines.join("")}</div>` : ""}`;
}

function renderArchitectureAccordionList(
  arch: ArchitectureMap,
  decisionsByNode: Map<string, string[]>,
  proofDataUrls: Record<string, string>,
): string {
  if (arch.nodes.length === 0) return "";
  const nodeLabelById = new Map(arch.nodes.map((n) => [n.id, n.label]));

  return `<div class="stack" style="margin-top:10px">
    ${arch.nodes
      .map((node) => {
        const linked = decisionsByNode.get(node.id) ?? [];
        const shots = node.proof.filter(isScreenshotProof).length;
        const edges = arch.edges.filter((e) => e.from === node.id || e.to === node.id);
        const edgesHtml =
          edges.length > 0
            ? `<div class="proof-list">${edges
                .map(
                  (e) =>
                    `<div class="small ${e.changed ? "accent" : "muted"}">${escapeHtml(
                      nodeLabelById.get(e.from) ?? e.from,
                    )} → ${escapeHtml(e.label)} → ${escapeHtml(
                      nodeLabelById.get(e.to) ?? e.to,
                    )}</div>`,
                )
                .join("")}</div>`
            : "";
        const filesHtml =
          node.files.length > 0
            ? `<div class="chip-row" style="margin-top:6px">${node.files
                .map((f) => `<code>${escapeHtml(f)}</code>`)
                .join("")}</div>`
            : "";

        return `<details class="dec-row" data-arch-node="${escapeHtml(node.id)}">
          <summary class="acc-sum">
            <span class="row-left">
              <span class="dot dot-${node.status === "added" ? "built" : node.status === "changed" ? "agreed" : node.status === "at_risk" ? "warn" : node.status === "removed" ? "drifted" : "superseded"}"></span>
              <span class="dec-title">${escapeHtml(node.label)}</span>
              ${node.layer ? `<span class="muted small">${escapeHtml(node.layer)}</span>` : ""}
            </span>
            <span class="chip-row">
              ${shots > 0 ? `<span class="pill pill-built">📷 ${shots}</span>` : ""}
              ${linked.length > 0 ? `<span class="muted small">${linked.length} dec</span>` : ""}
              <span class="pill pill-superseded">${escapeHtml(node.status)}</span>
            </span>
          </summary>
          <div class="acc-body">
            <p>${escapeHtml(node.role)}</p>
            ${edgesHtml}
            ${renderProofBlock(node.proof, proofDataUrls)}
            ${filesHtml}
          </div>
        </details>`;
      })
      .join("")}
  </div>`;
}

function renderLatestUpdates(updates: BriefUpdateEvent[]): string {
  if (updates.length === 0) return "";
  const visible = updates.slice(0, 8);
  return `<section class="block card">
    <details open>
      <summary style="cursor:pointer;font-weight:700;font-size:13px">Latest updates (${updates.length})</summary>
      <div class="stack" style="margin-top:8px">
        ${visible
          .map(
            (ev) => `<div class="update-row">
              <div class="small">${escapeHtml(ev.summary)}</div>
              <div class="muted" style="font-size:11px">${escapeHtml(formatTimestamp(ev.at))} · ${escapeHtml(ev.by)}${ev.commit ? ` · ${escapeHtml(ev.commit.slice(0, 7))}` : ""}</div>
            </div>`,
          )
          .join("")}
      </div>
    </details>
  </section>`;
}

function renderDecisionRow(
  decision: Decision,
  nodesById: Map<string, ArchitectureNode>,
  proofDataUrls: Record<string, string>,
): string {
  const proofHtml = renderProofBlock(decision.proof, proofDataUrls);
  const shots = decision.proof.filter(isScreenshotProof).length;

  const nodesHtml =
    decision.affectsNodes.length > 0
      ? `<div class="chip-row">${decision.affectsNodes
          .map((id) => `<span class="chip">${escapeHtml(nodesById.get(id)?.label ?? id)}</span>`)
          .join("")}</div>`
      : "";

  const historyHtml =
    decision.history.length > 0
      ? `<details class="inline-peek" style="margin-top:8px">
          <summary>History (${decision.history.length})</summary>
          ${decision.history
            .slice(-6)
            .reverse()
            .map(
              (h) =>
                `<p class="muted small">${escapeHtml(formatTimestamp(h.at))} · ${escapeHtml(h.by)} · ${escapeHtml(h.action)}${
                  h.note ? ` (${escapeHtml(h.note)})` : ""
                }</p>`,
            )
            .join("")}
        </details>`
      : "";

  return `<details class="dec-row dec-${escapeHtml(decision.status)}" data-status="${escapeHtml(decision.status)}" data-nodes="${escapeHtml(decision.affectsNodes.join(","))}">
    <summary class="acc-sum">
      <span class="row-left">
        <span class="dot dot-${escapeHtml(decision.status)}"></span>
        <span class="mono accent">${escapeHtml(decision.id)}</span>
        <span class="dec-title">${escapeHtml(decision.title)}</span>
      </span>
      <span class="chip-row">
        ${shots > 0 ? `<span class="pill pill-built">📷 ${shots}</span>` : ""}
        <span class="pill pill-${escapeHtml(decision.status)}">${escapeHtml(formatStatusLabel(decision.status))}</span>
      </span>
    </summary>
    <div class="acc-body">
      <p>${escapeHtml(decision.decision)}</p>
      ${decision.rationale ? `<p class="muted small">Why: ${escapeHtml(decision.rationale)}</p>` : ""}
      ${decision.driftNote ? `<p class="danger small">${escapeHtml(decision.driftNote)}</p>` : ""}
      ${nodesHtml}
      ${proofHtml}
      ${historyHtml}
      <p class="muted small" style="margin-top:6px">Updated ${escapeHtml(formatTimestamp(decision.updatedAt))}${
        decision.updatedByAgentTitle ? ` by ${escapeHtml(decision.updatedByAgentTitle)}` : ""
      }</p>
    </div>
  </details>`;
}

function renderVerificationReportHtml(
  branch: BranchBrief,
  proofDataUrls: Record<string, string>,
): string {
  const v = computeVerificationSummary(branch);
  if (
    v.checks.length === 0 &&
    v.statecharts.length === 0 &&
    v.tables.length === 0 &&
    !v.summary
  ) {
    return "";
  }
  const statechartsHtml = v.statecharts
    .map((sc) => {
      const invHtml =
        sc.invariants.length > 0
          ? `<ul style="margin:6px 0 0 18px;font-size:12px;">${sc.invariants
              .map(
                (inv) =>
                  `<li><strong>[${escapeHtml(inv.status.toUpperCase())}]</strong> ${escapeHtml(inv.name)}${inv.description ? ` — ${escapeHtml(inv.description)}` : ""}</li>`,
              )
              .join("")}</ul>`
          : "";
      const bugsHtml =
        sc.bugPaths.length > 0
          ? sc.bugPaths
              .map(
                (bp) =>
                  `<div style="margin-top:8px;padding:8px;border:1px solid var(--danger);border-radius:6px;font-size:12px;">
                    <div class="danger"><strong>Bug path: ${escapeHtml(bp.rule)}</strong>${bp.replayed ? " (replayed)" : ""}</div>
                    ${bp.summary ? `<div>${escapeHtml(bp.summary)}</div>` : ""}
                    ${bp.steps.length > 0 ? `<ol style="margin:4px 0 0 18px;">${bp.steps.map((st) => `<li>${escapeHtml(st)}</li>`).join("")}</ol>` : ""}
                  </div>`,
              )
              .join("")
          : "";
      const imgDataUrl = sc.imagePath ? proofDataUrls[sc.imagePath] : undefined;
      return `<div style="margin-top:10px;padding:10px;border:1px solid var(--border);border-radius:8px;background:var(--surface2);">
        <div class="row-between">
          <strong>${escapeHtml(sc.title)}</strong>
          <span class="muted small">${escapeHtml(sc.kind.toUpperCase())} · ${escapeHtml(sc.status.toUpperCase())}${sc.statesExplored !== undefined ? ` · ${sc.statesExplored} states` : ""}</span>
        </div>
        ${sc.summary ? `<p class="small" style="margin:6px 0;">${escapeHtml(sc.summary)}</p>` : ""}
        ${imgDataUrl ? `<img src="${imgDataUrl}" alt="${escapeHtml(sc.title)}" style="display:block;max-width:100%;max-height:260px;object-fit:contain;margin-top:6px;border-radius:6px;" />` : ""}
        ${sc.mermaid ? `<pre style="margin:8px 0 0;padding:8px;overflow-x:auto;font-size:11px;border-radius:6px;background:var(--surface);"><code>${escapeHtml(sc.mermaid)}</code></pre>` : ""}
        ${invHtml}
        ${bugsHtml}
        ${sc.bounds || sc.omissions ? `<p class="muted small" style="margin:6px 0 0;">${escapeHtml([sc.bounds ? `Bounds: ${sc.bounds}` : "", sc.omissions ? `Omissions: ${sc.omissions}` : ""].filter(Boolean).join(" · "))}</p>` : ""}
      </div>`;
    })
    .join("");
  const checksRows = v.checks
    .map(
      (c) => `<tr>
        <td><strong>${escapeHtml(c.status.toUpperCase())}</strong></td>
        <td>${escapeHtml(c.name)}</td>
        <td>${escapeHtml(c.scope)} / ${escapeHtml(c.env)}</td>
        <td>${escapeHtml(c.actual || c.expected || "")}</td>
      </tr>`,
    )
    .join("");
  const tablesHtml = v.tables
    .map(
      (t) => `<div style="margin-top:10px;">
        <div class="small" style="font-weight:600;margin-bottom:4px;">${escapeHtml(t.title)}</div>
        <table style="width:100%;border-collapse:collapse;font-size:12px;">
          <thead><tr>${t.columns.map((col) => `<th style="text-align:left;padding:4px 6px;border-bottom:1px solid var(--border);">${escapeHtml(col)}</th>`).join("")}</tr></thead>
          <tbody>${t.rows.map((r) => `<tr>${t.columns.map((_, i) => `<td style="padding:4px 6px;border-bottom:1px solid var(--border);">${escapeHtml(r[i] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody>
        </table>
      </div>`,
    )
    .join("");
  const shotsHtml = v.screenshots
    .map((s) => {
      const p = getProofScreenshotPath(s.item);
      const dataUrl = p ? proofDataUrls[p] : undefined;
      if (!dataUrl) return "";
      return `<figure style="margin:0;border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--surface);">
        <img src="${dataUrl}" alt="${escapeHtml(s.item.label)}" style="display:block;width:100%;max-height:180px;object-fit:contain;" />
        <figcaption class="small muted" style="padding:6px 8px;">${escapeHtml(s.item.label)}</figcaption>
      </figure>`;
    })
    .filter(Boolean)
    .join("");

  return `<section class="block card">
    <div class="row-between" style="margin-bottom:8px;">
      <h2>Verification report (${escapeHtml(v.status)})</h2>
      <span class="muted small">${v.passCount} pass · ${v.failCount} fail · ${v.statecharts.length} statecharts · ${v.screenshots.length} screenshots</span>
    </div>
    ${v.summary ? `<p style="margin:0 0 10px 0;">${escapeHtml(v.summary)}</p>` : ""}
    ${statechartsHtml}
    ${
      v.checks.length > 0
        ? `<table style="width:100%;border-collapse:collapse;font-size:12px;margin-top:10px;">
            <thead><tr>
              <th style="text-align:left;padding:4px 6px;border-bottom:1px solid var(--border);">Status</th>
              <th style="text-align:left;padding:4px 6px;border-bottom:1px solid var(--border);">Check</th>
              <th style="text-align:left;padding:4px 6px;border-bottom:1px solid var(--border);">Scope / Env</th>
              <th style="text-align:left;padding:4px 6px;border-bottom:1px solid var(--border);">Result</th>
            </tr></thead>
            <tbody>${checksRows}</tbody>
          </table>`
        : ""
    }
    ${tablesHtml}
    ${shotsHtml ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px;margin-top:10px;">${shotsHtml}</div>` : ""}
  </section>`;
}

export function renderBriefHtml(params: {
  branch: BranchBrief | null;
  repo: RepoBaseline | null;
  git: GitBriefState;
  proofDataUrls?: Record<string, string>;
}): string {
  const { branch, repo, git, proofDataUrls = {} } = params;
  const summary = summarizeBranchBrief(branch, Boolean(repo), git);
  const pageTitle = branch
    ? `${branch.title} (${branch.branch}) - Shared Brief`
    : repo
      ? `${repo.repoName} - Shared Brief`
      : "Shared Brief";

  const decisionsById = new Map<string, Decision>();
  const decisionsByNode = new Map<string, string[]>();
  const branchNodesById = new Map<string, ArchitectureNode>();
  const questionNodes = new Set<string>();

  if (branch) {
    for (const node of branch.architecture.nodes) {
      branchNodesById.set(node.id, node);
    }
    for (const dec of branch.decisions) {
      decisionsById.set(dec.id, dec);
      if (dec.status === "superseded") continue;
      for (const nodeId of dec.affectsNodes) {
        const list = decisionsByNode.get(nodeId) ?? [];
        list.push(dec.id);
        decisionsByNode.set(nodeId, list);
      }
    }
    for (const q of branch.questions) {
      if (q.status === "open") {
        for (const nodeId of q.affectedNodeIds) {
          questionNodes.add(nodeId);
        }
      }
    }
  }

  const openQuestions = branch ? branch.questions.filter((q) => q.status === "open") : [];
  const closedQuestions = branch ? branch.questions.filter((q) => q.status !== "open") : [];

  const provenanceLine = branch
    ? `Updated ${formatTimestamp(branch.updatedAt)}${
        branch.updatedByAgentTitle ? ` by ${branch.updatedByAgentTitle}` : ""
      }${branch.lastVerifiedCommit ? ` · verified ${branch.lastVerifiedCommit.slice(0, 7)}` : ""}`
    : "";

  const branchContent = branch
    ? `
    <div class="header-strip">
      <div class="row-between">
        <h1>${escapeHtml(branch.title)}</h1>
        <div class="chip-row">
          ${summary.openQuestions > 0 ? `<span class="pill pill-needs_call">${summary.openQuestions} open</span>` : ""}
          ${summary.needsCallDecisions > 0 ? `<span class="pill pill-needs_call">${summary.needsCallDecisions} call</span>` : ""}
          ${summary.driftedDecisions > 0 ? `<span class="pill pill-drifted">${summary.driftedDecisions} drift</span>` : ""}
          ${typeof summary.completionPercent === "number" ? `<span class="pill pill-built">${summary.completionPercent}% complete</span>` : ""}
          <span class="pill pill-built">${summary.builtDecisions}/${summary.totalActiveDecisions} built</span>
          ${git.commitsSinceUpdate > 0 ? `<span class="pill pill-needs_call">${git.commitsSinceUpdate} commits behind</span>` : ""}
          ${git.dirtyFilesCount > 0 ? `<span class="pill pill-needs_call">${git.dirtyFilesCount} uncommitted</span>` : ""}
        </div>
      </div>
      <p class="muted">${escapeHtml(branch.summary)}</p>
      <p class="muted small">${escapeHtml(provenanceLine)}</p>
      ${
        git.branchMismatch
          ? `<p class="danger small"><strong>Branch mismatch:</strong> Brief is for ${escapeHtml(branch.branch)}, HEAD is on ${escapeHtml(git.branch ?? "unknown")}.</p>`
          : ""
      }
    </div>

    ${
      openQuestions.length > 0
        ? `<section class="block stack">
            ${openQuestions.map((q, idx) => renderQuestionAccordion(q, decisionsById, idx === 0)).join("")}
          </section>`
        : ""
    }

    ${renderVerificationReportHtml(branch, proofDataUrls)}

    ${renderLatestUpdates(branch.updates ?? [])}

    ${
      (branch.results?.length ?? 0) > 0
        ? `<section class="block card">
            <h2 style="margin-bottom:8px;">Key results &amp; findings</h2>
            ${renderResultCardsHtml(branch.results ?? [])}
          </section>`
        : ""
    }

    ${(branch.visuals?.length ?? 0) > 0 ? renderVisualsHtml(branch.visuals ?? []) : ""}

    <section class="block card">
      <div class="row-between" style="margin-bottom:8px">
        <h2>Architecture &amp; Parts</h2>
        <span class="muted small">Click or press Enter on any box to inspect and filter</span>
      </div>
      ${renderSvgDiagram(branch.architecture, "branch", decisionsByNode, questionNodes)}
      ${renderArchitectureAccordionList(branch.architecture, decisionsByNode, proofDataUrls)}
    </section>

    <section class="block">
      <div class="row-between" style="margin-bottom:8px">
        <h2>Decisions (${branch.decisions.length})</h2>
        <div class="chip-row">
          <button class="filter-btn active" data-filter="all">All</button>
          <button class="filter-btn" data-filter="needs_call">Needs call</button>
          <button class="filter-btn" data-filter="drifted">Drifted</button>
          <button class="filter-btn" data-filter="agreed">Agreed</button>
          <button class="filter-btn" data-filter="built">Built</button>
          <button class="filter-btn" id="clear-node-filter" style="display:none">Clear filter ×</button>
        </div>
      </div>
      <div class="stack" id="decisions-list">
        ${branch.decisions.map((d) => renderDecisionRow(d, branchNodesById, proofDataUrls)).join("")}
      </div>
    </section>

    ${
      branch.nonGoals.length > 0
        ? `<details class="drawer">
            <summary>Out of scope (${branch.nonGoals.length})</summary>
            <ul>${branch.nonGoals.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
          </details>`
        : ""
    }

    ${
      closedQuestions.length > 0
        ? `<details class="drawer">
            <summary>Past questions (${closedQuestions.length})</summary>
            <div class="stack" style="margin-top:8px">
              ${closedQuestions.map((q) => renderQuestionAccordion(q, decisionsById, false)).join("")}
            </div>
          </details>`
        : ""
    }
  `
    : `<div class="card"><h1>No branch brief yet</h1><p class="muted">Finish a grill-me session or ask the agent to sync this branch.</p></div>`;

  const repoContent = repo
    ? `
    <div class="header-strip">
      <h1>${escapeHtml(repo.repoName)}</h1>
      <p class="muted">${escapeHtml(repo.summary)}</p>
      <p class="muted small">Updated ${escapeHtml(formatTimestamp(repo.updatedAt))}${
        repo.updatedByAgentTitle ? ` by ${escapeHtml(repo.updatedByAgentTitle)}` : ""
      }</p>
    </div>
    <section class="block card">
      <h2 style="margin-bottom:8px">System diagram</h2>
      ${renderSvgDiagram(repo.architecture, "repo", new Map(), new Set())}
    </section>
    ${
      repo.invariants.length > 0
        ? `<details class="drawer">
            <summary>Repo rules (${repo.invariants.length})</summary>
            <div class="stack" style="margin-top:8px">
              ${repo.invariants
                .map(
                  (inv) => `<div class="mini-item"><strong>${escapeHtml(inv.id)}: ${escapeHtml(inv.title)}</strong><p class="muted small">${escapeHtml(inv.detail)}</p></div>`,
                )
                .join("")}
            </div>
          </details>`
        : ""
    }
    ${
      repo.glossary.length > 0
        ? `<details class="drawer">
            <summary>Terms (${repo.glossary.length})</summary>
            <div class="stack" style="margin-top:8px">
              ${repo.glossary
                .map(
                  (g) => `<div class="mini-item"><strong>${escapeHtml(g.term)}</strong><p class="muted small">${escapeHtml(g.meaning)}</p></div>`,
                )
                .join("")}
            </div>
          </details>`
        : ""
    }
  `
    : `<div class="card"><h1>No repo baseline yet</h1><p class="muted">Ask an agent to build the repo map once.</p></div>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(pageTitle)}</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #0f1115;
      --surface: #171a21;
      --surface2: #1f242e;
      --border: #2c3342;
      --fg: #eef1f6;
      --muted: #98a2b3;
      --accent: #6aa6ff;
      --ok: #38c172;
      --warn: #f59e0b;
      --danger: #f05252;
      --font: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #f6f7f9;
        --surface: #ffffff;
        --surface2: #eef1f5;
        --border: #d8dee8;
        --fg: #121722;
        --muted: #526074;
        --accent: #1d64d8;
        --ok: #15803d;
        --warn: #b45309;
        --danger: #b91c1c;
      }
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: var(--font); background: var(--bg); color: var(--fg); line-height: 1.45; }
    .shell { max-width: 1020px; margin: 0 auto; padding: 16px 18px 48px; }
    .topbar { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 14px; }
    .tabs, .chip-row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
    .tab-btn, .filter-btn {
      appearance: none; border: 1px solid var(--border); background: var(--surface); color: var(--fg);
      padding: 5px 11px; border-radius: 999px; font: inherit; font-size: 12px; font-weight: 600; cursor: pointer;
    }
    .tab-btn.active, .filter-btn.active { background: var(--accent); border-color: var(--accent); color: #fff; }
    h1 { margin: 0; font-size: 20px; }
    h2 { margin: 0; font-size: 14px; }
    p { margin: 4px 0; }
    code { font-family: var(--mono); font-size: 11px; background: var(--surface2); padding: 2px 5px; border-radius: 4px; }
    .mono { font-family: var(--mono); font-size: 12px; font-weight: 700; }
    .muted { color: var(--muted); }
    .small { font-size: 12px; }
    .accent { color: var(--accent); }
    .ok { color: var(--ok); }
    .warn { color: var(--warn); }
    .danger { color: var(--danger); }
    .header-strip { margin-bottom: 14px; }
    .block { margin-bottom: 14px; }
    .card { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 14px; }
    .row-between { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
    .row-left { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .stack { display: flex; flex-direction: column; gap: 6px; }
    .diagram-wrap { overflow-x: auto; }
    .arch-svg { display: block; min-width: 520px; }
    .svg-layer { fill: var(--muted); font-size: 10px; font-weight: 700; letter-spacing: 0.06em; }
    .svg-node { cursor: pointer; outline: none; }
    .svg-node:focus rect, .svg-node.selected rect { stroke: var(--accent); stroke-width: 3; }
    .svg-node-title { fill: var(--fg); font-size: 12px; font-weight: 700; }
    .svg-node-sub { fill: var(--muted); font-size: 10px; }
    .svg-edge-label { fill: var(--muted); font-size: 10px; }
    .node-inspector {
      margin-top: 10px; background: var(--surface2); border: 1px solid var(--accent);
      border-radius: 8px; padding: 10px 12px; font-size: 13px;
    }
    .dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
    .dot-built { background: var(--ok); }
    .dot-agreed { background: var(--accent); }
    .dot-needs_call, .dot-warn { background: var(--warn); }
    .dot-drifted { background: var(--danger); }
    .dot-superseded { background: var(--muted); }
    .pill { font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border); white-space: nowrap; }
    .pill-built { color: var(--ok); border-color: var(--ok); }
    .pill-agreed { color: var(--accent); border-color: var(--accent); }
    .pill-needs_call { color: var(--warn); border-color: var(--warn); }
    .pill-drifted { color: var(--danger); border-color: var(--danger); }
    .pill-superseded { color: var(--muted); }
    .chip { font-size: 11px; background: var(--surface2); border: 1px solid var(--border); padding: 2px 7px; border-radius: 6px; color: var(--muted); }
    .dec-row, .q-acc {
      background: var(--surface); border: 1px solid var(--border); border-radius: 10px; overflow: hidden;
    }
    .q-open { border-color: var(--warn); }
    .dec-drifted { border-color: var(--danger); }
    .dec-needs_call { border-color: var(--warn); }
    .acc-sum {
      list-style: none; cursor: pointer; padding: 9px 12px;
      display: flex; justify-content: space-between; align-items: center; gap: 10px;
    }
    .acc-sum::-webkit-details-marker { display: none; }
    .dec-title { font-size: 13px; font-weight: 600; }
    .acc-body { border-top: 1px solid var(--border); padding: 10px 12px; background: var(--bg); font-size: 13px; }
    .proof-list { margin-top: 8px; display: flex; flex-direction: column; gap: 4px; }
    .shot-grid { margin-top: 8px; display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 8px; }
    .shot-card { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
    .shot-img { display: block; width: 100%; height: 150px; object-fit: contain; background: var(--surface2); cursor: zoom-in; }
    .shot-missing { height: 90px; display: flex; align-items: center; justify-content: center; background: var(--surface2); color: var(--warn); font-size: 12px; }
    .shot-cap { padding: 7px 9px; border-top: 1px solid var(--border); display: flex; flex-direction: column; gap: 3px; }
    .shot-path { font-size: 10px; word-break: break-all; }
    .update-row { border-top: 1px solid var(--border); padding-top: 6px; }
    .lightbox { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.78); display: flex; align-items: center; justify-content: center; padding: 24px; z-index: 1000; }
    .lightbox[hidden] { display: none; }
    .lightbox-inner { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 14px; max-width: 960px; max-height: 90vh; overflow: auto; }
    .lightbox-inner img { max-width: 100%; max-height: 74vh; display: block; margin: 8px auto; }
    .opt-list { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
    .opt { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 9px 10px; }
    .opt-rec { border-color: var(--accent); }
    .inline-peek { margin: 6px 0; background: var(--surface); border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; font-size: 12px; }
    .inline-peek summary { cursor: pointer; font-weight: 600; }
    .drawer { margin-bottom: 10px; font-size: 13px; color: var(--muted); }
    .drawer > summary { cursor: pointer; font-weight: 600; }
    .mini-item { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; color: var(--fg); }
    .view-pane[hidden] { display: none; }
  </style>
</head>
<body>
  <div class="shell">
    <header class="topbar">
      <div class="tabs" role="tablist">
        <button class="tab-btn active" data-view="branch" role="tab" aria-selected="true">Branch</button>
        <button class="tab-btn" data-view="repo" role="tab" aria-selected="false">Repo</button>
      </div>
      <span class="muted small">Common language: agents assume you know this page, never chat updates.</span>
    </header>
    <main id="view-branch" class="view-pane">${branchContent}</main>
    <main id="view-repo" class="view-pane" hidden>${repoContent}</main>
  </div>
  <div id="proof-lightbox" class="lightbox" hidden>
    <div class="lightbox-inner">
      <div class="row-between">
        <strong id="lightbox-title"></strong>
        <button class="filter-btn" id="lightbox-close">Close</button>
      </div>
      <img id="lightbox-img" alt="" />
      <p id="lightbox-detail" class="muted small"></p>
    </div>
  </div>
  <script>
    (function () {
      const tabBtns = document.querySelectorAll(".tab-btn");
      const panes = { branch: document.getElementById("view-branch"), repo: document.getElementById("view-repo") };
      tabBtns.forEach((btn) => {
        btn.addEventListener("click", () => {
          const target = btn.getAttribute("data-view");
          tabBtns.forEach((b) => b.classList.toggle("active", b.getAttribute("data-view") === target));
          Object.entries(panes).forEach(([k, el]) => { if (el) el.hidden = k !== target; });
        });
      });

      let statusFilter = "all";
      let nodeFilter = null;
      const clearBtn = document.getElementById("clear-node-filter");

      function applyFilters() {
        document.querySelectorAll("#decisions-list .dec-row").forEach((row) => {
          const st = row.getAttribute("data-status") || "";
          const nodes = (row.getAttribute("data-nodes") || "").split(",").filter(Boolean);
          const stOk = statusFilter === "all" || st === statusFilter;
          const nodeOk = !nodeFilter || nodes.includes(nodeFilter);
          row.style.display = stOk && nodeOk ? "" : "none";
        });
        if (clearBtn) clearBtn.style.display = nodeFilter ? "" : "none";
      }

      document.querySelectorAll(".filter-btn[data-filter]").forEach((btn) => {
        btn.addEventListener("click", () => {
          statusFilter = btn.getAttribute("data-filter") || "all";
          document.querySelectorAll(".filter-btn[data-filter]").forEach((b) => b.classList.toggle("active", b === btn));
          applyFilters();
        });
      });

      function renderInspectorContent(container, node) {
        container.textContent = "";
        const head = document.createElement("div");
        const title = document.createElement("strong");
        title.textContent = node.label;
        const status = document.createElement("span");
        status.className = "muted small";
        status.textContent = " (" + node.status + ")";
        head.appendChild(title);
        head.appendChild(status);
        container.appendChild(head);

        const role = document.createElement("p");
        role.textContent = node.role;
        container.appendChild(role);

        if (Array.isArray(node.files) && node.files.length > 0) {
          const row = document.createElement("div");
          row.className = "chip-row";
          node.files.forEach((file) => {
            const code = document.createElement("code");
            code.textContent = file;
            row.appendChild(code);
          });
          container.appendChild(row);
        }
      }

      function setupInspector(section) {
        const dataEl = document.getElementById("nodes-data-" + section);
        const inspector = document.getElementById("inspector-" + section);
        if (!dataEl || !inspector) return;
        let nodes = [];
        try { nodes = JSON.parse(dataEl.textContent || "[]"); } catch { return; }
        const byId = new Map(nodes.map((n) => [n.id, n]));

        function toggleNode(el) {
          const id = el.getAttribute("data-node-id");
          const active = el.classList.contains("selected");
          document.querySelectorAll('.svg-node[data-section="' + section + '"]').forEach((n) => n.classList.remove("selected"));
          if (active) {
            inspector.hidden = true;
            if (section === "branch") { nodeFilter = null; applyFilters(); }
            return;
          }
          el.classList.add("selected");
          const node = byId.get(id);
          if (node) {
            renderInspectorContent(inspector, node);
            inspector.hidden = false;
          }
          if (section === "branch") { nodeFilter = id; applyFilters(); }
        }

        document.querySelectorAll('.svg-node[data-section="' + section + '"]').forEach((el) => {
          el.addEventListener("click", () => toggleNode(el));
          el.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              toggleNode(el);
            }
          });
        });
      }
      setupInspector("branch");
      setupInspector("repo");

      if (clearBtn) {
        clearBtn.addEventListener("click", () => {
          nodeFilter = null;
          document.querySelectorAll('.svg-node[data-section="branch"]').forEach((n) => n.classList.remove("selected"));
          const insp = document.getElementById("inspector-branch");
          if (insp) insp.hidden = true;
          applyFilters();
        });
      }

      const lightbox = document.getElementById("proof-lightbox");
      const lbImg = document.getElementById("lightbox-img");
      const lbTitle = document.getElementById("lightbox-title");
      const lbDetail = document.getElementById("lightbox-detail");
      const lbClose = document.getElementById("lightbox-close");

      if (lightbox && lbImg && lbTitle && lbDetail) {
        document.querySelectorAll(".shot-img").forEach((img) => {
          img.addEventListener("click", () => {
            lbImg.setAttribute("src", img.getAttribute("src") || "");
            lbTitle.textContent = img.getAttribute("data-zoom-title") || "";
            lbDetail.textContent = img.getAttribute("data-zoom-detail") || "";
            lightbox.hidden = false;
          });
        });
        const closeLightbox = () => { lightbox.hidden = true; };
        if (lbClose) lbClose.addEventListener("click", closeLightbox);
        lightbox.addEventListener("click", (e) => { if (e.target === lightbox) closeLightbox(); });
        document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeLightbox(); });
      }
    })();
  </script>
</body>
</html>
`;
}
