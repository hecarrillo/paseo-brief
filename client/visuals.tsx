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
  BriefVisualKind,
  EntitiesVisual,
  MapVisual,
  SequenceVisual,
  StatesVisual,
  StepsVisual,
  TableVisual,
  TreeVisual,
} from "../shared/schema";
import { BadgePill, HairlineDivider, StatusDot } from "./primitives";
import { nodeStatusColor, RADIUS, SPACE, toneColor, TYPE, type Theme } from "./tokens";
import { FlowDiagram } from "./flow-diagram";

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
  highlightedPartIds,
  onSelectPart,
  panelWidth,
  dense,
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
  return (
    <FlowDiagram
      visual={visual}
      partsById={partsById}
      selectedPartId={selectedPartId}
      highlightedPartIds={highlightedPartIds}
      onSelectPart={onSelectPart}
      panelWidth={panelWidth}
      dense={dense}
      theme={theme}
    />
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

function splitEntityField(raw: string): { name: string; typeText: string | null } {
  const trimmed = raw.trim();
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx > 0) {
    return {
      name: trimmed.slice(0, colonIdx).trim(),
      typeText: trimmed.slice(colonIdx + 1).trim() || null,
    };
  }
  const parts = trimmed.split(/\s+/);
  if (parts.length === 2) {
    return { name: parts[1], typeText: parts[0] };
  }
  return { name: trimmed, typeText: null };
}

function visualKindIcon(kind: BriefVisualKind): string {
  switch (kind) {
    case "entities":
      return "Database";
    case "states":
      return "GitBranch";
    case "sequence":
      return "ArrowLeftRight";
    case "map":
      return "Network";
    case "steps":
      return "ListOrdered";
    case "table":
      return "Table";
    case "tree":
      return "GitFork";
    default:
      return "Compass";
  }
}

function NativeEntitiesVisual({
  visual,
  partsById,
  selectedPartId,
  onSelectPart,
  theme,
}: {
  visual: EntitiesVisual;
  partsById?: ReadonlyMap<string, PartVisualMeta>;
  selectedPartId?: string | null;
  onSelectPart?: (partId: string) => void;
  theme: Theme;
}) {
  const [mermaidMode, setMermaidMode] = useState(false);
  const mermaidMd = useMemo(() => buildVisualMermaidMarkdown(visual), [visual]);
  const linkedPartIds = useMemo(() => extractVisualPartIds(visual), [visual]);
  const labelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const e of visual.entities) map.set(e.id, e.label?.trim() || e.id);
    return map;
  }, [visual.entities]);

  return (
    <View style={{ gap: SPACE.sm }}>
      {mermaidMode && mermaidMd ? (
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
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm }}>
            {visual.entities.map((ent) => {
              const selected = Boolean(ent.partId && selectedPartId === ent.partId);
              const partMeta = ent.partId ? partsById?.get(ent.partId) : undefined;
              const title = ent.label?.trim() || ent.id;
              return (
                <Pressable
                  key={ent.id}
                  disabled={!ent.partId || !onSelectPart}
                  onPress={() => {
                    if (ent.partId && onSelectPart) onSelectPart(ent.partId);
                  }}
                  style={({ pressed }) => ({
                    flexGrow: 1,
                    flexBasis: 190,
                    backgroundColor: theme.colors.surface1,
                    borderRadius: RADIUS.md,
                    borderWidth: selected ? 1.5 : 1,
                    borderColor: selected ? theme.colors.accent : theme.colors.border,
                    padding: SPACE.sm,
                    gap: SPACE.xs,
                    opacity: pressed && ent.partId ? 0.8 : 1,
                  })}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: SPACE.xs,
                    }}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        flex: 1,
                        minWidth: 0,
                      }}
                    >
                      <Icon
                        name="Database"
                        size={13}
                        color={partMeta?.hasOpenQuestion ? theme.colors.statusWarning : theme.colors.accent}
                      />
                      <Text
                        style={{
                          fontSize: TYPE.body,
                          fontWeight: "600",
                          color: theme.colors.foreground,
                          flexShrink: 1,
                        }}
                        numberOfLines={1}
                      >
                        {title}
                      </Text>
                    </View>
                    {ent.structure ? (
                      <BadgePill
                        label={ent.structure}
                        color={theme.colors.accent}
                        backgroundColor={theme.colors.surface2}
                      />
                    ) : null}
                  </View>

                  {ent.owner ? (
                    <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                      {ent.owner}
                    </Text>
                  ) : null}

                  {ent.fields.length > 0 ? (
                    <>
                      <HairlineDivider theme={theme} />
                      <View style={{ gap: 4 }}>
                        {ent.fields.map((field, idx) => {
                          const { name, typeText } = splitEntityField(field);
                          return (
                            <View
                              key={`${ent.id}-f-${idx}`}
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: SPACE.sm,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: TYPE.meta,
                                  color: theme.colors.foreground,
                                  flexShrink: 1,
                                }}
                                numberOfLines={1}
                              >
                                {name}
                              </Text>
                              {typeText ? (
                                <Text
                                  style={{
                                    fontSize: TYPE.meta,
                                    color: theme.colors.foregroundMuted,
                                    flexShrink: 0,
                                  }}
                                  numberOfLines={1}
                                >
                                  {typeText}
                                </Text>
                              ) : null}
                            </View>
                          );
                        })}
                      </View>
                    </>
                  ) : null}
                </Pressable>
              );
            })}
          </View>

          {visual.relations.length > 0 ? (
            <View
              style={{
                backgroundColor: theme.colors.surface1,
                borderRadius: RADIUS.sm,
                padding: SPACE.sm,
                gap: 6,
              }}
            >
              <Text
                style={{
                  fontSize: TYPE.meta,
                  fontWeight: "600",
                  color: theme.colors.foregroundMuted,
                }}
              >
                Relationships
              </Text>
              {visual.relations.map((rel, idx) => (
                <View
                  key={`${rel.from}-${rel.to}-${idx}`}
                  style={{
                    flexDirection: "row",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <Text style={{ fontSize: TYPE.meta, fontWeight: "600", color: theme.colors.foreground }}>
                    {labelById.get(rel.from) ?? rel.from}
                  </Text>
                  <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                    ──
                  </Text>
                  {rel.cardinality ? (
                    <BadgePill
                      label={rel.cardinality}
                      color={theme.colors.accent}
                      backgroundColor={theme.colors.surface2}
                    />
                  ) : null}
                  {rel.label ? (
                    <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                      {rel.label}
                    </Text>
                  ) : null}
                  <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                    ──▶
                  </Text>
                  <Text style={{ fontSize: TYPE.meta, fontWeight: "600", color: theme.colors.foreground }}>
                    {labelById.get(rel.to) ?? rel.to}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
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
        {mermaidMd ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setMermaidMode((v) => !v)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Icon
              name={mermaidMode ? "LayoutGrid" : "GitFork"}
              size={12}
              color={theme.colors.foregroundMuted}
            />
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              {mermaidMode ? "Model cards" : "ER diagram"}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function NativeStatesVisual({
  visual,
  partsById,
  selectedPartId,
  onSelectPart,
  theme,
}: {
  visual: StatesVisual;
  partsById?: ReadonlyMap<string, PartVisualMeta>;
  selectedPartId?: string | null;
  onSelectPart?: (partId: string) => void;
  theme: Theme;
}) {
  const [mermaidMode, setMermaidMode] = useState(false);
  const [focusedStateId, setFocusedStateId] = useState<string | null>(null);
  const mermaidMd = useMemo(() => buildVisualMermaidMarkdown(visual), [visual]);
  const linkedPartIds = useMemo(() => extractVisualPartIds(visual), [visual]);

  const labelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of visual.states) map.set(s.id, s.label?.trim() || s.id);
    return map;
  }, [visual.states]);

  const transitionsByFrom = useMemo(() => {
    const map = new Map<string, StatesVisual["transitions"]>();
    for (const tr of visual.transitions) {
      if (tr.from === "[*]") continue;
      const list = map.get(tr.from) ?? [];
      list.push(tr);
      map.set(tr.from, list);
    }
    return map;
  }, [visual.transitions]);

  return (
    <View style={{ gap: SPACE.sm }}>
      {mermaidMode && mermaidMd ? (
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
        <View style={{ gap: SPACE.sm }}>
          {visual.states.map((st) => {
            const isInitial = visual.initial === st.id;
            const outgoing = transitionsByFrom.get(st.id) ?? [];
            const isTerminal =
              outgoing.length === 0 || outgoing.some((tr) => tr.to === "[*]");
            const isFocused = focusedStateId === st.id;
            const selected = Boolean(st.partId && selectedPartId === st.partId);
            const title = st.label?.trim() || st.id;

            return (
              <Pressable
                key={st.id}
                onPress={() => {
                  setFocusedStateId((prev) => (prev === st.id ? null : st.id));
                  if (st.partId && onSelectPart) onSelectPart(st.partId);
                }}
                style={({ pressed }) => ({
                  backgroundColor: theme.colors.surface1,
                  borderRadius: RADIUS.md,
                  borderWidth: selected || isFocused ? 1.5 : 1,
                  borderColor:
                    selected || isFocused ? theme.colors.accent : theme.colors.border,
                  padding: SPACE.sm,
                  gap: SPACE.xs,
                  opacity: pressed ? 0.84 : 1,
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
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
                    <StatusDot
                      color={
                        isInitial
                          ? theme.colors.accent
                          : isTerminal
                            ? theme.colors.statusSuccess
                            : theme.colors.foregroundMuted
                      }
                    />
                    <Text
                      style={{
                        fontSize: TYPE.body,
                        fontWeight: "600",
                        color: theme.colors.foreground,
                      }}
                    >
                      {title}
                    </Text>
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                    {isInitial ? (
                      <BadgePill
                        label="Initial"
                        color={theme.colors.accent}
                        backgroundColor={theme.colors.surface2}
                      />
                    ) : null}
                    {isTerminal ? (
                      <BadgePill
                        label="Terminal"
                        color={theme.colors.statusSuccess}
                        backgroundColor={theme.colors.surface2}
                      />
                    ) : null}
                  </View>
                </View>

                {outgoing.length > 0 ? (
                  <View style={{ gap: 4, paddingLeft: 14 }}>
                    {outgoing.map((tr, idx) => (
                      <View
                        key={`${st.id}-tr-${idx}`}
                        style={{
                          flexDirection: "row",
                          flexWrap: "wrap",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                          ──▶
                        </Text>
                        <Text
                          style={{
                            fontSize: TYPE.meta,
                            fontWeight: "600",
                            color: theme.colors.foreground,
                          }}
                        >
                          {tr.to === "[*]" ? "End" : (labelById.get(tr.to) ?? tr.to)}
                        </Text>
                        {tr.label ? (
                          <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                            on {tr.label}
                          </Text>
                        ) : null}
                      </View>
                    ))}
                  </View>
                ) : null}
              </Pressable>
            );
          })}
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
        {mermaidMd ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setMermaidMode((v) => !v)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Icon
              name={mermaidMode ? "List" : "GitBranch"}
              size={12}
              color={theme.colors.foregroundMuted}
            />
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              {mermaidMode ? "State cards" : "Statechart"}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function NativeSequenceVisual({
  visual,
  partsById,
  selectedPartId,
  onSelectPart,
  theme,
}: {
  visual: SequenceVisual;
  partsById?: ReadonlyMap<string, PartVisualMeta>;
  selectedPartId?: string | null;
  onSelectPart?: (partId: string) => void;
  theme: Theme;
}) {
  const [mermaidMode, setMermaidMode] = useState(false);
  const [focusedActorId, setFocusedActorId] = useState<string | null>(null);
  const mermaidMd = useMemo(() => buildVisualMermaidMarkdown(visual), [visual]);
  const linkedPartIds = useMemo(() => extractVisualPartIds(visual), [visual]);

  const actorById = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of visual.actors) map.set(a.id, a.label);
    return map;
  }, [visual.actors]);

  return (
    <View style={{ gap: SPACE.sm }}>
      {mermaidMode && mermaidMd ? (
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
        <View style={{ gap: SPACE.sm }}>
          {/* Actors / boundaries strip */}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.xs }}>
            {visual.actors.map((actor) => {
              const active = focusedActorId === actor.id;
              return (
                <Pressable
                  key={actor.id}
                  accessibilityRole="button"
                  onPress={() => {
                    setFocusedActorId((prev) => (prev === actor.id ? null : actor.id));
                    if (actor.partId && onSelectPart) onSelectPart(actor.partId);
                  }}
                  style={({ pressed }) => ({
                    paddingHorizontal: SPACE.sm,
                    paddingVertical: 4,
                    borderRadius: RADIUS.sm,
                    backgroundColor: active ? theme.colors.surface2 : theme.colors.surface1,
                    borderWidth: 1,
                    borderColor: active ? theme.colors.accent : theme.colors.border,
                    opacity: pressed ? 0.78 : 1,
                  })}
                >
                  <Text
                    style={{
                      fontSize: TYPE.meta,
                      fontWeight: "600",
                      color: active ? theme.colors.accent : theme.colors.foreground,
                    }}
                  >
                    {actor.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* Numbered mechanics flow steps */}
          <View
            style={{
              backgroundColor: theme.colors.surface1,
              borderRadius: RADIUS.md,
              padding: SPACE.sm,
              gap: 0,
            }}
          >
            {visual.messages.map((msg, idx) => {
              const dimmed =
                Boolean(focusedActorId) &&
                msg.from !== focusedActorId &&
                msg.to !== focusedActorId;
              return (
                <View key={`${msg.from}-${msg.to}-${idx}`} style={{ opacity: dimmed ? 0.42 : 1 }}>
                  <View style={{ paddingVertical: SPACE.xs, gap: 3 }}>
                    <View
                      style={{
                        flexDirection: "row",
                        flexWrap: "wrap",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: TYPE.meta,
                          fontWeight: "700",
                          color: theme.colors.accent,
                          width: 18,
                        }}
                      >
                        {idx + 1}.
                      </Text>
                      <Text style={{ fontSize: TYPE.meta, fontWeight: "600", color: theme.colors.foreground }}>
                        {actorById.get(msg.from) ?? msg.from}
                      </Text>
                      <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                        {msg.dashed ? "──⇢" : "──▶"}
                      </Text>
                      <Text style={{ fontSize: TYPE.meta, fontWeight: "600", color: theme.colors.foreground }}>
                        {actorById.get(msg.to) ?? msg.to}
                      </Text>
                      {msg.dashed ? (
                        <BadgePill
                          label="Async / return"
                          color={theme.colors.foregroundMuted}
                          backgroundColor={theme.colors.surface2}
                        />
                      ) : null}
                    </View>
                    <Text
                      style={{
                        fontSize: TYPE.body,
                        color: theme.colors.foreground,
                        paddingLeft: 24,
                      }}
                    >
                      {msg.label}
                    </Text>
                  </View>
                  {idx < visual.messages.length - 1 ? <HairlineDivider theme={theme} /> : null}
                </View>
              );
            })}
          </View>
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
        {mermaidMd ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setMermaidMode((v) => !v)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Icon
              name={mermaidMode ? "ListOrdered" : "ArrowLeftRight"}
              size={12}
              color={theme.colors.foregroundMuted}
            />
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              {mermaidMode ? "Flow steps" : "Sequence diagram"}
            </Text>
          </Pressable>
        ) : null}
      </View>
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
  highlightedPartIds,
  onSelectPart,
  panelWidth,
  dense,
  theme,
}: {
  visual: BriefVisual;
  partsById?: ReadonlyMap<string, PartVisualMeta>;
  selectedPartId?: string | null;
  highlightedPartIds?: ReadonlySet<string>;
  onSelectPart?: (partId: string) => void;
  panelWidth: number;
  dense?: boolean;
  theme: Theme;
}) {
  return (
    <View style={{ gap: SPACE.sm }}>
      {visual.title || visual.caption || visual.paradigm ? (
        <View style={{ gap: 4 }}>
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              alignItems: "center",
              gap: SPACE.sm,
            }}
          >
            {visual.title ? (
              <Text style={{ fontSize: TYPE.body, fontWeight: "600", color: theme.colors.foreground }}>
                {visual.title}
              </Text>
            ) : null}
            {visual.paradigm ? (
              <BadgePill
                label={visual.paradigm}
                color={theme.colors.accent}
                backgroundColor={theme.colors.surface2}
              />
            ) : null}
          </View>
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
          highlightedPartIds={highlightedPartIds}
          onSelectPart={onSelectPart}
          panelWidth={panelWidth}
          dense={dense}
          theme={theme}
        />
      ) : visual.kind === "entities" ? (
        <NativeEntitiesVisual
          visual={visual}
          partsById={partsById}
          selectedPartId={selectedPartId}
          onSelectPart={onSelectPart}
          theme={theme}
        />
      ) : visual.kind === "states" ? (
        <NativeStatesVisual
          visual={visual}
          partsById={partsById}
          selectedPartId={selectedPartId}
          onSelectPart={onSelectPart}
          theme={theme}
        />
      ) : visual.kind === "sequence" ? (
        <NativeSequenceVisual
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
  highlightedPartIds,
  onSelectPart,
  panelWidth,
  dense,
  theme,
}: {
  visuals: readonly BriefVisual[];
  partsById?: ReadonlyMap<string, PartVisualMeta>;
  selectedPartId?: string | null;
  highlightedPartIds?: ReadonlySet<string>;
  onSelectPart?: (partId: string) => void;
  panelWidth: number;
  dense?: boolean;
  theme: Theme;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  if (visuals.length === 0) return null;

  const safeIndex = activeIndex < visuals.length ? activeIndex : 0;
  const current = visuals[safeIndex];

  return (
    <View style={{ gap: SPACE.md }}>
      {visuals.length > 1 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.md }}>
          {visuals.map((vis, idx) => {
            const active = idx === safeIndex;
            const tabLabel =
              vis.id === "derived-map"
                ? "Parts"
                : vis.title?.trim() || VISUAL_KIND_LABEL[vis.kind];
            return (
              <Pressable
                key={vis.id ?? `${vis.kind}-${idx}`}
                accessibilityRole="button"
                onPress={() => setActiveIndex(idx)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingBottom: 4,
                  borderBottomWidth: active ? 2 : 0,
                  borderBottomColor: theme.colors.accent,
                }}
              >
                <Icon
                  name={visualKindIcon(vis.kind)}
                  size={12}
                  color={active ? theme.colors.accent : theme.colors.foregroundMuted}
                />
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

      <SingleVisualRenderer
        visual={current}
        partsById={partsById}
        selectedPartId={selectedPartId}
        highlightedPartIds={highlightedPartIds}
        onSelectPart={onSelectPart}
        panelWidth={panelWidth}
        dense={dense}
        theme={theme}
      />
    </View>
  );
}
