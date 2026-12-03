import type { NodeDefinition, SerializedEdge, SerializedNode } from '@nodarium/runtime';
import type { Box } from '@nodarium/runtime';
import { frameBox } from './frames';
import {
  getInputSocketOffset,
  getNodeHeight,
  getOutputSocketOffset,
  positionOf
} from './nodeHelpers';

export const NODE_WIDTH = 20;
// space between two columns, and between two nodes in a column
export const COLUMN_GAP = 10;
const ROW_GAP = 5;
// the first input socket sits this much below the output socket, under the header of the node.
// Edges drop by it, so that a chain of nodes lines up at the top instead of stepping down
const SOCKET_DROP = 5;
// extra space between neighbours per step their branches need to meet, up to MAX_GROUP_DEPTH
const GROUP_GAP = 8;
const MAX_GROUP_DEPTH = 3;

// Arranges the nodes in columns, so that every edge runs from left to right. A node sits one
// column left of the leftmost node it feeds. Inside a column a node is placed next to the
// sockets it feeds in the next column. Overlapping nodes are merged into a stack that is
// centred on their targets, so the graph does not grow downwards, and unrelated branches get
// more space between them than siblings. The output node keeps its position. Returns the new position of every node.
function layoutColumns<T extends SerializedNode>(
  nodes: T[],
  edges: SerializedEdge[],
  getDefinition: (node: T) => NodeDefinition | undefined
): Map<number, [number, number]> {
  const positions = new Map<number, [number, number]>();
  if (nodes.length === 0) return positions;

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const outgoing = new Map<number, SerializedEdge[]>(nodes.map((n) => [n.id, []]));
  for (const edge of edges) {
    if (byId.has(edge[0]) && byId.has(edge[2]) && edge[0] !== edge[2]) {
      outgoing.get(edge[0])!.push(edge);
    }
  }

  // columns count from the right, a node that feeds nothing is in column 0
  const columns = new Map<number, number>();
  const visiting = new Set<number>();
  function getColumn(id: number): number {
    const known = columns.get(id);
    if (known !== undefined) return known;
    // only a cycle brings us back to a node we are visiting
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let column = 0;
    for (const edge of outgoing.get(id)!) {
      column = Math.max(column, getColumn(edge[2]) + 1);
    }
    visiting.delete(id);
    columns.set(id, column);
    return column;
  }

  const byColumn: T[][] = [];
  for (const node of nodes) {
    (byColumn[getColumn(node.id)] ??= []).push(node);
  }

  function getHeight(node: T) {
    const definition = getDefinition(node);
    return definition ? getNodeHeight(definition) : 20;
  }

  // next to the sockets it feeds in the next column, its edges drop into them by SOCKET_DROP.
  // Nodes that feed nothing stay where they are
  function getTargetY(node: T, column: number) {
    const next = outgoing.get(node.id)!.filter((e) => columns.get(e[2]) === column - 1);
    if (next.length === 0) return positionOf(node)[1];
    let sum = 0;
    for (const [, outputIndex, targetId, inputKey] of next) {
      sum += positions.get(targetId)![1]
        + getInputSocketOffset(getDefinition(byId.get(targetId)!), inputKey)
        - getOutputSocketOffset(node.type, outputIndex)
        - SOCKET_DROP;
    }
    return sum / next.length;
  }

  // nodes reachable from id in at most `steps` edges, including id itself
  function getDownstream(id: number, steps: number) {
    let frontier = [id];
    const seen = new Set(frontier);
    for (let step = 0; step < steps; step++) {
      frontier = frontier.flatMap((n) => outgoing.get(n)!.map((e) => e[2]))
        .filter((n) => !seen.has(n));
      for (const n of frontier) seen.add(n);
    }
    return seen;
  }

  // siblings that feed the same node sit ROW_GAP apart; the later their branches meet
  // downstream, the more GROUP_GAP is added, so separate sub groups stay visibly apart
  function getGap(a: number, b: number) {
    for (let depth = 1; depth < MAX_GROUP_DEPTH; depth++) {
      const reachA = getDownstream(a, depth);
      for (const n of getDownstream(b, depth)) {
        if (n !== a && n !== b && reachA.has(n)) return ROW_GAP + (depth - 1) * GROUP_GAP;
      }
    }
    return ROW_GAP + (MAX_GROUP_DEPTH - 1) * GROUP_GAP;
  }

  // column 0 is only empty when the graph has a cycle
  const anchor = nodes.find((n) => n.type.endsWith('/output')) ?? byColumn.find(Boolean)![0];

  for (let column = 0; column < byColumn.length; column++) {
    const x = positionOf(anchor)[0] - column * (NODE_WIDTH + COLUMN_GAP);
    const placed = (byColumn[column] ?? [])
      .map((node) => ({ node, y: getTargetY(node, column) }))
      .sort((a, b) =>
        a.y - b.y || positionOf(a.node)[1] - positionOf(b.node)[1] || a.node.id - b.node.id
      );

    const y = spreadColumn(
      placed.map((p) => p.y),
      placed.map((p) => getHeight(p.node)),
      placed.slice(1).map((p, i) => getGap(placed[i].node.id, p.node.id))
    );
    placed.forEach((p, i) => p.y = y[i]);

    // the column of the output node moves as a whole, so the output node keeps its position
    const placedAnchor = placed.find((p) => p.node === anchor);
    const shift = placedAnchor ? positionOf(anchor)[1] - placedAnchor.y : 0;
    for (const p of placed) {
      positions.set(p.node.id, [x, p.y + shift]);
    }
  }

  return positions;
}

// `frames` are the node ids of each frame. The nodes of a frame are laid out on their own, in as
// many columns as the edges between them need, and the frame is put where its outputs are
// consumed. Frames and the nodes outside of them that would touch are then pushed apart.
export function layoutGraph<T extends SerializedNode>(
  nodes: T[],
  edges: SerializedEdge[],
  getDefinition: (node: T) => NodeDefinition | undefined,
  frames: number[][] = []
): Map<number, [number, number]> {
  const positions = layoutColumns(nodes, edges, getDefinition);
  if (nodes.length === 0) return positions;

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const owned = new Set<number>();
  const groups: number[][] = [];
  for (const ids of frames) {
    const own = ids.filter((id) => byId.has(id) && !owned.has(id));
    for (const id of own) owned.add(id);
    if (own.length) groups.push(own);
  }
  if (groups.length === 0) return positions;

  const anchor = nodes.find((n) => n.type.endsWith('/output'));
  const anchorStart = anchor && [...positions.get(anchor.id)!];
  const getHeight = (id: number) => {
    const definition = getDefinition(byId.get(id)!);
    return definition ? getNodeHeight(definition) : 20;
  };

  const rightmost = (ids: number[]) => Math.max(...ids.map((id) => positions.get(id)![0]));
  groups.sort((a, b) => rightmost(b) - rightmost(a));

  for (const ids of groups) {
    const inFrame = new Set(ids);
    const byHeight = [...ids].sort((a, b) => positions.get(a)![1] - positions.get(b)![1]);
    const clones = byHeight.map((id, rank) => ({
      ...byId.get(id)!,
      position: [0, rank * 0.001] as [number, number]
    }));
    const inner = layoutColumns(
      clones,
      edges.filter((e) => inFrame.has(e[0]) && inFrame.has(e[2]) && e[0] !== e[2]),
      getDefinition as (node: SerializedNode) => NodeDefinition | undefined
    );

    // the node that feeds the nearest consumer outside of the frame sets how far right it goes
    let right = Infinity;
    for (const edge of edges) {
      if (!inFrame.has(edge[0]) || inFrame.has(edge[2]) || !positions.has(edge[2])) continue;
      const reach = positions.get(edge[2])![0] - (NODE_WIDTH + COLUMN_GAP) - inner.get(edge[0])![0];
      right = Math.min(right, reach);
    }
    if (right === Infinity) right = rightmost(ids);

    const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
    const dy = mean(ids.map((id) => positions.get(id)![1]))
      - mean(ids.map((id) => inner.get(id)![1]));
    let dx = right;
    if (anchor && anchorStart && inFrame.has(anchor.id)) {
      dx = anchorStart[0] - inner.get(anchor.id)![0];
    }
    for (const id of ids) {
      const [x, y] = inner.get(id)!;
      positions.set(id, [x + dx, y + dy]);
    }
  }

  // a frame that moved left of a node that feeds it pulls that node, and what feeds it, along
  // Frames that feed each other can't all be left of one another, those edges stay.
  const blockOf = new Map<number, number[]>();
  for (const ids of groups) for (const id of ids) blockOf.set(id, ids);
  for (const n of nodes) if (!blockOf.has(n.id)) blockOf.set(n.id, [n.id]);
  const unitOf = (id: number) => blockOf.get(id)!;
  const feeds = new Map<number[], Set<number[]>>();
  for (const [from, , to] of edges) {
    if (!positions.has(from) || !positions.has(to) || unitOf(from) === unitOf(to)) continue;
    if (!feeds.has(unitOf(from))) feeds.set(unitOf(from), new Set());
    feeds.get(unitOf(from))!.add(unitOf(to));
  }
  const reaches = (a: number[], b: number[]) => {
    const seen = new Set([a]);
    const todo = [a];
    for (let unit = todo.pop(); unit; unit = todo.pop()) {
      if (unit === b) return true;
      for (const next of feeds.get(unit) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          todo.push(next);
        }
      }
    }
    return false;
  };
  const cyclic = (from: number, to: number) => reaches(unitOf(to), unitOf(from));
  for (let pass = 0; pass < nodes.length; pass++) {
    let moved = false;
    for (const [from, , to] of edges) {
      if (!positions.has(from) || !positions.has(to) || from === to) continue;
      if (unitOf(from) === unitOf(to) || cyclic(from, to)) continue;
      const deficit = positions.get(from)![0] + NODE_WIDTH + COLUMN_GAP - positions.get(to)![0];
      if (deficit <= 0) continue;
      for (const id of unitOf(from)) positions.get(id)![0] -= deficit;
      moved = true;
    }
    if (!moved) break;
  }

  separateFrames(groups, nodes.map((n) => n.id), positions, getHeight);
  if (anchor && anchorStart) {
    const drift = anchorStart[1] - positions.get(anchor.id)![1];
    if (drift !== 0) { for (const position of positions.values()) position[1] += drift; }
  }
  return positions;
}

// A frame is as wide as its columns are, so frames that share columns can only be told apart
// by height. Every frame, and every node outside of the frames, is a block that moves as a
// whole. From the top down, a block that touches one above it is moved below it.
function separateFrames(
  frames: number[][],
  nodeIds: number[],
  positions: Map<number, [number, number]>,
  getHeight: (id: number) => number
) {
  if (frames.length === 0) return;
  const owned = new Set<number>();
  const blocks: { ids: number[]; frame: boolean }[] = [];
  for (const ids of frames) {
    const own = ids.filter((id) => !owned.has(id));
    for (const id of own) owned.add(id);
    if (own.length) blocks.push({ ids: own, frame: true });
  }
  for (const id of nodeIds) if (!owned.has(id)) blocks.push({ ids: [id], frame: false });

  const boxOf = (ids: number[], frame: boolean): Box => {
    const boxes = ids.map((id) => {
      const [x, y] = positions.get(id)!;
      return { minX: x, maxX: x + NODE_WIDTH, minY: y, maxY: y + getHeight(id) };
    });
    return frame ? frameBox(boxes)! : boxes[0];
  };

  const order = blocks
    .map((block) => ({ block, top: boxOf(block.ids, block.frame).minY }))
    .sort((a, b) => a.top - b.top || a.block.ids[0] - b.block.ids[0])
    .map((o) => o.block);

  const placed: Box[] = [];
  for (const block of order) {
    let box = boxOf(block.ids, block.frame);
    let hit: Box | undefined;
    while (
      (hit = placed.find((b) =>
        b.maxX > box.minX && b.minX < box.maxX && b.maxY + ROW_GAP > box.minY && b.minY < box.maxY
      ))
    ) {
      const dy = hit.maxY + ROW_GAP - box.minY;
      for (const id of block.ids) positions.get(id)![1] += dy;
      box = { ...box, minY: box.minY + dy, maxY: box.maxY + dy };
    }
    placed.push(box);
  }
}

// Moves the sorted boxes as little as possible from their wanted tops, so that box i+1 starts
// at least gaps[i] below the bottom of box i. Neighbours that would overlap are merged into one
// block, placed at the average of where its members want to be; merging repeats until no
// block overlaps the one above it.
function spreadColumn(wanted: number[], heights: number[], gaps: number[]): number[] {
  const blocks: { first: number; offsets: number[]; sum: number; height: number }[] = [];
  const top = (b: (typeof blocks)[number]) => b.sum / b.offsets.length;

  for (let i = 0; i < wanted.length; i++) {
    let block = { first: i, offsets: [0], sum: wanted[i], height: heights[i] };
    while (blocks.length > 0) {
      const above = blocks[blocks.length - 1];
      const gap = gaps[block.first - 1];
      if (top(above) + above.height + gap <= top(block)) break;
      blocks.pop();
      const shift = above.height + gap;
      block = {
        first: above.first,
        offsets: [...above.offsets, ...block.offsets.map((o) => o + shift)],
        sum: above.sum + block.sum - shift * block.offsets.length,
        height: shift + block.height
      };
    }
    blocks.push(block);
  }

  const result: number[] = [];
  for (const block of blocks) {
    for (const offset of block.offsets) result.push(top(block) + offset);
  }
  return result;
}
