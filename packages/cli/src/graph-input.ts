import {
  compileGraph,
  type DiagnosticCode,
  isGraphText,
  lineColumn,
  withNames
} from '@nodarium/lang';
import {
  decodeGraph,
  decodeSource,
  type Graph,
  type GraphIssue,
  type GraphIssueCode,
  graphLinkData,
  GROUP_INSTANCE,
  type NodeDefinition,
  parseProjectFile,
  sourceLinkData,
  validateGraph,
  writtenGraph
} from '@nodarium/runtime/node';
import { loadTemplate, templates, unlistedTemplates } from '@nodarium/runtime/templates';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';

/** What validateGraph finds, or a mistake of the text of a graph written in the language */
export type Issue = GraphIssue<GraphIssueCode | DiagnosticCode>;

/** A graph as the command line got it, before it is parsed */
export type GraphSource = {
  /**
   * the name of the file without `.json` or `.nodarium.json`, the template id, the title of the
   * graph of a link (`link` without one), or `stdin`
   */
  name: string;
  /** the file it was read from */
  file?: string;
  /** the parsed JSON: a project file or a bare graph, the compiled graph of a text */
  json: unknown;
  /** the text of a graph written in the language (docs/LANGUAGE.md), compiled by checkSource */
  text?: string;
};

async function readStdin() {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function parseJson(text: string, from: string) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${from} is no JSON: ${error instanceof Error ? error.message : error}`);
  }
}

/** The title of a graph as the name of a file */
function fileName(title: unknown) {
  if (typeof title !== 'string') return undefined;
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || undefined;
}

async function linkSource(link: string): Promise<GraphSource | undefined> {
  if (!/^https?:\/\//.test(link)) return undefined;
  const source = sourceLinkData(link);
  if (source !== undefined) {
    return { name: 'link', json: undefined, text: await decodeSource(source) };
  }
  const data = graphLinkData(link);
  if (data === undefined) return undefined;
  const json = await decodeGraph(data);
  return { name: graphName(json) ?? 'link', json };
}

async function templateSource(id: string, notFound: string): Promise<GraphSource> {
  if ([...templates, ...unlistedTemplates].some((t) => t.id === id)) {
    return { name: id, json: structuredClone(await loadTemplate(id)) };
  }
  const ids = templates.map((t) => t.id).join(', ');
  throw new Error(`${notFound} (templates: ${ids})`);
}

/** The title of the graph of a project file or a bare graph as the name of a file */
function graphName(json: unknown) {
  const graph = writtenGraph(json) as { meta?: { title?: unknown } } | undefined;
  return fileName(graph?.meta?.title);
}

/**
 * A template id, the path of a graph or a project file, a link of the app, or `-` for stdin.
 * `resolvePath` turns a path into the file it names, it may throw to refuse one.
 */
export async function readGraphSource(
  target: string,
  resolvePath: (path: string) => string = resolve
): Promise<GraphSource> {
  if (target === '-') {
    const input = await readStdin();
    if (isGraphText(input)) return { name: 'stdin', json: undefined, text: input };
    return { name: 'stdin', json: parseJson(input, 'stdin') };
  }
  const linked = await linkSource(target);
  if (linked) return linked;
  const file = resolvePath(target);
  if (existsSync(file)) {
    const content = await readFile(file, 'utf8');
    if (file.endsWith('.nds') || isGraphText(content)) {
      return { name: basename(file).replace(/\.nds$/, ''), file, json: undefined, text: content };
    }
    const name = basename(file).replace(/(\.nodarium)?\.json$/, '');
    return { name, file, json: parseJson(content, target) };
  }
  return templateSource(target, `there is no file ${target} and no template of that id`);
}

/**
 * A graph handed over as it is: a project file or a bare graph, its JSON as text, a template id
 * or a link of the app. Never reads a file.
 */
export async function graphSourceOf(graph: unknown): Promise<GraphSource> {
  if (typeof graph !== 'string') return { name: graphName(graph) ?? 'graph', json: graph };
  if (isGraphText(graph)) return { name: 'graph', json: undefined, text: graph };
  if (/^\s*[[{]/.test(graph)) {
    const json = parseJson(graph, 'the graph');
    return { name: graphName(json) ?? 'graph', json };
  }
  const id = graph.trim();
  return (await linkSource(id)) ?? templateSource(id, `there is no template ${id}`);
}

export type CheckedGraph = {
  /** the graph parsed and migrated, missing when the format check rejected it */
  graph?: Graph;
  /** what validateGraph finds in the graph as it is written */
  issues: Issue[];
  /** why the format check rejected the file */
  invalid?: string;
  /** whether the graph can run: no error among the issues and a graph that passed */
  ok: boolean;
};

/**
 * Turns the names of the options of select inputs into their numbers and `true` and `false` of
 * boolean inputs into 1 and 0, in the nodes of a graph as it is written and in those of its
 * groups, as a graph stores them. A name the input doesn't have stays, for `validateGraph` to
 * report.
 */
export function valuesAsNumbers(written: unknown, definitions: Map<string, NodeDefinition>) {
  const graph = written as Partial<Graph> | undefined;
  if (!graph || typeof graph !== 'object') return;
  const levels = [graph, ...(Array.isArray(graph.groups) ? graph.groups : [])];
  for (const level of levels) {
    for (const node of Array.isArray(level?.nodes) ? level.nodes : []) {
      const inputs = definitions.get(node?.type)?.inputs;
      if (!inputs || !node.props || typeof node.props !== 'object') continue;
      const props = node.props as Record<string, unknown>;
      for (const [key, value] of Object.entries(props)) {
        const input = inputs[key];
        if (input?.type === 'boolean' && typeof value === 'boolean') props[key] = value ? 1 : 0;
        if (input?.type !== 'select' || typeof value !== 'string') continue;
        const options = input.options ?? [];
        const index = options.findIndex((option) =>
          (typeof option === 'string' ? option : option.label) === value
        );
        if (index < 0) continue;
        const option = options[index];
        props[key] = typeof option === 'string' ? index : option.value;
      }
    }
  }
}

/**
 * Checks a graph source like {@link checkGraph}. A text is compiled first, its graph becomes the
 * `json` of the source, and every issue gets the line and column of the text it is about.
 * `beforeCheck` changes the graph as it is written before it is checked, like `--set` does.
 */
export function checkSource(
  source: GraphSource,
  definitions: Map<string, NodeDefinition>,
  beforeCheck?: (json: unknown, paths?: Map<number, string>) => void
): CheckedGraph {
  if (source.text === undefined) {
    beforeCheck?.(source.json);
    return checkGraph(source.json, definitions);
  }
  const text = source.text;
  const compiled = compileGraph(text, definitions, { validate: false });
  const at = (offset: number) => {
    const { line, column } = lineColumn(text, offset);
    return { line, column };
  };
  const issues: Issue[] = compiled.diagnostics.map(({ span, ...diagnostic }) => ({
    ...diagnostic,
    ...at(span.start)
  }));
  if (!compiled.ok) return { issues, ok: false };
  source.json = compiled.graph;
  beforeCheck?.(source.json, compiled.paths);
  const checked = checkGraph(source.json, definitions);
  for (const issue of checked.issues) {
    const span = (issue.nodeId !== undefined && compiled.sourceMap.get(issue.nodeId))
      || (issue.edge && compiled.sourceMap.get(issue.edge[2]));
    if (span) Object.assign(issue, at(span.start));
    issue.message = withNames(issue.message, compiled.paths);
  }
  return { ...checked, issues: [...issues, ...checked.issues] };
}

/** A `--set` of an input of a node the text names by its binding, `stems.amount=8` */
export type NamedSet = { key: string; node: number; input: string; value: unknown };

/**
 * Splits the keys of `--set` that aren't node ids into the inputs of the nodes of a compiled text
 * and settings. `stems.amount` is the input `amount` of the node of the name path `stems`; for a
 * binding of a chain of pipes the node of the chain that has the input (`stems<` is the one
 * before the last). A key whose name path the text doesn't have is a setting. Throws for a name
 * without that input, one more than one node of a chain has, and one inside a group.
 */
export function namedSets(
  sets: Record<string, unknown>,
  graph: Graph,
  paths: Map<number, string>,
  definitions: Map<string, NodeDefinition>
) {
  const ids = new Map([...paths].map(([id, path]) => [path, id]));
  // `let (stipe, strands) = …` gives its node the path `stipe,strands`, either name means it
  for (const [path, id] of [...ids]) {
    const head = path.match(/^[^.<\/]*/)![0];
    if (!head.includes(',')) continue;
    for (const name of head.split(',')) ids.set(name + path.slice(head.length), id);
  }
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const groups = new Map((graph.groups ?? []).map((group) => [group.id, group]));
  const inputsOf = (id: number) => {
    const node = nodes.get(id);
    if (node?.type === GROUP_INSTANCE) return groups.get(node.props?.groupId as number)?.inputs;
    return node && definitions.get(node.type)?.inputs;
  };
  const settings: Record<string, unknown> = {};
  const props: NamedSet[] = [];
  for (const [key, value] of Object.entries(sets)) {
    const at = key.lastIndexOf('.');
    const path = key.slice(0, at);
    const input = key.slice(at + 1);
    if (at < 1 || !ids.has(path)) {
      settings[key] = value;
      continue;
    }
    if (path.includes('/')) {
      throw new Error(`--set ${key}: ${path} is inside a group, set the input of the group node`);
    }
    // a binding of a chain names its last node, `<` steps back one node of the chain
    const chain = [...ids.keys()]
      .filter((p) => p.startsWith(path) && /^<*$/.test(p.slice(path.length)))
      .sort((a, b) => a.length - b.length);
    const having = chain.filter((p) => inputsOf(ids.get(p)!)?.[input] !== undefined);
    const typeOf = (p: string) => {
      const node = nodes.get(ids.get(p)!);
      if (node?.type === GROUP_INSTANCE) return groups.get(node.props?.groupId as number)?.name;
      return node?.type.split('/').pop();
    };
    if (having.length === 0) {
      const nodes = [...chain].reverse().map(typeOf).join(', ');
      throw new Error(`--set ${key}: ${path} (${nodes}) has no input ${input}`);
    }
    if (having.length > 1) {
      const which = having.map((p) => `${p}.${input} (${typeOf(p)})`);
      throw new Error(
        `--set ${key}: more than one node of ${path} has ${input}, name one: ${which.join(', ')}`
      );
    }
    props.push({ key, node: ids.get(having[0])!, input, value });
  }
  return { settings, props };
}

/**
 * Parses a project file or a bare graph and checks it with `validateGraph` as it is written. A
 * file the format check rejects has no graph but its issues all the same. The options of select
 * inputs may be named and booleans be true or false, they are turned into numbers first.
 */
export function checkGraph(json: unknown, definitions: Map<string, NodeDefinition>): CheckedGraph {
  const written = writtenGraph(json);
  valuesAsNumbers(written, definitions);
  const issues = written && typeof written === 'object'
    ? validateGraph(written as Graph, definitions)
    : [];
  const ok = !issues.some((issue) => issue.severity === 'error');
  try {
    return { graph: parseProjectFile(json).graph, issues, ok };
  } catch (error) {
    return { issues, invalid: error instanceof Error ? error.message : String(error), ok: false };
  }
}
