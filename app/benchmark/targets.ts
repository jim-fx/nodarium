import { readGraphSource } from '@nodarium/cli';
import { applySets, type GraphSets, parseProjectFile } from '@nodarium/runtime/node';
import type { Graph } from '@nodarium/types';
import { existsSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Scale, userPath } from './args.ts';

export const BENCH_TEMPLATES = join(import.meta.dirname, 'templates');
export const NODES_DIR = join(import.meta.dirname, '..', 'static', 'nodes');
const RUNTIME_TEMPLATES = join(
  import.meta.dirname,
  '..',
  '..',
  'packages',
  'runtime',
  'templates'
);

function graphNames(dir: string) {
  return readdirSync(dir)
    .filter(file => file.endsWith('.json'))
    .map(file => file.slice(0, -'.json'.length));
}

/** The names of both kinds of templates, some are in both: the bench keeps old copies */
export type TemplateNames = { bench: string[]; runtime: string[] };

const templateNames = (): TemplateNames => ({
  bench: graphNames(BENCH_TEMPLATES),
  runtime: graphNames(RUNTIME_TEMPLATES)
});

const BENCH_PREFIX = 'bench/';

/**
 * `porcini` is the template of the runtime as it is now, `bench/porcini` the frozen copy in
 * benchmark/templates that CI measures. `plant`, which only the bench has, needs no prefix.
 * `./plant.json` is a file.
 */
export function resolveTarget(
  target: string,
  names: TemplateNames,
  exists: (path: string) => boolean = existsSync,
  cwd?: string
): { kind: 'bench'; name: string } | { kind: 'source'; target: string } {
  const name = target.startsWith(BENCH_PREFIX) ? target.slice(BENCH_PREFIX.length) : target;
  if (names.bench.includes(name) && (name !== target || !names.runtime.includes(name))) {
    return { kind: 'bench', name };
  }
  const path = userPath(target, cwd);
  return { kind: 'source', target: exists(path) ? path : target };
}

export type Target = { name: string; graph: Graph };

/** The graph of a target with the inputs of `--set` changed, see {@link resolveTarget} */
export async function loadTarget(
  target: string,
  props: GraphSets['props'] = []
): Promise<Target> {
  const names = templateNames();
  const resolved = resolveTarget(target, names);
  if (resolved.kind === 'bench') {
    // as they are written, like CI has always run them
    const json = JSON.parse(await readFile(join(BENCH_TEMPLATES, resolved.name + '.json'), 'utf8'));
    applySets(json, props);
    return { name: resolved.name, graph: json as Graph };
  }
  const source = await readGraphSource(resolved.target);
  applySets(source.json, props);
  // --compare matches the results by their name, the frozen copy keeps the one CI gave it
  const name = names.bench.includes(source.name) ? `${source.name}-template` : source.name;
  return { name, graph: parseProjectFile(source.json).graph };
}

const allNodes = (graph: Graph) => [
  ...graph.nodes,
  ...(graph.groups ?? []).flatMap(group => group.nodes)
];

/** A graph with a Myzel node takes seconds to build, not milliseconds */
export function isMushroom(graph: Graph) {
  return allNodes(graph).some(node => node.type.startsWith('max/myzel/'));
}

/**
 * Multiplies a number input of every node of a type, in the groups too. An input the node
 * doesn't set starts from `fallback`, the default of its definition. A whole number stays whole.
 * Returns how many nodes changed, per scale.
 */
export function scaleProps(
  graph: Graph,
  scales: Scale[],
  fallback: (type: string, prop: string) => unknown = () => undefined
) {
  const nodes = allNodes(graph);
  return scales.map(({ type, prop, factor }) => {
    let changed = 0;
    for (const node of nodes) {
      if (node.type !== type && node.type.split('/').pop() !== type) continue;
      const value = node.props?.[prop] ?? fallback(node.type, prop);
      if (typeof value !== 'number') continue;
      const scaled = value * factor;
      node.props = { ...node.props, [prop]: Number.isInteger(value) ? Math.round(scaled) : scaled };
      changed++;
    }
    return changed;
  });
}
