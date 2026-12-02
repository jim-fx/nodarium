import type { Graph, SerializedEdge, SerializedNode } from '@nodarium/types';
import { offsetPosition } from '../place-nodes';
import {
  type InputSocket,
  type ReplaceContext,
  type Replacement,
  replaceNodes,
  wiredInputs
} from './helpers';

const LEAF = 'max/plantarium/leaf';
const REVOLVE = 'max/plantarium/revolve';
const LEAF_SURFACE = 'max/plantarium/leaf_surface';
export const INSTANCE = 'max/plantarium/instance';
export const INSTANCE_FROM_POINTS = 'max/plantarium/instance_from_points';
const MATH = 'max/core/math';
const PATH_INFO = 'max/plantarium/path_info';

const ADD = 0;
const MULTIPLY = 2;
const THICKNESS = 8;

/** leaf, revolve and leaf_surface were 100 long at size 1 before graph version 20 */
const OLD_UNIT = 100;
/** instance and instance_from_points scaled by the thickness of the path plus this */
const OLD_THICKNESS_OFFSET = 0.01;

/** How far apart the new nodes are placed, to the left of the node they feed */
const STEP = 25;

const round = (x: number) => Number(x.toPrecision(12));

function placer(old: SerializedNode, nextId: () => number) {
  const nodes: SerializedNode[] = [];
  return {
    nodes,
    add(type: string, props: NonNullable<SerializedNode['props']>) {
      const id = nextId();
      nodes.push({
        id,
        position: offsetPosition(old.position, -STEP * (nodes.length + 1), STEP),
        type: type as SerializedNode['type'],
        props
      });
      return id;
    }
  };
}

/** The node with its input `from` called `to`, the value written on it left out */
function renamed(old: SerializedNode, from: string, to: string): SerializedNode {
  const props = Object.fromEntries(
    Object.entries(old.props ?? {}).filter(([key]) => key !== from)
  );
  const node: SerializedNode = { ...old, props };
  if (old.exposed) node.exposed = old.exposed.map((key) => key === from ? to : key);
  return node;
}

function socketsExcept(old: SerializedNode, input: string, wired: Set<string>) {
  const inputs: Record<string, InputSocket[]> = {};
  for (const key of wired) if (key !== input) inputs[key] = [[old.id, key]];
  return inputs;
}

/**
 * Before graph version 20 a leaf or a revolve was 100 long at size 1 and the size of
 * leaf_surface made a vein 1 m long into a leaf 100 long. From 20 on the size of leaf and revolve
 * is their length in meters and leaf_surface has a scale, 1 as large as its veins: the value is
 * multiplied by 100, a size that comes from a node goes through a math node that does it.
 */
function hundredfold(from: string, to: string) {
  return (
    old: SerializedNode,
    { nextId }: ReplaceContext,
    wired: Set<string> = new Set()
  ): Replacement => {
    const node = renamed(old, from, to);
    const inputs = socketsExcept(old, from, wired);
    const edges: SerializedEdge[] = [];
    const place = placer(old, nextId);
    if (wired.has(from)) {
      const times = place.add(MATH, { op_type: MULTIPLY, b: OLD_UNIT });
      inputs[from] = [[times, 'a']];
      edges.push([times, 0, old.id, to]);
    } else {
      node.props![to] = round(Number(old.props?.[from] ?? 1) * OLD_UNIT);
    }
    return { nodes: [node, ...place.nodes], edges, inputs, outputs: { 0: [old.id, 0] } };
  };
}

/**
 * Before graph version 20 an instance was size × (thickness of the path where it sits + 0.01)
 * large. From 20 on its scale is a plain factor, the thickness comes from path_info: scale is
 * (path_info thickness + 0.01) × size, computed in the same order so it comes out the same.
 */
function thicknessScale(
  old: SerializedNode,
  { nextId }: ReplaceContext,
  wired: Set<string> = new Set()
): Replacement {
  const node = renamed(old, 'size', 'scale');
  const inputs = socketsExcept(old, 'size', wired);
  const place = placer(old, nextId);
  const thickness = place.add(PATH_INFO, { info: THICKNESS });
  const plus = place.add(MATH, { op_type: ADD, b: OLD_THICKNESS_OFFSET });
  const edges: SerializedEdge[] = [[thickness, 0, plus, 'a']];
  const size = Number(old.props?.size ?? 1);
  if (wired.has('size') || size !== 1) {
    const times = place.add(
      MATH,
      wired.has('size') ? { op_type: MULTIPLY } : { op_type: MULTIPLY, b: size }
    );
    edges.push([plus, 0, times, 'a'], [times, 0, old.id, 'scale']);
    if (wired.has('size')) inputs.size = [[times, 'b']];
  } else {
    edges.push([plus, 0, old.id, 'scale']);
  }
  return { nodes: [node, ...place.nodes], edges, inputs, outputs: { 0: [old.id, 0] } };
}

export function organSizes(graph: Graph) {
  for (
    const [type, from, to] of [
      [LEAF, 'size', 'size'],
      [REVOLVE, 'size', 'size'],
      [LEAF_SURFACE, 'size', 'scale']
    ] as const
  ) {
    const wired = wiredInputs(graph, type);
    const replace = hundredfold(from, to);
    replaceNodes(graph, type, (old, context) => replace(old, context, wired.get(old)));
  }
  for (const type of [INSTANCE, INSTANCE_FROM_POINTS]) {
    const wired = wiredInputs(graph, type);
    replaceNodes(graph, type, (old, context) => thicknessScale(old, context, wired.get(old)));
  }
  return graph;
}
