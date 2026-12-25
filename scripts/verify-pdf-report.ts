import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { BranchBrief } from "../shared/schema";
import {
  buildStakeholderProofBundle,
  exportPrintableProofPdf,
  renderPrintableProofReportHtml,
} from "../server/pdf-report";
import { closeReportServer } from "../server/report-server";

// Minimal valid 1x1 emerald PNG as base64 for deterministic E2E PDF rendering test.
const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function assert(cond: unknown, msg: string) {
  if (!cond) {
    console.error(`  [FAIL] ${msg}`);
    process.exit(1);
  }
  console.log(`  [OK]   ${msg}`);
}

async function main() {
  const sampleBranch: BranchBrief = {
    version: 1,
    repoName: "sample-app",
    branch: "feat/sender-picker",
    title: "Multi-Channel Sender Picker & Pacing",
    summary: "Users choose their sending mailbox with clear pacing estimates and zero silent fallbacks.",
    impactSummary: "Removes silent provider fallback and shows live sending allowance before dispatch.",
    releaseBlurb:
      "You can now pick your default Gmail, Outlook, or Platform mailbox right before sending, with upfront pacing times and clear sender disclosure.",
    stage: "ready_to_test",
    nonGoals: [],
    results: [
      {
        title: "Live Multi-Channel Sends",
        summary: "All three channels delivered end-to-end with zero UI errors.",
        metric: "10 / 10 delivered",
        tone: "good",
      },
      {
        title: "Unit Tests & Type-Check",
        summary: "875 unit tests and strict TypeScript check passed.",
        metric: "875 tests",
        tone: "good",
      },
    ],
    verification: {
      status: "verified",
      summary: "Verified live across Gmail, Outlook, and Platform channels with visual proofs.",
      checks: [
        {
          id: "e2e-picker",
          name: "Sender Picker & Upfront Pacing E2E",
          scope: "e2e",
          env: "dev",
          status: "pass",
          command: "playwright test sender-picker.spec.ts",
          expected: "Default mailbox selected with pacing ETA and disclosure card",
          actual: "Default Gmail selected, Outlook and Platform rendered with 0 console errors",
          partId: "picker",
          screenshotPath: ".brief/proofs/01-sender-picker.png",
          screenshotVerifiedExists: true,
          ranAt: "2026-12-24T18:00:00.000Z",
        },
        {
          id: "live-dispatch",
          name: "Live Campaign Delivery Across All Channels",
          scope: "live",
          env: "dev",
          status: "pass",
          command: "node scripts/live-dispatch-probe.mjs",
          expected: "100% delivery across Gmail, Outlook, and Platform",
          actual: "Delivered 3/3 Gmail, 2/2 Outlook, and 3/3 Platform with pause/resume intact",
          partId: "dispatch",
          ranAt: "2026-12-24T18:05:00.000Z",
        },
        {
          id: "unit-suite",
          name: "875 Unit Tests",
          scope: "unit",
          env: "local",
          status: "pass",
          command: "vitest run",
          actual: "875 passed",
        },
        {
          id: "build-lint",
          name: "TypeScript Typecheck and ESLint",
          scope: "build",
          env: "local",
          status: "pass",
          command: "npm run typecheck && npm run lint",
          actual: "0 errors",
        },
        {
          id: "script-static",
          name: "Tests, Type-Check, Lint & Static Analysis",
          scope: "integration",
          env: "local",
          status: "pass",
          command: "npm run typecheck && vitest run",
          actual: "All static scripts passed",
        },
      ],
      tables: [
        {
          title: "Channel Delivery Summary",
          columns: ["Channel", "Sent", "Status"],
          rows: [
            ["Gmail", "3 / 3", "Pass"],
            ["Outlook", "2 / 2", "Pass"],
            ["Platform", "3 / 3", "Pass"],
          ],
        },
      ],
      screenshots: [
        {
          label: "Step 3 — Sender Picker with Default Gmail",
          kind: "screenshot",
          imagePath: ".brief/proofs/01-sender-picker.png",
          detail: "Shows upfront 24h allowance and pacing estimate.",
          imageVerifiedExists: true,
          capturedAt: "2026-12-24T18:00:00.000Z",
        },
      ],
      statecharts: [],
    },
    architecture: {
      nodes: [
        {
          id: "picker",
          label: "Sender Picker",
          role: "Displays mailbox options with daily limits and pacing estimates.",
          status: "added",
          deliveryStage: "tested_dev",
          verifiedSummary: "Verified live in dev with screenshot proof across all three channels.",
          files: [],
          proof: [],
        },
        {
          id: "dispatch",
          label: "Paced Dispatcher",
          role: "Sends scheduled campaigns with pause and resume durability.",
          status: "changed",
          deliveryStage: "tested_dev",
          verifiedSummary: "Verified 8/8 live deliveries with pause/resume intact.",
          files: [],
          proof: [],
        },
      ],
      edges: [{ from: "picker", to: "dispatch", label: "selects channel", changed: true }],
    },
    decisions: [
      {
        id: "D1",
        title: "Require explicit sender selection",
        decision: "Never silently switch from personal mailbox to platform sender.",
        status: "built",
        affectsNodes: ["picker"],
        proof: [],
        history: [],
        updatedAt: "2026-12-24T18:00:00.000Z",
      },
    ],
    questions: [],
    updates: [],
    updatedAt: "2026-12-24T18:10:00.000Z",
  };

  const dataUrls = new Map<string, string>([[".brief/proofs/01-sender-picker.png", SAMPLE_PNG_DATA_URL]]);
  const bundle = buildStakeholderProofBundle(sampleBranch, dataUrls);

  assert(bundle.proofChecks.length === 2, "keeps only 2 real E2E/live proof checks");
  assert(bundle.excludedChecksCount === 3, "excludes 3 unit/build/lint script checks");
  assert(bundle.outcomes.length === 1, "excludes unit-test-only result cards");
  assert(
    bundle.screenshots.length === 1 && bundle.screenshots[0].checkStatus === "pass",
    "links screenshot to its passing E2E check",
  );

  const html = renderPrintableProofReportHtml(sampleBranch, bundle, "2026-12-24T18:15:00.000Z");
  assert(html.includes("VERIFIED COMPLETE"), "HTML includes executive VERIFIED COMPLETE stamp");
  assert(html.includes(SAMPLE_PNG_DATA_URL), "HTML embeds screenshot as base64 data URI");
  assert(!html.includes("875 Unit Tests"), "HTML excludes unit test check");
  assert(!html.includes("ESLint"), "HTML excludes lint/typecheck check");
  assert(!html.includes("playwright test"), "HTML omits raw shell commands");

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "paseo-brief-pdf-test-"));
  try {
    const outPdf = path.join(tmpDir, "proof-report.pdf");
    const res = await exportPrintableProofPdf({
      briefRoot: tmpDir,
      branch: sampleBranch,
      proofDataUrls: dataUrls,
      outputPdfPath: outPdf,
      openAfterExport: false,
    });
    assert(res.ok && res.pdfPath === outPdf, `generated PDF at ${res.pdfPath}`);
    assert(res.fileName === "proof-report.pdf", `returned fileName (${res.fileName})`);
    assert(Boolean(res.pdfBase64 && res.pdfBase64.length > 5000), `returned inline base64 PDF payload (${res.pdfBase64?.length ?? 0} chars)`);
    assert(res.includedScreenshots === 1 && res.includedChecks === 2 && res.excludedChecks === 3, "counts match expected proof totals");
    const pdfBytes = await readFile(outPdf);
    const header = pdfBytes.subarray(0, 5).toString("ascii");
    const info = await stat(outPdf);
    assert(header === "%PDF-", `valid PDF magic header (${header}), ${info.size} bytes`);
    assert(info.size > 5000, `non-trivial rendered PDF size (${info.size} bytes)`);

    // Verify real HTTP serving over localhost (and Tailscale HTTPS when available on host)
    assert(Boolean(res.localUrl), `published local URL (${res.localUrl})`);
    if (res.localUrl) {
      const localResp = await fetch(res.localUrl);
      assert(localResp.status === 200, `local URL returned HTTP ${localResp.status}`);
      assert(
        localResp.headers.get("content-type")?.includes("application/pdf"),
        `local URL Content-Type is ${localResp.headers.get("content-type")}`,
      );
      const buf = Buffer.from(await localResp.arrayBuffer());
      assert(buf.subarray(0, 5).toString("ascii") === "%PDF-", "local HTTP body starts with %PDF-");

      const dlResp = await fetch(`${res.localUrl}?download=1`, { method: "HEAD" });
      assert(
        dlResp.headers.get("content-disposition")?.startsWith("attachment;"),
        `?download=1 sets Content-Disposition: ${dlResp.headers.get("content-disposition")}`,
      );
    }

    if (res.tailscaleUrl) {
      const tsResp = await fetch(res.tailscaleUrl);
      assert(tsResp.status === 200, `Tailscale URL returned HTTP ${tsResp.status} (${res.tailscaleUrl})`);
      const tsBuf = Buffer.from(await tsResp.arrayBuffer());
      assert(tsBuf.subarray(0, 5).toString("ascii") === "%PDF-", "Tailscale HTTPS body starts with %PDF-");
    }
  } finally {
    closeReportServer();
    await rm(tmpDir, { recursive: true, force: true });
  }

  console.log("\nPDF_REPORT_E2E_VERIFICATION_PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
