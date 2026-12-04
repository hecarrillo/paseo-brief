import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { computeFlowLayout, type FlowConnector, type FlowNodeLayout } from "../shared/flow-layout";
import type { MapVisual } from "../shared/schema";
import { StatusDot } from "./primitives";
import { RADIUS, SPACE, TYPE, type Theme } from "./tokens";
import type { PartVisualMeta } from "./visuals";

function dotColorForNode(
  node: FlowNodeLayout,
  partMeta: PartVisualMeta | undefined,
  highlighted: boolean,
  theme: Theme,
): string {
  if (partMeta?.hasOpenQuestion || highlighted || node.status === "at_risk") {
    return theme.colors.statusWarning;
  }
  if (node.status === "removed" || partMeta?.node.status === "removed") {
    return theme.colors.statusDanger;
  }
  if (partMeta) {
    if (partMeta.completionPercent >= 75) return theme.colors.statusSuccess;
    if (partMeta.completionPercent > 0) return theme.colors.accent;
    return theme.colors.foregroundMuted;
  }
  if (node.status === "added" || node.status === "changed") {
    return theme.colors.accent;
  }
  return theme.colors.foregroundMuted;
}

/**
 * Pure React Native top-down parts diagram with 1px orthogonal connectors,
 * arrowheads, and inline verb labels. Replaces wrapped chip lanes everywhere.
 */
export function FlowDiagram({
  visual,
  partsById,
  selectedPartId,
  highlightedPartIds,
  onSelectPart,
  panelWidth,
  dense = false,
  theme,
}: {
  visual: MapVisual;
  partsById?: ReadonlyMap<string, PartVisualMeta>;
  selectedPartId?: string | null;
  highlightedPartIds?: ReadonlySet<string>;
  onSelectPart?: (partId: string) => void;
  panelWidth: number;
  dense?: boolean;
  theme: Theme;
}) {
  const [measuredWidth, setMeasuredWidth] = useState<number>(Math.max(260, panelWidth - 32));
  const [showAllLinks, setShowAllLinks] = useState(false);

  const effectiveWidth = measuredWidth > 0 ? measuredWidth : Math.max(260, panelWidth - 32);

  const layout = useMemo(
    () => computeFlowLayout(visual, effectiveWidth, { dense }),
    [visual, effectiveWidth, dense],
  );

  // Resolve the active node ID from selectedPartId so connected arrows highlight.
  const activeNodeId = useMemo(() => {
    if (!selectedPartId) return null;
    for (const row of layout.rows) {
      for (const n of row.nodes) {
        if (n.partId === selectedPartId || n.id === selectedPartId) return n.id;
      }
    }
    return null;
  }, [layout.rows, selectedPartId]);

  const visibleLinks = showAllLinks ? layout.extraLinks : layout.extraLinks.slice(0, 3);
  const hiddenLinksCount = Math.max(0, layout.extraLinks.length - visibleLinks.length);

  return (
    <View
      style={{ width: "100%", gap: layout.mode === "layers" ? SPACE.md : 0 }}
      onLayout={(e) => {
        const w = Math.floor(e.nativeEvent.layout.width);
        if (w > 120 && Math.abs(w - measuredWidth) > 4) {
          setMeasuredWidth(w);
        }
      }}
    >
      {layout.rows.map((row, rowIdx) => {
        const gap = layout.mode === "dag" ? layout.gaps[rowIdx] : undefined;
        const showRoleInBox = !dense && row.nodes.length <= 2;

        return (
          <View key={`row-${row.rowIndex}`} style={{ width: "100%" }}>
            {row.groupLabel ? (
              <Text
                style={{
                  fontSize: TYPE.meta,
                  fontWeight: "600",
                  color: theme.colors.foregroundMuted,
                  textTransform: "uppercase",
                  letterSpacing: 0.4,
                  marginBottom: SPACE.xs,
                }}
              >
                {row.groupLabel}
              </Text>
            ) : null}

            {/* Centered equal-width box row */}
            <View
              style={{
                flexDirection: "row",
                justifyContent: "center",
                alignItems: "stretch",
                gap: layout.colGap,
                width: "100%",
              }}
            >
              {row.nodes.map((node) => {
                const lookupId = node.partId ?? node.id;
                const partMeta = partsById?.get(lookupId);
                const isSelected = Boolean(
                  selectedPartId && (node.partId === selectedPartId || node.id === selectedPartId),
                );
                const isHighlighted = Boolean(
                  partMeta?.hasOpenQuestion ||
                    highlightedPartIds?.has(lookupId) ||
                    highlightedPartIds?.has(node.id),
                );
                const dotColor = dotColorForNode(node, partMeta, isHighlighted, theme);
                const borderColor = isSelected
                  ? theme.colors.accent
                  : isHighlighted
                    ? theme.colors.statusWarning
                    : theme.colors.border;

                return (
                  <Pressable
                    key={node.id}
                    accessibilityRole={onSelectPart ? "button" : undefined}
                    disabled={!onSelectPart}
                    onPress={() => {
                      if (onSelectPart) {
                        onSelectPart(lookupId);
                      }
                    }}
                    style={({ pressed }) => ({
                      width: node.width,
                      paddingHorizontal: 10,
                      paddingVertical: showRoleInBox && node.detail ? 8 : 7,
                      borderRadius: RADIUS.sm,
                      backgroundColor: theme.colors.surface1,
                      borderWidth: isSelected || isHighlighted ? 1.5 : 1,
                      borderColor,
                      gap: 3,
                      opacity: pressed && onSelectPart ? 0.78 : 1,
                    })}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        minWidth: 0,
                      }}
                    >
                      <StatusDot color={dotColor} />
                      <Text
                        style={{
                          fontSize: TYPE.body,
                          fontWeight: "600",
                          color: theme.colors.foreground,
                          flex: 1,
                          minWidth: 0,
                        }}
                        numberOfLines={1}
                      >
                        {node.label}
                      </Text>
                      {partMeta && partMeta.completionPercent > 0 ? (
                        <Text
                          style={{
                            fontSize: TYPE.meta,
                            color:
                              partMeta.completionPercent >= 75
                                ? theme.colors.statusSuccess
                                : theme.colors.foregroundMuted,
                            flexShrink: 0,
                          }}
                        >
                          {partMeta.completionPercent}%
                        </Text>
                      ) : null}
                    </View>
                    {showRoleInBox && node.detail ? (
                      <Text
                        style={{
                          fontSize: TYPE.meta,
                          color: theme.colors.foregroundMuted,
                          paddingLeft: 12,
                        }}
                        numberOfLines={2}
                      >
                        {node.detail}
                      </Text>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>

            {/* Orthogonal connector gap between adjacent rows */}
            {gap ? (
              <View
                style={{
                  width: layout.width,
                  height: gap.height,
                  position: "relative",
                  overflow: "visible",
                }}
              >
                {gap.connectors.map((conn: FlowConnector) => {
                  const isActive =
                    activeNodeId !== null &&
                    (conn.fromId === activeNodeId || conn.toId === activeNodeId);
                  const lineColor = isActive
                    ? theme.colors.accent
                    : conn.changed
                      ? theme.colors.foregroundMuted
                      : theme.colors.border;
                  const lineWidth = isActive ? 1.5 : 1;
                  const isStraight = Math.abs(conn.fromX - conn.toX) <= 2;
                  const arrowTop = Math.max(0, gap.height - 12);
                  const showThisLabel = Boolean(conn.label) && (gap.showLabels || isActive);

                  return (
                    <View
                      key={conn.id}
                      pointerEvents="none"
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        right: 0,
                        bottom: 0,
                      }}
                    >
                      {/* Top vertical stub */}
                      <View
                        style={{
                          position: "absolute",
                          left: conn.fromX,
                          top: 0,
                          width: lineWidth,
                          height: isStraight ? Math.max(2, gap.height - 7) : Math.max(2, conn.midY),
                          backgroundColor: lineColor,
                        }}
                      />

                      {/* Horizontal elbow + bottom vertical stub when angled */}
                      {!isStraight ? (
                        <>
                          <View
                            style={{
                              position: "absolute",
                              left: Math.min(conn.fromX, conn.toX),
                              top: conn.midY,
                              width: Math.abs(conn.toX - conn.fromX) + lineWidth,
                              height: lineWidth,
                              backgroundColor: lineColor,
                            }}
                          />
                          <View
                            style={{
                              position: "absolute",
                              left: conn.toX,
                              top: conn.midY,
                              width: lineWidth,
                              height: Math.max(2, gap.height - 7 - conn.midY),
                              backgroundColor: lineColor,
                            }}
                          />
                        </>
                      ) : null}

                      {/* Downward arrowhead centered cleanly over conn.toX */}
                      <View
                        style={{
                          position: "absolute",
                          left: conn.toX - 6,
                          top: arrowTop,
                          width: 12,
                          alignItems: "center",
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 10,
                            lineHeight: 11,
                            color: lineColor,
                          }}
                        >
                          ▾
                        </Text>
                      </View>

                      {/* Edge verb label */}
                      {showThisLabel && conn.label ? (
                        <View
                          style={{
                            position: "absolute",
                            top: conn.labelY,
                            ...(conn.labelAlign === "right"
                              ? { right: Math.max(2, layout.width - conn.labelX) }
                              : { left: Math.max(2, conn.labelX) }),
                            maxWidth: Math.max(96, Math.min(180, Math.floor(layout.width * 0.44))),
                            backgroundColor: theme.colors.surface0,
                            paddingHorizontal: 3,
                            borderRadius: 2,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: TYPE.meta,
                              color: isActive
                                ? theme.colors.foreground
                                : theme.colors.foregroundMuted,
                              textAlign: conn.labelAlign === "right" ? "right" : "left",
                            }}
                            numberOfLines={1}
                          >
                            {conn.label}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            ) : null}
          </View>
        );
      })}

      {/* Non-adjacent / back / peer links listed cleanly underneath */}
      {layout.extraLinks.length > 0 ? (
        <View style={{ paddingTop: SPACE.sm, gap: 4 }}>
          {visibleLinks.map((link) => {
            const isActive =
              activeNodeId !== null &&
              (link.fromId === activeNodeId || link.toId === activeNodeId);
            const prefix = link.kind === "back" ? "↩" : "↪";
            const tapTarget = link.fromPartId ?? link.fromId;
            return (
              <Pressable
                key={link.id}
                disabled={!onSelectPart}
                onPress={() => onSelectPart?.(tapTarget)}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 4,
                  opacity: pressed && onSelectPart ? 0.72 : 1,
                })}
              >
                <Text
                  style={{
                    fontSize: TYPE.meta,
                    color: isActive ? theme.colors.accent : theme.colors.foregroundMuted,
                  }}
                >
                  {prefix} {link.fromLabel} → {link.toLabel}
                  {link.label ? ` · ${link.label}` : ""}
                </Text>
              </Pressable>
            );
          })}
          {hiddenLinksCount > 0 ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setShowAllLinks(true)}
              style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
            >
              <Text style={{ fontSize: TYPE.meta, color: theme.colors.accent }}>
                +{hiddenLinksCount} more link{hiddenLinksCount === 1 ? "" : "s"}
              </Text>
            </Pressable>
          ) : layout.extraLinks.length > 3 && showAllLinks ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setShowAllLinks(false)}
              style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
            >
              <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                Show fewer links
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
