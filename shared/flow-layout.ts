import type { MapVisual, MapVisualEdge, MapVisualItem } from "./schema";

export interface FlowNodeLayout {
  id: string;
  label: string;
  detail?: string;
  partId?: string;
  status?: MapVisualItem["status"];
  groupId: string;
  groupLabel: string;
  row: number;
  col: number;
  x: number;
  width: number;
  centerX: number;
}

export interface FlowRowLayout {
  rowIndex: number;
  groupLabel?: string;
  nodes: FlowNodeLayout[];
}

export interface FlowConnector {
  id: string;
  fromId: string;
  toId: string;
  fromPartId?: string;
  toPartId?: string;
  fromX: number;
  toX: number;
  midY: number;
  label?: string;
  changed?: boolean;
  labelX: number;
  labelY: number;
  labelAlign: "left" | "right" | "center";
}

export interface FlowGapLayout {
  afterRow: number;
  height: number;
  showLabels: boolean;
  connectors: FlowConnector[];
}

export interface FlowExtraLink {
  id: string;
  fromId: string;
  toId: string;
  fromLabel: string;
  toLabel: string;
  fromPartId?: string;
  toPartId?: string;
  label?: string;
  kind: "back" | "skip" | "peer";
  changed?: boolean;
}

export interface FlowDiagramLayout {
  mode: "dag" | "layers";
  width: number;
  boxWidth: number;
  colGap: number;
  maxCols: number;
  rows: FlowRowLayout[];
  gaps: FlowGapLayout[];
  extraLinks: FlowExtraLink[];
}

interface FlatItem extends MapVisualItem {
  groupId: string;
  groupLabel: string;
  inputIndex: number;
}

export function maxColumnsForWidth(width: number): number {
  if (width < 420) return 2;
  if (width < 760) return 3;
  return 4;
}

function chunkArray<T>(arr: readonly T[], size: number): T[][] {
  if (arr.length <= size) return [arr.slice()];
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

/**
 * Pure deterministic top-down layout engine for `MapVisual` diagrams.
 * Uses only width math (no runtime box measurement) so React Native Views
 * can render exact 1px orthogonal connectors between adjacent rows.
 */
export function computeFlowLayout(
  visual: MapVisual,
  containerWidth: number,
  options?: { dense?: boolean },
): FlowDiagramLayout {
  const safeWidth = Math.max(240, Math.floor(containerWidth));
  const maxCols = maxColumnsForWidth(safeWidth);
  const colGap = 12;
  const dense = Boolean(options?.dense);

  const items: FlatItem[] = [];
  const itemById = new Map<string, FlatItem>();
  for (const group of visual.groups) {
    for (const item of group.items) {
      if (itemById.has(item.id)) continue;
      const flat: FlatItem = {
        ...item,
        groupId: group.id,
        groupLabel: group.label,
        inputIndex: items.length,
      };
      items.push(flat);
      itemById.set(item.id, flat);
    }
  }

  // Deduplicate valid edges.
  const validEdges: MapVisualEdge[] = [];
  const seenEdgeKeys = new Set<string>();
  for (const edge of visual.edges) {
    if (edge.from === edge.to) continue;
    if (!itemById.has(edge.from) || !itemById.has(edge.to)) continue;
    const key = `${edge.from}->${edge.to}`;
    if (seenEdgeKeys.has(key)) continue;
    seenEdgeKeys.add(key);
    validEdges.push(edge);
  }

  // Zero-edges fallback: clean layer rows in a stable centered grid.
  if (validEdges.length === 0) {
    const rawRows: Array<{ groupLabel?: string; items: FlatItem[] }> = [];
    const showGroupLabels = visual.groups.length > 1;
    for (const group of visual.groups) {
      const groupItems = group.items
        .map((i) => itemById.get(i.id))
        .filter((i): i is FlatItem => Boolean(i));
      const chunks = chunkArray(groupItems, maxCols);
      chunks.forEach((chunk, idx) => {
        rawRows.push({
          groupLabel: showGroupLabels && idx === 0 ? group.label : undefined,
          items: chunk,
        });
      });
    }

    const maxRowLen = Math.max(1, ...rawRows.map((r) => r.items.length));
    const boxWidth = Math.max(
      100,
      Math.min(220, Math.floor((safeWidth - colGap * (maxRowLen - 1)) / maxRowLen)),
    );

    const rows: FlowRowLayout[] = rawRows.map((r, rowIndex) => {
      const rowTotalWidth = r.items.length * boxWidth + (r.items.length - 1) * colGap;
      const startX = Math.max(0, Math.floor((safeWidth - rowTotalWidth) / 2));
      return {
        rowIndex,
        groupLabel: r.groupLabel,
        nodes: r.items.map((item, col) => {
          const x = startX + col * (boxWidth + colGap);
          return {
            id: item.id,
            label: item.label,
            detail: item.detail,
            partId: item.partId,
            status: item.status,
            groupId: item.groupId,
            groupLabel: item.groupLabel,
            row: rowIndex,
            col,
            x,
            width: boxWidth,
            centerX: Math.round(x + boxWidth / 2),
          };
        }),
      };
    });

    return {
      mode: "layers",
      width: safeWidth,
      boxWidth,
      colGap,
      maxCols,
      rows,
      gaps: [],
      extraLinks: [],
    };
  }

  // Build adjacency in input order for deterministic DFS back-edge detection.
  const outAdj = new Map<string, MapVisualEdge[]>();
  for (const item of items) outAdj.set(item.id, []);
  for (const edge of validEdges) {
    outAdj.get(edge.from)?.push(edge);
  }

  const visitState = new Map<string, 0 | 1 | 2>();
  const backEdgeKeys = new Set<string>();
  const dfs = (u: string) => {
    visitState.set(u, 1);
    for (const edge of outAdj.get(u) ?? []) {
      const st = visitState.get(edge.to) ?? 0;
      if (st === 1) {
        backEdgeKeys.add(`${edge.from}->${edge.to}`);
      } else if (st === 0) {
        dfs(edge.to);
      }
    }
    visitState.set(u, 2);
  };
  for (const item of items) {
    if ((visitState.get(item.id) ?? 0) === 0) {
      dfs(item.id);
    }
  }

  const dagEdges = validEdges.filter((e) => !backEdgeKeys.has(`${e.from}->${e.to}`));
  const dagOut = new Map<string, MapVisualEdge[]>();
  const dagIn = new Map<string, MapVisualEdge[]>();
  const inDeg = new Map<string, number>();
  for (const item of items) {
    dagOut.set(item.id, []);
    dagIn.set(item.id, []);
    inDeg.set(item.id, 0);
  }
  for (const e of dagEdges) {
    dagOut.get(e.from)!.push(e);
    dagIn.get(e.to)!.push(e);
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
  }

  // Kahn topological sort with input-order tie breaking.
  const queue = items
    .filter((i) => (inDeg.get(i.id) ?? 0) === 0)
    .sort((a, b) => a.inputIndex - b.inputIndex);
  const topo: FlatItem[] = [];
  const remInDeg = new Map(inDeg);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    topo.push(cur);
    for (const e of dagOut.get(cur.id) ?? []) {
      const nextDeg = (remInDeg.get(e.to) ?? 1) - 1;
      remInDeg.set(e.to, nextDeg);
      if (nextDeg === 0) {
        const target = itemById.get(e.to)!;
        queue.push(target);
        queue.sort((a, b) => a.inputIndex - b.inputIndex);
      }
    }
  }
  // Safety fallback if anything wasn't visited.
  if (topo.length < items.length) {
    const seen = new Set(topo.map((t) => t.id));
    for (const item of items) {
      if (!seen.has(item.id)) topo.push(item);
    }
  }

  // Longest-path row assignment from roots.
  const rowOf = new Map<string, number>();
  for (const item of topo) rowOf.set(item.id, 0);
  for (const item of topo) {
    const r = rowOf.get(item.id) ?? 0;
    for (const e of dagOut.get(item.id) ?? []) {
      rowOf.set(e.to, Math.max(rowOf.get(e.to) ?? 0, r + 1));
    }
  }

  // Pull down roots that only feed deeper rows so they sit directly above their nearest target.
  for (const item of items) {
    const ins = dagIn.get(item.id) ?? [];
    const outs = dagOut.get(item.id) ?? [];
    if (ins.length === 0 && outs.length > 0) {
      const minTargetRow = Math.min(...outs.map((e) => rowOf.get(e.to) ?? 1));
      rowOf.set(item.id, Math.max(0, minTargetRow - 1));
    }
  }

  // Place completely isolated nodes (no edges at all) on a bottom row if connected nodes exist.
  const connectedIds = new Set<string>();
  for (const e of validEdges) {
    connectedIds.add(e.from);
    connectedIds.add(e.to);
  }
  if (connectedIds.size > 0 && connectedIds.size < items.length) {
    let maxConnectedRow = 0;
    for (const id of connectedIds) {
      maxConnectedRow = Math.max(maxConnectedRow, rowOf.get(id) ?? 0);
    }
    for (const item of items) {
      if (!connectedIds.has(item.id)) {
        rowOf.set(item.id, maxConnectedRow + 1);
      }
    }
  }

  // Bucket into contiguous logical rows.
  const distinctRows = Array.from(new Set(items.map((i) => rowOf.get(i.id) ?? 0))).sort(
    (a, b) => a - b,
  );
  const rowBuckets: FlatItem[][] = distinctRows.map((r) =>
    items.filter((i) => (rowOf.get(i.id) ?? 0) === r).sort((a, b) => a.inputIndex - b.inputIndex),
  );

  // Order within each row by mean column of predecessors (forward barycenter pass).
  const colIndex = new Map<string, number>();
  const assignColIndices = () => {
    for (const bucket of rowBuckets) {
      bucket.forEach((item, idx) => colIndex.set(item.id, idx));
    }
  };
  assignColIndices();

  for (let r = 1; r < rowBuckets.length; r += 1) {
    rowBuckets[r].sort((a, b) => {
      const aPreds = (dagIn.get(a.id) ?? []).map((e) => colIndex.get(e.from)).filter((c): c is number => c !== undefined);
      const bPreds = (dagIn.get(b.id) ?? []).map((e) => colIndex.get(e.from)).filter((c): c is number => c !== undefined);
      const aMean = aPreds.length > 0 ? aPreds.reduce((s, v) => s + v, 0) / aPreds.length : Number.POSITIVE_INFINITY;
      const bMean = bPreds.length > 0 ? bPreds.reduce((s, v) => s + v, 0) / bPreds.length : Number.POSITIVE_INFINITY;
      if (aMean !== bMean) return aMean - bMean;
      return a.inputIndex - b.inputIndex;
    });
    rowBuckets[r].forEach((item, idx) => colIndex.set(item.id, idx));
  }

  // Wrap any row exceeding maxCols into sub-rows.
  const finalBuckets: FlatItem[][] = [];
  for (const bucket of rowBuckets) {
    for (const chunk of chunkArray(bucket, maxCols)) {
      finalBuckets.push(chunk);
    }
  }

  const maxRowLen = Math.max(1, ...finalBuckets.map((b) => b.length));
  const boxWidth = Math.max(
    100,
    Math.min(220, Math.floor((safeWidth - colGap * (maxRowLen - 1)) / maxRowLen)),
  );

  const nodeLayoutById = new Map<string, FlowNodeLayout>();
  const rows: FlowRowLayout[] = finalBuckets.map((bucket, rowIndex) => {
    const rowTotalWidth = bucket.length * boxWidth + (bucket.length - 1) * colGap;
    const startX = Math.max(0, Math.floor((safeWidth - rowTotalWidth) / 2));
    const nodes: FlowNodeLayout[] = bucket.map((item, col) => {
      const x = startX + col * (boxWidth + colGap);
      const layout: FlowNodeLayout = {
        id: item.id,
        label: item.label,
        detail: item.detail,
        partId: item.partId,
        status: item.status,
        groupId: item.groupId,
        groupLabel: item.groupLabel,
        row: rowIndex,
        col,
        x,
        width: boxWidth,
        centerX: Math.round(x + boxWidth / 2),
      };
      nodeLayoutById.set(item.id, layout);
      return layout;
    });
    return { rowIndex, nodes };
  });

  // Partition all valid edges into adjacent-row connectors vs extra text links.
  const adjacentByGap = new Map<number, MapVisualEdge[]>();
  const extraLinks: FlowExtraLink[] = [];

  for (const edge of validEdges) {
    const fromNode = nodeLayoutById.get(edge.from);
    const toNode = nodeLayoutById.get(edge.to);
    if (!fromNode || !toNode) continue;

    const key = `${edge.from}->${edge.to}`;
    const isBack = backEdgeKeys.has(key) || toNode.row < fromNode.row;
    if (isBack) {
      extraLinks.push({
        id: key,
        fromId: edge.from,
        toId: edge.to,
        fromLabel: fromNode.label,
        toLabel: toNode.label,
        fromPartId: fromNode.partId,
        toPartId: toNode.partId,
        label: edge.label?.trim() || undefined,
        kind: "back",
        changed: edge.changed,
      });
    } else if (toNode.row === fromNode.row) {
      extraLinks.push({
        id: key,
        fromId: edge.from,
        toId: edge.to,
        fromLabel: fromNode.label,
        toLabel: toNode.label,
        fromPartId: fromNode.partId,
        toPartId: toNode.partId,
        label: edge.label?.trim() || undefined,
        kind: "peer",
        changed: edge.changed,
      });
    } else if (toNode.row === fromNode.row + 1) {
      const list = adjacentByGap.get(fromNode.row) ?? [];
      list.push(edge);
      adjacentByGap.set(fromNode.row, list);
    } else {
      extraLinks.push({
        id: key,
        fromId: edge.from,
        toId: edge.to,
        fromLabel: fromNode.label,
        toLabel: toNode.label,
        fromPartId: fromNode.partId,
        toPartId: toNode.partId,
        label: edge.label?.trim() || undefined,
        kind: "skip",
        changed: edge.changed,
      });
    }
  }

  // Build connector geometry for each gap between row r and row r+1.
  const gaps: FlowGapLayout[] = [];
  for (let r = 0; r < rows.length - 1; r += 1) {
    const gapEdges = adjacentByGap.get(r) ?? [];
    if (gapEdges.length === 0) {
      gaps.push({
        afterRow: r,
        height: 14,
        showLabels: false,
        connectors: [],
      });
      continue;
    }

    // Spread anchor ports cleanly when multiple edges leave or enter the same box.
    const outGroups = new Map<string, MapVisualEdge[]>();
    const inGroups = new Map<string, MapVisualEdge[]>();
    for (const e of gapEdges) {
      const oList = outGroups.get(e.from) ?? [];
      oList.push(e);
      outGroups.set(e.from, oList);
      const iList = inGroups.get(e.to) ?? [];
      iList.push(e);
      inGroups.set(e.to, iList);
    }
    // Sort fan-out by target X, fan-in by source X to avoid unnecessary crossings.
    for (const list of outGroups.values()) {
      list.sort(
        (a, b) =>
          (nodeLayoutById.get(a.to)?.centerX ?? 0) - (nodeLayoutById.get(b.to)?.centerX ?? 0),
      );
    }
    for (const list of inGroups.values()) {
      list.sort(
        (a, b) =>
          (nodeLayoutById.get(a.from)?.centerX ?? 0) - (nodeLayoutById.get(b.from)?.centerX ?? 0),
      );
    }

    const showLabels = gapEdges.length <= 3 && gapEdges.some((e) => Boolean(e.label?.trim()));
    const labeledCount = gapEdges.filter((e) => Boolean(e.label?.trim())).length;
    const angledEdges = gapEdges.filter((e) => {
      const f = nodeLayoutById.get(e.from)!;
      const t = nodeLayoutById.get(e.to)!;
      return Math.abs(f.centerX - t.centerX) > 2;
    });
    const trackCount = Math.max(1, angledEdges.length);
    const labelRows = showLabels ? Math.max(1, labeledCount) : 0;
    const height = showLabels
      ? Math.max(
          (dense ? 34 : 40) + Math.max(0, trackCount - 1) * 10,
          14 + labelRows * 16,
        )
      : (dense ? 24 : 28) + Math.max(0, trackCount - 1) * 8;

    let angledTrackIdx = 0;
    let labelSlotIdx = 0;
    const connectors: FlowConnector[] = gapEdges.map((edge) => {
      const fromNode = nodeLayoutById.get(edge.from)!;
      const toNode = nodeLayoutById.get(edge.to)!;

      const outPeers = outGroups.get(edge.from)!;
      const outIdx = outPeers.indexOf(edge);
      const outSpread = Math.min(20, Math.floor((fromNode.width * 0.4) / Math.max(1, outPeers.length)));
      const fromX = Math.round(
        fromNode.centerX + (outIdx - (outPeers.length - 1) / 2) * outSpread,
      );

      const inPeers = inGroups.get(edge.to)!;
      const inIdx = inPeers.indexOf(edge);
      const inSpread = Math.min(20, Math.floor((toNode.width * 0.4) / Math.max(1, inPeers.length)));
      const toX = Math.round(
        toNode.centerX + (inIdx - (inPeers.length - 1) / 2) * inSpread,
      );

      const isAngled = Math.abs(fromX - toX) > 2;
      const midY = isAngled
        ? Math.round(12 + (angledTrackIdx++ + 0.5) * ((height - 22) / Math.max(1, trackCount)))
        : Math.round(height / 2);

      // Position edge label cleanly beside the source stub or centered on straight drops.
      let labelX = fromX + 8;
      let labelAlign: "left" | "right" | "center" = "left";
      if (!isAngled) {
        if (fromX > safeWidth * 0.55) {
          labelX = fromX - 8;
          labelAlign = "right";
        } else {
          labelX = fromX + 8;
          labelAlign = "left";
        }
      } else if (toX < fromX) {
        if (fromX > safeWidth * 0.45) {
          labelX = Math.max(6, fromX - 8);
          labelAlign = "right";
        } else {
          labelX = fromX + 8;
          labelAlign = "left";
        }
      } else {
        if (fromX > safeWidth * 0.62) {
          labelX = Math.max(6, fromX - 8);
          labelAlign = "right";
        } else {
          labelX = fromX + 8;
          labelAlign = "left";
        }
      }

      const hasLabel = Boolean(edge.label?.trim());
      const labelY =
        hasLabel && labeledCount > 1
          ? Math.max(2, Math.min(height - 16, 4 + labelSlotIdx++ * 16))
          : Math.max(2, Math.min(height - 16, Math.round(midY - 8)));

      return {
        id: `${edge.from}->${edge.to}`,
        fromId: edge.from,
        toId: edge.to,
        fromPartId: fromNode.partId,
        toPartId: toNode.partId,
        fromX,
        toX,
        midY,
        label: edge.label?.trim() || undefined,
        changed: edge.changed,
        labelX,
        labelY,
        labelAlign,
      };
    });

    gaps.push({
      afterRow: r,
      height,
      showLabels,
      connectors,
    });
  }

  return {
    mode: "dag",
    width: safeWidth,
    boxWidth,
    colGap,
    maxCols,
    rows,
    gaps,
    extraLinks,
  };
}
