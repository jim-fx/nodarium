// The properties of docs/LANGUAGE.md over every graph of the repository: the templates, the
// fixtures of the migrations and the test graphs of the app. It lives here and not in
// @nodarium/lang because building needs the node wasm, which lang doesn't know. The graphs are
// split over two test files, which run in parallel.
import {
  compareFingerprints,
  compileGraph,
  fingerprint,
  formatDiagnostic,
  formatSource,
  groupLines,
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

type Lines = ReturnType<typeof nodeLines>;
type Level = Pick<Graph, 'nodes' | 'edges'>;

/** The ids of the nodes of `level` by what they are and where they go, all the way to the end */
function keys(level: Level, lines: Lines) {
  const readers = new Map<number, Graph['edges']>();
  for (const edge of level.edges) readers.set(edge[0], [...(readers.get(edge[0]) ?? []), edge]);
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
}

/** The ids of the nodes of `level` that match those of `like`, new ones for the others */
function matchIds(level: Level, lines: Lines, like: Level, likeLines: Lines) {
  const theirs = keys(like, likeLines);
  const ids = new Map<number, number>();
  for (const [key, own] of keys(level, lines)) {
    own.forEach((id, i) => {
      const match = theirs.get(key)?.[i];
      if (match !== undefined) ids.set(id, match);
    });
  }
  let free = Math.max(0, ...like.nodes.map((n) => n.id)) + 1;
  for (const node of level.nodes) if (!ids.has(node.id)) ids.set(node.id, free++);
  return ids;
}

function renumber<T extends Level>(
  level: T,
  ids: Map<number, number>,
  groupIds: Map<number, number>
): T {
  return {
    ...level,
    nodes: level.nodes.map((node) => ({
      ...node,
      id: ids.get(node.id)!,
      ...(node.props?.groupId !== undefined && {
        props: {
          ...node.props,
          groupId: groupIds.get(node.props.groupId as number) ?? node.props.groupId
        }
      })
    })),
    edges: level.edges.map(([from, output, to, key]) => [ids.get(from)!, output, ids.get(to)!, key])
  };
}

/**
 * `graph` with the ids of the nodes and groups of `like` they match: random values and path ids
 * come from the ids of the nodes, those inside a group from its own and that of its group node,
 * and a compiled graph has its own. Nodes that are the same are told apart by where they go, all
 * the way to the output.
 */
function withIdsOf(graph: Graph, like: Graph): Graph {
  const groups = groupLines(graph, definitions);
  const likeGroups = groupLines(like, definitions);
  const groupIds = new Map<number, number>();
  const taken = new Set<number>();
  for (const [id, { hash }] of groups) {
    const match = [...likeGroups].find(([other, line]) => line.hash === hash && !taken.has(other));
    if (match) {
      groupIds.set(id, match[0]);
      taken.add(match[0]);
    }
  }
  const ids = matchIds(graph, nodeLines(graph, definitions), like, nodeLines(like, definitions));
  return {
    ...renumber(graph, ids, groupIds),
    groups: graph.groups.map((group) => {
      const likeId = groupIds.get(group.id);
      const likeGroup = like.groups.find((g) => g.id === likeId);
      if (!likeGroup) return group;
      const inner = matchIds(
        group,
        groups.get(group.id)!.nodes,
        likeGroup,
        likeGroups.get(likeGroup.id)!.nodes
      );
      return { ...renumber(group, inner, groupIds), id: likeGroup.id };
    })
  };
}

/** Both sides build with the same settings, coarse ones keep the mushrooms to a second or two */
const COARSE = { 'resolution.field': 48, 'resolution.curve': 8, 'resolution.circle': 6 };

async function build(graph: Graph) {
  const runtime = new MemoryRuntimeExecutor(registry);
  try {
    const { result } = await runtime.run(graph, { ...graph.settings, ...COARSE, seed: 1 });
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

/** The tests of every `parts`-th graph, starting with graph `part` */
export function roundTrips(part: number, parts: number) {
  describe.each(graphs.filter((_, i) => i % parts === part))('$name', ({ graph }) => {
    const migrated = migrateGraph(structuredClone(graph));

    it('compiles its text to what it builds, and prints that as the same text', () => {
      const text = printGraph(graph, definitions);
      const again = compiled(text, migrated);
      expect(
        compareFingerprints(fingerprint(migrated, definitions), fingerprint(again, definitions))
      )
        .toEqual([]);
      expect(printGraph(again, definitions)).toBe(text);
      expect(formatSource(text).text).toBe(text);
    });

    it('builds the same result from its text', async () => {
      const again = withIdsOf(compiled(printGraph(graph, definitions), migrated), migrated);
      expect(difference(await build(again), await build(migrated))).toBeUndefined();
    }, 30_000);
  });
}
