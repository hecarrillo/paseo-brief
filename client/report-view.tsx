import { copyText, Icon, Markdown, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  computeNodeProgress,
  computeVerificationSummary,
  getProofScreenshotPath,
  NODE_DELIVERY_LABEL,
  type BranchBrief,
  type Decision,
  type VerificationCheck,
  type VerificationCheckStatus,
  type VerificationReportStatus,
  type VerificationStatechart,
  type VerificationStatechartKind,
  type VerificationStatechartStatus,
  type VerificationTable,
} from "../shared/schema";
import { sanitizeMermaidSource } from "../shared/diagram";
import { formatShortTime, ResultList } from "./components";
import {
  ActionButton,
  BadgePill,
  HairlineDivider,
  SectionHeader,
  StatusDot,
  SurfaceCard,
} from "./primitives";
import {
  ProofGallery,
  type ProofLightboxImage,
  type ProofValidationInfo,
} from "./proof-gallery";
import { SingleVisualRenderer } from "./visuals";
import { RADIUS, SPACE, TYPE, type Theme } from "./tokens";

function reportStatusTone(status: VerificationReportStatus, theme: Theme): {
  color: string;
  label: string;
} {
  switch (status) {
    case "verified":
      return { color: theme.colors.statusSuccess, label: "Verified" };
    case "partial":
      return { color: theme.colors.statusWarning, label: "Partially verified" };
    case "failed":
      return { color: theme.colors.statusDanger, label: "Checks failing" };
    default:
      return { color: theme.colors.foregroundMuted, label: "Unverified" };
  }
}

function checkStatusColor(status: VerificationCheckStatus, theme: Theme): string {
  switch (status) {
    case "pass":
      return theme.colors.statusSuccess;
    case "fail":
      return theme.colors.statusDanger;
    case "warn":
      return theme.colors.statusWarning;
    default:
      return theme.colors.foregroundMuted;
  }
}

function checkStatusLabel(status: VerificationCheckStatus): string {
  switch (status) {
    case "pass":
      return "PASS";
    case "fail":
      return "FAIL";
    case "warn":
      return "WARN";
    default:
      return "SKIP";
  }
}

function VerificationTableCard({
  table,
  nodeLabelById,
  theme,
  onSelectPart,
}: {
  table: VerificationTable;
  nodeLabelById: Map<string, string>;
  theme: Theme;
  onSelectPart?: (partId: string) => void;
}) {
  const partLabel = table.partId ? nodeLabelById.get(table.partId) : undefined;
  return (
    <SurfaceCard theme={theme}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: SPACE.sm,
        }}
      >
        <Text
          style={{
            fontSize: TYPE.body,
            fontWeight: "600",
            color: theme.colors.foreground,
            flex: 1,
          }}
        >
          {table.title}
        </Text>
        {table.partId && partLabel ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => onSelectPart?.(table.partId!)}
            style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
          >
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.accent, fontWeight: "500" }}>
              {partLabel}
            </Text>
          </Pressable>
        ) : null}
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View style={{ minWidth: "100%" }}>
          {/* Header row */}
          <View
            style={{
              flexDirection: "row",
              borderBottomWidth: 1,
              borderBottomColor: theme.colors.border,
              paddingBottom: 6,
              gap: SPACE.md,
            }}
          >
            {table.columns.map((col, idx) => (
              <Text
                key={`${col}-${idx}`}
                style={{
                  minWidth: idx === 0 ? 130 : 86,
                  flex: idx === 0 ? 1.4 : 1,
                  fontSize: TYPE.meta,
                  fontWeight: "600",
                  color: theme.colors.foregroundMuted,
                }}
              >
                {col}
              </Text>
            ))}
          </View>
          {/* Body rows */}
          {table.rows.map((row, rIdx) => (
            <View
              key={rIdx}
              style={{
                flexDirection: "row",
                paddingVertical: 6,
                gap: SPACE.md,
                borderBottomWidth: rIdx < table.rows.length - 1 ? 1 : 0,
                borderBottomColor: theme.colors.border,
              }}
            >
              {table.columns.map((_, cIdx) => {
                const cell = row[cIdx] ?? "";
                const lower = cell.toLowerCase();
                const cellColor =
                  lower === "pass" || lower === "ok" || lower === "in sync"
                    ? theme.colors.statusSuccess
                    : lower === "fail" || lower === "error" || lower === "drift"
                      ? theme.colors.statusDanger
                      : lower === "warn" || lower === "pending"
                        ? theme.colors.statusWarning
                        : theme.colors.foreground;
                return (
                  <Text
                    key={cIdx}
                    style={{
                      minWidth: cIdx === 0 ? 130 : 86,
                      flex: cIdx === 0 ? 1.4 : 1,
                      fontSize: TYPE.body,
                      color: cellColor,
                      fontWeight: cIdx === 0 ? "500" : "400",
                    }}
                  >
                    {cell}
                  </Text>
                );
              })}
            </View>
          ))}
        </View>
      </ScrollView>

      {table.note ? (
        <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
          {table.note}
        </Text>
      ) : null}
    </SurfaceCard>
  );
}

function statechartKindLabel(kind: VerificationStatechartKind): string {
  switch (kind) {
    case "tla":
      return "TLA+ / TLC";
    case "lean":
      return "Lean 4";
    case "property":
      return "Property UI";
  }
}

function statechartStatusTone(
  status: VerificationStatechartStatus,
  hasBugs: boolean,
  theme: Theme,
): { color: string; label: string } {
  if (status === "fail" || hasBugs) {
    return { color: theme.colors.statusDanger, label: "FAIL" };
  }
  switch (status) {
    case "pass":
      return { color: theme.colors.statusSuccess, label: "PASS" };
    case "partial":
      return { color: theme.colors.statusWarning, label: "PARTIAL" };
    default:
      return { color: theme.colors.foregroundMuted, label: "UNVERIFIED" };
  }
}

function StatechartCard({
  statechart,
  workspaceId,
  panelWidth,
  compact,
  nodeLabelById,
  theme,
  onSelectPart,
  onPreviewImage,
}: {
  statechart: VerificationStatechart;
  workspaceId: string;
  panelWidth: number;
  compact: boolean;
  nodeLabelById: Map<string, string>;
  theme: Theme;
  onSelectPart?: (partId: string) => void;
  onPreviewImage?: (img: ProofLightboxImage) => void;
}) {
  const toast = useToast();
  const [viewMode, setViewMode] = useState<"chart" | "drilldown" | "source">("chart");
  const hasBugs = statechart.bugPaths.length > 0;
  const tone = statechartStatusTone(statechart.status, hasBugs, theme);
  const partLabel = statechart.partId ? nodeLabelById.get(statechart.partId) : undefined;

  const cleanedPrimary = useMemo(
    () => (statechart.mermaid ? sanitizeMermaidSource(statechart.mermaid) : null),
    [statechart.mermaid],
  );
  const cleanedDrilldown = useMemo(
    () => (statechart.drilldownMermaid ? sanitizeMermaidSource(statechart.drilldownMermaid) : null),
    [statechart.drilldownMermaid],
  );
  const activeSource =
    viewMode === "drilldown" && cleanedDrilldown ? cleanedDrilldown : cleanedPrimary;
  const activeMermaidMd = activeSource ? `\`\`\`mermaid\n${activeSource}\n\`\`\`` : null;

  const invPass = statechart.invariants.filter((i) => i.status === "pass").length;
  const invFail = statechart.invariants.filter((i) => i.status === "fail").length;

  const handleCopyCommand = async () => {
    if (!statechart.command) return;
    try {
      await copyText(statechart.command);
      toast.show("Copied statechart command", { variant: "success" });
    } catch {
      toast.error("Could not copy command");
    }
  };

  return (
    <SurfaceCard theme={theme}>
      {/* Header row */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: SPACE.sm,
          flexWrap: "wrap",
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, flex: 1, minWidth: 0 }}>
          <View
            style={{
              paddingHorizontal: 6,
              paddingVertical: 1,
              borderRadius: RADIUS.sm,
              borderWidth: 1,
              borderColor: tone.color,
            }}
          >
            <Text style={{ fontSize: 10, fontWeight: "700", color: tone.color }}>{tone.label}</Text>
          </View>
          <BadgePill
            label={statechartKindLabel(statechart.kind)}
            color={theme.colors.accent}
            backgroundColor={theme.colors.surface2}
          />
          <Text
            style={{
              fontSize: TYPE.body,
              fontWeight: "600",
              color: theme.colors.foreground,
              flexShrink: 1,
            }}
          >
            {statechart.title}
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
          {partLabel && statechart.partId ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => onSelectPart?.(statechart.partId!)}
              style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
            >
              <Text style={{ fontSize: TYPE.meta, color: theme.colors.accent, fontWeight: "500" }}>
                {partLabel}
              </Text>
            </Pressable>
          ) : null}
          {statechart.ranAt ? (
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              {formatShortTime(statechart.ranAt)}
            </Text>
          ) : null}
        </View>
      </View>

      {statechart.summary ? (
        <Text style={{ fontSize: TYPE.body, color: theme.colors.foreground }}>
          {statechart.summary}
        </Text>
      ) : null}

      {/* Quick stat badges */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.xs }}>
        {statechart.statesExplored !== undefined ? (
          <BadgePill
            label={`${statechart.statesExplored.toLocaleString()} states`}
            color={theme.colors.foregroundMuted}
            backgroundColor={theme.colors.surface2}
          />
        ) : null}
        {statechart.invariants.length > 0 ? (
          <BadgePill
            label={`${invPass}/${statechart.invariants.length} invariants`}
            color={invFail > 0 ? theme.colors.statusDanger : theme.colors.statusSuccess}
            backgroundColor={theme.colors.surface2}
          />
        ) : null}
        {hasBugs ? (
          <BadgePill
            label={`${statechart.bugPaths.length} bug path${statechart.bugPaths.length === 1 ? "" : "s"}`}
            color={theme.colors.statusDanger}
            backgroundColor={theme.colors.surface2}
          />
        ) : null}
        {statechart.axioms.length > 0 ? (
          <BadgePill
            label={`${statechart.axioms.length} axiom${statechart.axioms.length === 1 ? "" : "s"}`}
            color={theme.colors.foregroundMuted}
            backgroundColor={theme.colors.surface2}
          />
        ) : null}
      </View>

      {/* Chart / Proof tree / Source mode selector */}
      {cleanedPrimary ? (
        <View style={{ gap: SPACE.xs }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            {(
              [
                { id: "chart", label: statechart.kind === "lean" ? "Lemmas" : "Statechart" },
                ...(cleanedDrilldown ? [{ id: "drilldown", label: "Proof tree" }] : []),
                { id: "source", label: "Mermaid" },
              ] as Array<{ id: "chart" | "drilldown" | "source"; label: string }>
            ).map((tab) => {
              const active = viewMode === tab.id;
              return (
                <Pressable
                  key={tab.id}
                  accessibilityRole="button"
                  onPress={() => setViewMode(tab.id)}
                  style={({ pressed }) => ({
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    borderRadius: RADIUS.full,
                    backgroundColor: active ? theme.colors.surface2 : "transparent",
                    opacity: pressed ? 0.75 : 1,
                  })}
                >
                  <Text
                    style={{
                      fontSize: TYPE.meta,
                      fontWeight: active ? "600" : "400",
                      color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                    }}
                  >
                    {tab.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {viewMode === "source" ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <View
                style={{
                  backgroundColor: theme.colors.surface0,
                  borderRadius: RADIUS.sm,
                  padding: SPACE.sm,
                  minWidth: "100%",
                }}
              >
                <Text
                  selectable
                  style={{
                    fontSize: TYPE.meta,
                    fontFamily: "monospace",
                    color: theme.colors.foregroundMuted,
                  }}
                >
                  {cleanedPrimary}
                </Text>
              </View>
            </ScrollView>
          ) : activeMermaidMd ? (
            <View
              style={{
                backgroundColor: theme.colors.surface1,
                borderRadius: RADIUS.md,
                padding: SPACE.sm,
              }}
            >
              <Markdown>{activeMermaidMd}</Markdown>
            </View>
          ) : null}
        </View>
      ) : statechart.states.length >= 2 && statechart.transitions.length >= 1 ? (
        <SingleVisualRenderer
          visual={{
            kind: "states",
            states: statechart.states,
            transitions: statechart.transitions,
            initial: statechart.initial,
          }}
          onSelectPart={onSelectPart}
          panelWidth={panelWidth}
          theme={theme}
        />
      ) : null}

      {/* Optional rendered image (e.g. Pele PNG or Bombadil screenshot) */}
      {statechart.imagePath ? (
        <ProofGallery
          workspaceId={workspaceId}
          proofs={[
            {
              label: statechart.title,
              kind: "screenshot",
              imagePath: statechart.imagePath,
              detail: statechart.bounds,
              capturedAt: statechart.ranAt,
              imageVerifiedExists: statechart.imageVerifiedExists,
            },
          ]}
          theme={theme}
          compact={compact}
          onPreviewImage={onPreviewImage}
        />
      ) : null}

      {/* Shortest bug paths / unproven gaps */}
      {hasBugs ? (
        <View style={{ gap: SPACE.xs }}>
          {statechart.bugPaths.map((bp, idx) => (
            <View
              key={`${bp.rule}-${idx}`}
              style={{
                borderWidth: 1,
                borderColor: theme.colors.statusDanger,
                backgroundColor: theme.colors.surface0,
                borderRadius: RADIUS.sm,
                padding: SPACE.sm,
                gap: 4,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: SPACE.xs,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs, flex: 1 }}>
                  <Icon name="AlertTriangle" size={13} color={theme.colors.statusDanger} />
                  <Text
                    style={{
                      fontSize: TYPE.body,
                      fontWeight: "600",
                      color: theme.colors.statusDanger,
                      flexShrink: 1,
                    }}
                  >
                    Broken rule: {bp.rule}
                  </Text>
                </View>
                {bp.replayed !== undefined ? (
                  <BadgePill
                    label={bp.replayed ? "Replayed in code" : "Not replayed"}
                    color={bp.replayed ? theme.colors.statusDanger : theme.colors.statusWarning}
                    backgroundColor={theme.colors.surface2}
                  />
                ) : null}
              </View>
              {bp.summary ? (
                <Text style={{ fontSize: TYPE.body, color: theme.colors.foreground }}>
                  {bp.summary}
                </Text>
              ) : null}
              {bp.steps.length > 0 ? (
                <View style={{ gap: 2, paddingLeft: 4 }}>
                  {bp.steps.map((step, sIdx) => (
                    <Text
                      key={sIdx}
                      style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}
                    >
                      {sIdx + 1}. {step}
                    </Text>
                  ))}
                </View>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}

      {/* Invariants checklist */}
      {statechart.invariants.length > 0 ? (
        <View style={{ gap: 4 }}>
          <Text
            style={{
              fontSize: TYPE.meta,
              fontWeight: "600",
              color: theme.colors.foregroundMuted,
            }}
          >
            Invariants & properties
          </Text>
          {statechart.invariants.map((inv, idx) => {
            const color =
              inv.status === "pass"
                ? theme.colors.statusSuccess
                : inv.status === "fail"
                  ? theme.colors.statusDanger
                  : theme.colors.foregroundMuted;
            return (
              <View
                key={`${inv.name}-${idx}`}
                style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE.xs }}
              >
                <View style={{ paddingTop: 5 }}>
                  <StatusDot color={color} size={6} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: TYPE.meta, fontWeight: "600", color: theme.colors.foreground }}>
                    {inv.name}
                    {inv.status === "skipped" ? " (not checked)" : ""}
                  </Text>
                  {inv.description ? (
                    <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                      {inv.description}
                    </Text>
                  ) : null}
                </View>
              </View>
            );
          })}
        </View>
      ) : null}

      {/* Bounds, omissions & axioms */}
      {statechart.bounds || statechart.omissions || statechart.axioms.length > 0 ? (
        <View style={{ gap: 2 }}>
          {statechart.bounds ? (
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              Bounds: {statechart.bounds}
            </Text>
          ) : null}
          {statechart.omissions ? (
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              Leaves out: {statechart.omissions}
            </Text>
          ) : null}
          {statechart.axioms.length > 0 ? (
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              Axioms: {statechart.axioms.join(", ")}
            </Text>
          ) : null}
        </View>
      ) : null}

      {/* Regenerate command */}
      {statechart.command ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: SPACE.sm,
            backgroundColor: theme.colors.surface0,
            borderRadius: RADIUS.sm,
            paddingHorizontal: SPACE.sm,
            paddingVertical: 5,
          }}
        >
          <Text
            selectable
            numberOfLines={2}
            style={{
              fontSize: TYPE.meta,
              fontFamily: "monospace",
              color: theme.colors.foregroundMuted,
              flex: 1,
            }}
          >
            $ {statechart.command}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => void handleCopyCommand()}
            style={({ pressed }) => ({
              paddingHorizontal: 6,
              paddingVertical: 2,
              borderRadius: RADIUS.sm,
              backgroundColor: theme.colors.surface2,
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foreground, fontWeight: "500" }}>
              Copy
            </Text>
          </Pressable>
        </View>
      ) : null}
    </SurfaceCard>
  );
}

export interface ExportedPdfArtifact {
  fileName: string;
  pdfPath: string | null;
  pdfBase64: string | null;
  htmlPath: string;
  localUrl: string | null;
  tailscaleUrl: string | null;
  includedScreenshots: number;
  includedChecks: number;
  excludedChecks: number;
}

export function VerificationReportView({
  branch,
  workspaceId,
  panelWidth,
  theme,
  compact,
  requestingProof,
  exportingPdf,
  exportedPdf,
  onRequestProof,
  onExportPdf,
  onOpenTailscalePdf,
  onOpenExportedPdf,
  onDownloadExportedPdf,
  onRevealExportedPdf,
  onDismissExportedPdf,
  onPreviewImage,
  onInspectPart,
}: {
  branch: BranchBrief;
  workspaceId: string;
  panelWidth: number;
  theme: Theme;
  compact: boolean;
  requestingProof?: boolean;
  exportingPdf?: boolean;
  exportedPdf?: ExportedPdfArtifact | null;
  onRequestProof: () => void;
  onExportPdf?: () => void;
  onOpenTailscalePdf?: (artifact: ExportedPdfArtifact) => void;
  onOpenExportedPdf?: (artifact: ExportedPdfArtifact) => void;
  onDownloadExportedPdf?: (artifact: ExportedPdfArtifact) => void;
  onRevealExportedPdf?: (artifact: ExportedPdfArtifact) => void;
  onDismissExportedPdf?: () => void;
  onPreviewImage?: (img: ProofLightboxImage) => void;
  onInspectPart?: (partId: string) => void;
}) {
  const toast = useToast();
  const [checkFilter, setCheckFilter] = useState<"all" | "fail" | "pass">("all");
  const summary = useMemo(() => computeVerificationSummary(branch), [branch]);
  const verdict = reportStatusTone(summary.status, theme);

  const nodeLabelById = useMemo(
    () => new Map(branch.architecture.nodes.map((n) => [n.id, n.label])),
    [branch.architecture.nodes],
  );

  const decisionsByNode = useMemo(() => {
    const map = new Map<string, Decision[]>();
    for (const d of branch.decisions) {
      if (d.status === "superseded") continue;
      for (const nid of d.affectsNodes) {
        const list = map.get(nid) ?? [];
        list.push(d);
        map.set(nid, list);
      }
    }
    return map;
  }, [branch.decisions]);

  const checksByPart = useMemo(() => {
    const map = new Map<string, VerificationCheck[]>();
    for (const chk of summary.checks) {
      if (!chk.partId) continue;
      const list = map.get(chk.partId) ?? [];
      list.push(chk);
      map.set(chk.partId, list);
    }
    return map;
  }, [summary.checks]);

  const filteredChecks = useMemo(() => {
    if (checkFilter === "fail") {
      return summary.checks.filter((c) => c.status === "fail" || c.status === "warn");
    }
    if (checkFilter === "pass") {
      return summary.checks.filter((c) => c.status === "pass");
    }
    return summary.checks;
  }, [summary.checks, checkFilter]);

  const activeParts = useMemo(() => {
    const branchDone = branch.stage === "done";
    return branch.architecture.nodes
      .map((node) => ({
        node,
        progress: computeNodeProgress(node, decisionsByNode.get(node.id) ?? [], { branchDone }),
        checks: checksByPart.get(node.id) ?? [],
      }))
      .filter((entry) => entry.progress.isActivePart);
  }, [branch.architecture.nodes, branch.stage, decisionsByNode, checksByPart]);

  const allProofImages = useMemo(
    () => summary.screenshots.map((s) => s.item),
    [summary.screenshots],
  );

  const validationByPath = useMemo(() => {
    const checkByExactPath = new Map<string, VerificationCheck>();
    const checkByBasename = new Map<string, VerificationCheck>();
    for (const chk of summary.checks) {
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

    const map = new Map<string, ProofValidationInfo>();
    for (const entry of summary.screenshots) {
      const imgPath = getProofScreenshotPath(entry.item);
      if (!imgPath) continue;
      const base = imgPath.split("/").pop();
      const matchedCheck =
        checkByExactPath.get(imgPath) ??
        (base ? checkByBasename.get(base) : undefined) ??
        pickPartCheck(entry.partId);

      if (matchedCheck) {
        map.set(imgPath, {
          fileVerified: entry.item.imageVerifiedExists,
          checkStatus: matchedCheck.status,
          scope: matchedCheck.scope,
          env: matchedCheck.env,
          checkName: matchedCheck.name,
          expected: matchedCheck.expected,
          actual: matchedCheck.actual,
          command: matchedCheck.command,
          ranAt: matchedCheck.ranAt ?? entry.item.capturedAt,
          source: entry.sourceLabel,
          briefVerificationStatus: summary.status,
        });
      } else {
        map.set(imgPath, {
          fileVerified: entry.item.imageVerifiedExists,
          checkStatus: "unlinked",
          ranAt: entry.item.capturedAt,
          source: entry.sourceLabel,
          briefVerificationStatus: summary.status,
        });
      }
    }
    return map;
  }, [summary.screenshots, summary.checks, summary.status, checksByPart]);

  const galleryLightboxItems = useMemo<ProofLightboxImage[]>(() => {
    const items: ProofLightboxImage[] = [];
    for (const entry of summary.screenshots) {
      const imgPath = getProofScreenshotPath(entry.item);
      if (!imgPath) continue;
      items.push({
        title: entry.item.label,
        detail: entry.item.detail,
        path: imgPath,
        workspaceId,
        capturedAt: entry.item.capturedAt,
        validation: validationByPath.get(imgPath),
      });
    }
    return items;
  }, [summary.screenshots, workspaceId, validationByPath]);

  return (
    <View style={{ gap: SPACE.lg }}>
      {/* 1. Verdict banner */}
      <SurfaceCard theme={theme}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: SPACE.sm,
            flexWrap: "wrap",
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, flex: 1 }}>
            <StatusDot color={verdict.color} size={8} />
            <Text style={{ fontSize: TYPE.heading, fontWeight: "700", color: verdict.color }}>
              {verdict.label}
            </Text>
            {branch.verification?.updatedAt ? (
              <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                · updated {formatShortTime(branch.verification.updatedAt)}
              </Text>
            ) : null}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs, flexWrap: "wrap" }}>
            {onExportPdf ? (
              <ActionButton
                label={exportingPdf ? "Exporting PDF..." : "Export PDF"}
                icon="FileDown"
                variant="text"
                theme={theme}
                disabled={exportingPdf}
                onPress={onExportPdf}
              />
            ) : null}
            <ActionButton
              label={requestingProof ? "Requesting..." : "Request proof"}
              icon="ShieldCheck"
              variant="primary"
              theme={theme}
              disabled={requestingProof}
              onPress={onRequestProof}
            />
          </View>
        </View>

        {summary.summary ? (
          <Text style={{ fontSize: TYPE.body, color: theme.colors.foreground }}>
            {summary.summary}
          </Text>
        ) : summary.evidenceCount === 0 ? (
          <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
            No verification checks, result tables, or screenshots recorded yet. Click "Request proof"
            to have the agent run checks and populate this Report tab.
          </Text>
        ) : null}

        {/* Compact proof metrics row */}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm, paddingTop: 2 }}>
          <BadgePill
            label={`${summary.provenActiveParts}/${summary.totalActiveParts} parts proven`}
            color={
              summary.totalActiveParts > 0 && summary.provenActiveParts >= summary.totalActiveParts
                ? theme.colors.statusSuccess
                : theme.colors.foregroundMuted
            }
            backgroundColor={theme.colors.surface2}
          />
          <BadgePill
            label={`${summary.passCount} passed`}
            color={summary.passCount > 0 ? theme.colors.statusSuccess : theme.colors.foregroundMuted}
            backgroundColor={theme.colors.surface2}
          />
          {summary.failCount > 0 ? (
            <BadgePill
              label={`${summary.failCount} failed`}
              color={theme.colors.statusDanger}
              backgroundColor={theme.colors.surface2}
            />
          ) : null}
          {summary.warnCount > 0 ? (
            <BadgePill
              label={`${summary.warnCount} warn`}
              color={theme.colors.statusWarning}
              backgroundColor={theme.colors.surface2}
            />
          ) : null}
          <BadgePill
            label={`${summary.screenshots.length} screenshot${summary.screenshots.length === 1 ? "" : "s"}`}
            color={
              summary.screenshots.length > 0 ? theme.colors.accent : theme.colors.foregroundMuted
            }
            backgroundColor={theme.colors.surface2}
          />
          {summary.statecharts.length > 0 ? (
            <BadgePill
              label={`${summary.statecharts.length} statechart${summary.statecharts.length === 1 ? "" : "s"}`}
              color={
                summary.failingStatecharts > 0
                  ? theme.colors.statusDanger
                  : summary.passingStatecharts > 0
                    ? theme.colors.statusSuccess
                    : theme.colors.accent
              }
              backgroundColor={theme.colors.surface2}
            />
          ) : null}
          {summary.tables.length > 0 ? (
            <BadgePill
              label={`${summary.tables.length} table${summary.tables.length === 1 ? "" : "s"}`}
              color={theme.colors.foregroundMuted}
              backgroundColor={theme.colors.surface2}
            />
          ) : null}
        </View>
      </SurfaceCard>

      {/* 1.5. Exported PDF Ready Bar (Download / Open / Reveal in Finder / Copy Path) */}
      {exportedPdf ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: theme.colors.statusSuccess,
            backgroundColor: theme.colors.surface1,
            borderRadius: RADIUS.md,
            padding: SPACE.md,
            gap: SPACE.sm,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: SPACE.sm,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs, flex: 1 }}>
              <Icon name="FileCheck" size={15} color={theme.colors.statusSuccess} />
              <Text
                numberOfLines={1}
                style={{
                  fontSize: TYPE.body,
                  fontWeight: "700",
                  color: theme.colors.foreground,
                  flex: 1,
                }}
              >
                {exportedPdf.fileName}
              </Text>
            </View>
            {onDismissExportedPdf ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Dismiss exported PDF notice"
                onPress={onDismissExportedPdf}
                style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1, padding: 2 })}
              >
                <Icon name="X" size={13} color={theme.colors.foregroundMuted} />
              </Pressable>
            ) : null}
          </View>

          <Text
            selectable
            numberOfLines={2}
            style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}
          >
            {exportedPdf.tailscaleUrl ?? exportedPdf.pdfPath ?? exportedPdf.htmlPath}
            {` · ${exportedPdf.includedScreenshots} screenshot${exportedPdf.includedScreenshots === 1 ? "" : "s"}, ${exportedPdf.includedChecks} E2E/live proof${exportedPdf.includedChecks === 1 ? "" : "s"}`}
            {exportedPdf.excludedChecks > 0
              ? ` (${exportedPdf.excludedChecks} internal check${exportedPdf.excludedChecks === 1 ? "" : "s"} excluded)`
              : ""}
          </Text>

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.xs }}>
            {exportedPdf.tailscaleUrl && onOpenTailscalePdf ? (
              <ActionButton
                label="Open via Tailscale"
                icon="Globe"
                variant="primary"
                theme={theme}
                onPress={() => onOpenTailscalePdf(exportedPdf)}
              />
            ) : null}
            {onOpenExportedPdf ? (
              <ActionButton
                label="Open locally"
                icon="ExternalLink"
                variant={exportedPdf.tailscaleUrl ? "text" : "primary"}
                theme={theme}
                onPress={() => onOpenExportedPdf(exportedPdf)}
              />
            ) : null}
            {onDownloadExportedPdf && (exportedPdf.pdfBase64 || exportedPdf.tailscaleUrl) ? (
              <ActionButton
                label="Download"
                icon="Download"
                variant="text"
                theme={theme}
                onPress={() => onDownloadExportedPdf(exportedPdf)}
              />
            ) : null}
            {exportedPdf.tailscaleUrl ? (
              <ActionButton
                label="Copy Tailscale URL"
                icon="Link"
                variant="text"
                theme={theme}
                onPress={() => {
                  copyText(exportedPdf.tailscaleUrl!)
                    .then(() => toast.show("Copied Tailscale URL", { variant: "success" }))
                    .catch(() => toast.error("Could not copy URL"));
                }}
              />
            ) : null}
            {onRevealExportedPdf ? (
              <ActionButton
                label="Show in Finder"
                icon="FolderOpen"
                variant="text"
                theme={theme}
                onPress={() => onRevealExportedPdf(exportedPdf)}
              />
            ) : null}
          </View>
        </View>
      ) : null}

      {/* 2. Unverified Gaps alert */}
      {summary.missingProofPartIds.length > 0 ? (
        <View
          style={{
            borderWidth: 1,
            borderColor: theme.colors.statusWarning,
            backgroundColor: theme.colors.surface1,
            borderRadius: RADIUS.md,
            padding: SPACE.md,
            gap: SPACE.xs,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs }}>
            <Icon name="AlertTriangle" size={14} color={theme.colors.statusWarning} />
            <Text
              style={{
                fontSize: TYPE.body,
                fontWeight: "600",
                color: theme.colors.statusWarning,
              }}
            >
              Missing proof on {summary.missingProofPartIds.length} part
              {summary.missingProofPartIds.length === 1 ? "" : "s"}
            </Text>
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.xs }}>
            {summary.missingProofPartIds.map((pid) => (
              <Pressable
                key={pid}
                accessibilityRole="button"
                onPress={() => onInspectPart?.(pid)}
                style={({ pressed }) => ({
                  paddingHorizontal: 8,
                  paddingVertical: 3,
                  borderRadius: RADIUS.full,
                  borderWidth: 1,
                  borderColor: theme.colors.statusWarning,
                  opacity: pressed ? 0.75 : 1,
                })}
              >
                <Text style={{ fontSize: TYPE.meta, color: theme.colors.foreground }}>
                  {nodeLabelById.get(pid) ?? pid}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}

      {/* 2.5. Formal Statecharts (/statechart TLA+, Lean 4, Property UI) */}
      {summary.statecharts.length > 0 ? (
        <View style={{ gap: SPACE.sm }}>
          <SectionHeader
            title="Statecharts & formal verification"
            count={summary.statecharts.length}
            theme={theme}
          />
          {summary.statecharts.map((sc) => (
            <StatechartCard
              key={sc.id}
              statechart={sc}
              workspaceId={workspaceId}
              panelWidth={panelWidth}
              compact={compact}
              nodeLabelById={nodeLabelById}
              theme={theme}
              onSelectPart={onInspectPart}
              onPreviewImage={onPreviewImage}
            />
          ))}
        </View>
      ) : null}

      {/* 3. Test & Validation Checks table */}
      <View style={{ gap: SPACE.sm }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: SPACE.sm,
          }}
        >
          <SectionHeader title="Checks & tests" count={summary.checks.length} theme={theme} />
          {summary.checks.length > 0 ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              {(
                [
                  { id: "all", label: "All" },
                  { id: "fail", label: `Issues (${summary.failCount + summary.warnCount})` },
                  { id: "pass", label: `Pass (${summary.passCount})` },
                ] as const
              ).map((tab) => {
                const active = checkFilter === tab.id;
                return (
                  <Pressable
                    key={tab.id}
                    accessibilityRole="button"
                    onPress={() => setCheckFilter(tab.id)}
                    style={({ pressed }) => ({
                      paddingHorizontal: 8,
                      paddingVertical: 3,
                      borderRadius: RADIUS.full,
                      backgroundColor: active ? theme.colors.surface2 : "transparent",
                      opacity: pressed ? 0.75 : 1,
                    })}
                  >
                    <Text
                      style={{
                        fontSize: TYPE.meta,
                        fontWeight: active ? "600" : "400",
                        color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                      }}
                    >
                      {tab.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
        </View>

        {filteredChecks.length === 0 ? (
          <SurfaceCard theme={theme}>
            <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
              {summary.checks.length === 0
                ? "No structured test checks logged yet."
                : "No checks match this filter."}
            </Text>
          </SurfaceCard>
        ) : (
          <SurfaceCard theme={theme}>
            {filteredChecks.map((chk, idx) => {
              const sColor = checkStatusColor(chk.status, theme);
              const partLabel = chk.partId ? nodeLabelById.get(chk.partId) : undefined;
              return (
                <View key={chk.id}>
                  <View style={{ paddingVertical: SPACE.sm, gap: 4 }}>
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: SPACE.sm,
                      }}
                    >
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: SPACE.sm,
                          flex: 1,
                          minWidth: 0,
                        }}
                      >
                        <View
                          style={{
                            paddingHorizontal: 6,
                            paddingVertical: 1,
                            borderRadius: RADIUS.sm,
                            borderWidth: 1,
                            borderColor: sColor,
                          }}
                        >
                          <Text style={{ fontSize: 10, fontWeight: "700", color: sColor }}>
                            {checkStatusLabel(chk.status)}
                          </Text>
                        </View>
                        <Text
                          style={{
                            fontSize: TYPE.body,
                            fontWeight: "600",
                            color: theme.colors.foreground,
                            flexShrink: 1,
                          }}
                        >
                          {chk.name}
                        </Text>
                      </View>
                      <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                        {chk.scope} · {chk.env}
                        {chk.ranAt ? ` · ${formatShortTime(chk.ranAt)}` : ""}
                      </Text>
                    </View>

                    {chk.actual || chk.expected ? (
                      <View style={{ paddingLeft: 4, gap: 2 }}>
                        {chk.actual ? (
                          <Text style={{ fontSize: TYPE.body, color: theme.colors.foreground }}>
                            Result: {chk.actual}
                          </Text>
                        ) : null}
                        {chk.expected ? (
                          <Text
                            style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}
                          >
                            Expected: {chk.expected}
                          </Text>
                        ) : null}
                      </View>
                    ) : null}

                    {chk.command ? (
                      <View
                        style={{
                          backgroundColor: theme.colors.surface0,
                          borderRadius: RADIUS.sm,
                          paddingHorizontal: SPACE.sm,
                          paddingVertical: 4,
                        }}
                      >
                        <Text
                          selectable
                          style={{
                            fontSize: TYPE.meta,
                            fontFamily: "monospace",
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          $ {chk.command}
                        </Text>
                      </View>
                    ) : null}

                    {(partLabel && chk.partId) || chk.screenshotPath ? (
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: SPACE.md,
                          flexWrap: "wrap",
                        }}
                      >
                        {partLabel && chk.partId ? (
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => onInspectPart?.(chk.partId!)}
                            style={({ pressed }) => ({
                              alignSelf: "flex-start",
                              opacity: pressed ? 0.7 : 1,
                            })}
                          >
                            <Text style={{ fontSize: TYPE.meta, color: theme.colors.accent }}>
                              Part: {partLabel}
                            </Text>
                          </Pressable>
                        ) : null}
                        {chk.screenshotPath && onPreviewImage ? (
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => {
                              const shotPath = chk.screenshotPath!.trim();
                              const gIdx = galleryLightboxItems.findIndex(
                                (item) => item.path === shotPath,
                              );
                              onPreviewImage({
                                title: chk.name,
                                detail: chk.actual || chk.expected,
                                path: shotPath,
                                workspaceId,
                                capturedAt: chk.ranAt,
                                validation: {
                                  fileVerified: chk.screenshotVerifiedExists,
                                  checkStatus: chk.status,
                                  scope: chk.scope,
                                  env: chk.env,
                                  checkName: chk.name,
                                  expected: chk.expected,
                                  actual: chk.actual,
                                  command: chk.command,
                                  ranAt: chk.ranAt,
                                  briefVerificationStatus: summary.status,
                                },
                                gallery: gIdx >= 0 ? galleryLightboxItems : undefined,
                                galleryIndex: gIdx >= 0 ? gIdx : undefined,
                              });
                            }}
                            style={({ pressed }) => ({
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 4,
                              paddingHorizontal: 7,
                              paddingVertical: 2,
                              borderRadius: RADIUS.full,
                              borderWidth: 1,
                              borderColor: theme.colors.border,
                              backgroundColor: theme.colors.surface0,
                              opacity: pressed ? 0.7 : 1,
                            })}
                          >
                            <Icon name="ZoomIn" size={11} color={theme.colors.accent} />
                            <Text
                              style={{
                                fontSize: TYPE.meta,
                                color: theme.colors.accent,
                                fontWeight: "500",
                              }}
                            >
                              View proof screenshot
                            </Text>
                          </Pressable>
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                  {idx < filteredChecks.length - 1 ? <HairlineDivider theme={theme} /> : null}
                </View>
              );
            })}
          </SurfaceCard>
        )}
      </View>

      {/* 4. Result Tables */}
      {summary.tables.length > 0 ? (
        <View style={{ gap: SPACE.sm }}>
          <SectionHeader title="Result tables" count={summary.tables.length} theme={theme} />
          {summary.tables.map((table, idx) => (
            <VerificationTableCard
              key={table.id ?? `${table.title}-${idx}`}
              table={table}
              nodeLabelById={nodeLabelById}
              theme={theme}
              onSelectPart={onInspectPart}
            />
          ))}
        </View>
      ) : null}

      {/* 5. Key Findings & Metrics (branch.results[]) */}
      {branch.results.length > 0 ? (
        <View style={{ gap: SPACE.sm }}>
          <SectionHeader title="Key findings" count={branch.results.length} theme={theme} />
          <ResultList
            cards={branch.results}
            theme={theme}
            panelWidth={panelWidth}
            nodeLabelById={nodeLabelById}
            onSelectNode={onInspectPart}
          />
        </View>
      ) : null}

      {/* 6. Screenshots Gallery */}
      <View style={{ gap: SPACE.sm }}>
        <SectionHeader title="Screenshots" count={allProofImages.length} theme={theme} />
        {allProofImages.length > 0 ? (
          <ProofGallery
            workspaceId={workspaceId}
            proofs={allProofImages}
            theme={theme}
            compact={compact}
            validationByPath={validationByPath}
            briefVerificationStatus={summary.status}
            onPreviewImage={onPreviewImage}
          />
        ) : (
          <SurfaceCard theme={theme}>
            <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
              No screenshot proofs attached yet. Agents save visual proofs in .brief/proofs/*.png.
            </Text>
          </SurfaceCard>
        )}
      </View>

      {/* 7. Per-part verification breakdown */}
      {activeParts.length > 0 ? (
        <View style={{ gap: SPACE.sm }}>
          <SectionHeader title="Part verification" count={activeParts.length} theme={theme} />
          <SurfaceCard theme={theme}>
            {activeParts.map(({ node, progress, checks }, idx) => {
              const pct = progress.completionPercent ?? 0;
              const stageText =
                progress.deliveryLabel ??
                (node.deliveryStage ? NODE_DELIVERY_LABEL[node.deliveryStage] : `${pct}%`);
              const partPass = checks.filter((c) => c.status === "pass").length;
              const partFail = checks.filter((c) => c.status === "fail").length;
              const dotColor =
                partFail > 0
                  ? theme.colors.statusDanger
                  : progress.isProven && pct >= 75
                    ? theme.colors.statusSuccess
                    : progress.isProven
                      ? theme.colors.accent
                      : theme.colors.statusWarning;

              return (
                <View key={node.id}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => onInspectPart?.(node.id)}
                    style={({ pressed }) => ({
                      paddingVertical: SPACE.sm,
                      gap: 4,
                      opacity: pressed ? 0.78 : 1,
                    })}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: SPACE.sm,
                      }}
                    >
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: SPACE.sm,
                          flex: 1,
                          minWidth: 0,
                        }}
                      >
                        <StatusDot color={dotColor} />
                        <Text
                          style={{
                            fontSize: TYPE.body,
                            fontWeight: "600",
                            color: theme.colors.foreground,
                            flexShrink: 1,
                          }}
                          numberOfLines={1}
                        >
                          {node.label}
                        </Text>
                      </View>
                      <Text
                        style={{
                          fontSize: TYPE.meta,
                          color:
                            pct >= 75 ? theme.colors.statusSuccess : theme.colors.foregroundMuted,
                          fontWeight: "500",
                        }}
                      >
                        {pct}% · {stageText}
                      </Text>
                    </View>
                    <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                      {progress.verifiedSummary ||
                        (progress.isProven
                          ? `${progress.combinedProofs.length} proof item(s)`
                          : "No concrete proof recorded yet.")}
                      {partPass > 0 || partFail > 0
                        ? ` · ${partPass} pass${partFail > 0 ? `, ${partFail} fail` : ""}`
                        : ""}
                    </Text>
                  </Pressable>
                  {idx < activeParts.length - 1 ? <HairlineDivider theme={theme} /> : null}
                </View>
              );
            })}
          </SurfaceCard>
        </View>
      ) : null}
    </View>
  );
}
