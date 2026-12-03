import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  buildVisualMermaidMarkdown,
  extractVisualPartIds,
  VISUAL_KIND_LABEL,
  visualToPlainLines,
} from "../shared/diagram";
import type {
  ArchitectureNode,
  BriefVisual,
  MapVisual,
  StepsVisual,
  TableVisual,
  TreeVisual,
} from "../shared/schema";
import { HairlineDivider, StatusDot } from "./primitives";
import { nodeStatusColor, RADIUS, SPACE, toneColor, TYPE, type Theme } from "./tokens";

export interface PartVisualMeta {
  node: ArchitectureNode;
  completionPercent: number;
  hasOpenQuestion: boolean;
}

function LinkedPartsStrip({
  partIds,
  partsById,
  selectedPartId,
  onSelectPart,
  theme,
}: {
  partIds: readonly string[];
  partsById?: ReadonlyMap<string, PartVisualMeta>;
  selectedPartId?: string | null;
  onSelectPart?: (partId: string) => void;
  theme: Theme;
}) {
  if (!partsById || !onSelectPart || partIds.length === 0) return null;
  const resolved = partIds
    .map((id) => partsById.get(id))
    .filter((entry): entry is PartVisualMeta => Boolean(entry));
  if (resolved.length === 0) return null;

  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm, paddingTop: SPACE.xs }}>
      {resolved.map(({ node, completionPercent, hasOpenQuestion }) => {
        const selected = selectedPartId === node.id;
        return (
          <Pressable
            key={node.id}
            accessibilityRole="button"
            onPress={() => onSelectPart(node.id)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: SPACE.sm,
              paddingVertical: SPACE.xs,
              borderRadius: RADIUS.sm,
              backgroundColor: theme.colors.surface1,
              borderWidth: selected ? 1.5 : 0,
              borderColor: selected ? theme.colors.accent : "transparent",
              opacity: pressed ? 0.72 : 1,
            })}
          >
            <StatusDot
              color={
                hasOpenQuestion
                  ? theme.colors.statusWarning
                  : nodeStatusColor(node.status, theme)
              }
            />
            <Text style={{ fontSize: TYPE.meta, fontWeight: "500", color: theme.colors.foreground }}>
              {node.label}
            </Text>
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              {completionPercent}%
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function NativeMapVisual({
  visual,
  partsById,
  selectedPartId,
  onSelectPart,
  theme,
}: {
  visual: MapVisual;
  partsById?: ReadonlyMap<string, PartVisualMeta>;
  selectedPartId?: string | null;
  onSelectPart?: (partId: string) => void;
  theme: Theme;
}) {
  const [localItemId, setLocalItemId] = useState<string | null>(null);
  const [showGraph, setShowGraph] = useState(false);

  const itemById = useMemo(() => {
    const map = new Map<string, { label: string; partId?: string }>();
    for (const group of visual.groups) {
      for (const item of group.items) {
        map.set(item.id, { label: item.label, partId: item.partId });
      }
    }
    return map;
  }, [visual]);

  // Resolve active item either from local tap or from shared partId selection.
  const activeItemId = useMemo(() => {
    if (selectedPartId) {
      for (const group of visual.groups) {
        const match = group.items.find(
          (item) => item.partId === selectedPartId || item.id === selectedPartId,
        );
        if (match) return match.id;
      }
    }
    return localItemId;
  }, [visual, selectedPartId, localItemId]);

  const relatedEdges = useMemo(() => {
    if (!activeItemId) return { incoming: [], outgoing: [] };
    return {
      incoming: visual.edges.filter((e) => e.to === activeItemId),
      outgoing: visual.edges.filter((e) => e.from === activeItemId),
    };
  }, [visual.edges, activeItemId]);

  const mermaidMd = useMemo(
    () => (showGraph ? buildVisualMermaidMarkdown(visual, { selectedPartId }) : null),
    [showGraph, visual, selectedPartId],
  );

  return (
    <View style={{ gap: SPACE.md }}>
      {showGraph && mermaidMd ? (
        <View
          style={{
            backgroundColor: theme.colors.surface1,
            borderRadius: RADIUS.md,
            padding: SPACE.sm,
          }}
        >
          <Markdown>{mermaidMd}</Markdown>
        </View>
      ) : (
        <View style={{ gap: SPACE.md }}>
          {visual.groups.map((group) => (
            <View key={group.id} style={{ gap: SPACE.xs }}>
              {visual.groups.length > 1 ? (
                <Text
                  style={{
                    fontSize: TYPE.meta,
                    fontWeight: "600",
                    color: theme.colors.foregroundMuted,
                    textTransform: "uppercase",
                    letterSpacing: 0.4,
                  }}
                >
                  {group.label}
                </Text>
              ) : null}
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm }}>
                {group.items.map((item) => {
                  const partMeta = item.partId ? partsById?.get(item.partId) : undefined;
                  const isSelected = activeItemId === item.id;
                  const dotColor = partMeta?.hasOpenQuestion
                    ? theme.colors.statusWarning
                    : nodeStatusColor(item.status ?? partMeta?.node.status ?? "unchanged", theme);

                  return (
                    <Pressable
                      key={item.id}
                      accessibilityRole="button"
                      onPress={() => {
                        setLocalItemId((prev) => (prev === item.id ? null : item.id));
                        if (item.partId && onSelectPart) {
                          onSelectPart(item.partId);
                        }
                      }}
                      style={({ pressed }) => ({
                        paddingHorizontal: SPACE.md,
                        paddingVertical: SPACE.sm,
                        borderRadius: RADIUS.sm,
                        backgroundColor: theme.colors.surface1,
                        borderWidth: isSelected ? 1.5 : 0,
                        borderColor: isSelected ? theme.colors.accent : "transparent",
                        minWidth: 120,
                        maxWidth: "100%",
                        gap: 2,
                        opacity: pressed ? 0.78 : 1,
                      })}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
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
                          {item.label}
                        </Text>
                        {partMeta ? (
                          <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                            {partMeta.completionPercent}%
                          </Text>
                        ) : null}
                      </View>
                      {item.detail ? (
                        <Text
                          style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}
                          numberOfLines={1}
                        >
                          {item.detail}
                        </Text>
                      ) : null}
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ))}

          {activeItemId &&
          (relatedEdges.incoming.length > 0 || relatedEdges.outgoing.length > 0) ? (
            <View
              style={{
                paddingTop: SPACE.xs,
                gap: SPACE.xs,
              }}
            >
              <HairlineDivider theme={theme} />
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.md, paddingTop: SPACE.xs }}>
                {relatedEdges.incoming.map((edge, idx) => (
                  <Text
                    key={`in-${idx}`}
                    style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}
                  >
                    ← {itemById.get(edge.from)?.label ?? edge.from}
                    {edge.label ? ` (${edge.label})` : ""}
                  </Text>
                ))}
                {relatedEdges.outgoing.map((edge, idx) => (
                  <Text
                    key={`out-${idx}`}
                    style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}
                  >
                    → {itemById.get(edge.to)?.label ?? edge.to}
                    {edge.label ? ` (${edge.label})` : ""}
                  </Text>
                ))}
              </View>
            </View>
          ) : null}
        </View>
      )}

      {visual.edges.length > 0 ? (
        <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
          <Pressable
            accessibilityRole="button"
            onPress={() => setShowGraph((v) => !v)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Icon
              name={showGraph ? "LayoutGrid" : "GitFork"}
              size={12}
              color={theme.colors.foregroundMuted}
            />
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              {showGraph ? "Lanes view" : "Graph view"}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

function stepStatusColor(status: StepsVisual["steps"][number]["status"], theme: Theme): string {
  switch (status) {
    case "done":
      return theme.colors.statusSuccess;
    case "active":
      return theme.colors.accent;
    case "blocked":
      return theme.colors.statusDanger;
    case "risk":
      return theme.colors.statusWarning;
    default:
      return theme.colors.foregroundMuted;
  }
}

function stepStatusLabel(status: StepsVisual["steps"][number]["status"]): string {
  switch (status) {
    case "done":
      return "Done";
    case "active":
      return "Active";
    case "blocked":
      return "Blocked";
    case "risk":
      return "At risk";
    default:
      return "Next";
  }
}

function NativeStepsVisual({
  visual,
  partsById,
  selectedPartId,
  onSelectPart,
  theme,
}: {
  visual: StepsVisual;
  partsById?: ReadonlyMap<string, PartVisualMeta>;
  selectedPartId?: string | null;
  onSelectPart?: (partId: string) => void;
  theme: Theme;
}) {
  return (
    <View style={{ gap: 0 }}>
      {visual.steps.map((step, index) => {
        const isLast = index === visual.steps.length - 1;
        const partMeta = step.partId ? partsById?.get(step.partId) : undefined;
        const isSelected = Boolean(step.partId && selectedPartId === step.partId);
        const color = partMeta?.hasOpenQuestion
          ? theme.colors.statusWarning
          : stepStatusColor(step.status, theme);

        return (
          <Pressable
            key={step.id}
            accessibilityRole={step.partId && onSelectPart ? "button" : undefined}
            disabled={!step.partId || !onSelectPart}
            onPress={() => {
              if (step.partId && onSelectPart) onSelectPart(step.partId);
            }}
            style={({ pressed }) => ({
              flexDirection: "row",
              gap: SPACE.md,
              paddingVertical: SPACE.sm,
              paddingHorizontal: SPACE.sm,
              borderRadius: RADIUS.sm,
              backgroundColor: isSelected ? theme.colors.surface1 : "transparent",
              borderWidth: isSelected ? 1.5 : 0,
              borderColor: isSelected ? theme.colors.accent : "transparent",
              opacity: pressed && step.partId ? 0.78 : 1,
            })}
          >
            {/* Numbered indicator + vertical rail */}
            <View style={{ alignItems: "center", width: 20 }}>
              <View
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: 10,
                  backgroundColor: theme.colors.surface1,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text style={{ fontSize: TYPE.meta, fontWeight: "700", color }}>
                  {index + 1}
                </Text>
              </View>
              {!isLast ? (
                <View
                  style={{
                    width: 1,
                    flex: 1,
                    minHeight: 12,
                    marginTop: 4,
                    backgroundColor: theme.colors.border,
                  }}
                />
              ) : null}
            </View>

            <View style={{ flex: 1, gap: 2, paddingBottom: isLast ? 0 : SPACE.xs }}>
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
                  {step.label}
                </Text>
                <Text style={{ fontSize: TYPE.meta, color, fontWeight: "500" }}>
                  {partMeta ? `${partMeta.completionPercent}% · ` : ""}
                  {stepStatusLabel(step.status)}
                </Text>
              </View>
              {step.detail ? (
                <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                  {step.detail}
                </Text>
              ) : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

function NativeTreeVisual({
  visual,
  partsById,
  selectedPartId,
  onSelectPart,
  theme,
}: {
  visual: TreeVisual;
  partsById?: ReadonlyMap<string, PartVisualMeta>;
  selectedPartId?: string | null;
  onSelectPart?: (partId: string) => void;
  theme: Theme;
}) {
  const ordered = useMemo(() => {
    const byParent = new Map<string | undefined, TreeVisual["nodes"]>();
    const ids = new Set(visual.nodes.map((n) => n.id));
    for (const node of visual.nodes) {
      const key = node.parentId && ids.has(node.parentId) ? node.parentId : undefined;
      const list = byParent.get(key) ?? [];
      list.push(node);
      byParent.set(key, list);
    }

    const result: Array<{ node: TreeVisual["nodes"][number]; depth: number }> = [];
    const visited = new Set<string>();
    const walk = (parentId: string | undefined, depth: number) => {
      for (const child of byParent.get(parentId) ?? []) {
        if (visited.has(child.id)) continue;
        visited.add(child.id);
        result.push({ node: child, depth });
        walk(child.id, Math.min(depth + 1, 5));
      }
    };
    walk(undefined, 0);
    // Append any nodes trapped in a cycle safely at root depth.
    for (const node of visual.nodes) {
      if (!visited.has(node.id)) result.push({ node, depth: 0 });
    }
    return result;
  }, [visual.nodes]);

  return (
    <View style={{ gap: SPACE.xs }}>
      {ordered.map(({ node, depth }) => {
        const partMeta = node.partId ? partsById?.get(node.partId) : undefined;
        const isSelected = Boolean(node.partId && selectedPartId === node.partId);
        const dotColor = partMeta?.hasOpenQuestion
          ? theme.colors.statusWarning
          : toneColor(node.tone, theme);

        return (
          <Pressable
            key={node.id}
            accessibilityRole={node.partId && onSelectPart ? "button" : undefined}
            disabled={!node.partId || !onSelectPart}
            onPress={() => {
              if (node.partId && onSelectPart) onSelectPart(node.partId);
            }}
            style={({ pressed }) => ({
              marginLeft: depth * 16,
              paddingLeft: depth > 0 ? SPACE.md : SPACE.sm,
              paddingRight: SPACE.sm,
              paddingVertical: 6,
              borderLeftWidth: depth > 0 ? 1 : 0,
              borderLeftColor: theme.colors.border,
              borderRadius: isSelected ? RADIUS.sm : 0,
              backgroundColor: isSelected ? theme.colors.surface1 : "transparent",
              borderWidth: isSelected ? 1.5 : 0,
              borderColor: isSelected ? theme.colors.accent : "transparent",
              gap: 2,
              opacity: pressed && node.partId ? 0.75 : 1,
            })}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
              <StatusDot color={dotColor} />
              <Text
                style={{
                  fontSize: TYPE.body,
                  fontWeight: depth === 0 ? "600" : "500",
                  color: theme.colors.foreground,
                  flex: 1,
                }}
              >
                {node.label}
              </Text>
              {partMeta ? (
                <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                  {partMeta.completionPercent}%
                </Text>
              ) : null}
            </View>
            {node.detail ? (
              <Text
                style={{
                  fontSize: TYPE.meta,
                  color: theme.colors.foregroundMuted,
                  paddingLeft: 14,
                }}
              >
                {node.detail}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

function NativeTableVisual({
  visual,
  partsById,
  selectedPartId,
  onSelectPart,
  panelWidth,
  theme,
}: {
  visual: TableVisual;
  partsById?: ReadonlyMap<string, PartVisualMeta>;
  selectedPartId?: string | null;
  onSelectPart?: (partId: string) => void;
  panelWidth: number;
  theme: Theme;
}) {
  const stackRows = panelWidth > 0 && panelWidth < 360 && visual.columns.length > 2;

  if (stackRows) {
    return (
      <View style={{ gap: SPACE.sm }}>
        {visual.rows.map((row, idx) => {
          const isSelected = Boolean(row.partId && selectedPartId === row.partId);
          return (
            <Pressable
              key={row.id ?? `r-${idx}`}
              disabled={!row.partId || !onSelectPart}
              onPress={() => {
                if (row.partId && onSelectPart) onSelectPart(row.partId);
              }}
              style={{
                paddingVertical: SPACE.sm,
                paddingHorizontal: SPACE.sm,
                borderRadius: RADIUS.sm,
                backgroundColor: isSelected ? theme.colors.surface1 : "transparent",
                borderWidth: isSelected ? 1.5 : 0,
                borderColor: isSelected ? theme.colors.accent : "transparent",
                gap: SPACE.xs,
              }}
            >
              {visual.columns.map((col, cIdx) => (
                <View key={col} style={{ flexDirection: "row", gap: SPACE.sm }}>
                  <Text
                    style={{
                      fontSize: TYPE.meta,
                      color: theme.colors.foregroundMuted,
                      width: 90,
                      flexShrink: 0,
                    }}
                  >
                    {col}
                  </Text>
                  <Text style={{ fontSize: TYPE.body, color: theme.colors.foreground, flex: 1 }}>
                    {row.cells[cIdx] ?? ""}
                  </Text>
                </View>
              ))}
              {idx < visual.rows.length - 1 ? <HairlineDivider theme={theme} /> : null}
            </Pressable>
          );
        })}
      </View>
    );
  }

  return (
    <View style={{ gap: 0 }}>
      <View
        style={{
          flexDirection: "row",
          gap: SPACE.sm,
          paddingVertical: SPACE.xs,
          paddingHorizontal: SPACE.sm,
        }}
      >
        {visual.columns.map((col, idx) => (
          <Text
            key={col}
            style={{
              flex: idx === 0 ? 1.2 : 1,
              fontSize: TYPE.meta,
              fontWeight: "600",
              color: theme.colors.foregroundMuted,
              textTransform: "uppercase",
              letterSpacing: 0.3,
            }}
          >
            {col}
          </Text>
        ))}
      </View>
      <HairlineDivider theme={theme} />
      {visual.rows.map((row, idx) => {
        const partMeta = row.partId ? partsById?.get(row.partId) : undefined;
        const isSelected = Boolean(row.partId && selectedPartId === row.partId);
        return (
          <View key={row.id ?? `row-${idx}`}>
            <Pressable
              accessibilityRole={row.partId && onSelectPart ? "button" : undefined}
              disabled={!row.partId || !onSelectPart}
              onPress={() => {
                if (row.partId && onSelectPart) onSelectPart(row.partId);
              }}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "flex-start",
                gap: SPACE.sm,
                paddingVertical: SPACE.sm,
                paddingHorizontal: SPACE.sm,
                borderRadius: isSelected ? RADIUS.sm : 0,
                backgroundColor: isSelected ? theme.colors.surface1 : "transparent",
                borderWidth: isSelected ? 1.5 : 0,
                borderColor: isSelected ? theme.colors.accent : "transparent",
                opacity: pressed && row.partId ? 0.75 : 1,
              })}
            >
              {visual.columns.map((_, cIdx) => (
                <View
                  key={`c-${cIdx}`}
                  style={{
                    flex: cIdx === 0 ? 1.2 : 1,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  {cIdx === 0 && (row.tone || partMeta?.hasOpenQuestion) ? (
                    <StatusDot
                      color={
                        partMeta?.hasOpenQuestion
                          ? theme.colors.statusWarning
                          : toneColor(row.tone, theme)
                      }
                    />
                  ) : null}
                  <Text
                    style={{
                      fontSize: TYPE.body,
                      fontWeight: cIdx === 0 ? "600" : "400",
                      color: cIdx === 0 ? theme.colors.foreground : theme.colors.foregroundMuted,
                      flex: 1,
                    }}
                  >
                    {row.cells[cIdx] ?? ""}
                  </Text>
                </View>
              ))}
            </Pressable>
            {idx < visual.rows.length - 1 ? <HairlineDivider theme={theme} /> : null}
          </View>
        );
      })}
    </View>
  );
}

function GeneratedMermaidVisual({
  visual,
  partsById,
  selectedPartId,
  onSelectPart,
  theme,
}: {
  visual: BriefVisual;
  partsById?: ReadonlyMap<string, PartVisualMeta>;
  selectedPartId?: string | null;
  onSelectPart?: (partId: string) => void;
  theme: Theme;
}) {
  const [listMode, setListMode] = useState(false);
  const mermaidMd = useMemo(() => buildVisualMermaidMarkdown(visual), [visual]);
  const plainLines = useMemo(() => visualToPlainLines(visual), [visual]);
  const linkedPartIds = useMemo(() => extractVisualPartIds(visual), [visual]);

  return (
    <View style={{ gap: SPACE.sm }}>
      {listMode || !mermaidMd ? (
        <View style={{ gap: SPACE.xs, paddingHorizontal: SPACE.xs }}>
          {plainLines.map((line, idx) => (
            <Text key={idx} style={{ fontSize: TYPE.body, color: theme.colors.foreground }}>
              {line}
            </Text>
          ))}
        </View>
      ) : (
        <View
          style={{
            backgroundColor: theme.colors.surface1,
            borderRadius: RADIUS.md,
            padding: SPACE.sm,
          }}
        >
          <Markdown>{mermaidMd}</Markdown>
        </View>
      )}

      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: SPACE.sm,
        }}
      >
        <View style={{ flex: 1 }}>
          <LinkedPartsStrip
            partIds={linkedPartIds}
            partsById={partsById}
            selectedPartId={selectedPartId}
            onSelectPart={onSelectPart}
            theme={theme}
          />
        </View>
        {visual.kind !== "mermaid" ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setListMode((v) => !v)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Icon
              name={listMode ? "GitFork" : "List"}
              size={12}
              color={theme.colors.foregroundMuted}
            />
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              {listMode ? "Diagram" : "List view"}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export function SingleVisualRenderer({
  visual,
  partsById,
  selectedPartId,
  onSelectPart,
  panelWidth,
  theme,
}: {
  visual: BriefVisual;
  partsById?: ReadonlyMap<string, PartVisualMeta>;
  selectedPartId?: string | null;
  onSelectPart?: (partId: string) => void;
  panelWidth: number;
  theme: Theme;
}) {
  return (
    <View style={{ gap: SPACE.sm }}>
      {visual.title || visual.caption ? (
        <View style={{ gap: 2 }}>
          {visual.title ? (
            <Text style={{ fontSize: TYPE.body, fontWeight: "600", color: theme.colors.foreground }}>
              {visual.title}
            </Text>
          ) : null}
          {visual.caption ? (
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              {visual.caption}
            </Text>
          ) : null}
        </View>
      ) : null}

      {visual.kind === "map" ? (
        <NativeMapVisual
          visual={visual}
          partsById={partsById}
          selectedPartId={selectedPartId}
          onSelectPart={onSelectPart}
          theme={theme}
        />
      ) : visual.kind === "steps" ? (
        <NativeStepsVisual
          visual={visual}
          partsById={partsById}
          selectedPartId={selectedPartId}
          onSelectPart={onSelectPart}
          theme={theme}
        />
      ) : visual.kind === "tree" ? (
        <NativeTreeVisual
          visual={visual}
          partsById={partsById}
          selectedPartId={selectedPartId}
          onSelectPart={onSelectPart}
          theme={theme}
        />
      ) : visual.kind === "table" ? (
        <NativeTableVisual
          visual={visual}
          partsById={partsById}
          selectedPartId={selectedPartId}
          onSelectPart={onSelectPart}
          panelWidth={panelWidth}
          theme={theme}
        />
      ) : (
        <GeneratedMermaidVisual
          visual={visual}
          partsById={partsById}
          selectedPartId={selectedPartId}
          onSelectPart={onSelectPart}
          theme={theme}
        />
      )}
    </View>
  );
}

export function VisualSection({
  visuals,
  partsById,
  selectedPartId,
  onSelectPart,
  panelWidth,
  theme,
}: {
  visuals: readonly BriefVisual[];
  partsById?: ReadonlyMap<string, PartVisualMeta>;
  selectedPartId?: string | null;
  onSelectPart?: (partId: string) => void;
  panelWidth: number;
  theme: Theme;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  if (visuals.length === 0) return null;

  const safeIndex = activeIndex < visuals.length ? activeIndex : 0;
  const current = visuals[safeIndex];

  return (
    <View style={{ gap: SPACE.md }}>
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
            fontSize: TYPE.heading,
            fontWeight: "600",
            color: theme.colors.foreground,
          }}
        >
          {visuals.length === 1 ? VISUAL_KIND_LABEL[current.kind] : "Visuals"}
        </Text>
        {visuals.length > 1 ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.md }}>
            {visuals.map((vis, idx) => {
              const active = idx === safeIndex;
              const tabLabel = vis.title?.trim() || VISUAL_KIND_LABEL[vis.kind];
              return (
                <Pressable
                  key={vis.id ?? `${vis.kind}-${idx}`}
                  accessibilityRole="button"
                  onPress={() => setActiveIndex(idx)}
                  style={{
                    paddingBottom: 4,
                    borderBottomWidth: active ? 2 : 0,
                    borderBottomColor: theme.colors.accent,
                  }}
                >
                  <Text
                    style={{
                      fontSize: TYPE.meta,
                      fontWeight: active ? "600" : "500",
                      color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                    }}
                    numberOfLines={1}
                  >
                    {tabLabel}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </View>

      <SingleVisualRenderer
        visual={current}
        partsById={partsById}
        selectedPartId={selectedPartId}
        onSelectPart={onSelectPart}
        panelWidth={panelWidth}
        theme={theme}
      />
    </View>
  );
}
