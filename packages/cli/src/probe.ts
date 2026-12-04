import { groupName } from '@nodarium/lang';
import {
  DEBUG_NODE,
  expandGroups,
  type Graph,
  GROUP_INSTANCE,
  GROUP_OUTPUT,
  groupOutputIndex,
  itemsOf,
  MemoryRuntimeExecutor,
  type NodeDefinition,
  type NodeId,
  type NodeRegistry,
  type NodeValue,
  POINTS_TAG,
  RESULT_TAGS,
  type SerializedNode,
  setProbeListener
} from '@nodarium/runtime/node';
import {
  concatEncodedArrays,
  decodeFloat,
  isPath,
  PATH_HEADER_SIZE,
  pathPointCount,
  readNodeValue,
  readPathLink
} from '@nodarium/utils';
import { nameWithType, type PartNames } from './part-names';

// `nodarium probe` and the instance lines of `nodarium run`: what comes out of a node, read
// through nodes of the command that sit on its edges and pass everything on.

/** Wraps an expression in `[9, tag, value]`, the nodes that read it hand every value to the host */
const PROBE_NODE = 'nodarium/cli/probe';
/** Keeps a copy of what goes through it */
const CAPTURE_NODE = 'nodarium/cli/capture';

/** The word of a probe expression, `PROBE` in `nodarium_utils` */
const PROBE = 9;

const VALUE_TYPES = new Set(['float', 'integer']);

const passOn = (type: string): NodeDefinition => ({
  id: type as NodeId,
  inputs: { input: { type: '*' }, tag: { type: 'integer', value: 0 } },
  outputs: ['*'],
  execute: () => {
    throw new Error(`${type} runs only inside a probe`);
  }
});

/** The registry of a graph, with the two nodes of the command, which `run` gives their code */
class ProbeRegistry implements NodeRegistry {
  status: NodeRegistry['status'] = 'ready';
  readonly own = new Map<string, NodeDefinition>();

  constructor(
    private inner: NodeRegistry,
    nodes: NodeDefinition[]
  ) {
    for (const node of nodes) this.own.set(node.id, node);
  }

  load = (ids: NodeId[]) => this.inner.load(ids.filter((id) => !this.own.has(id)));
  getNode = (id: string) => this.own.get(id) ?? this.inner.getNode(id);
  getAllNodes = () => [...this.inner.getAllNodes(), ...this.own.values()];
  register = (id: string, wasm: ArrayBuffer) => this.inner.register(id, wasm);
}

export type Spread = { min: number; max: number; mean: number };

function spread(values: number[]): Spread | undefined {
  if (!values.length) return undefined;
  let min = Infinity, max = -Infinity, sum = 0;
  for (const v of values) {
    min = Math.min(min, v);
    max = Math.max(max, v);
    sum += v;
  }
  return { min, max, mean: sum / values.length };
}

/** The instances of one block of a path list, or of an instance node: how many, their size in m */
export type InstanceBlock = {
  count: number;
  /** of one instance along the axis it grows on, -z of its geometry */
  length?: Spread;
  width?: Spread;
  /** how many paths the instances sit on, the instances on no path count as one */
  paths?: number;
  /**
   * the largest distance between two points of the instances on one path, by path: the diameter
   * of a star of bracts on the tip of a stem
   */
  across?: Spread;
  /** the node that placed them, its readable name in a text */
  placedBy?: string;
};

function floatsOf(item: Int32Array, start: number, count: number) {
  return new Float32Array(item.buffer, item.byteOffset + start * 4, count);
}

/** 13 directions, the axes and the diagonals, whose extremes find the far points of a set */
const DIRECTIONS = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 1, 0],
  [1, -1, 0],
  [1, 0, 1],
  [1, 0, -1],
  [0, 1, 1],
  [0, 1, -1],
  [1, 1, 1],
  [1, 1, -1],
  [1, -1, 1],
  [-1, 1, 1]
];

/** At most this many vertices of a geometry stand in for it when the span of instances is measured */
const OUTLINE_POINTS = 64;

/** The vertices farthest out along every direction, and others spread over the geometry */
function outline(positions: Float32Array, vertexCount: number) {
  const picked = new Set<number>();
  for (const [dx, dy, dz] of DIRECTIONS) {
    let lo = 0, hi = 0, min = Infinity, max = -Infinity;
    for (let v = 0; v < vertexCount; v++) {
      const d = positions[v * 3] * dx + positions[v * 3 + 1] * dy + positions[v * 3 + 2] * dz;
      if (d < min) {
        min = d;
        lo = v;
      }
      if (d > max) {
        max = d;
        hi = v;
      }
    }
    picked.add(lo).add(hi);
  }
  const step = Math.max(1, Math.ceil(vertexCount / Math.max(1, OUTLINE_POINTS - picked.size)));
  for (let v = 0; v < vertexCount; v += step) picked.add(v);
  return [...picked];
}

/**
 * The largest distance between two of the points: from the extremes along every direction the
 * point farthest from each, which finds the diameter of a ring or a star
 */
function diameter(points: number[]) {
  const count = points.length / 3;
  if (count < 2) return 0;
  const far = new Set<number>();
  for (const [dx, dy, dz] of DIRECTIONS) {
    let lo = 0, hi = 0, min = Infinity, max = -Infinity;
    for (let p = 0; p < count; p++) {
      const d = points[p * 3] * dx + points[p * 3 + 1] * dy + points[p * 3 + 2] * dz;
      if (d < min) {
        min = d;
        lo = p;
      }
      if (d > max) {
        max = d;
        hi = p;
      }
    }
    far.add(lo).add(hi);
  }
  let best = 0;
  for (const a of far) {
    for (let p = 0; p < count; p++) {
      best = Math.max(
        best,
        Math.hypot(
          points[p * 3] - points[a * 3],
          points[p * 3 + 1] - points[a * 3 + 1],
          points[p * 3 + 2] - points[a * 3 + 2]
        )
      );
    }
  }
  return best;
}

/** How many instances, how long and wide each is, and how far those on one path span */
export function summarizeInstances(items: Int32Array[]): InstanceBlock {
  const lengths: number[] = [], widths: number[] = [];
  const byPath = new Map<number, number[]>();
  let count = 0;
  for (const item of items) {
    const [, vertexCount, faceCount, instances] = item;
    count += instances;
    if (vertexCount === 0) continue;
    const start = 5 + faceCount * 3;
    const positions = floatsOf(item, start, vertexCount * 3);
    const matrices = floatsOf(item, start + vertexCount * 6, instances * 16);
    const pathIds = item.subarray(
      start + vertexCount * 6 + instances * 16,
      start + vertexCount * 6 + instances * 17
    );
    let x = [Infinity, -Infinity], z = [Infinity, -Infinity];
    for (let v = 0; v < vertexCount; v++) {
      x = [Math.min(x[0], positions[v * 3]), Math.max(x[1], positions[v * 3])];
      z = [Math.min(z[0], positions[v * 3 + 2]), Math.max(z[1], positions[v * 3 + 2])];
    }
    const shape = outline(positions, vertexCount);
    for (let i = 0; i < instances; i++) {
      const m = matrices.subarray(i * 16, i * 16 + 16);
      lengths.push((z[1] - z[0]) * Math.hypot(m[8], m[9], m[10]));
      widths.push((x[1] - x[0]) * Math.hypot(m[0], m[1], m[2]));
      const path = pathIds[i] ?? -1;
      const points = byPath.get(path) ?? [];
      for (const v of shape) {
        const [px, py, pz] = [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
        points.push(
          m[0] * px + m[4] * py + m[8] * pz + m[12],
          m[1] * px + m[5] * py + m[9] * pz + m[13],
          m[2] * px + m[6] * py + m[10] * pz + m[14]
        );
      }
      byPath.set(path, points);
    }
  }
  return {
    count,
    length: spread(lengths),
    width: spread(widths),
    ...(byPath.size && {
      paths: byPath.size,
      across: spread([...byPath.values()].map(diameter))
    })
  };
}

export type DataSummary = {
  /** per depth of the paths, 1 for a stem */
  paths?: { depth: number; count: number; length: Spread; points: Spread; grown: Spread }[];
  instances?: InstanceBlock[];
  /** extents along x, y and z of every geometry, in the units of the geometry */
  geometries?: { count: number; vertices: number; faces: number; size: Spread[] };
  points?: number;
};

function pathLength(path: Int32Array) {
  const count = pathPointCount(path);
  const f = floatsOf(path, PATH_HEADER_SIZE, count * 4);
  let length = 0;
  for (let i = 1; i < count; i++) {
    length += Math.hypot(
      f[i * 4] - f[i * 4 - 4],
      f[i * 4 + 1] - f[i * 4 - 3],
      f[i * 4 + 2] - f[i * 4 - 2]
    );
  }
  return length;
}

/** What a list of paths, geometry, instances or points holds */
export function summarizeData(data: Int32Array): DataSummary {
  const summary: DataSummary = {};
  const byDepth = new Map<number, { lengths: number[]; points: number[]; grown: number[] }>();
  const sizes: number[][] = [[], [], []];
  for (const item of itemsOf(data)) {
    if (isPath(item)) {
      const depth = item[1];
      const entry = byDepth.get(depth) ?? { lengths: [], points: [], grown: [] };
      entry.lengths.push(pathLength(item));
      entry.points.push(pathPointCount(item));
      entry.grown.push(readPathLink(item).grown);
      byDepth.set(depth, entry);
    } else if (item[0] === RESULT_TAGS.instances) {
      (summary.instances ??= []).push(summarizeInstances([item]));
    } else if (item[0] === RESULT_TAGS.geometry) {
      const [, vertices, faces] = item;
      const positions = floatsOf(item, 5 + faces * 3, vertices * 3);
      const geometries = summary.geometries ??= { count: 0, vertices: 0, faces: 0, size: [] };
      geometries.count++;
      geometries.vertices += vertices;
      geometries.faces += faces;
      for (let d = 0; d < 3; d++) {
        let lo = Infinity, hi = -Infinity;
        for (let v = 0; v < vertices; v++) {
          lo = Math.min(lo, positions[v * 3 + d]);
          hi = Math.max(hi, positions[v * 3 + d]);
        }
        if (vertices) sizes[d].push(hi - lo);
      }
    } else if (item[0] === POINTS_TAG) {
      summary.points = (summary.points ?? 0) + 1;
    }
  }
  if (summary.geometries) summary.geometries.size = sizes.map((s) => spread(s)!).filter(Boolean);
  if (byDepth.size) {
    summary.paths = [...byDepth.entries()].sort(([a], [b]) => a - b).map(([depth, e]) => ({
      depth,
      count: e.lengths.length,
      length: spread(e.lengths)!,
      points: spread(e.points)!,
      grown: spread(e.grown)!
    }));
  }
  return summary;
}

/** The values the nodes read from an output of value type, by the edge they came through */
export type ProbedReads = {
  /** the node and input the edge goes into, like `instance#45 scale` */
  into: string;
  /** the node that read the values, when it isn't the one the edge goes into */
  readIn?: string;
  count: number;
  /** on how many paths they were read, the path a node worked on at the time */
  paths: number;
} & Spread;

export type ProbedOutput = {
  output: number;
  type: string;
  /** a value set on the node, the same wherever it is read */
  value?: number;
  /** the values an expression gave where it was read */
  reads?: ProbedReads[];
  /** what a path, geometry or points output holds */
  data?: DataSummary;
};

export type ProbeReport = {
  node: number;
  type: string;
  /** the name path of the node in a text */
  path?: string;
  /** its readable name in a text, `heads: instance of bract` */
  name?: string;
  outputs: ProbedOutput[];
};

type Edge = Graph['edges'][number];

/**
 * `instance#45`, in a text `instance (rosettes)` for a bound node and `heads: instance of bract`
 * for a step of a pipe, as the messages of a text name a node
 */
export function nodeName(
  node: { type: string } | undefined,
  id: number,
  names?: Map<number, string>
) {
  if (!node) return `node ${id}`;
  const type = node.type.split('/').pop()!;
  const name = names?.get(id);
  return name === undefined ? `${type}#${id}` : nameWithType(type, name);
}

/**
 * The graph with a node of the command on every edge out of the outputs `outputs` of the node
 * `id`: a probe on every edge of a value, so every edge gets a tag of its own, and a capture on
 * those of a path, geometry or points output. An output nothing reads gets a capture of its own
 * that a debug node keeps running.
 */
function tappedGraph(graph: Graph, taps: { id: number; output: number; value: boolean }[]) {
  let next = Math.max(0, ...graph.nodes.map((n) => n.id)) + 1;
  const nodes: SerializedNode[] = [...graph.nodes];
  let edges: Edge[] = [...graph.edges];
  /** what each tag is: the edge it sits on, or the output it captures */
  const tags: { id: number; output: number; edge?: Edge }[] = [];
  for (const tap of taps) {
    const out = edges.filter((e) => e[0] === tap.id && e[1] === tap.output);
    if (tap.value && out.length) {
      for (const edge of out) {
        const probe = next++;
        nodes.push({ id: probe, type: PROBE_NODE, props: { tag: tags.length } });
        tags.push({ id: tap.id, output: tap.output, edge });
        edges = edges.map((e) => (e === edge ? [probe, 0, e[2], e[3]] : e));
        edges.push([tap.id, tap.output, probe, 'input']);
      }
      continue;
    }
    const capture = next++;
    nodes.push({ id: capture, type: CAPTURE_NODE, props: { tag: tags.length } });
    tags.push({ id: tap.id, output: tap.output });
    edges = edges.map((e) => (out.includes(e) ? [capture, 0, e[2], e[3]] : e));
    edges.push([tap.id, tap.output, capture, 'input']);
    if (!out.length) {
      const debug = next++;
      nodes.push({ id: debug, type: DEBUG_NODE, props: {} });
      edges.push([capture, 0, debug, 'input']);
    }
  }
  return { graph: { ...graph, nodes, edges } as Graph, tags };
}

/**
 * Runs `graph` with the outputs `taps` tapped. Gives what went through every capture by its tag,
 * and every value read from a probe with its tag, the path it was read on and the node that read
 * it. Throws when the graph fails.
 */
async function runTapped(
  registry: NodeRegistry,
  graph: Graph,
  settings: Record<string, unknown>,
  taps: { id: number; output: number; value: boolean }[]
) {
  const tapped = tappedGraph(graph, taps);
  const captured = new Map<number, Int32Array>();
  const read: { tag: number; value: number; path: number; node: number }[] = [];
  const tagOf = (inputs: NodeValue[]) => readNodeValue(inputs[1])[0];
  const probe: NodeDefinition = {
    ...passOn(PROBE_NODE),
    execute: (inputs) => {
      const value = readNodeValue(inputs[0]);
      captured.set(tagOf(inputs), value);
      // a plain value isn't an expression, some nodes take it for an unconnected input
      if (value.length === 1) return value;
      return concatEncodedArrays([PROBE, tagOf(inputs), value]);
    }
  };
  const capture: NodeDefinition = {
    ...passOn(CAPTURE_NODE),
    execute: (inputs) => {
      captured.set(tagOf(inputs), readNodeValue(inputs[0]));
      return inputs[0];
    }
  };
  const runtime = new MemoryRuntimeExecutor(new ProbeRegistry(registry, [probe, capture]));
  let node = -1;
  runtime.beforeNode = (id) => (node = id);
  setProbeListener((tag, value, path) => read.push({ tag, value, path, node }));
  try {
    await runtime.run(tapped.graph, settings);
  } finally {
    setProbeListener(undefined);
    runtime.releaseInstances();
  }
  return { tags: tapped.tags, captured, read };
}

function plainValue(data: Int32Array | undefined, type: string) {
  if (!data) return undefined;
  const words = data.length === 1
    ? data
    : data.length === 5 && data[0] === 0
    ? data.subarray(2, 3)
    : undefined;
  if (!words) return undefined;
  return type === 'float' ? decodeFloat(words[0]) : words[0];
}

/**
 * The types of the outputs of a node. A group node has no definition, its outputs have the types
 * of the nodes inside the group that give them, found by expanding the groups with a probe
 * node on every output.
 */
async function outputTypes(registry: NodeRegistry, graph: Graph, node: SerializedNode) {
  const typeOf = (o: NonNullable<NodeDefinition['outputs']>[number]) =>
    typeof o === 'string' ? o : o.type;
  if (node.type !== GROUP_INSTANCE) {
    await registry.load([node.type as NodeId]);
    return (registry.getNode(node.type)?.outputs ?? []).map(typeOf);
  }
  const group = graph.groups?.find((g) => g.id === node.props?.groupId);
  const boundary = group?.nodes.find((n) => n.type === GROUP_OUTPUT);
  const count = Math.max(
    0,
    ...(group?.edges ?? []).filter((e) => e[2] === boundary?.id)
      .map((e) => groupOutputIndex(e[3]) + 1)
  );
  const probeId = Math.max(0, ...graph.nodes.map((n) => n.id)) + 1;
  const probes = Array.from({ length: count }, (_, output) => probeId + output);
  const expanded = expandGroups({
    ...graph,
    nodes: [...graph.nodes, ...probes.map((id) => ({ id, type: DEBUG_NODE, props: {} }))],
    edges: [...graph.edges, ...probes.map((id, output) => [node.id, output, id, 'input'] as Edge)]
  } as Graph);
  const types: string[] = [];
  for (const [output, id] of probes.entries()) {
    const from = expanded.edges.find((e) => e[2] === id);
    const inner = expanded.nodes.find((n) => n.id === from?.[0]);
    if (!from || !inner) {
      types[output] = '*';
      continue;
    }
    await registry.load([inner.type as NodeId]);
    const out = registry.getNode(inner.type)?.outputs?.[from[1]];
    types[output] = out === undefined ? '*' : typeOf(out);
  }
  return types;
}

/**
 * What comes out of the node `id` of a graph: for a float or integer output every value a node
 * read from it, by the edge it came through and the node that read it, for a path, geometry or
 * points output the paths by depth, the instances and the geometry in it. Throws when the graph
 * has no such node or fails. `parts`, the names of a text, name the nodes.
 */
export async function probeGraph(
  registry: NodeRegistry,
  graph: Graph,
  settings: Record<string, unknown>,
  id: number,
  parts?: PartNames
): Promise<ProbeReport> {
  const node = graph.nodes.find((n) => n.id === id);
  if (!node) {
    const ids = graph.nodes.map((n) => `${n.id} ${n.type.split('/').pop()}`).join(', ');
    throw new Error(`the graph has no node ${id}, it has the nodes ${ids}`);
  }
  const types = await outputTypes(registry, graph, node);
  const taps = types.map((type, output) => ({ id, output, value: VALUE_TYPES.has(type) }));
  const { tags, captured, read } = await runTapped(registry, graph, settings, taps);
  const names = new Map(graph.nodes.map((n) => [n.id, n]));

  const outputs = types.map((type, output): ProbedOutput => {
    if (!VALUE_TYPES.has(type)) {
      const tag = tags.findIndex((t) => t.output === output && !t.edge);
      const data = captured.get(tag);
      if (!data) return { output, type };
      const summary = summarizeData(data);
      const creators = [...itemsOf(data)].filter((item) => item[0] === RESULT_TAGS.instances)
        .map((item) => item[4]);
      for (const [i, block] of (summary.instances ?? []).entries()) {
        const creator = names.get(creators[i]);
        if (creator) block.placedBy = nodeName(creator, creators[i], parts?.names);
      }
      return { output, type, data: summary };
    }
    const groups = new Map<
      string,
      { into: string; readIn?: string; values: number[]; paths: Set<number> }
    >();
    for (const r of read) {
      const edge = tags[r.tag]?.edge;
      if (!edge || tags[r.tag].output !== output) continue;
      const into = `${nodeName(names.get(edge[2]), edge[2], parts?.names)} ${edge[3]}`;
      const readIn = r.node === edge[2]
        ? undefined
        : nodeName(names.get(r.node), r.node, parts?.names);
      const key = `${into}|${readIn}`;
      const group = groups.get(key) ?? { into, readIn, values: [], paths: new Set() };
      group.values.push(r.value);
      group.paths.add(r.path);
      groups.set(key, group);
    }
    if (groups.size) {
      return {
        output,
        type,
        reads: [...groups.values()].map((g) => ({
          into: g.into,
          ...(g.readIn && { readIn: g.readIn }),
          count: g.values.length,
          paths: g.paths.size,
          ...spread(g.values)!
        }))
      };
    }
    // nothing read an expression from it: a plain value, or an output nothing reads
    const tag = tags.findIndex((t) => t.output === output);
    return { output, type, value: plainValue(captured.get(tag), type) };
  });
  return { node: id, type: node.type, ...textNames(id, parts), outputs };
}

/** The name path and the readable name of a node of a text, for the JSON of a command */
export function textNames(id: number, parts?: PartNames) {
  const path = parts?.paths.get(id);
  if (path === undefined) return {};
  return { path, name: parts!.names.get(id)! };
}

/** The instances an instance node placed, by its id, in m */
export type InstancerSummary = {
  /** of a node inside a group the id it has when the groups are expanded */
  id: number;
  type: string;
  /** the name path of the node in a text, `star.bracts` for one inside a group call */
  path?: string;
  /**
   * its readable name in a text, `heads: instance of bract`; `star.bracts` inside a group call,
   * the ids of the group node and of the node in the group, `87.12`, without a text
   */
  name?: string;
  /** what it places, the binding of its geometry in a text or the type of the node of it */
  geometry?: string;
  /** the group the node is in, the innermost one of nested groups, left out for the graph itself */
  group?: string;
  /** the group node of the graph that holds it, the outermost one of nested groups */
  call?: number;
} & InstanceBlock;

const INSTANCERS = new Set(['max/plantarium/instance', 'max/plantarium/instance_from_points']);

/** A name of a node inside a group without the group in front: `Stipe/stipe` is `stipe` */
const insideGroup = (name: string | undefined) => name?.slice(name.indexOf('/') + 1);

/**
 * Where a node inside groups is: the group node of the graph, the group nodes inside the groups
 * after it, and the node itself, by id, from the outermost in
 */
function groupChain(id: number, sources: Map<number, { instance: number; node: number }>) {
  const steps: { instance: number; node: number }[] = [];
  for (let at = sources.get(id); at; at = sources.get(at.instance)) steps.unshift(at);
  return steps.length ? [steps[0].instance, ...steps.map((s) => s.node)] : [id];
}

/**
 * Runs a graph and gives for every instance and instance_from_points node of it, those inside
 * groups too, how many instances it placed, how long and wide they are in m and how far those on
 * one path span. A node inside a group is named by the binding of the group call and its own
 * binding in the group, `star.bracts`, so two calls of one group stay apart; of several instance
 * nodes with one name, a chain or two group calls in one pipe, the last has that name and the
 * earlier ones `star.bracts#1`, counted from the start of the pipe; without a text by the ids of
 * the group node and of the node in the group, `87.12`. Its output brings the
 * instances of the nodes before it along, only the blocks after those are its own. `parts`, the
 * names of a text, name every node.
 */
export async function instancers(
  registry: NodeRegistry,
  graph: Graph,
  settings: Record<string, unknown>,
  parts?: PartNames
): Promise<InstancerSummary[]> {
  const sources = new Map<number, { instance: number; node: number }>();
  const expanded = expandGroups(graph, undefined, sources);
  const nodes = expanded.nodes.filter((n) => INSTANCERS.has(n.type));
  if (!nodes.length) return [];
  const intoOf = (id: number) => expanded.edges.find((e) => e[2] === id && e[3] === 'plant');
  const taps = nodes.flatMap((n) => {
    const into = intoOf(n.id);
    return [
      { id: n.id, output: 0, value: false },
      ...(into ? [{ id: into[0], output: into[1], value: false }] : [])
    ];
  });
  const { tags, captured } = await runTapped(registry, expanded, settings, taps);
  const instancesOf = (id: number, output: number) => {
    const tag = tags.findIndex((t) => t.id === id && t.output === output && !t.edge);
    const data = captured.get(tag);
    return data
      ? [...itemsOf(data)].filter((item) => item[0] === RESULT_TAGS.instances)
      : undefined;
  };
  const chains = new Map(nodes.map((n) => [n.id, groupChain(n.id, sources)]));
  // a node of a chain by the binding it sits in and where in it: the `<` of its pipe step, then
  // how deep it sits in the arguments of that step, as both feed it before the step itself
  const place = (id: number, i: number) => {
    const path = i ? insideGroup(parts?.paths.get(id)) : parts?.paths.get(id);
    if (path === undefined) return undefined;
    const base = path.match(/^[^.<]*/)![0];
    return { base, order: [path.slice(base.length).match(/^<*/)![0].length, path.length] };
  };
  const named = new Map<number, { name: string; order: number[] }>();
  for (const n of nodes) {
    const chain = chains.get(n.id)!;
    if (chain.length === 1) continue;
    const places = chain.map(place);
    if (places.some((p) => p === undefined)) continue;
    named.set(n.id, {
      name: places.map((p) => p!.base).join('.'),
      order: places.flatMap((p) => p!.order)
    });
  }
  // of the instance nodes with one name, from the first of its pipes to the last, only the last
  // keeps it plain
  const numbered = new Map<number, string>();
  const byName = new Map<string, [number, { order: number[] }][]>();
  for (const [id, entry] of named) {
    byName.set(entry.name, [...(byName.get(entry.name) ?? []), [id, entry]]);
  }
  for (const [name, same] of byName) {
    same.sort(([, a], [, b]) => {
      const at = a.order.findIndex((v, i) => v !== b.order[i]);
      return at < 0 ? 0 : b.order[at] - a.order[at];
    });
    for (const [i, [id]] of same.entries()) {
      numbered.set(id, i < same.length - 1 ? `${name}#${i + 1}` : name);
    }
  }
  return nodes.flatMap((n) => {
    const out = instancesOf(n.id, 0);
    if (!out) return [];
    const into = intoOf(n.id);
    const before = into ? instancesOf(into[0], into[1])?.length ?? 0 : 0;
    const chain = chains.get(n.id)!;
    const local = chain[chain.length - 1];
    const geometry = parts?.roles.get(local)?.match(/ of (.+)$/)?.[1];
    let where: Partial<InstancerSummary>;
    if (chain.length === 1) {
      where = textNames(n.id, parts);
    } else {
      const name = numbered.get(n.id);
      const group = graph.groups?.find((g) => g.nodes.some((m) => m.id === local));
      where = {
        name: name ?? chain.join('.'),
        ...(name !== undefined && { path: name }),
        ...(group && { group: groupName(group) }),
        call: chain[0]
      };
    }
    return [{
      id: n.id,
      type: n.type,
      ...where,
      ...(geometry !== undefined && { geometry }),
      ...summarizeInstances(out.slice(before))
    }];
  });
}

/** The unit lengths are printed in, the `unit` of the `meta` of a graph */
export type LengthUnit = 'mm' | 'cm' | 'm';

const FACTORS: Record<LengthUnit, number> = { mm: 1000, cm: 100, m: 1 };

/** The unit of a graph's `meta`, m when it names none */
export function lengthUnit(graph: { meta?: { unit?: unknown } }): LengthUnit {
  const unit = graph.meta?.unit;
  return unit === 'mm' || unit === 'cm' ? unit : 'm';
}

/** A length in m in `unit`, to the tenth of a millimeter */
export function inUnit(meters: number, unit: LengthUnit) {
  const digits = Math.max(0, 4 - Math.log10(FACTORS[unit]));
  return Number((meters * FACTORS[unit]).toFixed(digits));
}

const round = (v: number) => Number(v.toPrecision(3));

function range(s: Spread, unit = '') {
  return round(s.min) === round(s.max)
    ? `${round(s.min)}${unit}`
    : `${round(s.min)} to ${round(s.max)}${unit} (mean ${round(s.mean)})`;
}

/** A spread of lengths in m, printed in `unit` */
function lengths(s: Spread, unit: LengthUnit) {
  const f = FACTORS[unit];
  return range({ min: s.min * f, max: s.max * f, mean: s.mean * f }, ` ${unit}`);
}

/** `, 2.1 to 3.5 cm long, 0.35 to 0.58 cm wide, 4.9 to 5.6 cm across per path` */
function blockSize(block: InstanceBlock, unit: LengthUnit) {
  if (!block.length || !block.width) return '';
  const size = `, ${lengths(block.length, unit)} long, ${lengths(block.width, unit)} wide`;
  if (!block.across || block.count < 2) return size;
  const where = block.paths === 1 ? 'all' : 'per path';
  return `${size}, ${lengths(block.across, unit)} across ${where}`;
}

/**
 * The line `nodarium run` prints for an instance node: `rosettes (instance_from_points of
 * rosette_leaf): ...`, `heads: instance of bract 2: ...` for a step of a pipe, which says what
 * it is
 */
export function instancerLine(i: InstancerSummary, unit: LengthUnit = 'm') {
  const type = i.type.split('/').pop()!;
  const role = i.geometry === undefined ? type : `${type} of ${i.geometry}`;
  const label = i.name === undefined
    ? `${type}#${i.id}`
    : i.name.includes(': ')
    ? i.name
    : `${i.name} (${role})`;
  const on = i.paths === undefined || i.paths < 2 ? '' : ` on ${i.paths} paths`;
  const inGroup = i.group === undefined ? '' : ` in ${i.group}`;
  return `${label}${inGroup}: ${i.count} instances${on}${blockSize(i, unit)}`;
}

function dataLines(data: DataSummary, unit: LengthUnit) {
  const lines: string[] = [];
  for (const p of data.paths ?? []) {
    const grown = p.grown.min === 1 && p.grown.max === 1 ? '' : `, grown ${range(p.grown)}`;
    lines.push(
      `depth ${p.depth}: ${p.count} paths, ${lengths(p.length, unit)} long, ${
        range(p.points)
      } points${grown}`
    );
  }
  for (const [i, block] of (data.instances ?? []).entries()) {
    const on = block.paths === undefined || block.paths < 2 ? '' : ` on ${block.paths} paths`;
    const by = block.placedBy === undefined ? '' : ` of ${block.placedBy}`;
    lines.push(`instances ${i + 1}${by}: ${block.count}${on}${blockSize(block, unit)}`);
  }
  if (data.geometries) {
    const g = data.geometries;
    const [x, y, z] = g.size;
    lines.push(
      `${g.count} geometries, ${g.vertices} vertices, ${g.faces} faces`
        + (x ? `, x ${range(x)}, y ${range(y)}, z ${range(z)} across` : '')
    );
  }
  if (data.points !== undefined) lines.push(`${data.points} points`);
  return lines.length ? lines : ['nothing'];
}

/** What `nodarium probe` prints */
export function probeLines(name: string, report: ProbeReport, unit: LengthUnit = 'm') {
  const names = report.name === undefined ? undefined : new Map([[report.node, report.name]]);
  const lines = [`${name}: ${nodeName(report, report.node, names)}`];
  for (const o of report.outputs) {
    const head = `  output ${o.output} (${o.type})`;
    if (o.reads) {
      lines.push(`${head}: read ${o.reads.reduce((sum, r) => sum + r.count, 0)} times`);
      for (const r of o.reads) {
        const where = r.readIn ? `, read in ${r.readIn}` : '';
        lines.push(
          `    into ${r.into}${where}: ${r.count} values on ${r.paths} paths, ${range(r)}`
        );
      }
    } else if (o.data) {
      lines.push(`${head}:`, ...dataLines(o.data, unit).map((line) => `    ${line}`));
    } else if (o.value !== undefined) {
      lines.push(`${head}: ${round(o.value)}, a plain value`);
    } else {
      lines.push(`${head}: nothing read it`);
    }
  }
  return lines;
}
