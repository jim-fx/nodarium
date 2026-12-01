import {
  type Graph,
  GROUP_INPUT,
  GROUP_INSTANCE,
  GROUP_OUTPUT,
  type GroupDefinition,
  groupInputValue,
  type NodeDefinition,
  type NodeInput
} from '@nodarium/runtime';
import { hashString53 } from '@nodarium/utils';
import { withDebugNode } from './lower';

const ALPHA = 'max/core/alpha';
/** Nodes that read alpha when nothing is linked into their value */
const READS_ALPHA = new Set(['max/core/curve', 'max/core/wave']);

/**
 * What a graph builds, without what the text doesn't hold: one line per node, made of its type,
 * its values (defaults filled in, linked inputs and props of no input left out) and the lines of
 * the nodes linked into it, and one line per group, made of its inputs and their defaults, the
 * types of its outputs and the lines of its nodes. A group node is the line of its group. Ids, positions, frames, muted and exposed don't count, nodes that are the same are one, and
 * an `alpha` linked into the value of a `curve` or `wave` counts as not linked, the value written
 * on them as not there.
 */
export type Fingerprint = {
  nodes: string[];
  settings: string;
  meta: string;
};

function round(value: number) {
  return Number(value.toPrecision(10));
}

function normalize(value: unknown, input: NodeInput | undefined): unknown {
  if (input?.type === 'select' && typeof value === 'string') {
    const index = (input.options ?? []).findIndex((o) =>
      (typeof o === 'string' ? o : o.label) === value
    );
    const option = input.options?.[index];
    return index < 0 ? value : typeof option === 'string' ? index : option!.value;
  }
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return round(value);
  if (Array.isArray(value)) return value.map((v) => (typeof v === 'number' ? round(v) : v));
  return value;
}

function sorted(record: Record<string, unknown> | undefined) {
  return JSON.stringify(
    Object.fromEntries(Object.entries(record ?? {}).sort(([a], [b]) => a.localeCompare(b)))
  );
}

type Line = { hash: number; line: string };
type Level = { nodes: Graph['nodes']; edges: Graph['edges'] };

/**
 * The lines of the groups of a graph: a group is its inputs with their defaults, the types of its
 * outputs and the lines of its nodes; a group node is the line of its group and its values
 */
class Lines {
  private groups: Map<number, GroupDefinition>;
  private groupLines = new Map<number, Line & { nodes: Map<number, Line> }>();
  private visiting = new Set<number>();

  private definitions: Map<string, NodeDefinition>;

  constructor(graph: Graph, definitions: Map<string, NodeDefinition>) {
    this.definitions = withDebugNode(definitions);
    this.groups = new Map();
    for (const group of graph.groups ?? []) {
      if (!this.groups.has(group.id)) this.groups.set(group.id, group);
    }
  }

  group(id: number) {
    const known = this.groupLines.get(id);
    if (known) return known;
    const group = this.groups.get(id);
    if (!group || this.visiting.has(id)) return undefined;
    this.visiting.add(id);
    const nodes = this.level(group, group);
    const inputs = Object.entries(group.inputs ?? {}).map(([key, input]) =>
      `${key}:${input.type}=${JSON.stringify(normalize(input.value, input) ?? null)}`
    );
    const outputs = (group.outputs ?? []).map((o) => o.type);
    const inner = [...new Set([...nodes.values()].map((l) => l.hash.toString(36)))].sort();
    const line = `group (${inputs.join(' ')}) -> (${outputs.join(' ')}) {${inner.join(' ')}}`;
    const entry = { hash: hashString53(line), line, nodes };
    this.groupLines.set(id, entry);
    this.visiting.delete(id);
    return entry;
  }

  /** The line of every node of the graph or of a group, and its hash */
  level(level: Level, group?: GroupDefinition) {
    const byId = new Map(level.nodes.map((node) => [node.id, node]));
    const isAlongAlpha = (id: number) => {
      const node = byId.get(id);
      return node?.type === ALPHA && !node.props?.direction;
    };
    const edges = level.edges.filter(([from, , to, input]) =>
      !(isAlongAlpha(from) && input === 'value' && READS_ALPHA.has(byId.get(to)?.type ?? ''))
    ).map(([from, output, to, input]): Level['edges'][number] =>
      // older groups named their single output Out
      byId.get(to)?.type === GROUP_OUTPUT && input === 'Out'
        ? [from, output, to, 'out_0']
        : [from, output, to, input]
    );
    const into = new Map<number, typeof edges>();
    const out = new Set<number>();
    for (const edge of edges) {
      into.set(edge[2], [...(into.get(edge[2]) ?? []), edge]);
      out.add(edge[0]);
    }

    const lines = new Map<number, Line>();
    const visiting = new Set<number>();
    const lineOf = (id: number): Line => {
      const known = lines.get(id);
      if (known) return known;
      const node = byId.get(id);
      if (!node || visiting.has(id)) return { hash: 0, line: `missing ${id}` };
      visiting.add(id);
      const linked = into.get(id) ?? [];
      const linkedKeys = new Set(linked.map((edge) => edge[3]));
      const { type, values } = this.values(node, linkedKeys, group);
      const links = linked
        .map(([from, output, , key]) => `${key}<-${lineOf(from).hash.toString(36)}.${output}`)
        .sort();
      const line = `${type} ${sorted(values)}${links.length ? ` ${links.join(' ')}` : ''}`;
      const entry = { hash: hashString53(line), line };
      lines.set(id, entry);
      visiting.delete(id);
      return entry;
    };
    for (const node of level.nodes) {
      // an alpha only the value of a curve read is gone with its edge
      if (node.type === ALPHA && !out.has(node.id) && level.edges.some((e) => e[0] === node.id)) {
        continue;
      }
      lineOf(node.id);
    }
    return lines;
  }

  /** What a node is in its line, and its values: defaults filled in, linked inputs left out */
  private values(node: Graph['nodes'][number], linked: Set<string>, group?: GroupDefinition) {
    const values: Record<string, unknown> = {};
    if (node.type === GROUP_INSTANCE) {
      const inner = this.groups.get(node.props?.groupId as number);
      const line = inner && this.group(inner.id);
      for (const [key, input] of Object.entries(inner?.inputs ?? {})) {
        if (linked.has(key)) continue;
        const value = groupInputValue(node, inner!, key);
        if (value !== undefined) values[key] = normalize(value, input);
      }
      return { type: `group:${line ? line.hash.toString(36) : 'missing'}`, values };
    }
    if (node.type === GROUP_INPUT || node.type === GROUP_OUTPUT) {
      return { type: group ? node.type : `${node.type} outside a group`, values };
    }
    const definition = this.definitions.get(node.type);
    for (const [key, input] of Object.entries(definition?.inputs ?? {})) {
      if (input.type === 'creator' || linked.has(key)) continue;
      // with nothing linked into it, a curve reads alpha instead of its value
      if (key === 'value' && READS_ALPHA.has(node.type)) continue;
      const value = node.props?.[key] ?? input.value;
      if (value !== undefined) values[key] = normalize(value, input);
    }
    // a prop of an input the node no longer has builds nothing, only an unknown node keeps its
    // props
    if (!definition) {
      for (const [key, value] of Object.entries(node.props ?? {})) {
        if (!linked.has(key)) values[key] = normalize(value, undefined);
      }
    }
    return { type: node.type, values };
  }

  allGroups() {
    return [...this.groups.keys()].flatMap((id) => {
      const line = this.group(id);
      return line ? [[id, line] as const] : [];
    });
  }
}

/** The line of every node of a graph and its hash, as `fingerprint` compares them */
export function nodeLines(graph: Graph, definitions: Map<string, NodeDefinition>) {
  return new Lines(graph, definitions).level(graph);
}

/** The line of every group of a graph, its hash and the lines of its nodes */
export function groupLines(graph: Graph, definitions: Map<string, NodeDefinition>) {
  return new Map(new Lines(graph, definitions).allGroups());
}

export function fingerprint(graph: Graph, definitions: Map<string, NodeDefinition>): Fingerprint {
  const nodes = new Set<string>();
  const lines = new Lines(graph, definitions);
  for (const { hash, line } of lines.level(graph).values()) {
    nodes.add(`${hash.toString(36)} ${line}`);
  }
  for (const [, group] of lines.allGroups()) {
    nodes.add(`${group.hash.toString(36)} ${group.line}`);
    for (const { hash, line } of group.nodes.values()) nodes.add(`${hash.toString(36)} ${line}`);
  }
  const settings = Object.fromEntries(
    Object.entries(graph.settings ?? {}).map(([key, value]) => [key, normalize(value, undefined)])
  );
  const { lastModified: _, ...meta } = graph.meta ?? {};
  return { nodes: [...nodes].sort(), settings: sorted(settings), meta: sorted(meta) };
}

/** The lines one fingerprint has and the other doesn't, empty when both build the same */
export function compareFingerprints(a: Fingerprint, b: Fingerprint) {
  const differences: string[] = [];
  const inB = new Set(b.nodes);
  const inA = new Set(a.nodes);
  for (const line of a.nodes) if (!inB.has(line)) differences.push(`- ${line}`);
  for (const line of b.nodes) if (!inA.has(line)) differences.push(`+ ${line}`);
  if (a.settings !== b.settings) differences.push(`settings ${a.settings} → ${b.settings}`);
  if (a.meta !== b.meta) differences.push(`meta ${a.meta} → ${b.meta}`);
  return differences;
}
