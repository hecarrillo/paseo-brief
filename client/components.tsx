import type { PluginHostProps } from "@getpaseo/plugin/client";
import { copyText, Icon, Markdown, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import type { AttachedImageInput, ProjectSubagentRef } from "../shared/contracts";
import { buildMermaidMarkdown, normalizeMermaidFence } from "../shared/diagram";
import {
  computeNodeProgress,
  isScreenshotProof,
  type ArchitectureMap,
  type ArchitectureNode,
  type BriefUpdateEvent,
  type Decision,
  type DecisionStatus,
  type GrillSession,
  type OpenQuestion,
  type ResultCard,
  type ResultCardTone,
} from "../shared/schema";
import type {
  QueuedDecisionNote,
  QueuedNodeNote,
  QueuedQuestionAnswer,
} from "./batch-bar";
import { ProofGallery, type ProofLightboxImage } from "./proof-gallery";
import {
  pickImagesFromDisk,
  subscribeImagePaste,
  type AttachedImageDraft,
} from "./web";

type Theme = PluginHostProps["theme"];

export function formatShortTime(iso: string): string {
  return iso.slice(0, 16).replace("T", " ");
}

export function statusColor(status: DecisionStatus, theme: Theme): string {
  switch (status) {
    case "built":
      return theme.colors.statusSuccess;
    case "agreed":
      return theme.colors.accent;
    case "needs_call":
      return theme.colors.statusWarning;
    case "drifted":
      return theme.colors.statusDanger;
    case "superseded":
      return theme.colors.foregroundMuted;
  }
}

export function statusLabel(status: DecisionStatus): string {
  switch (status) {
    case "built":
      return "Built";
    case "agreed":
      return "Agreed";
    case "needs_call":
      return "Needs call";
    case "drifted":
      return "Drifted";
    case "superseded":
      return "Superseded";
  }
}

function nodeStatusColor(status: ArchitectureNode["status"], theme: Theme): string {
  switch (status) {
    case "added":
      return theme.colors.statusSuccess;
    case "changed":
      return theme.colors.accent;
    case "at_risk":
      return theme.colors.statusWarning;
    case "removed":
      return theme.colors.statusDanger;
    case "unchanged":
      return theme.colors.foregroundMuted;
  }
}

function nodeStatusLabel(status: ArchitectureNode["status"]): string {
  switch (status) {
    case "added":
      return "Added";
    case "changed":
      return "Changed";
    case "at_risk":
      return "At risk";
    case "removed":
      return "Removed";
    case "unchanged":
      return "Unchanged";
  }
}

export function StatusDot({ color, size = 8 }: { color: string; size?: number }) {
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: color,
      }}
    />
  );
}

export function Pill({
  label,
  color,
  backgroundColor,
  borderColor,
}: {
  label: string;
  color: string;
  backgroundColor?: string;
  borderColor?: string;
}) {
  return (
    <View
      style={{
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: borderColor ?? color,
        backgroundColor: backgroundColor ?? "transparent",
      }}
    >
      <Text style={{ color, fontSize: 11, fontWeight: "700" }}>{label}</Text>
    </View>
  );
}

export function ProgressBar({
  percent,
  color,
  height = 5,
  theme,
}: {
  percent: number;
  color: string;
  height?: number;
  theme: Theme;
}) {
  const clamped = Math.min(100, Math.max(0, Math.round(percent)));
  return (
    <View
      style={{
        height,
        borderRadius: height / 2,
        backgroundColor: theme.colors.surface2,
        overflow: "hidden",
        flex: 1,
      }}
    >
      <View
        style={{
          width: `${clamped}%`,
          height: "100%",
          borderRadius: height / 2,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

function resultToneColor(tone: ResultCardTone, theme: Theme): string {
  switch (tone) {
    case "good":
      return theme.colors.statusSuccess;
    case "warn":
      return theme.colors.statusWarning;
    case "bad":
      return theme.colors.statusDanger;
    case "neutral":
      return theme.colors.accent;
  }
}

/** Structured finding/result/example cards for Brief top-level results and Question prompts. */
export function ResultCardGrid({
  cards,
  nodesById,
  nodeLabels,
  onSelectNode,
  theme,
  compact,
}: {
  cards: ResultCard[];
  nodesById?: Map<string, ArchitectureNode>;
  nodeLabels?: Record<string, string>;
  onSelectNode?: (nodeId: string) => void;
  theme: Theme;
  compact: boolean;
}) {
  if (!cards || cards.length === 0) return null;

  return (
    <View
      style={{
        flexDirection: compact ? "column" : "row",
        flexWrap: "wrap",
        gap: 8,
      }}
    >
      {cards.map((card, idx) => {
        const toneColor = resultToneColor(card.tone ?? "neutral", theme);
        const nodeLabel = card.nodeId
          ? (nodesById?.get(card.nodeId)?.label ?? nodeLabels?.[card.nodeId] ?? card.nodeId)
          : null;
        return (
          <View
            key={card.id ?? `res-${idx}-${card.title}`}
            style={{
              flexGrow: 1,
              flexBasis: compact ? undefined : 240,
              backgroundColor: theme.colors.surface1,
              borderColor: theme.colors.border,
              borderLeftColor: toneColor,
              borderWidth: 1,
              borderLeftWidth: 3,
              borderRadius: 8,
              padding: 10,
              gap: 6,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "flex-start",
                gap: 8,
              }}
            >
              <Text
                style={{
                  color: theme.colors.foreground,
                  fontSize: 12,
                  fontWeight: "700",
                  flex: 1,
                  lineHeight: 16,
                }}
              >
                {card.title}
              </Text>
              {card.metric && (
                <Pill
                  label={card.metric}
                  color={toneColor}
                  backgroundColor={theme.colors.surface2}
                />
              )}
            </View>
            <Text style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 17 }}>
              {card.summary}
            </Text>
            {card.example && (
              <View
                style={{
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                  borderWidth: 1,
                  borderRadius: 6,
                  paddingHorizontal: 8,
                  paddingVertical: 6,
                }}
              >
                <Text
                  selectable
                  style={{
                    color: theme.colors.foregroundMuted,
                    fontSize: 11,
                    lineHeight: 15,
                    fontFamily: "monospace",
                  }}
                >
                  {card.example}
                </Text>
              </View>
            )}
            {card.nodeId && nodeLabel && (
              <View style={{ flexDirection: "row", alignItems: "center" }}>
                <Pressable
                  disabled={!onSelectNode}
                  accessibilityRole="button"
                  onPress={() => onSelectNode?.(card.nodeId!)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 7,
                    paddingVertical: 2,
                    borderRadius: 5,
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    borderWidth: 1,
                  }}
                >
                  <Icon name="ArrowUpRight" size={10} color={theme.colors.accent} />
                  <Text style={{ color: theme.colors.accent, fontSize: 10, fontWeight: "600" }}>
                    {nodeLabel}
                  </Text>
                </Pressable>
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
}

/** Compact activity feed showing the latest changes to the Shared Brief. */
export function LatestUpdatesSection({
  updates,
  decisions,
  nodesById,
  priorSeenAt,
  theme,
  onJumpDecision,
  onJumpNode,
}: {
  updates: BriefUpdateEvent[];
  decisions: Decision[];
  nodesById: Map<string, ArchitectureNode>;
  priorSeenAt: string | null;
  theme: Theme;
  onJumpDecision: (decisionId: string) => void;
  onJumpNode: (nodeId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);

  const items = useMemo<BriefUpdateEvent[]>(() => {
    if (updates.length > 0) return updates;
    // Synthesize recent updates from decision history for legacy branch.json files.
    const synthesized: BriefUpdateEvent[] = [];
    for (const dec of decisions) {
      for (let i = 0; i < dec.history.length; i += 1) {
        const h = dec.history[i];
        synthesized.push({
          id: `legacy-${dec.id}-${i}`,
          at: h.at,
          by: h.by,
          kind: h.action === "created" ? "decision_added" : "decision_updated",
          summary: `${dec.id} (${dec.title}): ${h.note ?? h.action}`,
          targetDecisionIds: [dec.id],
          targetNodeIds: dec.affectsNodes,
        });
      }
    }
    synthesized.sort((a, b) => b.at.localeCompare(a.at));
    return synthesized.slice(0, 12);
  }, [decisions, updates]);

  if (items.length === 0) return null;

  const unseenCount = priorSeenAt
    ? items.filter((item) => item.at > priorSeenAt && item.by !== "User").length
    : 0;
  const visible = expanded ? items.slice(0, 15) : items.slice(0, 2);

  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderColor: unseenCount > 0 ? theme.colors.accent : theme.colors.border,
        borderWidth: 1,
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: 10,
        gap: 8,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="Activity" size={13} color={theme.colors.accent} />
          <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700" }}>
            Latest updates
          </Text>
          {unseenCount > 0 && <Pill label={`${unseenCount} new`} color={theme.colors.accent} />}
        </View>
        {items.length > 2 && (
          <Pressable
            accessibilityRole="button"
            onPress={() => setExpanded((prev) => !prev)}
            style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
          >
            <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>
              {expanded ? "Show less" : `Show all (${items.length})`}
            </Text>
            <Icon
              name={expanded ? "ChevronUp" : "ChevronDown"}
              size={12}
              color={theme.colors.accent}
            />
          </Pressable>
        )}
      </View>

      <View style={{ gap: 6 }}>
        {visible.map((event) => {
          const isNew = Boolean(priorSeenAt && event.at > priorSeenAt && event.by !== "User");
          return (
            <View
              key={event.id}
              style={{
                flexDirection: "row",
                alignItems: "flex-start",
                gap: 8,
                paddingTop: 4,
                borderTopWidth: 1,
                borderTopColor: theme.colors.border,
              }}
            >
              <View style={{ paddingTop: 5 }}>
                <StatusDot
                  color={isNew ? theme.colors.accent : theme.colors.foregroundMuted}
                  size={6}
                />
              </View>
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 17 }}>
                  {event.summary}
                </Text>
                <View
                  style={{
                    flexDirection: "row",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: 5,
                  }}
                >
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>
                    {formatShortTime(event.at)} · {event.by}
                    {event.commit ? ` · ${event.commit.slice(0, 7)}` : ""}
                  </Text>
                  {event.targetDecisionIds.slice(0, 3).map((decId) => (
                    <Pressable
                      key={`d-${event.id}-${decId}`}
                      accessibilityRole="button"
                      onPress={() => onJumpDecision(decId)}
                      style={{
                        backgroundColor: theme.colors.surface2,
                        paddingHorizontal: 6,
                        paddingVertical: 1,
                        borderRadius: 4,
                      }}
                    >
                      <Text style={{ color: theme.colors.accent, fontSize: 10, fontWeight: "700" }}>
                        {decId}
                      </Text>
                    </Pressable>
                  ))}
                  {event.targetNodeIds.slice(0, 2).map((nodeId) => (
                    <Pressable
                      key={`n-${event.id}-${nodeId}`}
                      accessibilityRole="button"
                      onPress={() => onJumpNode(nodeId)}
                      style={{
                        backgroundColor: theme.colors.surface2,
                        paddingHorizontal: 6,
                        paddingVertical: 1,
                        borderRadius: 4,
                      }}
                    >
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>
                        {nodesById.get(nodeId)?.label ?? nodeId}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            </View>
          );
        })}
      </View>
    </View>
  );
}

/** Diagram-first architecture view with fixed Mermaid + native Layer Map and expandable architecture parts with screenshot proofs. */
export function DiagramSection({
  workspaceId,
  architecture,
  decisionsById,
  decisionsByNode,
  questionNodeIds,
  branchDone = false,
  expandedNodeId,
  filterNodeId,
  queuedNodeNotes,
  onToggleExpandNode,
  onFilterByNode,
  onJumpDecision,
  onQueueNodeNote,
  onRemoveNodeNote,
  onSendNodeNoteNow,
  onPreviewImage,
  theme,
  compact,
}: {
  workspaceId: string;
  architecture: ArchitectureMap;
  decisionsById?: Map<string, Decision>;
  decisionsByNode: Map<string, string[]>;
  questionNodeIds: Set<string>;
  branchDone?: boolean;
  expandedNodeId: string | null;
  filterNodeId?: string | null;
  queuedNodeNotes?: Map<string, QueuedNodeNote>;
  onToggleExpandNode: (nodeId: string | null) => void;
  onFilterByNode?: (nodeId: string | null) => void;
  onJumpDecision?: (decisionId: string) => void;
  onQueueNodeNote?: (note: QueuedNodeNote) => void;
  onRemoveNodeNote?: (nodeId: string) => void;
  onSendNodeNoteNow?: (note: QueuedNodeNote) => void;
  onPreviewImage?: (img: ProofLightboxImage) => void;
  theme: Theme;
  compact: boolean;
}) {
  const [diagramMode, setDiagramMode] = useState<"flow" | "layers">("flow");
  const [direction, setDirection] = useState<"TD" | "LR">(
    compact || architecture.nodes.length > 5 ? "TD" : "LR",
  );
  const [nodeComposerId, setNodeComposerId] = useState<string | null>(null);
  const [nodeDraftText, setNodeDraftText] = useState("");

  const nodeProgressById = useMemo(() => {
    const map = new Map<string, ReturnType<typeof computeNodeProgress>>();
    for (const node of architecture.nodes) {
      const linkedIds = decisionsByNode.get(node.id) ?? [];
      const linkedDecs = linkedIds
        .map((id) => decisionsById?.get(id))
        .filter((d): d is Decision => Boolean(d));
      map.set(node.id, computeNodeProgress(node, linkedDecs, { branchDone }));
    }
    return map;
  }, [architecture.nodes, branchDone, decisionsById, decisionsByNode]);

  const nodeCompletionById = useMemo(() => {
    const map = new Map<string, number | null>();
    for (const [id, prog] of nodeProgressById.entries()) {
      map.set(id, prog.completionPercent);
    }
    return map;
  }, [nodeProgressById]);

  const archProgressTotals = useMemo(() => {
    let sum = 0;
    let pctCount = 0;
    let proven = 0;
    let active = 0;
    for (const prog of nodeProgressById.values()) {
      if (prog.isActivePart) {
        active += 1;
        if (prog.isProven) proven += 1;
      }
      if (prog.completionPercent !== null) {
        sum += prog.completionPercent;
        pctCount += 1;
      }
    }
    return {
      percent: pctCount > 0 ? Math.round(sum / pctCount) : null,
      proven,
      active,
    };
  }, [nodeProgressById]);

  // Deliberately omit expandedNodeId from Mermaid inputs so expanding a part never flickers the diagram.
  const mermaidMarkdown = useMemo(
    () =>
      buildMermaidMarkdown(architecture, {
        direction,
        questionNodeIds,
        nodeCompletionById,
      }),
    [architecture, direction, questionNodeIds, nodeCompletionById],
  );

  const nodeLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const node of architecture.nodes) {
      map.set(node.id, node.label);
    }
    return map;
  }, [architecture.nodes]);

  const layers = useMemo(() => {
    const grouped = new Map<string, ArchitectureNode[]>();
    for (const node of architecture.nodes) {
      const layer = node.layer?.trim() || "Components";
      const list = grouped.get(layer) ?? [];
      list.push(node);
      grouped.set(layer, list);
    }
    return Array.from(grouped.entries());
  }, [architecture.nodes]);

  if (!mermaidMarkdown && architecture.nodes.length === 0) {
    return (
      <View
        style={{
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
          borderWidth: 1,
          borderRadius: 12,
          padding: 14,
        }}
      >
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
          No diagram yet. Select Sync to build the map.
        </Text>
      </View>
    );
  }

  return (
    <View style={{ gap: 10 }}>
      {/* Visual Diagram Card */}
      <View
        style={{
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
          borderWidth: 1,
          borderRadius: 12,
          padding: compact ? 10 : 14,
          gap: 10,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700" }}>
              Diagram
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <StatusDot color={theme.colors.statusSuccess} size={6} />
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>Added</Text>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <StatusDot color={theme.colors.accent} size={6} />
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>Changed</Text>
              </View>
            </View>
          </View>

          <View style={{ flexDirection: "row", gap: 4, alignItems: "center" }}>
            {diagramMode === "flow" && (
              <Pressable
                accessibilityRole="button"
                onPress={() => setDirection((prev) => (prev === "TD" ? "LR" : "TD"))}
                style={{
                  paddingHorizontal: 7,
                  paddingVertical: 3,
                  borderRadius: 6,
                  backgroundColor: theme.colors.surface2,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                }}
              >
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, fontWeight: "600" }}>
                  {direction === "TD" ? "Vertical" : "Horizontal"}
                </Text>
              </Pressable>
            )}
            {(
              [
                ["flow", "Flowchart"],
                ["layers", "Layer map"],
              ] as const
            ).map(([mode, label]) => {
              const active = diagramMode === mode;
              return (
                <Pressable
                  key={mode}
                  accessibilityRole="button"
                  onPress={() => setDiagramMode(mode)}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    borderRadius: 999,
                    backgroundColor: active ? theme.colors.accent : theme.colors.surface2,
                    borderWidth: 1,
                    borderColor: active ? theme.colors.accent : theme.colors.border,
                  }}
                >
                  <Text
                    style={{
                      color: active ? theme.colors.accentForeground : theme.colors.foregroundMuted,
                      fontSize: 10,
                      fontWeight: "700",
                    }}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {diagramMode === "flow" && mermaidMarkdown ? (
          <View style={{ minHeight: 160 }}>
            <Markdown>{mermaidMarkdown}</Markdown>
          </View>
        ) : (
          <View
            style={{
              flexDirection: compact ? "column" : "row",
              flexWrap: "wrap",
              gap: 10,
              alignItems: "stretch",
            }}
          >
            {layers.map(([layerName, nodes], layerIdx) => (
              <View
                key={layerName}
                style={{
                  flex: compact ? undefined : 1,
                  minWidth: compact ? undefined : 160,
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                  borderWidth: 1,
                  borderRadius: 10,
                  padding: 10,
                  gap: 8,
                }}
              >
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <Text
                    style={{
                      color: theme.colors.foregroundMuted,
                      fontSize: 10,
                      fontWeight: "700",
                      letterSpacing: 0.6,
                    }}
                  >
                    {layerName.toUpperCase()}
                  </Text>
                  {layerIdx < layers.length - 1 && (
                    <Icon
                      name={compact ? "ArrowDown" : "ArrowRight"}
                      size={11}
                      color={theme.colors.foregroundMuted}
                    />
                  )}
                </View>
                {nodes.map((node) => {
                  const isExpanded = expandedNodeId === node.id;
                  const dotColor = questionNodeIds.has(node.id)
                    ? theme.colors.statusWarning
                    : nodeStatusColor(node.status, theme);
                  const shotCount = node.proof.filter(isScreenshotProof).length;
                  const outgoing = architecture.edges.filter((e) => e.from === node.id);

                  return (
                    <Pressable
                      key={node.id}
                      accessibilityRole="button"
                      onPress={() => onToggleExpandNode(isExpanded ? null : node.id)}
                      style={{
                        backgroundColor: theme.colors.surface1,
                        borderColor: isExpanded ? theme.colors.accent : dotColor,
                        borderWidth: isExpanded ? 2 : 1,
                        borderRadius: 8,
                        padding: 8,
                        gap: 4,
                      }}
                    >
                      <View
                        style={{
                          flexDirection: "row",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
                          <StatusDot color={dotColor} size={7} />
                          <Text
                            numberOfLines={1}
                            style={{
                              color: theme.colors.foreground,
                              fontSize: 12,
                              fontWeight: "700",
                              flex: 1,
                            }}
                          >
                            {node.label}
                          </Text>
                        </View>
                        {shotCount > 0 && (
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                            <Icon name="Camera" size={10} color={theme.colors.statusSuccess} />
                            <Text style={{ color: theme.colors.statusSuccess, fontSize: 10, fontWeight: "700" }}>
                              {shotCount}
                            </Text>
                          </View>
                        )}
                      </View>
                      {outgoing.slice(0, 2).map((edge, idx) => (
                        <Text
                          key={`${edge.from}-${edge.to}-${idx}`}
                          numberOfLines={1}
                          style={{
                            color: edge.changed ? theme.colors.accent : theme.colors.foregroundMuted,
                            fontSize: 10,
                          }}
                        >
                          → {edge.label} → {nodeLabelById.get(edge.to) ?? edge.to}
                        </Text>
                      ))}
                    </Pressable>
                  );
                })}
              </View>
            ))}
          </View>
        )}
      </View>

      {/* Expandable Architecture Parts with Completion % and Proof It Works */}
      {architecture.nodes.length > 0 && (
        <View style={{ gap: 6 }}>
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 6,
            }}
          >
            <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "700" }}>
              Architecture &amp; Proof ({architecture.nodes.length})
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              {archProgressTotals.percent !== null && (
                <Pill
                  label={`${archProgressTotals.percent}% complete`}
                  color={
                    archProgressTotals.percent === 100
                      ? theme.colors.statusSuccess
                      : theme.colors.accent
                  }
                />
              )}
              {archProgressTotals.active > 0 && (
                <Pill
                  label={`${archProgressTotals.proven}/${archProgressTotals.active} proven`}
                  color={
                    archProgressTotals.proven === archProgressTotals.active
                      ? theme.colors.statusSuccess
                      : theme.colors.statusWarning
                  }
                />
              )}
            </View>
          </View>
          {architecture.nodes.map((node) => {
            const expanded = expandedNodeId === node.id;
            const dotColor = questionNodeIds.has(node.id)
              ? theme.colors.statusWarning
              : nodeStatusColor(node.status, theme);
            const linkedIds = decisionsByNode.get(node.id) ?? [];
            const progress =
              nodeProgressById.get(node.id) ?? computeNodeProgress(node, [], { branchDone });
            const combinedProofs = progress.combinedProofs;
            const shotCount = combinedProofs.filter(isScreenshotProof).length;
            const pct = progress.completionPercent;
            const pctColor =
              pct === 100
                ? theme.colors.statusSuccess
                : pct !== null && pct >= 75
                  ? theme.colors.accent
                  : pct !== null && pct > 0
                    ? theme.colors.statusWarning
                    : theme.colors.foregroundMuted;
            const nodeEdges = expanded
              ? architecture.edges.filter((edge) => edge.from === node.id || edge.to === node.id)
              : [];
            const isFiltering = filterNodeId === node.id;

            return (
              <View
                key={node.id}
                style={{
                  backgroundColor: theme.colors.surface1,
                  borderColor: expanded ? theme.colors.accent : theme.colors.border,
                  borderWidth: 1,
                  borderRadius: 10,
                  overflow: "hidden",
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  onPress={() => onToggleExpandNode(expanded ? null : node.id)}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 9,
                    gap: 6,
                  }}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
                      <StatusDot color={dotColor} size={8} />
                      <Text
                        numberOfLines={1}
                        style={{
                          color: theme.colors.foreground,
                          fontSize: 13,
                          fontWeight: "600",
                          flexShrink: 1,
                        }}
                      >
                        {node.label}
                      </Text>
                      {node.layer && (
                        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                          {node.layer}
                        </Text>
                      )}
                    </View>

                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      {queuedNodeNotes?.has(node.id) && (
                        <Pill label="Queued" color={theme.colors.accent} />
                      )}
                      {pct !== null && (
                        <Pill
                          label={
                            progress.deliveryLabel
                              ? `${pct}% · ${progress.deliveryLabel}`
                              : `${pct}%`
                          }
                          color={pctColor}
                          backgroundColor={theme.colors.surface2}
                        />
                      )}
                      {progress.isProven ? (
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 3,
                            paddingHorizontal: 6,
                            paddingVertical: 2,
                            borderRadius: 999,
                            backgroundColor: theme.colors.surface2,
                            borderWidth: 1,
                            borderColor: theme.colors.statusSuccess,
                          }}
                        >
                          <Icon
                            name={shotCount > 0 ? "Camera" : "CheckCircle2"}
                            size={10}
                            color={theme.colors.statusSuccess}
                          />
                          <Text
                            style={{
                              color: theme.colors.statusSuccess,
                              fontSize: 10,
                              fontWeight: "700",
                            }}
                          >
                            {combinedProofs.length > 0
                              ? `Proven · ${combinedProofs.length}`
                              : "Proven"}
                          </Text>
                        </View>
                      ) : progress.isActivePart ? (
                        <Pill label="Needs proof" color={theme.colors.statusWarning} />
                      ) : null}
                      <Pill label={nodeStatusLabel(node.status)} color={dotColor} />
                      <Icon
                        name={expanded ? "ChevronDown" : "ChevronRight"}
                        size={14}
                        color={theme.colors.foregroundMuted}
                      />
                    </View>
                  </View>

                  {!expanded && (pct !== null || progress.verifiedSummary) && (
                    <View style={{ gap: 4, paddingLeft: 16 }}>
                      {pct !== null && (
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                          <ProgressBar percent={pct} color={pctColor} height={4} theme={theme} />
                        </View>
                      )}
                      {progress.verifiedSummary && (
                        <Text
                          numberOfLines={1}
                          style={{
                            color: progress.isProven
                              ? theme.colors.statusSuccess
                              : theme.colors.foregroundMuted,
                            fontSize: 11,
                          }}
                        >
                          Proof: {progress.verifiedSummary}
                        </Text>
                      )}
                    </View>
                  )}
                </Pressable>

                {expanded && (
                  <View
                    style={{
                      borderTopWidth: 1,
                      borderTopColor: theme.colors.border,
                      padding: 12,
                      gap: 10,
                      backgroundColor: theme.colors.surface0,
                    }}
                  >
                    {pct !== null && (
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <ProgressBar percent={pct} color={pctColor} height={6} theme={theme} />
                        <Text style={{ color: pctColor, fontSize: 11, fontWeight: "700" }}>
                          {pct}%{progress.deliveryLabel ? ` · ${progress.deliveryLabel}` : ""}
                        </Text>
                      </View>
                    )}

                    {/* Proof it works FIRST */}
                    <View
                      style={{
                        backgroundColor: theme.colors.surface1,
                        borderColor: progress.isProven
                          ? theme.colors.statusSuccess
                          : theme.colors.border,
                        borderWidth: 1,
                        borderRadius: 8,
                        padding: 10,
                        gap: 8,
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <Icon
                          name={progress.isProven ? "CheckCircle2" : "AlertCircle"}
                          size={13}
                          color={
                            progress.isProven
                              ? theme.colors.statusSuccess
                              : theme.colors.statusWarning
                          }
                        />
                        <Text
                          style={{
                            color: theme.colors.foreground,
                            fontSize: 12,
                            fontWeight: "700",
                          }}
                        >
                          Proof it works
                        </Text>
                      </View>
                      {progress.verifiedSummary && (
                        <Text style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 17 }}>
                          {progress.verifiedSummary}
                        </Text>
                      )}
                      {combinedProofs.length > 0 ? (
                        <ProofGallery
                          workspaceId={workspaceId}
                          proofs={combinedProofs}
                          theme={theme}
                          compact={compact}
                          onPreviewImage={onPreviewImage}
                        />
                      ) : !progress.verifiedSummary ? (
                        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                          No verification proof attached yet. Ask the agent to add tests, dry-run
                          checks, or screenshots to this part.
                        </Text>
                      ) : null}
                    </View>

                    <Text style={{ color: theme.colors.foreground, fontSize: 13, lineHeight: 19 }}>
                      {node.role}
                    </Text>

                    {nodeEdges.length > 0 && (
                      <View style={{ gap: 3 }}>
                        {nodeEdges.map((edge, idx) => (
                          <Text
                            key={`${edge.from}-${edge.to}-${idx}`}
                            style={{
                              color: edge.changed ? theme.colors.accent : theme.colors.foregroundMuted,
                              fontSize: 12,
                            }}
                          >
                            {nodeLabelById.get(edge.from) ?? edge.from} → {edge.label} →{" "}
                            {nodeLabelById.get(edge.to) ?? edge.to}
                          </Text>
                        ))}
                      </View>
                    )}

                    {node.files.length > 0 && (
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                        {node.files.map((file) => (
                          <View
                            key={file}
                            style={{
                              backgroundColor: theme.colors.surface2,
                              paddingHorizontal: 6,
                              paddingVertical: 2,
                              borderRadius: 4,
                            }}
                          >
                            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                              {file}
                            </Text>
                          </View>
                        ))}
                      </View>
                    )}

                    {linkedIds.length > 0 && (
                      <View
                        style={{
                          flexDirection: "row",
                          flexWrap: "wrap",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        {linkedIds.map((decId) => {
                          const dec = decisionsById?.get(decId);
                          return (
                            <Pressable
                              key={decId}
                              accessibilityRole="button"
                              onPress={() => onJumpDecision?.(decId)}
                              style={{
                                backgroundColor: theme.colors.surface2,
                                borderColor: theme.colors.border,
                                borderWidth: 1,
                                paddingHorizontal: 7,
                                paddingVertical: 3,
                                borderRadius: 6,
                              }}
                            >
                              <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>
                                {decId}
                                {dec ? `: ${dec.title}` : ""}
                              </Text>
                            </Pressable>
                          );
                        })}
                        {onFilterByNode && (
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => onFilterByNode(isFiltering ? null : node.id)}
                            style={{
                              paddingHorizontal: 8,
                              paddingVertical: 3,
                              borderRadius: 999,
                              backgroundColor: isFiltering
                                ? theme.colors.accent
                                : theme.colors.surface2,
                              borderWidth: 1,
                              borderColor: isFiltering
                                ? theme.colors.accent
                                : theme.colors.border,
                            }}
                          >
                            <Text
                              style={{
                                color: isFiltering
                                  ? theme.colors.accentForeground
                                  : theme.colors.foregroundMuted,
                                fontSize: 11,
                                fontWeight: "600",
                              }}
                            >
                              {isFiltering ? "Filtering decisions ×" : "Filter decisions"}
                            </Text>
                          </Pressable>
                        )}
                      </View>
                    )}
                    {(onQueueNodeNote || onSendNodeNoteNow) && (
                      <View style={{ gap: 8, marginTop: 2 }}>
                        {nodeComposerId !== node.id ? (
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <Pressable
                              accessibilityRole="button"
                              onPress={() => {
                                setNodeDraftText(queuedNodeNotes?.get(node.id)?.message ?? "");
                                setNodeComposerId(node.id);
                              }}
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 5,
                                paddingHorizontal: 9,
                                paddingVertical: 5,
                                borderRadius: 6,
                                backgroundColor: theme.colors.surface2,
                                borderColor: queuedNodeNotes?.has(node.id)
                                  ? theme.colors.accent
                                  : theme.colors.border,
                                borderWidth: 1,
                              }}
                            >
                              <Icon name="MessageSquare" size={12} color={theme.colors.foreground} />
                              <Text style={{ color: theme.colors.foreground, fontSize: 11, fontWeight: "600" }}>
                                {queuedNodeNotes?.has(node.id) ? "Edit queued note" : "Message agent"}
                              </Text>
                            </Pressable>
                            {queuedNodeNotes?.has(node.id) && onRemoveNodeNote && (
                              <Pressable
                                accessibilityRole="button"
                                onPress={() => onRemoveNodeNote(node.id)}
                                style={{
                                  paddingHorizontal: 8,
                                  paddingVertical: 5,
                                  borderRadius: 6,
                                  backgroundColor: theme.colors.surface2,
                                }}
                              >
                                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
                                  Remove
                                </Text>
                              </Pressable>
                            )}
                          </View>
                        ) : (
                          <View
                            style={{
                              backgroundColor: theme.colors.surface1,
                              borderColor: theme.colors.border,
                              borderWidth: 1,
                              borderRadius: 8,
                              padding: 10,
                              gap: 8,
                            }}
                          >
                            <TextInput
                              value={nodeDraftText}
                              onChangeText={setNodeDraftText}
                              placeholder={`Note on ${node.label} (e.g. screenshot check or change request)...`}
                              placeholderTextColor={theme.colors.foregroundMuted}
                              multiline
                              style={{
                                backgroundColor: theme.colors.surface2,
                                borderColor: theme.colors.border,
                                borderWidth: 1,
                                borderRadius: 8,
                                paddingHorizontal: 10,
                                paddingVertical: 7,
                                color: theme.colors.foreground,
                                fontSize: 12,
                                minHeight: 44,
                              }}
                            />
                            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 6, flexWrap: "wrap" }}>
                              <Pressable
                                accessibilityRole="button"
                                onPress={() => {
                                  setNodeComposerId(null);
                                  setNodeDraftText("");
                                }}
                                style={{
                                  paddingHorizontal: 9,
                                  paddingVertical: 5,
                                  borderRadius: 6,
                                  backgroundColor: theme.colors.surface2,
                                }}
                              >
                                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
                                  Cancel
                                </Text>
                              </Pressable>
                              {onSendNodeNoteNow && (
                                <Pressable
                                  disabled={!nodeDraftText.trim()}
                                  accessibilityRole="button"
                                  onPress={() => {
                                    onSendNodeNoteNow({
                                      nodeId: node.id,
                                      nodeLabel: node.label,
                                      message: nodeDraftText.trim(),
                                    });
                                    setNodeComposerId(null);
                                    setNodeDraftText("");
                                  }}
                                  style={{
                                    paddingHorizontal: 9,
                                    paddingVertical: 5,
                                    borderRadius: 6,
                                    backgroundColor: theme.colors.surface2,
                                    borderColor: theme.colors.border,
                                    borderWidth: 1,
                                    opacity: !nodeDraftText.trim() ? 0.5 : 1,
                                  }}
                                >
                                  <Text style={{ color: theme.colors.foreground, fontSize: 11, fontWeight: "600" }}>
                                    Send now
                                  </Text>
                                </Pressable>
                              )}
                              {onQueueNodeNote && (
                                <Pressable
                                  disabled={!nodeDraftText.trim()}
                                  accessibilityRole="button"
                                  onPress={() => {
                                    onQueueNodeNote({
                                      nodeId: node.id,
                                      nodeLabel: node.label,
                                      message: nodeDraftText.trim(),
                                    });
                                    setNodeComposerId(null);
                                    setNodeDraftText("");
                                  }}
                                  style={{
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: 5,
                                    paddingHorizontal: 10,
                                    paddingVertical: 5,
                                    borderRadius: 6,
                                    backgroundColor: theme.colors.accent,
                                    opacity: !nodeDraftText.trim() ? 0.5 : 1,
                                  }}
                                >
                                  <Icon name="Plus" size={11} color={theme.colors.accentForeground} />
                                  <Text
                                    style={{
                                      color: theme.colors.accentForeground,
                                      fontSize: 11,
                                      fontWeight: "700",
                                    }}
                                  >
                                    {queuedNodeNotes?.has(node.id) ? "Update batch" : "Add to batch"}
                                  </Text>
                                </Pressable>
                              )}
                            </View>
                          </View>
                        )}
                      </View>
                    )}
                  </View>
                )}
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

/** Compact 1-line accordion row for a locked decision; expands on tap with screenshot proofs. */
export function DecisionRow({
  workspaceId,
  decision,
  nodesById,
  theme,
  compact,
  expanded,
  isNewSinceSeen,
  queuedNote,
  onToggle,
  updating,
  onSendNote,
  onQueueNote,
  onRemoveQueuedNote,
  onSelectNode,
  onPreviewImage,
}: {
  workspaceId: string;
  decision: Decision;
  nodesById: Map<string, ArchitectureNode>;
  theme: Theme;
  compact: boolean;
  expanded: boolean;
  isNewSinceSeen: boolean;
  queuedNote?: QueuedDecisionNote;
  onToggle: () => void;
  updating: boolean;
  onSendNote: (payload: {
    decisionId: string;
    status: DecisionStatus;
    message?: string;
    notifyAgent: boolean;
  }) => void;
  onQueueNote?: (note: QueuedDecisionNote) => void;
  onRemoveQueuedNote?: (decisionId: string) => void;
  onSelectNode: (nodeId: string) => void;
  onPreviewImage?: (img: ProofLightboxImage) => void;
}) {
  const [showHistory, setShowHistory] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [draftMessage, setDraftMessage] = useState("");
  const [draftStatus, setDraftStatus] = useState<DecisionStatus>(
    decision.status === "drifted" || decision.status === "needs_call" ? "agreed" : "needs_call",
  );
  const color = statusColor(decision.status, theme);
  const needsAttention = decision.status === "drifted" || decision.status === "needs_call";
  const shotCount = decision.proof.filter(isScreenshotProof).length;

  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderColor: needsAttention ? color : theme.colors.border,
        borderWidth: 1,
        borderRadius: 10,
        overflow: "hidden",
        opacity: decision.status === "superseded" ? 0.6 : 1,
      }}
    >
      <Pressable
        accessibilityRole="button"
        onPress={onToggle}
        style={{
          paddingHorizontal: 12,
          paddingVertical: 10,
          gap: 4,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
            <StatusDot color={color} />
            <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "700" }}>
              {decision.id}
            </Text>
            <Text
              numberOfLines={expanded ? undefined : 1}
              style={{
                color: theme.colors.foreground,
                fontSize: 13,
                fontWeight: "600",
                flex: 1,
              }}
            >
              {decision.title}
            </Text>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {queuedNote && <Pill label="Queued" color={theme.colors.accent} />}
            {shotCount > 0 && (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 3,
                  paddingHorizontal: 6,
                  paddingVertical: 2,
                  borderRadius: 999,
                  backgroundColor: theme.colors.surface2,
                  borderWidth: 1,
                  borderColor: theme.colors.statusSuccess,
                }}
              >
                <Icon name="Camera" size={10} color={theme.colors.statusSuccess} />
                <Text
                  style={{
                    color: theme.colors.statusSuccess,
                    fontSize: 10,
                    fontWeight: "700",
                  }}
                >
                  {shotCount}
                </Text>
              </View>
            )}
            {isNewSinceSeen && <Pill label="Changed" color={theme.colors.accent} />}
            <Pill label={statusLabel(decision.status)} color={color} />
            <Icon
              name={expanded ? "ChevronDown" : "ChevronRight"}
              size={14}
              color={theme.colors.foregroundMuted}
            />
          </View>
        </View>

        {!expanded && decision.driftNote && (
          <Text
            numberOfLines={1}
            style={{ color: theme.colors.statusDanger, fontSize: 12, paddingLeft: 16 }}
          >
            {decision.driftNote}
          </Text>
        )}
      </Pressable>

      {expanded && (
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
            padding: 12,
            gap: 8,
            backgroundColor: theme.colors.surface0,
          }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 13, lineHeight: 19 }}>
            {decision.decision}
          </Text>

          {decision.rationale && (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
              Why: {decision.rationale}
            </Text>
          )}

          {decision.driftNote && (
            <View
              style={{
                borderColor: theme.colors.statusDanger,
                borderWidth: 1,
                borderRadius: 6,
                padding: 8,
              }}
            >
              <Text style={{ color: theme.colors.statusDanger, fontSize: 12, fontWeight: "600" }}>
                {decision.driftNote}
              </Text>
            </View>
          )}

          {decision.affectsNodes.length > 0 && (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {decision.affectsNodes.map((nodeId) => {
                const node = nodesById.get(nodeId);
                return (
                  <Pressable
                    key={nodeId}
                    accessibilityRole="button"
                    onPress={() => onSelectNode(nodeId)}
                    style={{
                      backgroundColor: theme.colors.surface2,
                      paddingHorizontal: 7,
                      paddingVertical: 3,
                      borderRadius: 6,
                    }}
                  >
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                      {node ? node.label : nodeId}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          <ProofGallery
            workspaceId={workspaceId}
            proofs={decision.proof}
            theme={theme}
            compact={compact}
            onPreviewImage={onPreviewImage}
          />

          {decision.history.length > 0 && (
            <View style={{ gap: 4 }}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setShowHistory((prev) => !prev)}
                style={{ flexDirection: "row", alignItems: "center", gap: 5 }}
              >
                <Icon
                  name={showHistory ? "ChevronDown" : "ChevronRight"}
                  size={12}
                  color={theme.colors.foregroundMuted}
                />
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
                  History ({decision.history.length})
                </Text>
              </Pressable>
              {showHistory &&
                decision.history
                  .slice(-5)
                  .reverse()
                  .map((entry, idx) => (
                    <Text
                      key={`${entry.at}-${idx}`}
                      style={{ color: theme.colors.foregroundMuted, fontSize: 11, paddingLeft: 16 }}
                    >
                      {formatShortTime(entry.at)} · {entry.by} · {entry.action}
                      {entry.note ? ` (${entry.note})` : ""}
                    </Text>
                  ))}
            </View>
          )}

          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 8,
              marginTop: 2,
            }}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
              Updated {formatShortTime(decision.updatedAt)}
              {decision.updatedByAgentTitle ? ` by ${decision.updatedByAgentTitle}` : ""}
            </Text>

            <View style={{ flexDirection: "row", gap: 6 }}>
              {!composerOpen && (
                <Pressable
                  disabled={updating}
                  accessibilityRole="button"
                  onPress={() => {
                    setDraftMessage(queuedNote?.message ?? "");
                    setDraftStatus(
                      queuedNote?.status ??
                        (decision.status === "drifted" || decision.status === "needs_call"
                          ? "agreed"
                          : "needs_call"),
                    );
                    setComposerOpen(true);
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingHorizontal: 9,
                    paddingVertical: 5,
                    borderRadius: 6,
                    backgroundColor: theme.colors.surface2,
                    borderColor: queuedNote ? theme.colors.accent : theme.colors.border,
                    borderWidth: 1,
                  }}
                >
                  <Icon name="MessageSquare" size={12} color={theme.colors.foreground} />
                  <Text
                    style={{ color: theme.colors.foreground, fontSize: 11, fontWeight: "600" }}
                  >
                    {queuedNote ? "Edit queued note" : "Message agent"}
                  </Text>
                </Pressable>
              )}
              {queuedNote && !composerOpen && onRemoveQueuedNote && (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => onRemoveQueuedNote(decision.id)}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 5,
                    borderRadius: 6,
                    backgroundColor: theme.colors.surface2,
                  }}
                >
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
                    Remove
                  </Text>
                </Pressable>
              )}
              {(decision.status === "drifted" || decision.status === "needs_call") &&
                !composerOpen && (
                  <Pressable
                    disabled={updating}
                    accessibilityRole="button"
                    onPress={() =>
                      onSendNote({
                        decisionId: decision.id,
                        status: "agreed",
                        notifyAgent: true,
                      })
                    }
                    style={{
                      paddingHorizontal: 9,
                      paddingVertical: 5,
                      borderRadius: 6,
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.accent,
                      borderWidth: 1,
                    }}
                  >
                    <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>
                      Approve
                    </Text>
                  </Pressable>
                )}
            </View>
          </View>

          {composerOpen && (
            <View
              style={{
                backgroundColor: theme.colors.surface1,
                borderColor: theme.colors.border,
                borderWidth: 1,
                borderRadius: 8,
                padding: 10,
                gap: 8,
              }}
            >
              <TextInput
                value={draftMessage}
                onChangeText={setDraftMessage}
                placeholder={`Tell the agent what is wrong or what to change on ${decision.id}...`}
                placeholderTextColor={theme.colors.foregroundMuted}
                multiline
                style={{
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                  borderWidth: 1,
                  borderRadius: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 7,
                  color: theme.colors.foreground,
                  fontSize: 12,
                  minHeight: 44,
                }}
              />
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 6,
                }}
              >
                <View style={{ flexDirection: "row", gap: 4 }}>
                  {(
                    [
                      ["needs_call", "Flag issue"],
                      ["agreed", "Keep agreed"],
                    ] as const
                  ).map(([st, label]) => {
                    const active = draftStatus === st;
                    return (
                      <Pressable
                        key={st}
                        accessibilityRole="button"
                        onPress={() => setDraftStatus(st)}
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 4,
                          borderRadius: 999,
                          backgroundColor: active ? theme.colors.accent : theme.colors.surface2,
                          borderWidth: 1,
                          borderColor: active ? theme.colors.accent : theme.colors.border,
                        }}
                      >
                        <Text
                          style={{
                            color: active
                              ? theme.colors.accentForeground
                              : theme.colors.foregroundMuted,
                            fontSize: 11,
                            fontWeight: "600",
                          }}
                        >
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      setComposerOpen(false);
                      setDraftMessage("");
                    }}
                    style={{
                      paddingHorizontal: 9,
                      paddingVertical: 5,
                      borderRadius: 6,
                      backgroundColor: theme.colors.surface2,
                    }}
                  >
                    <Text
                      style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}
                    >
                      Cancel
                    </Text>
                  </Pressable>
                  <Pressable
                    disabled={updating || !draftMessage.trim()}
                    accessibilityRole="button"
                    onPress={() => {
                      onSendNote({
                        decisionId: decision.id,
                        status: draftStatus,
                        message: draftMessage.trim(),
                        notifyAgent: true,
                      });
                      setComposerOpen(false);
                      setDraftMessage("");
                    }}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      paddingHorizontal: 10,
                      paddingVertical: 5,
                      borderRadius: 6,
                      backgroundColor: onQueueNote ? theme.colors.surface2 : theme.colors.accent,
                      borderWidth: onQueueNote ? 1 : 0,
                      borderColor: theme.colors.border,
                      opacity: updating || !draftMessage.trim() ? 0.5 : 1,
                    }}
                  >
                    <Icon
                      name="Send"
                      size={11}
                      color={onQueueNote ? theme.colors.foreground : theme.colors.accentForeground}
                    />
                    <Text
                      style={{
                        color: onQueueNote ? theme.colors.foreground : theme.colors.accentForeground,
                        fontSize: 11,
                        fontWeight: onQueueNote ? "600" : "700",
                      }}
                    >
                      {onQueueNote ? "Send now" : "Send"}
                    </Text>
                  </Pressable>
                  {onQueueNote && (
                    <Pressable
                      disabled={updating || !draftMessage.trim()}
                      accessibilityRole="button"
                      onPress={() => {
                        onQueueNote({
                          decisionId: decision.id,
                          decisionTitle: decision.title,
                          status: draftStatus,
                          message: draftMessage.trim(),
                        });
                        setComposerOpen(false);
                        setDraftMessage("");
                      }}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 5,
                        paddingHorizontal: 10,
                        paddingVertical: 5,
                        borderRadius: 6,
                        backgroundColor: theme.colors.accent,
                        opacity: updating || !draftMessage.trim() ? 0.5 : 1,
                      }}
                    >
                      <Icon name="Plus" size={11} color={theme.colors.accentForeground} />
                      <Text
                        style={{
                          color: theme.colors.accentForeground,
                          fontSize: 11,
                          fontWeight: "700",
                        }}
                      >
                        {queuedNote ? "Update batch" : "Add to batch"}
                      </Text>
                    </Pressable>
                  )}
                </View>
              </View>
            </View>
          )}
        </View>
      )}
    </View>
  );
}

/** Focused question card with progressive decision context and retry-on-failed-delivery. */
export function QuestionCard({
  question,
  decisionsById,
  nodesById,
  nodeLabels,
  theme,
  compact,
  defaultExpanded,
  submitting,
  workspaceHeader,
  queuedAnswer,
  onOpenBrief,
  onOpenAgent,
  agentLabel,
  agentContextPercent,
  compactBeforeSend,
  onToggleCompactBeforeSend,
  onSelectNode,
  onQueueAnswer,
  onRemoveQueuedAnswer,
  onSubmitAnswer,
  onCloseQuestion,
}: {
  question: OpenQuestion;
  decisionsById: Map<string, Decision>;
  nodesById: Map<string, ArchitectureNode>;
  nodeLabels?: Record<string, string>;
  theme: Theme;
  compact: boolean;
  defaultExpanded: boolean;
  submitting: boolean;
  workspaceHeader?: string;
  queuedAnswer?: QueuedQuestionAnswer;
  onOpenBrief?: () => void;
  onOpenAgent?: () => void;
  agentLabel?: string;
  agentContextPercent?: number | null;
  compactBeforeSend?: boolean;
  onToggleCompactBeforeSend?: (next: boolean) => void;
  onSelectNode?: (nodeId: string) => void;
  onQueueAnswer?: (item: QueuedQuestionAnswer) => void;
  onRemoveQueuedAnswer?: (questionId: string) => void;
  onSubmitAnswer: (payload: {
    questionId: string;
    optionId?: string;
    note?: string;
    images?: AttachedImageInput[];
    sendToAgent: boolean;
    retryDelivery?: boolean;
    compactBeforeSend?: boolean;
    compactThresholdPercent?: number;
  }) => void;
  onCloseQuestion?: (questionId: string, reason: string) => void;
}) {
  const defaultOptionId =
    queuedAnswer?.optionId ??
    question.options.find((opt) => opt.recommended)?.id ??
    question.options[0]?.id;
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [selectedOptionId, setSelectedOptionId] = useState<string | undefined>(defaultOptionId);
  const [note, setNote] = useState(queuedAnswer?.note ?? "");
  const [attachedImages, setAttachedImages] = useState<AttachedImageDraft[]>(
    queuedAnswer?.images ?? [],
  );
  const [noteFocused, setNoteFocused] = useState(false);
  const [peekDecisionId, setPeekDecisionId] = useState<string | null>(null);
  const [copiedCommandIdx, setCopiedCommandIdx] = useState<number | null>(null);
  const [localCompact, setLocalCompact] = useState(false);
  const [diagramOpen, setDiagramOpen] = useState(true);

  useEffect(() => {
    if (queuedAnswer?.optionId) {
      setSelectedOptionId(queuedAnswer.optionId);
    }
  }, [queuedAnswer?.optionId]);

  useEffect(() => {
    return subscribeImagePaste(expanded && noteFocused, (pasted) => {
      setAttachedImages((prev) => [...prev, ...pasted].slice(0, 6));
    });
  }, [expanded, noteFocused]);

  const toImagePayload = (): AttachedImageInput[] | undefined =>
    attachedImages.length > 0
      ? attachedImages.map(({ data, mimeType, name }) => ({ data, mimeType, name }))
      : undefined;
  const hasAnswerContent = Boolean(selectedOptionId || note.trim() || attachedImages.length > 0);

  const questionDiagramMarkdown = useMemo(
    () => (question.diagram ? normalizeMermaidFence(question.diagram) : null),
    [question.diagram],
  );

  const compactEnabled = compactBeforeSend ?? localCompact;
  const toggleCompact = () => {
    const next = !compactEnabled;
    if (onToggleCompactBeforeSend) {
      onToggleCompactBeforeSend(next);
    } else {
      setLocalCompact(next);
    }
  };
  const willTriggerCompact =
    compactEnabled && (agentContextPercent === undefined || agentContextPercent === null || agentContextPercent > 25);
  const compactToggleLabel =
    agentContextPercent !== undefined && agentContextPercent !== null
      ? agentContextPercent > 25
        ? `Compact first (${agentContextPercent}% > 25%)`
        : `Compact if >25% (${agentContextPercent}%)`
      : "Compact if >25%";

  const handleCopyCommand = async (idx: number, cmd: string) => {
    try {
      await copyText(cmd);
      setCopiedCommandIdx(idx);
      setTimeout(() => {
        setCopiedCommandIdx((prev) => (prev === idx ? null : prev));
      }, 1500);
    } catch {
      // Clipboard may be unavailable in some environments.
    }
  };

  const isOpen = question.status === "open";
  const isFailedDelivery = question.status === "answered" && question.deliveryStatus === "failed";
  const borderColor = isFailedDelivery
    ? theme.colors.statusDanger
    : queuedAnswer
      ? theme.colors.accent
      : isOpen
        ? theme.colors.statusWarning
        : theme.colors.border;

  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderColor,
        borderWidth: 1,
        borderRadius: 10,
        overflow: "hidden",
      }}
    >
      <Pressable
        accessibilityRole="button"
        onPress={() => setExpanded((prev) => !prev)}
        style={{
          paddingHorizontal: 12,
          paddingVertical: 10,
          gap: 4,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
            <Pill
              label={question.id}
              color={
                isFailedDelivery
                  ? theme.colors.statusDanger
                  : isOpen
                    ? theme.colors.statusWarning
                    : theme.colors.foregroundMuted
              }
              backgroundColor={theme.colors.surface2}
            />
            {question.kind === "approval" && (
              <Pill label="Approval" color={theme.colors.statusWarning} />
            )}
            {question.kind === "action" && (
              <Pill label="Action" color={theme.colors.statusWarning} />
            )}
            {question.autoCaptured && (
              <Pill label="From chat" color={theme.colors.foregroundMuted} />
            )}
            <Text
              numberOfLines={expanded ? undefined : 1}
              style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700", flex: 1 }}
            >
              {question.title}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {queuedAnswer && <Pill label="Queued" color={theme.colors.accent} />}
            {isFailedDelivery && <Pill label="Reply failed" color={theme.colors.statusDanger} />}
            <Icon
              name={expanded ? "ChevronDown" : "ChevronRight"}
              size={14}
              color={theme.colors.foregroundMuted}
            />
          </View>
        </View>
        {workspaceHeader && (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
            {workspaceHeader} · asked {formatShortTime(question.askedAt)}
          </Text>
        )}
        {!expanded && queuedAnswer && (
          <Text numberOfLines={1} style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>
            Queued:{" "}
            {[
              queuedAnswer.optionLabel,
              queuedAnswer.note,
              queuedAnswer.images && queuedAnswer.images.length > 0
                ? `${queuedAnswer.images.length} image${queuedAnswer.images.length === 1 ? "" : "s"}`
                : null,
            ]
              .filter(Boolean)
              .join(" — ")}
          </Text>
        )}
      </Pressable>

      {expanded && (
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
            padding: compact ? 12 : 14,
            gap: 10,
            backgroundColor: theme.colors.surface0,
          }}
        >
          <Text style={{ color: theme.colors.statusWarning, fontSize: 12, fontWeight: "600" }}>
            {question.whyNow}
          </Text>
          <Text style={{ color: theme.colors.foreground, fontSize: 13, lineHeight: 19 }}>
            {question.prompt}
          </Text>

          {(question.cards?.length ?? 0) > 0 && (
            <ResultCardGrid
              cards={question.cards}
              nodesById={nodesById}
              nodeLabels={nodeLabels}
              onSelectNode={onSelectNode}
              theme={theme}
              compact={compact}
            />
          )}

          {questionDiagramMarkdown && (
            <View
              style={{
                backgroundColor: theme.colors.surface1,
                borderColor: theme.colors.border,
                borderWidth: 1,
                borderRadius: 8,
                overflow: "hidden",
              }}
            >
              <Pressable
                accessibilityRole="button"
                onPress={() => setDiagramOpen((prev) => !prev)}
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderBottomWidth: diagramOpen ? 1 : 0,
                  borderBottomColor: theme.colors.border,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                  <Icon name="GitBranch" size={11} color={theme.colors.accent} />
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "700" }}>
                    Prompt diagram
                  </Text>
                </View>
                <Icon
                  name={diagramOpen ? "ChevronUp" : "ChevronDown"}
                  size={12}
                  color={theme.colors.foregroundMuted}
                />
              </Pressable>
              {diagramOpen && (
                <View style={{ padding: 8, minHeight: 110 }}>
                  <Markdown>{questionDiagramMarkdown}</Markdown>
                </View>
              )}
            </View>
          )}

          {(question.commands?.length ?? 0) > 0 && (
            <View style={{ gap: 6 }}>
              {question.commands.map((cmd, idx) => (
                <View
                  key={`${question.id}-cmd-${idx}`}
                  style={{
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    borderWidth: 1,
                    borderRadius: 8,
                    overflow: "hidden",
                  }}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                      borderBottomWidth: 1,
                      borderBottomColor: theme.colors.border,
                      gap: 8,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flex: 1 }}>
                      <Icon name="Terminal" size={11} color={theme.colors.accent} />
                      <Text
                        numberOfLines={1}
                        style={{
                          color: theme.colors.foregroundMuted,
                          fontSize: 11,
                          fontWeight: "600",
                          flex: 1,
                        }}
                      >
                        {cmd.label}
                      </Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => void handleCopyCommand(idx, cmd.command)}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        paddingHorizontal: 7,
                        paddingVertical: 2,
                        borderRadius: 5,
                        backgroundColor: theme.colors.surface1,
                        borderColor:
                          copiedCommandIdx === idx
                            ? theme.colors.statusSuccess
                            : theme.colors.border,
                        borderWidth: 1,
                      }}
                    >
                      <Icon
                        name={copiedCommandIdx === idx ? "Check" : "Copy"}
                        size={10}
                        color={
                          copiedCommandIdx === idx
                            ? theme.colors.statusSuccess
                            : theme.colors.foreground
                        }
                      />
                      <Text
                        style={{
                          color:
                            copiedCommandIdx === idx
                              ? theme.colors.statusSuccess
                              : theme.colors.foreground,
                          fontSize: 10,
                          fontWeight: "600",
                        }}
                      >
                        {copiedCommandIdx === idx ? "Copied" : "Copy"}
                      </Text>
                    </Pressable>
                  </View>
                  <View style={{ paddingHorizontal: 10, paddingVertical: 8 }}>
                    <Text
                      selectable
                      style={{
                        color: theme.colors.foreground,
                        fontSize: 11,
                        lineHeight: 16,
                        fontFamily: "monospace",
                      }}
                    >
                      {cmd.command}
                    </Text>
                  </View>
                </View>
              ))}
            </View>
          )}

          {(question.affectedDecisionIds.length > 0 || question.affectedNodeIds.length > 0) && (
            <View style={{ gap: 6 }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {question.affectedDecisionIds.map((id) => {
                  const active = peekDecisionId === id;
                  const dec = decisionsById.get(id);
                  return (
                    <Pressable
                      key={id}
                      accessibilityRole="button"
                      onPress={() => setPeekDecisionId(active ? null : id)}
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: active ? theme.colors.accent : theme.colors.border,
                        backgroundColor: theme.colors.surface2,
                      }}
                    >
                      <Text
                        style={{
                          color: active ? theme.colors.accent : theme.colors.foreground,
                          fontSize: 11,
                          fontWeight: "600",
                        }}
                      >
                        {id}
                        {dec ? `: ${dec.title}` : ""}
                      </Text>
                    </Pressable>
                  );
                })}
                {question.affectedNodeIds.map((id) => {
                  const node = nodesById.get(id);
                  const displayLabel = node?.label ?? nodeLabels?.[id] ?? id;
                  if (onSelectNode) {
                    return (
                      <Pressable
                        key={id}
                        accessibilityRole="button"
                        onPress={() => onSelectNode(id)}
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                          backgroundColor: theme.colors.surface2,
                        }}
                      >
                        <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>
                          {displayLabel}
                        </Text>
                      </Pressable>
                    );
                  }
                  return (
                    <View
                      key={id}
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 6,
                        backgroundColor: theme.colors.surface2,
                      }}
                    >
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                        {displayLabel}
                      </Text>
                    </View>
                  );
                })}
              </View>

              {peekDecisionId && decisionsById.get(peekDecisionId) && (
                <View
                  style={{
                    backgroundColor: theme.colors.surface1,
                    borderColor: theme.colors.border,
                    borderWidth: 1,
                    borderRadius: 8,
                    padding: 10,
                  }}
                >
                  <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                    {decisionsById.get(peekDecisionId)?.decision}
                  </Text>
                </View>
              )}
            </View>
          )}

          {question.options.length > 0 && (
            <View style={{ gap: 6 }}>
              {question.options.map((opt) => {
                const isSelected = isOpen
                  ? selectedOptionId === opt.id
                  : question.answer?.optionId === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    disabled={!isOpen || submitting}
                    accessibilityRole="button"
                    onPress={() => setSelectedOptionId(opt.id)}
                    style={{
                      backgroundColor: theme.colors.surface1,
                      borderColor: isSelected ? theme.colors.accent : theme.colors.border,
                      borderWidth: isSelected ? 2 : 1,
                      borderRadius: 8,
                      padding: 10,
                      gap: 3,
                    }}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <Text
                        style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700" }}
                      >
                        {opt.id}. {opt.label}
                      </Text>
                      {opt.recommended && <Pill label="Recommended" color={theme.colors.accent} />}
                    </View>
                    <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                      {opt.summary}
                    </Text>
                    {opt.impact && (
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                        Impact: {opt.impact}
                      </Text>
                    )}
                  </Pressable>
                );
              })}
            </View>
          )}

          {isOpen ? (
            <View style={{ gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <TextInput
                  value={note}
                  onChangeText={setNote}
                  onFocus={() => setNoteFocused(true)}
                  onBlur={() => setNoteFocused(false)}
                  placeholder="Add note or paste image (Cmd+V)..."
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={{
                    flex: 1,
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    borderWidth: 1,
                    borderRadius: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    color: theme.colors.foreground,
                    fontSize: 12,
                  }}
                />
                <Pressable
                  disabled={submitting || attachedImages.length >= 6}
                  accessibilityRole="button"
                  onPress={() => {
                    void pickImagesFromDisk(6 - attachedImages.length).then((picked) => {
                      if (picked.length > 0) {
                        setAttachedImages((prev) => [...prev, ...picked].slice(0, 6));
                      }
                    });
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    backgroundColor: theme.colors.surface2,
                    borderColor:
                      attachedImages.length > 0 ? theme.colors.accent : theme.colors.border,
                    borderWidth: 1,
                    borderRadius: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    opacity: submitting || attachedImages.length >= 6 ? 0.5 : 1,
                  }}
                >
                  <Icon
                    name="Image"
                    size={13}
                    color={attachedImages.length > 0 ? theme.colors.accent : theme.colors.foreground}
                  />
                  <Text
                    style={{
                      color:
                        attachedImages.length > 0 ? theme.colors.accent : theme.colors.foreground,
                      fontSize: 12,
                      fontWeight: "600",
                    }}
                  >
                    {attachedImages.length > 0 ? `Images (${attachedImages.length})` : "Image"}
                  </Text>
                </Pressable>
              </View>

              {attachedImages.length > 0 && (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {attachedImages.map((img) => (
                    <View
                      key={img.id}
                      style={{
                        position: "relative",
                        width: 64,
                        height: 64,
                        borderRadius: 8,
                        overflow: "hidden",
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        backgroundColor: theme.colors.surface2,
                      }}
                    >
                      <Image
                        source={{ uri: img.dataUrl }}
                        style={{ width: 64, height: 64 }}
                        resizeMode="cover"
                      />
                      <Pressable
                        accessibilityRole="button"
                        onPress={() =>
                          setAttachedImages((prev) => prev.filter((item) => item.id !== img.id))
                        }
                        style={{
                          position: "absolute",
                          top: 3,
                          right: 3,
                          width: 18,
                          height: 18,
                          borderRadius: 9,
                          backgroundColor: theme.colors.surface1,
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <Icon name="X" size={11} color={theme.colors.foreground} />
                      </Pressable>
                    </View>
                  ))}
                </View>
              )}

              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                {onQueueAnswer && (
                  <Pressable
                    disabled={submitting || !hasAnswerContent}
                    accessibilityRole="button"
                    onPress={() => {
                      const opt = question.options.find((o) => o.id === selectedOptionId);
                      onQueueAnswer({
                        questionId: question.id,
                        questionTitle: question.title,
                        optionId: selectedOptionId,
                        optionLabel: opt ? `${opt.id}. ${opt.label}` : undefined,
                        note: note.trim() || undefined,
                        images: attachedImages.length > 0 ? attachedImages : undefined,
                      });
                      setExpanded(false);
                    }}
                    style={{
                      backgroundColor: theme.colors.accent,
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      borderRadius: 8,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                      opacity: submitting || !hasAnswerContent ? 0.5 : 1,
                    }}
                  >
                    <Icon name="Plus" size={13} color={theme.colors.accentForeground} />
                    <Text
                      style={{
                        color: theme.colors.accentForeground,
                        fontSize: 12,
                        fontWeight: "700",
                      }}
                    >
                      {queuedAnswer ? "Update batch" : "Add to batch"}
                    </Text>
                  </Pressable>
                )}
                {queuedAnswer && onRemoveQueuedAnswer && (
                  <Pressable
                    disabled={submitting}
                    accessibilityRole="button"
                    onPress={() => onRemoveQueuedAnswer(question.id)}
                    style={{
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.border,
                      borderWidth: 1,
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      borderRadius: 8,
                    }}
                  >
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
                      Remove
                    </Text>
                  </Pressable>
                )}
                <Pressable
                  disabled={submitting || !hasAnswerContent}
                  accessibilityRole="button"
                  onPress={() => {
                    onSubmitAnswer({
                      questionId: question.id,
                      optionId: selectedOptionId,
                      note: note.trim() || undefined,
                      images: toImagePayload(),
                      sendToAgent: true,
                      compactBeforeSend: compactEnabled,
                      compactThresholdPercent: 25,
                    });
                    setAttachedImages([]);
                  }}
                  style={{
                    backgroundColor: onQueueAnswer ? theme.colors.surface2 : theme.colors.accent,
                    borderColor: theme.colors.border,
                    borderWidth: onQueueAnswer ? 1 : 0,
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderRadius: 8,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    opacity: submitting || !hasAnswerContent ? 0.5 : 1,
                  }}
                >
                  <Icon
                    name="Send"
                    size={13}
                    color={onQueueAnswer ? theme.colors.foreground : theme.colors.accentForeground}
                  />
                  <Text
                    style={{
                      color: onQueueAnswer ? theme.colors.foreground : theme.colors.accentForeground,
                      fontSize: 12,
                      fontWeight: onQueueAnswer ? "600" : "700",
                    }}
                  >
                    {submitting
                      ? willTriggerCompact
                        ? "Compacting & sending..."
                        : "Sending..."
                      : onQueueAnswer
                        ? "Send now"
                        : "Lock and reply"}
                  </Text>
                </Pressable>
                <Pressable
                  disabled={submitting}
                  accessibilityRole="button"
                  onPress={toggleCompact}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    backgroundColor: compactEnabled ? theme.colors.surface1 : theme.colors.surface2,
                    borderColor: compactEnabled
                      ? agentContextPercent !== undefined &&
                        agentContextPercent !== null &&
                        agentContextPercent > 25
                        ? theme.colors.statusWarning
                        : theme.colors.accent
                      : theme.colors.border,
                    borderWidth: 1,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    borderRadius: 8,
                    opacity: submitting ? 0.5 : 1,
                  }}
                >
                  <Icon
                    name={compactEnabled ? "CheckSquare" : "Square"}
                    size={12}
                    color={
                      compactEnabled
                        ? agentContextPercent !== undefined &&
                          agentContextPercent !== null &&
                          agentContextPercent > 25
                          ? theme.colors.statusWarning
                          : theme.colors.accent
                        : theme.colors.foregroundMuted
                    }
                  />
                  <Text
                    style={{
                      color: compactEnabled
                        ? theme.colors.foreground
                        : theme.colors.foregroundMuted,
                      fontSize: 11,
                      fontWeight: compactEnabled ? "700" : "600",
                    }}
                  >
                    {compactToggleLabel}
                  </Text>
                </Pressable>
                <Pressable
                  disabled={submitting || !hasAnswerContent}
                  accessibilityRole="button"
                  onPress={() => {
                    onSubmitAnswer({
                      questionId: question.id,
                      optionId: selectedOptionId,
                      note: note.trim() || undefined,
                      images: toImagePayload(),
                      sendToAgent: false,
                    });
                    setAttachedImages([]);
                  }}
                  style={{
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    borderWidth: 1,
                    paddingHorizontal: 11,
                    paddingVertical: 8,
                    borderRadius: 8,
                    opacity: submitting || !hasAnswerContent ? 0.5 : 1,
                  }}
                >
                  <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                    Save only
                  </Text>
                </Pressable>
                {onCloseQuestion && (question.kind === "action" || question.autoCaptured) && (
                  <Pressable
                    disabled={submitting}
                    accessibilityRole="button"
                    onPress={() =>
                      onCloseQuestion(
                        question.id,
                        note.trim() || "Marked done by user",
                      )
                    }
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.statusSuccess,
                      borderWidth: 1,
                      paddingHorizontal: 11,
                      paddingVertical: 8,
                      borderRadius: 8,
                      opacity: submitting ? 0.5 : 1,
                    }}
                  >
                    <Icon name="Check" size={12} color={theme.colors.statusSuccess} />
                    <Text style={{ color: theme.colors.statusSuccess, fontSize: 12, fontWeight: "700" }}>
                      Mark done
                    </Text>
                  </Pressable>
                )}
                {onOpenBrief && (
                  <Pressable
                    accessibilityRole="button"
                    onPress={onOpenBrief}
                    style={{
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.border,
                      borderWidth: 1,
                      paddingHorizontal: 11,
                      paddingVertical: 8,
                      borderRadius: 8,
                    }}
                  >
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
                      Open brief
                    </Text>
                  </Pressable>
                )}
                {onOpenAgent && (
                  <Pressable
                    accessibilityRole="button"
                    onPress={onOpenAgent}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.accent,
                      borderWidth: 1,
                      paddingHorizontal: 11,
                      paddingVertical: 8,
                      borderRadius: 8,
                    }}
                  >
                    <Icon name="MessageSquare" size={12} color={theme.colors.accent} />
                    <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>
                      {agentLabel ? `Agent: ${agentLabel}` : "Open agent"}
                    </Text>
                  </Pressable>
                )}
              </View>
            </View>
          ) : isFailedDelivery ? (
            <View style={{ gap: 8 }}>
              <Text style={{ color: theme.colors.statusDanger, fontSize: 12, fontWeight: "600" }}>
                Delivery failed: {question.deliveryError ?? "Agent did not receive reply."}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Pressable
                  disabled={submitting}
                  accessibilityRole="button"
                  onPress={() =>
                    onSubmitAnswer({
                      questionId: question.id,
                      sendToAgent: true,
                      retryDelivery: true,
                      compactBeforeSend: compactEnabled,
                      compactThresholdPercent: 25,
                    })
                  }
                  style={{
                    backgroundColor: theme.colors.statusWarning,
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    borderRadius: 8,
                    opacity: submitting ? 0.55 : 1,
                  }}
                >
                  <Text style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "700" }}>
                    {submitting
                      ? willTriggerCompact
                        ? "Compacting & retrying..."
                        : "Retrying..."
                      : "Retry reply"}
                  </Text>
                </Pressable>
                <Pressable
                  disabled={submitting}
                  accessibilityRole="button"
                  onPress={toggleCompact}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    backgroundColor: compactEnabled ? theme.colors.surface1 : theme.colors.surface2,
                    borderColor: compactEnabled ? theme.colors.accent : theme.colors.border,
                    borderWidth: 1,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    borderRadius: 8,
                    opacity: submitting ? 0.55 : 1,
                  }}
                >
                  <Icon
                    name={compactEnabled ? "CheckSquare" : "Square"}
                    size={12}
                    color={compactEnabled ? theme.colors.accent : theme.colors.foregroundMuted}
                  />
                  <Text
                    style={{
                      color: compactEnabled ? theme.colors.foreground : theme.colors.foregroundMuted,
                      fontSize: 11,
                      fontWeight: compactEnabled ? "700" : "600",
                    }}
                  >
                    {compactToggleLabel}
                  </Text>
                </Pressable>
                <Pressable
                  disabled={submitting}
                  accessibilityRole="button"
                  onPress={() =>
                    onSubmitAnswer({
                      questionId: question.id,
                      sendToAgent: false,
                      retryDelivery: true,
                    })
                  }
                  style={{
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                    borderWidth: 1,
                    paddingHorizontal: 11,
                    paddingVertical: 7,
                    borderRadius: 8,
                    opacity: submitting ? 0.55 : 1,
                  }}
                >
                  <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                    Keep saved (dismiss)
                  </Text>
                </Pressable>
                {onOpenBrief && (
                  <Pressable
                    accessibilityRole="button"
                    onPress={onOpenBrief}
                    style={{
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.border,
                      borderWidth: 1,
                      paddingHorizontal: 11,
                      paddingVertical: 7,
                      borderRadius: 8,
                    }}
                  >
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
                      Open brief
                    </Text>
                  </Pressable>
                )}
                {onOpenAgent && (
                  <Pressable
                    accessibilityRole="button"
                    onPress={onOpenAgent}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.accent,
                      borderWidth: 1,
                      paddingHorizontal: 11,
                      paddingVertical: 7,
                      borderRadius: 8,
                    }}
                  >
                    <Icon name="MessageSquare" size={12} color={theme.colors.accent} />
                    <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>
                      {agentLabel ? `Agent: ${agentLabel}` : "Open agent"}
                    </Text>
                  </Pressable>
                )}
              </View>
            </View>
          ) : (
            <Text style={{ color: theme.colors.statusSuccess, fontSize: 12, fontWeight: "600" }}>
              {question.status === "closed"
                ? `Closed: ${question.closedReason ?? "Done"}`
                : `Chosen: ${question.answer?.optionLabel ?? question.answer?.note ?? "Saved"}`}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}

/** Focused Grill-me session banner that keeps the user anchored on the diagram while resolving design rounds. */
export function GrillSessionBanner({
  grill,
  openQuestionsCount,
  unqueuedRecommendedCount,
  settledDecisionsCount,
  nodesCount,
  completing,
  onQueueAllRecommended,
  onComplete,
  theme,
  compact,
}: {
  grill: GrillSession;
  openQuestionsCount: number;
  unqueuedRecommendedCount: number;
  settledDecisionsCount: number;
  nodesCount: number;
  completing: boolean;
  onQueueAllRecommended: () => void;
  onComplete: (options: { startBuilding: boolean; cancel?: boolean; note?: string }) => void;
  theme: Theme;
  compact: boolean;
}) {
  const isReadyToLock = grill.status === "ready_to_lock";
  const [confirmOpen, setConfirmOpen] = useState(isReadyToLock);
  const [finalNote, setFinalNote] = useState("");
  const showConfirm = isReadyToLock || confirmOpen;

  const accentColor = isReadyToLock ? theme.colors.statusSuccess : theme.colors.accent;

  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderColor: accentColor,
        borderWidth: 1,
        borderRadius: 12,
        padding: compact ? 12 : 14,
        gap: 8,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Icon name="Flame" size={14} color={accentColor} />
          <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "700" }}>
            Grill-me · Round {grill.round}
          </Text>
          <Pill
            label={isReadyToLock ? "Ready to lock" : "In progress"}
            color={accentColor}
            backgroundColor={theme.colors.surface2}
          />
        </View>
        <Pressable
          disabled={completing}
          accessibilityRole="button"
          onPress={() => onComplete({ startBuilding: false, cancel: true })}
          style={{
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderRadius: 6,
            backgroundColor: theme.colors.surface2,
          }}
        >
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
            End
          </Text>
        </Pressable>
      </View>

      {grill.goal && (
        <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
          Goal: {grill.goal}
        </Text>
      )}

      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
        {grill.frontierSummary ??
          (isReadyToLock
            ? "All design branches resolved. Review the diagram below and confirm to lock decisions."
            : "Stay on the diagram below while answering this round's frontier questions. Queue answers and send the round together.")}
      </Text>

      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
        {openQuestionsCount} open question{openQuestionsCount === 1 ? "" : "s"} ·{" "}
        {settledDecisionsCount} settled decision{settledDecisionsCount === 1 ? "" : "s"} ·{" "}
        {nodesCount} diagram part{nodesCount === 1 ? "" : "s"}
      </Text>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        {unqueuedRecommendedCount > 0 && (
          <Pressable
            disabled={completing}
            accessibilityRole="button"
            onPress={onQueueAllRecommended}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 8,
              backgroundColor: theme.colors.surface2,
              borderColor: theme.colors.accent,
              borderWidth: 1,
            }}
          >
            <Icon name="CheckCircle2" size={12} color={theme.colors.accent} />
            <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "700" }}>
              Queue recommended ({unqueuedRecommendedCount})
            </Text>
          </Pressable>
        )}

        {!showConfirm && (
          <Pressable
            disabled={completing}
            accessibilityRole="button"
            onPress={() => setConfirmOpen(true)}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 8,
              backgroundColor: theme.colors.surface2,
              borderColor: theme.colors.statusSuccess,
              borderWidth: 1,
            }}
          >
            <Icon name="Lock" size={12} color={theme.colors.statusSuccess} />
            <Text style={{ color: theme.colors.statusSuccess, fontSize: 12, fontWeight: "700" }}>
              Complete & lock
            </Text>
          </Pressable>
        )}
      </View>

      {showConfirm && (
        <View
          style={{
            gap: 8,
            paddingTop: 8,
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
          }}
        >
          <TextInput
            value={finalNote}
            onChangeText={setFinalNote}
            placeholder="Optional final note before locking (e.g. start with backend first)..."
            placeholderTextColor={theme.colors.foregroundMuted}
            style={{
              backgroundColor: theme.colors.surface2,
              borderColor: theme.colors.border,
              borderWidth: 1,
              borderRadius: 8,
              paddingHorizontal: 10,
              paddingVertical: 6,
              color: theme.colors.foreground,
              fontSize: 12,
            }}
          />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Pressable
              disabled={completing}
              accessibilityRole="button"
              onPress={() => {
                onComplete({ startBuilding: true, note: finalNote.trim() || undefined });
                setFinalNote("");
              }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 12,
                paddingVertical: 7,
                borderRadius: 8,
                backgroundColor: theme.colors.statusSuccess,
                opacity: completing ? 0.55 : 1,
              }}
            >
              <Icon name="Play" size={12} color={theme.colors.accentForeground} />
              <Text
                style={{
                  color: theme.colors.accentForeground,
                  fontSize: 12,
                  fontWeight: "700",
                }}
              >
                {completing ? "Locking..." : "Lock & start building"}
              </Text>
            </Pressable>
            <Pressable
              disabled={completing}
              accessibilityRole="button"
              onPress={() => {
                onComplete({ startBuilding: false, note: finalNote.trim() || undefined });
                setFinalNote("");
              }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 11,
                paddingVertical: 7,
                borderRadius: 8,
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
                borderWidth: 1,
                opacity: completing ? 0.55 : 1,
              }}
            >
              <Icon name="Lock" size={12} color={theme.colors.foreground} />
              <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                Lock plan only
              </Text>
            </Pressable>
            {!isReadyToLock && (
              <Pressable
                disabled={completing}
                accessibilityRole="button"
                onPress={() => setConfirmOpen(false)}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 7,
                  borderRadius: 8,
                  backgroundColor: theme.colors.surface2,
                }}
              >
                <Text
                  style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}
                >
                  Cancel
                </Text>
              </Pressable>
            )}
          </View>
        </View>
      )}
    </View>
  );
}

/** Compact, uncluttered project subagent viewer for Brief Inbox cards and Brief Panel. */
export function ProjectSubagentsStrip({
  subagents,
  theme,
  compact,
  variant = "panel",
  onOpenAgent,
}: {
  subagents: ProjectSubagentRef[];
  theme: Theme;
  compact: boolean;
  variant?: "panel" | "card";
  onOpenAgent?: (agentId: string) => void;
}) {
  const runningCount = subagents.filter((s) => s.isRunning).length;
  const errorCount = subagents.filter((s) => s.status === "error").length;
  const [expanded, setExpanded] = useState(runningCount > 0 || errorCount > 0);

  if (subagents.length === 0) return null;

  const isCard = variant === "card";
  const headerAccent =
    errorCount > 0
      ? theme.colors.statusDanger
      : runningCount > 0
        ? theme.colors.accent
        : theme.colors.foregroundMuted;

  const summaryText = [
    `Subagents (${subagents.length})`,
    runningCount > 0 ? `${runningCount} running` : null,
    errorCount > 0 ? `${errorCount} error` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  if (isCard) {
    return (
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          <Pressable
            accessibilityRole="button"
            onPress={(e) => {
              e.stopPropagation();
              setExpanded((prev) => !prev);
            }}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 7,
              paddingVertical: 2,
              borderRadius: 999,
              backgroundColor: theme.colors.surface0,
              borderColor: runningCount > 0 || errorCount > 0 ? headerAccent : theme.colors.border,
              borderWidth: 1,
            }}
          >
            <Icon name="GitBranch" size={10} color={headerAccent} />
            <Text style={{ color: headerAccent, fontSize: 10, fontWeight: "700" }}>
              {summaryText}
            </Text>
            <Icon
              name={expanded ? "ChevronUp" : "ChevronDown"}
              size={10}
              color={headerAccent}
            />
          </Pressable>
        </View>

        {expanded && (
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              gap: 5,
              paddingLeft: 4,
            }}
          >
            {subagents.map((sub) => {
              const dotColor = sub.isRunning
                ? theme.colors.accent
                : sub.status === "error"
                  ? theme.colors.statusDanger
                  : theme.colors.foregroundMuted;
              const shortTitle =
                sub.title.length <= 28 ? sub.title : `${sub.title.slice(0, 27)}…`;
              return (
                <Pressable
                  key={sub.id}
                  disabled={!onOpenAgent}
                  accessibilityRole="button"
                  onPress={(e) => {
                    e.stopPropagation();
                    onOpenAgent?.(sub.id);
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    borderRadius: 999,
                    backgroundColor: theme.colors.surface0,
                    borderColor:
                      sub.isRunning || sub.status === "error" ? dotColor : theme.colors.border,
                    borderWidth: 1,
                  }}
                >
                  <StatusDot color={dotColor} size={5} />
                  <Text
                    style={{
                      color: sub.isRunning ? theme.colors.accent : theme.colors.foreground,
                      fontSize: 10,
                      fontWeight: "600",
                    }}
                  >
                    {shortTitle}
                  </Text>
                  {sub.branchName && (
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 9 }}>
                      ({sub.branchName.length <= 16 ? sub.branchName : `${sub.branchName.slice(0, 15)}…`})
                    </Text>
                  )}
                </Pressable>
              );
            })}
          </View>
        )}
      </View>
    );
  }

  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderColor: runningCount > 0 ? theme.colors.accent : theme.colors.border,
        borderWidth: 1,
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: 9,
        gap: 8,
      }}
    >
      <Pressable
        accessibilityRole="button"
        onPress={() => setExpanded((prev) => !prev)}
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
          <Icon name="GitBranch" size={13} color={headerAccent} />
          <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700" }}>
            Subagents ({subagents.length})
          </Text>
          {runningCount > 0 && (
            <Pill label={`${runningCount} running`} color={theme.colors.accent} />
          )}
          {errorCount > 0 && (
            <Pill label={`${errorCount} error`} color={theme.colors.statusDanger} />
          )}
        </View>
        <Icon
          name={expanded ? "ChevronUp" : "ChevronDown"}
          size={14}
          color={theme.colors.foregroundMuted}
        />
      </Pressable>

      {expanded && (
        <View style={{ gap: 6 }}>
          {subagents.map((sub) => {
            const dotColor = sub.isRunning
              ? theme.colors.accent
              : sub.status === "error"
                ? theme.colors.statusDanger
                : theme.colors.foregroundMuted;
            return (
              <Pressable
                key={sub.id}
                disabled={!onOpenAgent}
                accessibilityRole="button"
                onPress={() => onOpenAgent?.(sub.id)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  paddingHorizontal: compact ? 8 : 10,
                  paddingVertical: 6,
                  borderRadius: 8,
                  backgroundColor: theme.colors.surface0,
                  borderColor:
                    sub.isRunning || sub.status === "error" ? dotColor : theme.colors.border,
                  borderWidth: 1,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1 }}>
                  <StatusDot color={dotColor} size={6} />
                  <View style={{ flex: 1, gap: 1 }}>
                    <Text
                      numberOfLines={1}
                      style={{
                        color: sub.isRunning ? theme.colors.accent : theme.colors.foreground,
                        fontSize: 12,
                        fontWeight: "600",
                      }}
                    >
                      {sub.title}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}
                    >
                      {sub.status} · {sub.provider}
                      {sub.branchName ? ` · ${sub.branchName}` : ""}
                      {sub.parentAgentTitle ? ` · via ${sub.parentAgentTitle}` : ""}
                    </Text>
                  </View>
                </View>
                {onOpenAgent && (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                    <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>
                      Open
                    </Text>
                    <Icon name="ChevronRight" size={12} color={theme.colors.accent} />
                  </View>
                )}
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}
