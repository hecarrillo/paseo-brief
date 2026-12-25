import { execFile } from "node:child_process";
import { access, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  computeNodeProgress,
  computeVerificationSummary,
  getProofScreenshotPath,
  NODE_DELIVERY_LABEL,
  type BranchBrief,
  type Decision,
  type ProofItem,
  type ResultCard,
  type VerificationCheck,
  type VerificationReportStatus,
  type VerificationStatechart,
  type VerificationTable,
} from "../shared/schema";
import { publishExportedReport } from "./report-server";

const execFileAsync = promisify(execFile);

const RUNTIME_PROOF_SCOPES = new Set(["e2e", "live", "integration", "db"]);

/**
 * Matches internal engineering checks (unit tests, typecheck, lint, compile, schema scripts)
 * that do not prove user-facing end-to-end behavior in a stakeholder report.
 */
const INTERNAL_SCRIPT_CHECK_RE =
  /\b(?:type-?check|typescript|tsc\b|eslint|lint(?:ing)?|prettier|unit\s+tests?|jest|vitest|pytest|rspec|mocha|schema\s+budget|validation\s+suite|guard\s+suite|static\s+analysis|compile|build\s+check|bundle\s+check|npm\s+run\s+(?:lint|build|typecheck|test))\b/i;

export interface PrintableScreenshotEntry {
  title: string;
  detail?: string;
  imagePath: string;
  dataUrl: string | null;
  capturedAt?: string;
  sourceLabel: string;
  checkStatus?: VerificationCheck["status"] | "unlinked";
  scope?: VerificationCheck["scope"];
  env?: string;
  checkName?: string;
  expected?: string;
  actual?: string;
}

export interface PrintablePartSummary {
  label: string;
  role: string;
  deliveryLabel: string;
  completionPercent: number;
  verifiedSummary?: string;
}

export interface StakeholderProofBundle {
  status: VerificationReportStatus;
  executiveSummary: string;
  impactSummary?: string;
  releaseBlurb?: string;
  screenshots: PrintableScreenshotEntry[];
  proofChecks: VerificationCheck[];
  excludedChecksCount: number;
  tables: VerificationTable[];
  outcomes: ResultCard[];
  statecharts: VerificationStatechart[];
  deliveredParts: PrintablePartSummary[];
  lockedDecisions: Decision[];
  provenActiveParts: number;
  totalActiveParts: number;
}

/**
 * Returns true if a verification check is a real end-to-end / runtime proof suitable for
 * a stakeholder completion report (excludes unit tests, build/typecheck/lint scripts,
 * manual checklists, and internal script runners).
 */
export function isStakeholderProofCheck(check: VerificationCheck): boolean {
  if (check.screenshotPath?.trim()) {
    // Any check backed by a visual screenshot proof is kept unless explicitly skipped.
    return check.status !== "skipped";
  }
  if (!RUNTIME_PROOF_SCOPES.has(check.scope)) {
    return false;
  }
  if (INTERNAL_SCRIPT_CHECK_RE.test(check.name)) {
    return false;
  }
  if (
    check.command &&
    INTERNAL_SCRIPT_CHECK_RE.test(check.command) &&
    check.scope !== "e2e" &&
    check.scope !== "live"
  ) {
    return false;
  }
  return check.status !== "skipped";
}

function isStakeholderResultCard(card: ResultCard): boolean {
  const combined = `${card.title} ${card.summary}`;
  if (
    INTERNAL_SCRIPT_CHECK_RE.test(card.title) &&
    !/\b(?:e2e|live|end-to-end|production|staging|dev|user|latency|ms|throughput|conversion|accuracy)\b/i.test(
      combined,
    )
  ) {
    return false;
  }
  return true;
}

export type ProofDataUrlLookup = ReadonlyMap<string, string> | Readonly<Record<string, string>>;

function lookupProofDataUrl(lookup: ProofDataUrlLookup, key: string): string | null {
  if (lookup instanceof Map) {
    return lookup.get(key) ?? null;
  }
  const rec = lookup as Readonly<Record<string, string>>;
  return typeof rec[key] === "string" ? rec[key] : null;
}

export function buildStakeholderProofBundle(
  branch: BranchBrief,
  proofDataUrls: ProofDataUrlLookup,
): StakeholderProofBundle {
  const summary = computeVerificationSummary(branch);

  const proofChecks: VerificationCheck[] = [];
  let excludedChecksCount = 0;
  for (const chk of summary.checks) {
    if (isStakeholderProofCheck(chk)) {
      proofChecks.push(chk);
    } else {
      excludedChecksCount += 1;
    }
  }

  // Index all checks by screenshot path (and basename) so every screenshot shows its exact verdict.
  const checkByExactPath = new Map<string, VerificationCheck>();
  const checkByBasename = new Map<string, VerificationCheck>();
  const checksByPart = new Map<string, VerificationCheck[]>();
  for (const chk of proofChecks) {
    if (chk.partId) {
      const list = checksByPart.get(chk.partId) ?? [];
      list.push(chk);
      checksByPart.set(chk.partId, list);
    }
    const raw = chk.screenshotPath?.trim();
    if (!raw) continue;
    checkByExactPath.set(raw, chk);
    const base = raw.split("/").pop();
    if (base && !checkByBasename.has(base)) {
      checkByBasename.set(base, chk);
    }
  }

  const pickPartCheck = (partId?: string): VerificationCheck | undefined => {
    if (!partId) return undefined;
    const list = checksByPart.get(partId) ?? [];
    if (list.length === 0) return undefined;
    return (
      list.find((c) => c.status === "fail") ??
      list.find((c) => c.status === "warn") ??
      list.find((c) => c.status === "pass" && (c.scope === "e2e" || c.scope === "live")) ??
      list.find((c) => c.status === "pass") ??
      list[0]
    );
  };

  const screenshots: PrintableScreenshotEntry[] = [];
  for (const entry of summary.screenshots) {
    const imgPath = getProofScreenshotPath(entry.item);
    if (!imgPath) continue;
    if (entry.item.imageVerifiedExists === false) continue;
    const base = imgPath.split("/").pop();
    const matched =
      checkByExactPath.get(imgPath) ??
      (base ? checkByBasename.get(base) : undefined) ??
      pickPartCheck(entry.partId);

    screenshots.push({
      title: entry.item.label,
      detail: entry.item.detail,
      imagePath: imgPath,
      dataUrl: lookupProofDataUrl(proofDataUrls, imgPath),
      capturedAt: matched?.ranAt ?? entry.item.capturedAt,
      sourceLabel: entry.sourceLabel,
      checkStatus: matched ? matched.status : "unlinked",
      scope: matched?.scope,
      env: matched?.env,
      checkName: matched?.name,
      expected: matched?.expected,
      actual: matched?.actual,
    });
  }

  const decisionsByNode = new Map<string, Decision[]>();
  const lockedDecisions: Decision[] = [];
  for (const dec of branch.decisions) {
    if (dec.status === "superseded") continue;
    lockedDecisions.push(dec);
    for (const nid of dec.affectsNodes) {
      const list = decisionsByNode.get(nid) ?? [];
      list.push(dec);
      decisionsByNode.set(nid, list);
    }
  }

  const branchDone = branch.stage === "done";
  const deliveredParts: PrintablePartSummary[] = [];
  for (const node of branch.architecture.nodes) {
    const progress = computeNodeProgress(node, decisionsByNode.get(node.id) ?? [], { branchDone });
    if (!progress.isActivePart) continue;
    const pct = progress.completionPercent ?? 0;
    const deliveryLabel =
      progress.deliveryLabel ??
      (node.deliveryStage ? NODE_DELIVERY_LABEL[node.deliveryStage] : `${pct}%`);
    deliveredParts.push({
      label: node.label,
      role: node.role,
      deliveryLabel,
      completionPercent: pct,
      verifiedSummary: progress.verifiedSummary ?? undefined,
    });
  }

  const outcomes = branch.results.filter(isStakeholderResultCard);
  const executiveSummary =
    branch.releaseBlurb?.trim() ||
    summary.summary ||
    branch.impactSummary?.trim() ||
    branch.summary;

  return {
    status: summary.status,
    executiveSummary,
    impactSummary:
      branch.impactSummary?.trim() && branch.impactSummary.trim() !== executiveSummary
        ? branch.impactSummary.trim()
        : undefined,
    releaseBlurb: branch.releaseBlurb?.trim() || undefined,
    screenshots,
    proofChecks,
    excludedChecksCount,
    tables: summary.tables,
    outcomes,
    statecharts: summary.statecharts,
    deliveredParts,
    lockedDecisions,
    provenActiveParts: summary.provenActiveParts,
    totalActiveParts: summary.totalActiveParts,
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatReadableDate(iso?: string): string {
  const date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) return iso ?? "";
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function verdictMeta(status: VerificationReportStatus): {
  label: string;
  bg: string;
  fg: string;
  border: string;
} {
  switch (status) {
    case "verified":
      return { label: "VERIFIED COMPLETE", bg: "#ecfdf5", fg: "#047857", border: "#6ee7b7" };
    case "partial":
      return { label: "PARTIALLY VERIFIED", bg: "#fffbeb", fg: "#b45309", border: "#fcd34d" };
    case "failed":
      return { label: "VERIFICATION FAILING", bg: "#fef2f2", fg: "#b91c1c", border: "#fca5a5" };
    default:
      return { label: "UNVERIFIED", bg: "#f8fafc", fg: "#475569", border: "#cbd5e1" };
  }
}

function scopeLabel(scope?: VerificationCheck["scope"]): string {
  switch (scope) {
    case "e2e":
      return "E2E";
    case "live":
      return "Live";
    case "integration":
      return "Integration";
    case "db":
      return "Database";
    default:
      return "Runtime";
  }
}

function screenshotVerdictBadge(shot: PrintableScreenshotEntry): {
  text: string;
  bg: string;
  fg: string;
  border: string;
} {
  const scope = shot.scope ? scopeLabel(shot.scope).toUpperCase() : "";
  const env = shot.env ? ` · ${shot.env}` : "";
  if (shot.checkStatus === "pass") {
    return {
      text: scope ? `✓ ${scope} VERIFIED${env}` : `✓ VERIFIED${env}`,
      bg: "#ecfdf5",
      fg: "#047857",
      border: "#6ee7b7",
    };
  }
  if (shot.checkStatus === "fail") {
    return {
      text: scope ? `✗ ${scope} FAILED${env}` : `✗ FAILED${env}`,
      bg: "#fef2f2",
      fg: "#b91c1c",
      border: "#fca5a5",
    };
  }
  if (shot.checkStatus === "warn") {
    return {
      text: scope ? `! ${scope} WARNING${env}` : `! WARNING${env}`,
      bg: "#fffbeb",
      fg: "#b45309",
      border: "#fcd34d",
    };
  }
  return {
    text: "VISUAL PROOF",
    bg: "#f1f5f9",
    fg: "#334155",
    border: "#cbd5e1",
  };
}

/** Renders a clean, light-mode, print-optimized standalone HTML document ready for PDF export. */
export function renderPrintableProofReportHtml(
  branch: BranchBrief,
  bundle: StakeholderProofBundle,
  generatedAtIso = new Date().toISOString(),
): string {
  const verdict = verdictMeta(bundle.status);
  const passCount = bundle.proofChecks.filter((c) => c.status === "pass").length;
  const failCount = bundle.proofChecks.filter((c) => c.status === "fail").length;
  const reportDate = formatReadableDate(generatedAtIso);
  const verifiedImages = bundle.screenshots.filter((s) => Boolean(s.dataUrl));

  const metricsHtml = [
    `<div class="metric"><div class="metric-val">${passCount}</div><div class="metric-lbl">E2E / Live Proofs Passed</div></div>`,
    `<div class="metric"><div class="metric-val">${verifiedImages.length}</div><div class="metric-lbl">Visual Proofs</div></div>`,
    bundle.totalActiveParts > 0
      ? `<div class="metric"><div class="metric-val">${bundle.provenActiveParts} / ${bundle.totalActiveParts}</div><div class="metric-lbl">Deliverables Proven</div></div>`
      : "",
    failCount > 0
      ? `<div class="metric metric-fail"><div class="metric-val">${failCount}</div><div class="metric-lbl">Open Failures</div></div>`
      : `<div class="metric"><div class="metric-val">0</div><div class="metric-lbl">Open Failures</div></div>`,
  ]
    .filter(Boolean)
    .join("");

  const screenshotsHtml =
    verifiedImages.length > 0
      ? `<section class="section">
          <h2>Visual Proof Walkthrough <span class="count">${verifiedImages.length}</span></h2>
          <div class="shot-list">
            ${verifiedImages
              .map((shot, idx) => {
                const badge = screenshotVerdictBadge(shot);
                const dateStr = shot.capturedAt ? formatReadableDate(shot.capturedAt) : "";
                return `<figure class="shot-card">
                  <div class="shot-header">
                    <div class="shot-title-wrap">
                      <span class="shot-num">${idx + 1}</span>
                      <span class="shot-title">${escapeHtml(shot.title)}</span>
                    </div>
                    <div class="shot-badges">
                      <span class="pill" style="background:${badge.bg};color:${badge.fg};border-color:${badge.border}">${escapeHtml(badge.text)}</span>
                      ${dateStr ? `<span class="meta">${escapeHtml(dateStr)}</span>` : ""}
                    </div>
                  </div>
                  <div class="shot-frame">
                    <img src="${shot.dataUrl}" alt="${escapeHtml(shot.title)}" />
                  </div>
                  ${
                    shot.actual || shot.expected || shot.detail
                      ? `<figcaption class="shot-caption">
                          ${shot.actual ? `<p class="cap-observed"><strong>Observed:</strong> ${escapeHtml(shot.actual)}</p>` : ""}
                          ${shot.expected ? `<p class="cap-muted"><strong>Expected:</strong> ${escapeHtml(shot.expected)}</p>` : ""}
                          ${shot.detail && shot.detail !== shot.actual && shot.detail !== shot.expected ? `<p class="cap-muted">${escapeHtml(shot.detail)}</p>` : ""}
                        </figcaption>`
                      : ""
                  }
                </figure>`;
              })
              .join("")}
          </div>
        </section>`
      : "";

  const checksHtml =
    bundle.proofChecks.length > 0
      ? `<section class="section">
          <h2>End-to-End &amp; Live Verification <span class="count">${bundle.proofChecks.length}</span></h2>
          <table class="data-table">
            <thead>
              <tr>
                <th style="width:28%">Verification</th>
                <th style="width:14%">Type / Env</th>
                <th style="width:11%">Status</th>
                <th>Observed Outcome</th>
              </tr>
            </thead>
            <tbody>
              ${bundle.proofChecks
                .map((chk) => {
                  const statusClass =
                    chk.status === "pass"
                      ? "status-pass"
                      : chk.status === "fail"
                        ? "status-fail"
                        : "status-warn";
                  const statusText =
                    chk.status === "pass"
                      ? "PASS"
                      : chk.status === "fail"
                        ? "FAIL"
                        : "WARN";
                  const outcome = chk.actual || chk.expected || "Verified";
                  return `<tr>
                    <td><strong>${escapeHtml(chk.name)}</strong></td>
                    <td>${escapeHtml(scopeLabel(chk.scope))} · ${escapeHtml(chk.env)}</td>
                    <td><span class="status-tag ${statusClass}">${statusText}</span></td>
                    <td>${escapeHtml(outcome)}${
                      chk.expected && chk.actual && chk.expected !== chk.actual
                        ? `<div class="sub-note">Expected: ${escapeHtml(chk.expected)}</div>`
                        : ""
                    }</td>
                  </tr>`;
                })
                .join("")}
            </tbody>
          </table>
        </section>`
      : "";

  const outcomesHtml =
    bundle.outcomes.length > 0
      ? `<section class="section">
          <h2>Key Results &amp; Benchmarks <span class="count">${bundle.outcomes.length}</span></h2>
          <div class="outcome-grid">
            ${bundle.outcomes
              .map(
                (card) => `<div class="outcome-card">
                  <div class="outcome-top">
                    <span class="outcome-title">${escapeHtml(card.title)}</span>
                    ${card.metric ? `<span class="outcome-metric">${escapeHtml(card.metric)}</span>` : ""}
                  </div>
                  <p class="outcome-summary">${escapeHtml(card.summary)}</p>
                  ${card.example ? `<p class="sub-note">${escapeHtml(card.example)}</p>` : ""}
                </div>`,
              )
              .join("")}
          </div>
        </section>`
      : "";

  const tablesHtml =
    bundle.tables.length > 0
      ? `<section class="section">
          <h2>Verification Metrics &amp; Comparisons</h2>
          ${bundle.tables
            .map(
              (tbl) => `<div class="table-block">
                <h3>${escapeHtml(tbl.title)}</h3>
                <table class="data-table">
                  <thead>
                    <tr>${tbl.columns.map((c) => `<th>${escapeHtml(c)}</th>`).join("")}</tr>
                  </thead>
                  <tbody>
                    ${tbl.rows
                      .map(
                        (row) =>
                          `<tr>${tbl.columns
                            .map((_, idx) => `<td>${escapeHtml(row[idx] ?? "")}</td>`)
                            .join("")}</tr>`,
                      )
                      .join("")}
                  </tbody>
                </table>
                ${tbl.note ? `<p class="sub-note">${escapeHtml(tbl.note)}</p>` : ""}
              </div>`,
            )
            .join("")}
        </section>`
      : "";

  const statechartsHtml =
    bundle.statecharts.length > 0
      ? `<section class="section">
          <h2>Formal State Verification <span class="count">${bundle.statecharts.length}</span></h2>
          ${bundle.statecharts
            .map((sc) => {
              const statusClass =
                sc.status === "pass" && sc.bugPaths.length === 0
                  ? "status-pass"
                  : sc.status === "fail" || sc.bugPaths.length > 0
                    ? "status-fail"
                    : "status-warn";
              const invHtml =
                sc.invariants.length > 0
                  ? `<ul class="inv-list">${sc.invariants
                      .map(
                        (inv) =>
                          `<li><span class="${inv.status === "pass" ? "inv-ok" : "inv-bad"}">${inv.status === "pass" ? "✓" : "✗"}</span> <strong>${escapeHtml(inv.name)}</strong>${inv.description ? ` — ${escapeHtml(inv.description)}` : ""}</li>`,
                      )
                      .join("")}</ul>`
                  : "";
              return `<div class="outcome-card">
                <div class="outcome-top">
                  <span class="outcome-title">${escapeHtml(sc.title)}</span>
                  <span class="status-tag ${statusClass}">${escapeHtml(sc.status.toUpperCase())}</span>
                </div>
                ${sc.summary ? `<p class="outcome-summary">${escapeHtml(sc.summary)}</p>` : ""}
                ${
                  typeof sc.statesExplored === "number"
                    ? `<p class="sub-note">${sc.statesExplored.toLocaleString()} states explored${sc.bounds ? ` · Bounds: ${escapeHtml(sc.bounds)}` : ""}</p>`
                    : ""
                }
                ${invHtml}
              </div>`;
            })
            .join("")}
        </section>`
      : "";

  const deliverablesHtml =
    bundle.deliveredParts.length > 0
      ? `<section class="section">
          <h2>Delivered Components <span class="count">${bundle.deliveredParts.length}</span></h2>
          <table class="data-table">
            <thead>
              <tr>
                <th style="width:24%">Component</th>
                <th style="width:16%">Status</th>
                <th>Verified Capability</th>
              </tr>
            </thead>
            <tbody>
              ${bundle.deliveredParts
                .map(
                  (part) => `<tr>
                    <td><strong>${escapeHtml(part.label)}</strong><div class="sub-note">${escapeHtml(part.role)}</div></td>
                    <td><span class="status-tag status-pass">${escapeHtml(part.deliveryLabel)}</span></td>
                    <td>${escapeHtml(part.verifiedSummary || part.role)}</td>
                  </tr>`,
                )
                .join("")}
            </tbody>
          </table>
        </section>`
      : "";

  const decisionsHtml =
    bundle.lockedDecisions.length > 0
      ? `<section class="section">
          <h2>Signed-Off Architectural Decisions <span class="count">${bundle.lockedDecisions.length}</span></h2>
          <div class="decision-list">
            ${bundle.lockedDecisions
              .map(
                (dec) => `<div class="decision-row">
                  <div class="decision-head">
                    <strong>${escapeHtml(dec.title)}</strong>
                    <span class="pill" style="background:${dec.status === "built" ? "#ecfdf5" : "#f1f5f9"};color:${dec.status === "built" ? "#047857" : "#334155"};border-color:${dec.status === "built" ? "#6ee7b7" : "#cbd5e1"}">${escapeHtml(dec.status.toUpperCase())}</span>
                  </div>
                  <p class="decision-body">${escapeHtml(dec.decision)}</p>
                </div>`,
              )
              .join("")}
          </div>
        </section>`
      : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(branch.title)} — Completion &amp; Proof Report</title>
  <style>
    @page {
      size: letter;
      margin: 0.5in 0.55in;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #0f172a;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Helvetica, Arial, sans-serif;
      font-size: 13px;
      line-height: 1.5;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .page {
      max-width: 820px;
      margin: 0 auto;
      padding: 24px 0 32px;
    }
    @media print {
      .page { max-width: 100%; padding: 0; }
      .no-print { display: none !important; }
    }
    .print-toolbar {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      margin-bottom: 16px;
    }
    .print-btn {
      background: #0f172a;
      color: #ffffff;
      border: 0;
      border-radius: 6px;
      padding: 8px 14px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .cover {
      border-bottom: 2px solid #0f172a;
      padding-bottom: 16px;
      margin-bottom: 20px;
      break-inside: avoid;
    }
    .cover-top {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      margin-bottom: 10px;
    }
    .eyebrow {
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #64748b;
      margin-bottom: 4px;
    }
    h1 {
      margin: 0;
      font-size: 24px;
      line-height: 1.2;
      font-weight: 800;
      color: #0f172a;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      padding: 3px 9px;
      border-radius: 999px;
      border: 1px solid #cbd5e1;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.04em;
      white-space: nowrap;
    }
    .verdict-pill {
      padding: 5px 12px;
      font-size: 11px;
    }
    .exec-summary {
      margin: 8px 0 0;
      font-size: 14px;
      line-height: 1.55;
      color: #1e293b;
    }
    .impact-note {
      margin: 6px 0 0;
      font-size: 12.5px;
      color: #475569;
    }
    .metrics {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
      margin-top: 16px;
    }
    .metric {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 10px 12px;
    }
    .metric-fail {
      background: #fef2f2;
      border-color: #fca5a5;
    }
    .metric-val {
      font-size: 20px;
      font-weight: 800;
      color: #0f172a;
      line-height: 1.15;
    }
    .metric-lbl {
      font-size: 11px;
      color: #64748b;
      margin-top: 2px;
    }
    .section {
      margin-top: 22px;
    }
    h2 {
      margin: 0 0 12px;
      font-size: 14px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #334155;
      border-bottom: 1px solid #e2e8f0;
      padding-bottom: 5px;
      break-after: avoid;
    }
    h3 {
      margin: 0 0 8px;
      font-size: 13px;
      font-weight: 700;
      color: #0f172a;
      break-after: avoid;
    }
    .count {
      display: inline-block;
      margin-left: 6px;
      padding: 1px 7px;
      border-radius: 999px;
      background: #f1f5f9;
      color: #475569;
      font-size: 11px;
      font-weight: 600;
    }
    .shot-list {
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .shot-card {
      margin: 0;
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      overflow: hidden;
      background: #ffffff;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .shot-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      padding: 10px 14px;
      background: #f8fafc;
      border-bottom: 1px solid #e2e8f0;
    }
    .shot-title-wrap {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .shot-num {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 20px;
      border-radius: 999px;
      background: #0f172a;
      color: #ffffff;
      font-size: 11px;
      font-weight: 700;
      flex-shrink: 0;
    }
    .shot-title {
      font-size: 13px;
      font-weight: 700;
      color: #0f172a;
    }
    .shot-badges {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .shot-frame {
      padding: 12px;
      background: #f1f5f9;
      text-align: center;
    }
    .shot-frame img {
      display: block;
      margin: 0 auto;
      max-width: 100%;
      max-height: 460px;
      width: auto;
      height: auto;
      border-radius: 6px;
      border: 1px solid #cbd5e1;
      background: #ffffff;
    }
    .shot-caption {
      padding: 10px 14px;
      border-top: 1px solid #e2e8f0;
      background: #ffffff;
    }
    .shot-caption p { margin: 0 0 4px; }
    .shot-caption p:last-child { margin-bottom: 0; }
    .cap-observed { font-size: 12.5px; color: #0f172a; }
    .cap-muted { font-size: 11.5px; color: #475569; }
    .data-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
    }
    .data-table th {
      text-align: left;
      padding: 7px 10px;
      background: #f8fafc;
      color: #475569;
      font-size: 11px;
      font-weight: 700;
      border-top: 1px solid #cbd5e1;
      border-bottom: 1px solid #cbd5e1;
    }
    .data-table td {
      padding: 8px 10px;
      border-bottom: 1px solid #e2e8f0;
      vertical-align: top;
      color: #0f172a;
    }
    .data-table tr {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .status-tag {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 4px;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.03em;
      white-space: nowrap;
    }
    .status-pass { background: #ecfdf5; color: #047857; border: 1px solid #6ee7b7; }
    .status-fail { background: #fef2f2; color: #b91c1c; border: 1px solid #fca5a5; }
    .status-warn { background: #fffbeb; color: #b45309; border: 1px solid #fcd34d; }
    .outcome-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    .outcome-card {
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 10px 12px;
      background: #f8fafc;
      break-inside: avoid;
      page-break-inside: avoid;
      margin-bottom: 8px;
    }
    .outcome-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin-bottom: 4px;
    }
    .outcome-title { font-weight: 700; color: #0f172a; font-size: 12.5px; }
    .outcome-metric {
      font-size: 11px;
      font-weight: 700;
      color: #047857;
      background: #ecfdf5;
      border: 1px solid #a7f3d0;
      border-radius: 999px;
      padding: 1px 8px;
      white-space: nowrap;
    }
    .outcome-summary { margin: 0; font-size: 12px; color: #334155; }
    .sub-note { font-size: 11px; color: #64748b; margin-top: 3px; }
    .table-block { margin-bottom: 14px; break-inside: avoid; }
    .inv-list { margin: 6px 0 0; padding-left: 16px; font-size: 11.5px; color: #334155; }
    .inv-ok { color: #047857; font-weight: 700; }
    .inv-bad { color: #b91c1c; font-weight: 700; }
    .decision-list { display: flex; flex-direction: column; gap: 8px; }
    .decision-row {
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 9px 12px;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .decision-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin-bottom: 3px;
    }
    .decision-body { margin: 0; font-size: 12px; color: #334155; }
    .meta { font-size: 11px; color: #64748b; }
    .footer {
      margin-top: 28px;
      padding-top: 10px;
      border-top: 1px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      font-size: 10.5px;
      color: #64748b;
    }
  </style>
</head>
<body>
  <div class="page">
    <div class="print-toolbar no-print">
      <button class="print-btn" onclick="window.print()">Print / Save PDF</button>
    </div>

    <header class="cover">
      <div class="cover-top">
        <div>
          <div class="eyebrow">Completion &amp; Verification Proof Report · ${escapeHtml(reportDate)}</div>
          <h1>${escapeHtml(branch.title)}</h1>
        </div>
        <span class="pill verdict-pill" style="background:${verdict.bg};color:${verdict.fg};border-color:${verdict.border}">
          ${escapeHtml(verdict.label)}
        </span>
      </div>
      <p class="exec-summary">${escapeHtml(bundle.executiveSummary)}</p>
      ${bundle.impactSummary ? `<p class="impact-note">${escapeHtml(bundle.impactSummary)}</p>` : ""}
      <div class="metrics">${metricsHtml}</div>
    </header>

    ${screenshotsHtml}
    ${checksHtml}
    ${outcomesHtml}
    ${tablesHtml}
    ${statechartsHtml}
    ${deliverablesHtml}
    ${decisionsHtml}

    <footer class="footer">
      <span>${escapeHtml(branch.repoName)} · ${escapeHtml(branch.branch)}</span>
      <span>End-to-end verification report · Generated ${escapeHtml(reportDate)}</span>
    </footer>
  </div>
</body>
</html>`;
}

function slugifyFilename(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56);
  return cleaned || "proof-report";
}

async function fileIsExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    const info = await stat(filePath);
    return info.isFile();
  } catch {
    return false;
  }
}

export async function findChromiumExecutable(): Promise<string | null> {
  const candidates: string[] = [];
  if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Arc.app/Contents/MacOS/Arc",
    );
    // Check Playwright cached Chromium builds on macOS.
    const pwCache = path.join(os.homedir(), "Library", "Caches", "ms-playwright");
    try {
      const entries = await readdir(pwCache);
      for (const entry of entries.sort().reverse()) {
        if (!entry.startsWith("chromium-")) continue;
        candidates.push(
          path.join(
            pwCache,
            entry,
            "chrome-mac-arm64",
            "Google Chrome for Testing.app",
            "Contents",
            "MacOS",
            "Google Chrome for Testing",
          ),
          path.join(
            pwCache,
            entry,
            "chrome-mac-x64",
            "Google Chrome for Testing.app",
            "Contents",
            "MacOS",
            "Google Chrome for Testing",
          ),
          path.join(
            pwCache,
            entry,
            "chrome-mac",
            "Chromium.app",
            "Contents",
            "MacOS",
            "Chromium",
          ),
        );
      }
    } catch {
      // No Playwright cache.
    }
  } else if (process.platform === "linux") {
    candidates.push(
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
    );
  } else if (process.platform === "win32") {
    candidates.push(
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    );
  }

  for (const candidate of candidates) {
    if (await fileIsExecutable(candidate)) {
      return candidate;
    }
  }
  return null;
}

export interface ExportPdfReportResult {
  ok: boolean;
  fileName: string;
  pdfPath: string | null;
  pdfBase64: string | null;
  htmlPath: string;
  localUrl: string | null;
  tailscaleUrl: string | null;
  opened: boolean;
  includedScreenshots: number;
  includedChecks: number;
  excludedChecks: number;
  message: string;
}

const MAX_INLINE_PDF_BYTES = 25 * 1024 * 1024; // 25 MB cap for client download payload

export async function exportPrintableProofPdf(params: {
  briefRoot: string;
  branch: BranchBrief;
  proofDataUrls: ProofDataUrlLookup;
  outputPdfPath?: string;
  openAfterExport?: boolean;
  signal?: AbortSignal;
}): Promise<ExportPdfReportResult> {
  const { briefRoot, branch, proofDataUrls, openAfterExport = true, signal } = params;
  const now = new Date();
  const dateStamp = now.toISOString().slice(0, 10);
  const slug = slugifyFilename(branch.title || branch.branch);

  const bundle = buildStakeholderProofBundle(branch, proofDataUrls);
  const html = renderPrintableProofReportHtml(branch, bundle, now.toISOString());

  const reportsDir = path.join(briefRoot, ".brief", "reports");
  await mkdir(reportsDir, { recursive: true });
  const htmlPath = path.join(reportsDir, `${slug}-proof-report.html`);
  await writeFile(htmlPath, html, "utf8");

  const downloadsDir = path.join(os.homedir(), "Downloads");
  let targetPdfPath = params.outputPdfPath;
  if (!targetPdfPath) {
    try {
      await access(downloadsDir);
      targetPdfPath = path.join(downloadsDir, `${slug}-proof-report-${dateStamp}.pdf`);
    } catch {
      targetPdfPath = path.join(reportsDir, `${slug}-proof-report-${dateStamp}.pdf`);
    }
  }
  await mkdir(path.dirname(targetPdfPath), { recursive: true });

  const chromeBin = await findChromiumExecutable();
  let pdfPath: string | null = null;
  let pdfError: string | null = null;

  if (chromeBin) {
    const fileUrl = pathToFileURL(htmlPath).href;
    const baseArgs = [
      "--disable-gpu",
      "--no-sandbox",
      "--disable-extensions",
      "--no-first-run",
      "--no-pdf-header-footer",
      `--print-to-pdf=${targetPdfPath}`,
      fileUrl,
    ];
    try {
      await execFileAsync(chromeBin, ["--headless=new", ...baseArgs], {
        timeout: 30_000,
        signal,
      });
      if (await fileIsExecutable(targetPdfPath)) {
        pdfPath = targetPdfPath;
      }
    } catch (firstErr) {
      try {
        await execFileAsync(chromeBin, ["--headless", ...baseArgs], {
          timeout: 30_000,
          signal,
        });
        if (await fileIsExecutable(targetPdfPath)) {
          pdfPath = targetPdfPath;
        }
      } catch (secondErr) {
        pdfError =
          secondErr instanceof Error
            ? secondErr.message
            : firstErr instanceof Error
              ? firstErr.message
              : String(secondErr);
      }
    }
  }

  const fileName = path.basename(pdfPath ?? targetPdfPath);
  let pdfBase64: string | null = null;
  if (pdfPath) {
    try {
      const info = await stat(pdfPath);
      if (info.isFile() && info.size <= MAX_INLINE_PDF_BYTES) {
        const bytes = await readFile(pdfPath);
        pdfBase64 = bytes.toString("base64");
      }
    } catch {
      pdfBase64 = null;
    }
  }

  const publishedFile = pdfPath ?? htmlPath;
  const publishedName = path.basename(publishedFile);
  const publishedContentType = pdfPath ? "application/pdf" : "text/html; charset=utf-8";
  let localUrl: string | null = null;
  let tailscaleUrl: string | null = null;
  try {
    const urls = await publishExportedReport({
      filePath: publishedFile,
      fileName: publishedName,
      contentType: publishedContentType,
    });
    localUrl = urls.localUrl;
    tailscaleUrl = urls.tailscaleUrl;
  } catch {
    // Non-fatal: local file & base64 download still work.
  }

  let opened = false;
  const pathToOpen = pdfPath ?? htmlPath;
  if (openAfterExport) {
    const opener =
      process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
    const openerArgs =
      process.platform === "win32" ? ["/c", "start", "", pathToOpen] : [pathToOpen];
    try {
      await execFileAsync(opener, openerArgs, { timeout: 5_000, signal });
      opened = true;
    } catch {
      opened = false;
    }
  }

  const includedScreenshots = bundle.screenshots.filter((s) => Boolean(s.dataUrl)).length;
  const includedChecks = bundle.proofChecks.length;
  const excludedChecks = bundle.excludedChecksCount;
  const filterNote =
    excludedChecks > 0
      ? ` (excluded ${excludedChecks} internal unit/build check${excludedChecks === 1 ? "" : "s"})`
      : "";

  if (pdfPath) {
    return {
      ok: true,
      fileName,
      pdfPath,
      pdfBase64,
      htmlPath,
      localUrl,
      tailscaleUrl,
      opened,
      includedScreenshots,
      includedChecks,
      excludedChecks,
      message: `Exported ${fileName} — ${includedScreenshots} visual proof${includedScreenshots === 1 ? "" : "s"}, ${includedChecks} E2E/live check${includedChecks === 1 ? "" : "s"}${filterNote}.`,
    };
  }

  return {
    ok: true,
    fileName: path.basename(htmlPath),
    pdfPath: null,
    pdfBase64: null,
    htmlPath,
    localUrl,
    tailscaleUrl,
    opened,
    includedScreenshots,
    includedChecks,
    excludedChecks,
    message: chromeBin
      ? `Saved printable HTML (${htmlPath}); headless PDF export failed: ${pdfError ?? "unknown error"}`
      : `Saved printable HTML (${htmlPath}) — click "Print / Save PDF" (no headless Chrome binary found on host).`,
  };
}

/**
 * Safely opens or reveals an exported proof report (.pdf / .html) on the host OS.
 * Only permits files inside `<briefRoot>/.brief/reports` or `~/Downloads`.
 */
export async function openExportedReportOnHost(params: {
  briefRoot: string;
  filePath: string;
  reveal?: boolean;
  signal?: AbortSignal;
}): Promise<{ opened: boolean; message: string }> {
  const resolved = path.resolve(params.filePath);
  const ext = path.extname(resolved).toLowerCase();
  if (ext !== ".pdf" && ext !== ".html") {
    throw new Error("Only exported .pdf and .html reports can be opened.");
  }

  const allowedRoots = [
    path.resolve(params.briefRoot, ".brief", "reports"),
    path.resolve(os.homedir(), "Downloads"),
  ];
  const isAllowed = allowedRoots.some(
    (root) => resolved === root || resolved.startsWith(`${root}${path.sep}`),
  );
  if (!isAllowed) {
    throw new Error("Refusing to open file outside the reports or Downloads folder.");
  }

  if (!(await fileIsExecutable(resolved))) {
    return { opened: false, message: `Report file not found at ${resolved}.` };
  }

  let cmd: string;
  let args: string[];
  if (process.platform === "darwin") {
    cmd = "open";
    args = params.reveal ? ["-R", resolved] : [resolved];
  } else if (process.platform === "win32") {
    if (params.reveal) {
      cmd = "explorer";
      args = [`/select,${resolved}`];
    } else {
      cmd = "cmd";
      args = ["/c", "start", "", resolved];
    }
  } else {
    cmd = "xdg-open";
    args = [params.reveal ? path.dirname(resolved) : resolved];
  }

  try {
    await execFileAsync(cmd, args, { timeout: 5_000, signal: params.signal });
    return {
      opened: true,
      message: params.reveal ? `Revealed ${path.basename(resolved)}` : `Opened ${path.basename(resolved)}`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { opened: false, message: `Could not open report on host: ${msg}` };
  }
}
