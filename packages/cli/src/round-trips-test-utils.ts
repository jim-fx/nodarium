// The properties of docs/LANGUAGE.md over every graph of the repository: the templates, the
// fixtures of the migrations and the test graphs of the app. It lives here and not in
// @nodarium/lang because building needs the node wasm, which lang doesn't know.
import {
  compareFingerprints,
  compileGraph,
  fingerprint,
  formatDiagnostic,
  formatSource,
  nodeLines,
  printGraph
} from '@nodarium/lang';
import { type Graph, migrateGraph, validateGraph } from '@nodarium/runtime';
import { FileNodeRegistry, listNodes, MemoryRuntimeExecutor } from '@nodarium/runtime/node';
import { hashString53 } from '@nodarium/utils';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const nodesDir = fileURLToPath(new URL('../../../app/static/nodes', import.meta.url));
const registry = new FileNodeRegistry(nodesDir);
const definitions = new Map((await listNodes(nodesDir, registry)).map((node) => [node.id, node]));

/** Printing groups comes with #556, which empties this list */
const WITH_GROUPS = new Set([
  'templates/bitter-bolete',
  'templates/champignon-groomed',
  'templates/chanterelle',
  'templates/clouded-agaric',
  'templates/false-chanterelle',
  'templates/fly-agaric',
  'templates/honey-fungus',
  'templates/mullein',
  'templates/oyster',
  'templates/porcini',
  'templates/sapling',
  'templates/shaggy-inkcap',
  'templates/shiitake',
  'templates/sulphur-tuft',
  'fixtures/radians/champignon-groomed',
  'fixtures/radians/sapling'
]);

function jsonFiles(dir: string, prefix: string) {
  const url = new URL(dir, import.meta.url);
  return readdirSync(url)
    .filter((file) => file.endsWith('.json'))
    .map((file) => ({
      name: `${prefix}/${file.slice(0, -'.json'.length)}`,
      graph: JSON.parse(readFileSync(new URL(file, url), 'utf8')) as Graph
    }))
    // radians-before.json holds values, not a graph
    .filter(({ graph }) => Array.isArray(graph.nodes));
}

const graphs = [
  ...jsonFiles('../../runtime/templates/', 'templates'),
  ...jsonFiles('../../runtime/src/graph-migrations/fixtures/', 'fixtures'),
  ...jsonFiles('../../runtime/src/graph-migrations/fixtures/radians/', 'fixtures/radians'),
  ...jsonFiles('../../../app/src/lib/graph-templates/', 'app')
];

/**
 * The text compiled, without an error and without a warning the graph it was printed from doesn't
 * have as well: an old fixture leaves nodes unconnected
 */
function compiled(text: string, from: Graph) {
  const result = compileGraph(text, definitions);
  const known = new Set<string>(validateGraph(from, definitions).map((issue) => issue.code));
  const added = result.diagnostics.filter((d) => d.severity === 'error' || !known.has(d.code));
  expect(added.map((d) => formatDiagnostic('printed', text, d))).toEqual([]);
  return result.graph;
}

/**
 * `graph` with the ids of the nodes of `like` they match: random values and path ids come from
 * the ids, a compiled graph has its own. Nodes that are the same are told apart by where they go,
 * all the way to the output.
 */
function withIdsOf(graph: Graph, like: Graph): Graph {
  const keys = (g: Graph) => {
    const lines = nodeLines(g, definitions);
    const readers = new Map<number, Graph['edges']>();
    for (const edge of g.edges) readers.set(edge[0], [...(readers.get(edge[0]) ?? []), edge]);
    const downs = new Map<number, number>();
    const down = (id: number): number => {
      if (!downs.has(id)) {
        downs.set(id, 0);
        const ways = (readers.get(id) ?? [])
          .filter(([, , to]) => lines.has(to))
          .map(([, output, to, key]) => `${output}>${key}.${lines.get(to)!.hash}.${down(to)}`);
        downs.set(id, hashString53(ways.sort().join(' ')));
      }
      return downs.get(id)!;
    };
    const byKey = new Map<string, number[]>();
    for (const [id, { hash }] of lines) {
      const key = `${hash} ${down(id)}`;
      byKey.set(key, [...(byKey.get(key) ?? []), id]);
    }
    return byKey;
  };
  const theirs = keys(like);
  const ids = new Map<number, number>();
  for (const [key, own] of keys(graph)) {
    own.forEach((id, i) => {
      const match = theirs.get(key)?.[i];
      if (match !== undefined) ids.set(id, match);
    });
  }
  let free = Math.max(0, ...like.nodes.map((n) => n.id)) + 1;
  for (const node of graph.nodes) if (!ids.has(node.id)) ids.set(node.id, free++);
  return {
    ...graph,
    nodes: graph.nodes.map((node) => ({ ...node, id: ids.get(node.id)! })),
    edges: graph.edges.map(([from, output, to, key]) => [ids.get(from)!, output, ids.get(to)!, key])
  };
}

async function build(graph: Graph) {
  const runtime = new MemoryRuntimeExecutor(registry);
  try {
    const { result } = await runtime.run(graph, { ...graph.settings, seed: 1 });
    return result;
  } finally {
    runtime.releaseInstances();
  }
}

/** Where two results first differ; toEqual on megabytes of numbers takes minutes to fail */
function difference(a: Int32Array, b: Int32Array) {
  if (a.length !== b.length) return `${a.length} numbers, ${b.length} numbers`;
  const i = a.findIndex((value, i) => value !== b[i]);
  return i < 0 ? undefined : `number ${i} of ${a.length}: ${a[i]}, ${b[i]}`;
}

describe.each(graphs.filter(({ name }) => !WITH_GROUPS.has(name)))('$name', ({ graph }) => {
  const migrated = migrateGraph(structuredClone(graph));

  it('compiles its text to what it builds, and prints that as the same text', () => {
    const text = printGraph(graph, definitions);
    const again = compiled(text, migrated);
    expect(compareFingerprints(fingerprint(migrated, definitions), fingerprint(again, definitions)))
      .toEqual([]);
    expect(printGraph(again, definitions)).toBe(text);
    expect(formatSource(text).text).toBe(text);
  });

  it('builds the same result from its text', async () => {
    const again = withIdsOf(compiled(printGraph(graph, definitions), migrated), migrated);
    expect(difference(await build(again), await build(migrated))).toBeUndefined();
  }, 30_000);
});

it('skips only graphs with groups', () => {
  for (const name of WITH_GROUPS) {
    const graph = graphs.find((g) => g.name === name)?.graph;
    expect(graph?.groups?.length, name).toBeGreaterThan(0);
  }
});
