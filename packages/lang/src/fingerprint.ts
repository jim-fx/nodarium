import type { Graph, NodeDefinition, NodeInput } from '@nodarium/runtime';
import { hashString53 } from '@nodarium/utils';

const ALPHA = 'max/core/alpha';
/** Nodes that read alpha when nothing is linked into their value */
const READS_ALPHA = new Set(['max/core/curve', 'max/core/wave']);

/**
 * What a graph builds, without what the text doesn't hold: one line per node, made of its type,
 * its values (defaults filled in, linked inputs and props of no input left out) and the lines of the nodes linked into
 * it. Ids, positions, frames, muted and exposed don't count, nodes that are the same are one, and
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

/** The line of every node of a graph and its hash, as `fingerprint` compares them */
export function nodeLines(graph: Graph, definitions: Map<string, NodeDefinition>) {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const isAlongAlpha = (id: number) => {
    const node = byId.get(id);
    return node?.type === ALPHA && !node.props?.direction;
  };
  const edges = graph.edges.filter(([from, , to, input]) =>
    !(isAlongAlpha(from) && input === 'value' && READS_ALPHA.has(byId.get(to)?.type ?? ''))
  );
  const into = new Map<number, typeof edges>();
  const out = new Set<number>();
  for (const edge of edges) {
    into.set(edge[2], [...(into.get(edge[2]) ?? []), edge]);
    out.add(edge[0]);
  }

  const lines = new Map<number, { hash: number; line: string }>();
  const visiting = new Set<number>();
  const lineOf = (id: number): { hash: number; line: string } => {
    const known = lines.get(id);
    if (known) return known;
    const node = byId.get(id);
    if (!node || visiting.has(id)) return { hash: 0, line: `missing ${id}` };
    visiting.add(id);
    const definition = definitions.get(node.type);
    const inputs = definition?.inputs ?? {};
    const linked = into.get(id) ?? [];
    const linkedKeys = new Set(linked.map((edge) => edge[3]));
    const values: Record<string, unknown> = {};
    for (const [key, input] of Object.entries(inputs)) {
      if (input.type === 'creator' || linkedKeys.has(key)) continue;
      // with nothing linked into it, a curve reads alpha instead of its value
      if (key === 'value' && READS_ALPHA.has(node.type)) continue;
      const value = node.props?.[key] ?? input.value;
      if (value !== undefined) values[key] = normalize(value, input);
    }
    // a prop of an input the node no longer has builds nothing, only an unknown node keeps its props
    if (!definition) {
      for (const [key, value] of Object.entries(node.props ?? {})) {
        if (!linkedKeys.has(key)) values[key] = normalize(value, undefined);
      }
    }
    const links = linked
      .map(([from, output, , key]) => `${key}<-${lineOf(from).hash.toString(36)}.${output}`)
      .sort();
    const line = `${node.type} ${sorted(values)}${links.length ? ` ${links.join(' ')}` : ''}`;
    const entry = { hash: hashString53(line), line };
    lines.set(id, entry);
    visiting.delete(id);
    return entry;
  };
  for (const node of graph.nodes) {
    // an alpha only the value of a curve read is gone with its edge
    if (node.type === ALPHA && !out.has(node.id) && graph.edges.some((e) => e[0] === node.id)) {
      continue;
    }
    lineOf(node.id);
  }
  return lines;
}

export function fingerprint(graph: Graph, definitions: Map<string, NodeDefinition>): Fingerprint {
  const nodes = new Set<string>();
  for (const { hash, line } of nodeLines(graph, definitions).values()) {
    nodes.add(`${hash.toString(36)} ${line}`);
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
