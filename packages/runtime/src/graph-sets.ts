import type { Graph } from '@nodarium/types';

/** The graph as it is written in a project file or on its own */
export function writtenGraph(json: unknown): unknown {
  return json && typeof json === 'object' && 'format' in json
    ? (json as { graph?: unknown }).graph
    : json;
}

/** What `--set` changes: settings of the run, and inputs of nodes */
export type GraphSets = {
  settings: Record<string, unknown>;
  props: { node: number; input: string; value: unknown; text?: string }[];
  /** the value of every key as it was written */
  texts: Record<string, string>;
};

/**
 * `resolution.curve=16` sets a setting, `4.length=0.3` the input length of node 4. A value is
 * read as JSON, numbers separated by commas are a list (`77.curve=0,0,1,1`), a word stays a
 * string. Throws for an entry without `=`.
 */
export function parseSets(sets: string[]): GraphSets {
  const settings: Record<string, unknown> = {};
  const props: GraphSets['props'] = [];
  const texts: Record<string, string> = {};
  for (const set of sets) {
    const at = set.indexOf('=');
    if (at < 1) throw new Error(`--set ${set}: write key=value`);
    const key = set.slice(0, at);
    const text = set.slice(at + 1);
    let value: unknown = text;
    try {
      value = JSON.parse(text);
    } catch {
      // a word stays a string, like the name of an option
      const list = text.split(',').map((v) => (v.trim() === '' ? NaN : Number(v)));
      if (list.length > 1 && list.every(Number.isFinite)) value = list;
    }
    texts[key] = text;
    const prop = key.match(/^(\d+)\.(.+)$/);
    if (prop) props.push({ node: Number(prop[1]), input: prop[2], value, text });
    else settings[key] = value;
  }
  return { settings, props, texts };
}

/**
 * Sets the inputs of {@link parseSets} on the nodes of a project file or a bare graph as they
 * are written, before it is parsed. An edge into an input that is set is taken out, the value
 * replaces it. Gives a line for every edge it took out. Throws for a node the graph doesn't
 * have.
 */
export function applySets(json: unknown, props: GraphSets['props']) {
  const written = writtenGraph(json) as Graph | undefined;
  const replaced: string[] = [];
  for (const { node, input, value } of props) {
    const found = written?.nodes?.find((n) => n.id === node);
    if (!found) throw new Error(`--set ${node}.${input}: the graph has no node ${node}`);
    found.props = { ...found.props, [input]: value as number };
    if (!Array.isArray(written!.edges)) continue;
    written!.edges = written!.edges.filter((edge) => {
      const into = Array.isArray(edge) && edge[2] === node && edge[3] === input;
      if (into) {
        const from = written!.nodes.find((n) => n.id === edge[0]);
        const name = from ? `${from.type.split('/').pop()}#${from.id}` : `node ${edge[0]}`;
        replaced.push(`--set ${node}.${input} replaces the edge from ${name}`);
      }
      return !into;
    });
  }
  return replaced;
}
