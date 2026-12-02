import { formatDiagnostic, formatSource, PrintError, printGraph } from '@nodarium/lang';
import {
  applySets,
  FileNodeRegistry,
  findNodes,
  type Graph,
  GRAPH_LINK_BASE,
  type GraphSets,
  listNodes,
  type NodeDefinition,
  nodesDir,
  nodesOfType,
  parseSets,
  placeNodes,
  RENDER_VIEWS,
  type RenderView,
  sourceLink,
  writtenGraph
} from '@nodarium/runtime/node';
import { lstatSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { DOC_TOPICS, docList, docText } from './docs';
import {
  checkReport,
  graphError,
  issueLines,
  linkGraph,
  printedGraph,
  renderGraph,
  type RenderGraphOptions,
  renderGraphSheet,
  runGraph,
  runSettings,
  stringifyGraph
} from './graph-commands';
import {
  checkSource,
  type GraphSource,
  type Issue,
  namedSets,
  nodeOf,
  readGraphSource,
  setValue,
  unreachableNodes
} from './graph-input';
import { nodeJson, nodeListText, nodesText } from './node-text';
import { nameWithType, type PartNames, withPartNames } from './part-names';
import { findPart, partList, PARTS } from './parts';
import {
  instancerLine,
  inUnit,
  lengthUnit,
  nodeName,
  probeGraph,
  probeLines,
  textNames
} from './probe';
import { OutsideRootError, PathRule } from './root';

export const USAGE = `Usage: nodarium <command> [options]

  nodes [name...] [--type t]   the nodes: a list, or the inputs of the named nodes
  check <graph...>             lists the mistakes in a graph, exits with 1 on an error
  run <graph...>               builds a graph and prints its size
      [--seed n] [--time t] [--set key=value]... [--timings]
      [--print-graph [--write file [--overwrite]]]
  probe <graph> <node>         what comes out of a node: the values the nodes read from it,
      [--seed n] [--time t]    or its paths, instances and geometry with their sizes
      [--set key=value]...
  render <graph...>            renders front, side and top view into a PNG
      [--out dir] [--name name] [--size px] [--seed n] [--time t] [--set key=value]...
      [--views v,...] [--focus x,z,r] [--below] [--node node[:output]]
      [--seeds n,...] [--times t,...]
  format <graph...> [--check]  places the nodes that have no position
  print <graph>                prints a graph as Nodscript text (docs/LANGUAGE.md)
      [--write file.nds [--overwrite]]
  fmt <file.nds...>            formats a text: prints it, or with --write rewrites the file,
      [--write] [--check]      with --check exits with 1 when one isn't formatted
  compile <file.nds>           compiles a text to the JSON of its graph
      [--write file.json [--overwrite]]
  link <graph...> [--base url] prints a link that opens the graph in the app, #source= for a text
  docs [topic]                 the guides that come with the package, a list without a topic
  parts [part...]              the parts: small texts of patterns from the templates, a list
                               without a name, the text of every named part
  mcp                          starts an MCP server on stdio with these commands as tools

  <graph>        a template id (fern, porcini, ...), the path of a graph, of a
                 .nodarium.json project or of a text (.nds, docs/LANGUAGE.md), a link of
                 the app, or - for stdin
  --json         prints JSON
  --root dir     keeps every path inside dir: relative paths start there, a path that
                 leads outside is refused, and so are --nodes and mcp
  --nodes dir    the folder of the compiled nodes, the nodes of the package by default
  --seed n       the seed of the random nodes, 1 by default
  --time t       sets the setting time.t, from 0 to 1
  --set k=v      sets a setting (resolution.curve=16) or the input of a node (4.length=0.3,
                 77.curve=0,0,1,1, 6.face=path), in place of an edge that goes into it; in a
                 text the node may be named by its binding (stems.amount=8)
  --timings      the ms and output bytes of every node
  --print-graph  prints the graph with the changes of --set instead of running it
  --write file   writes the graph of --print-graph, print or compile into a new file instead
                 of printing it; fmt --write rewrites the files it formats
  --overwrite    lets --write replace a file that exists
  --out dir      where render writes <name>.png, ./screenshots by default
  --name name    the name of the PNG of render without .png, the graph's name by default
  --size px      the size of one view, 512 by default, 256 in a sheet
  --views v,...  which views in which order: ${RENDER_VIEWS.join(', ')}; front,side,top by default
  --focus x,z,r  only what lies within r (m) of x, z seen from above
  --below        adds a view from below
  --seeds n,...  a sheet, <name>-sheet.png: the graph with every seed, in a row
  --times t,...  a sheet: the graph at every time.t, in a row, or a row per time with --seeds
  --node node    renders the output of that node instead of the graph's
  <node>         the id of a node, in a text its binding or name path (stems, stems<,
                 stems.length)
  --check        format only reports the graphs with nodes that have no position, fmt the
                 texts that aren't formatted
  --base url     the app a link opens, ${GRAPH_LINK_BASE} by default
`;

const OPTIONS = {
  json: { type: 'boolean' },
  root: { type: 'string', multiple: true },
  nodes: { type: 'string' },
  type: { type: 'string' },
  seed: { type: 'string', default: '1' },
  time: { type: 'string' },
  set: { type: 'string', multiple: true },
  timings: { type: 'boolean' },
  'print-graph': { type: 'boolean' },
  write: { type: 'string' },
  overwrite: { type: 'boolean' },
  out: { type: 'string' },
  name: { type: 'string' },
  size: { type: 'string' },
  views: { type: 'string' },
  seeds: { type: 'string' },
  times: { type: 'string' },
  focus: { type: 'string' },
  below: { type: 'boolean' },
  node: { type: 'string' },
  check: { type: 'boolean' },
  base: { type: 'string' },
  help: { type: 'boolean', short: 'h' }
} as const;

type Options = {
  json?: boolean;
  root?: string[];
  nodes?: string;
  type?: string;
  seed: string;
  time?: string;
  set?: string[];
  timings?: boolean;
  'print-graph'?: boolean;
  write?: string;
  overwrite?: boolean;
  out?: string;
  name?: string;
  size?: string;
  views?: string;
  seeds?: string;
  times?: string;
  focus?: string;
  below?: boolean;
  node?: string;
  check?: boolean;
  base?: string;
  help?: boolean;
};

class CliError extends Error {}

/** A graph that can run, with the settings of --set for it */
type Prepared = {
  name: string;
  graph: Graph;
  settings: Record<string, unknown>;
  /** of a text: the name path and the readable name of every node */
  parts?: PartNames;
};

/** A line of applySets with the name a --set gave in place of the id it stands for */
function namesOf(line: string, props: { node: number; input: string; key?: string }[]) {
  const named = props.find((p) => p.key && line.startsWith(`--set ${p.node}.${p.input} `));
  return named ? line.replace(`--set ${named.node}.${named.input}`, `--set ${named.key}`) : line;
}

async function readStdinText() {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

/** A message about the nodes of a graph, in a text with their name paths */
function messageOf(error: unknown, { parts }: { parts?: PartNames }) {
  const message = error instanceof Error ? error.message : String(error);
  return parts ? withPartNames(message, parts.names) : message;
}

/** The name a target is reported under when it can't be read */
const targetName = (target: string) => (target === '-' ? 'stdin' : target);

function kilobytes(bytes: number) {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} kB`;
}

function numbers(text: string, count: number, flag: string) {
  const values = text.split(',').map(Number);
  if (values.length !== count || values.some((v) => !Number.isFinite(v))) {
    throw new CliError(`--${flag} takes ${count} numbers separated by commas, not ${text}`);
  }
  return values;
}

/** A list of numbers separated by commas, whole numbers with `integers` */
function numberList(text: string | undefined, flag: string, integers = false) {
  if (text === undefined) return undefined;
  const values = text.split(',').map((v) => (v.trim() === '' ? NaN : Number(v)));
  if (values.some((v) => !Number.isFinite(v) || (integers && !Number.isInteger(v)))) {
    throw new CliError(
      `--${flag} takes ${integers ? 'whole numbers' : 'numbers'} separated by commas, not ${text}`
    );
  }
  return values;
}

function viewList(text: string | undefined) {
  if (text === undefined) return undefined;
  const views = text.split(',');
  if (views.some((view) => !RENDER_VIEWS.includes(view as RenderView))) {
    throw new CliError(`--views takes ${RENDER_VIEWS.join(', ')} separated by commas, not ${text}`);
  }
  return views as RenderView[];
}

/** The name of --name: a file name without a folder */
function baseName(name: string) {
  if (!name || name === '.' || name === '..' || /[\\/\0]/.test(name)) {
    throw new CliError(`--name takes the name of a file without a folder, not ${name}`);
  }
  return name;
}

function exists(path: string) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

class Cli {
  private definitions?: Map<string, NodeDefinition>;
  private readonly registry: FileNodeRegistry;
  private readonly sets: GraphSets;
  exitCode = 0;

  constructor(
    private readonly options: Options,
    private readonly dir: string,
    private readonly paths: PathRule
  ) {
    this.registry = new FileNodeRegistry(dir);
    try {
      this.sets = parseSets(options.set ?? []);
    } catch (error) {
      throw new CliError((error as Error).message);
    }
  }

  private async allNodes() {
    if (!this.definitions) {
      const nodes = await listNodes(this.dir, this.registry).catch(() => {
        throw new CliError(
          `No nodes in ${this.dir}: build them with \`pnpm build:nodes\` or pass --nodes <dir>`
        );
      });
      this.definitions = new Map(nodes.map((node) => [node.id, node]));
    }
    return this.definitions;
  }

  private print(value: unknown) {
    console.log(typeof value === 'string' ? value : JSON.stringify(value));
  }

  /** One graph that failed, the others still run */
  private fail(name: string, error: string, issues?: Issue[]) {
    this.exitCode = 1;
    if (this.options.json) this.print({ name, error, issues });
    else console.error(`${name}: error ${error}`);
  }

  /** A path of the command line, as `--root` allows it */
  private path(path: string) {
    try {
      return this.paths.resolve(path);
    } catch (error) {
      if (error instanceof OutsideRootError) throw new CliError(error.message);
      throw error;
    }
  }

  private read(target: string) {
    return readGraphSource(target, (path) => this.paths.resolve(path));
  }

  private printIssues(name: string, issues: Issue[]) {
    for (const line of issueLines(name, issues)) console.error(line);
  }

  async nodes(names: string[]) {
    let nodes = [...(await this.allNodes()).values()];
    if (this.options.type) nodes = nodesOfType(nodes, this.options.type);
    if (names.length) {
      nodes = names.flatMap((name) => {
        const found = findNodes(nodes, name);
        if (!found.length) {
          throw new CliError(`there is no node ${name}, \`nodarium nodes\` lists them`);
        }
        return found;
      });
    }
    const all = (await this.allNodes()).values();
    if (this.options.json) {
      const every = [...all];
      this.print(JSON.stringify(nodes.map((node) => nodeJson(node, every)), null, 2));
    } else if (names.length) this.print(nodesText(nodes, all));
    else this.print(nodeListText(nodes, all));
  }

  /** The graph of a target with the nodes changed by --set and its issues */
  private async load(target: string) {
    let source: GraphSource;
    try {
      source = await this.read(target);
    } catch (error) {
      this.fail(targetName(target), error instanceof Error ? error.message : String(error));
      return;
    }
    const { name } = source;
    const definitions = await this.allNodes();
    let settings = this.sets.settings;
    let reachedBefore: Set<number> | undefined;
    const setProps = (json: unknown, parts?: PartNames) => {
      let props: (GraphSets['props'][number] & { key?: string })[] = this.sets.props;
      if (parts) {
        const named = namedSets(settings, json as Graph, parts, definitions);
        settings = named.settings;
        props = [...props, ...named.props];
      }
      if (props.length) reachedBefore = unreachableNodes(json, definitions);
      props = props.map((prop) => ({
        ...prop,
        value: setValue(
          json,
          { ...prop, text: prop.text ?? this.sets.texts[prop.key!] },
          definitions
        )
      }));
      const lines = applySets(json, props);
      for (const line of lines) {
        const named = namesOf(line, props);
        console.error(`${name}: ${parts ? withPartNames(named, parts.names) : named}`);
      }
    };
    try {
      const checked = checkSource(source, definitions, setProps);
      // a node an edge that --set replaced led from is cut off on purpose
      if (reachedBefore) {
        const before = reachedBefore;
        checked.issues = checked.issues.filter((issue) =>
          issue.code !== 'unreachable-node' || issue.groupId !== undefined
          || before.has(issue.nodeId!)
        );
      }
      return { name, source, settings, ...checked };
    } catch (error) {
      this.fail(name, (error as Error).message);
      return;
    }
  }

  /**
   * The graph of a target with the nodes changed by --set, its issues printed to stderr.
   * Undefined when it can't run.
   */
  private async prepare(target: string, already?: Awaited<ReturnType<Cli['load']>>) {
    const loaded = already ?? await this.load(target);
    if (!loaded) return;
    const { name, issues, invalid } = loaded;
    this.printIssues(name, issues);
    const error = graphError(loaded);
    if (error) {
      // with --json the error goes to stdout, stderr still names it next to the issues
      if (invalid && this.options.json) console.error(`${name}: error ${invalid}`);
      this.fail(name, error, issues);
      return;
    }
    return { name, graph: loaded.graph!, settings: loaded.settings, parts: loaded.parts };
  }

  /** The settings of a run: those of the graph, of --set and of --time */
  private settings({ graph, settings }: Prepared) {
    const time = this.options.time === undefined ? {} : { 'time.t': Number(this.options.time) };
    return runSettings(graph, { ...settings, ...time }, Number(this.options.seed));
  }

  docs(topics: string[]) {
    if (topics.length > 1) throw new CliError(`docs takes one topic\n\n${docList()}`);
    const [topic] = topics;
    if (topic === undefined) {
      this.print(this.options.json ? DOC_TOPICS : docList());
      return;
    }
    const text = docText(topic);
    if (text === undefined) {
      throw new CliError(`there is no doc ${topic}, the topics are:\n${docList()}`);
    }
    this.print(this.options.json ? { topic, text } : text.trimEnd());
  }

  parts(ids: string[]) {
    if (ids.length === 0) {
      this.print(
        this.options.json ? PARTS.map(({ text: _, ...part }) => part) : partList()
      );
      return;
    }
    const parts = ids.map((id) => {
      const part = findPart(id);
      if (!part) throw new CliError(`there is no part ${id}, the parts are:\n${partList()}`);
      return part;
    });
    this.print(
      this.options.json ? parts : parts.map((part) => part.text.trimEnd()).join('\n\n')
    );
  }

  async check(targets: string[]) {
    for (const target of targets) {
      const loaded = await this.load(target);
      if (!loaded) continue;
      const { name, issues, invalid, ok } = loaded;
      if (!ok) this.exitCode = 1;
      if (this.options.json) this.print({ name, ok, issues, invalid });
      else this.print(checkReport(name, loaded));
    }
  }

  /** The file of --write, checked before anything runs */
  private writeTarget(targets: string[], command = 'run') {
    if (this.options.write === undefined) return undefined;
    if (targets.length > 1) {
      throw new CliError(`--write writes one graph, ${command} got several`);
    }
    const file = this.path(this.options.write);
    if (!this.options.overwrite && exists(file)) {
      throw new CliError(`${this.options.write} exists, --overwrite replaces it`);
    }
    return file;
  }

  async run(targets: string[]) {
    const write = this.writeTarget(targets);
    for (const target of targets) {
      const prepared = await this.prepare(target);
      if (!prepared) continue;
      const { name } = prepared;
      if (write !== undefined) {
        const text = stringifyGraph(printedGraph(prepared.graph, prepared.settings)) + '\n';
        await this.writeOut(name, write, text);
        continue;
      }
      if (this.options['print-graph']) {
        this.print(stringifyGraph(printedGraph(prepared.graph, prepared.settings)));
        continue;
      }

      let ran;
      try {
        ran = await runGraph(this.registry, prepared.graph, this.settings(prepared), {
          timings: this.options.timings,
          parts: prepared.parts
        });
      } catch (error) {
        this.fail(name, messageOf(error, prepared));
        continue;
      }
      const summary = { name, ...ran.summary };
      const empty = summary.min === undefined;
      if (this.options.json) {
        this.print(ran.nodes ? { ...summary, nodes: ran.nodes } : summary);
        continue;
      }
      const parts = [`${summary.vertices} vertices`, `${summary.faces} faces`];
      if (summary.instances) parts.push(`${summary.instances} instances`);
      if (summary.geometries) parts.push(`${summary.geometries} geometries`);
      this.print(`${name}: ${parts.join(', ')}`);
      const unit = lengthUnit(prepared.graph);
      if (!empty) {
        const at = (point: number[]) => point.map((v) => inUnit(v, unit)).join(', ');
        this.print(
          `  from [${at(summary.min!)}] to [${at(summary.max!)}] ${unit}, `
            + `${inUnit(summary.height!, unit)} ${unit} high, `
            + `${inUnit(summary.width!, unit)} ${unit} wide`
        );
      }
      this.print(`  built in ${summary.ms} ms`);
      for (const placed of summary.instancers ?? []) {
        this.print(`  ${instancerLine(placed, unit)}`);
      }
      if (ran.nodes) {
        const { parts } = prepared;
        const labels = ran.nodes.map((t) => {
          const node = t.name === undefined
            ? nodeName(t, t.id)
            : nameWithType(t.type.split('/').pop()!, t.name);
          if (t.group === undefined) return node;
          return `${node} in ${parts?.names.get(t.group) ?? `group#${t.group}`}`;
        });
        const width = Math.max(36, ...labels.map((label) => label.length));
        for (const [i, t] of ran.nodes.entries()) {
          this.print(
            `  ${labels[i].padEnd(width)} ${t.ms.toFixed(2).padStart(9)} ms ${
              kilobytes(t.bytes).padStart(10)
            }`
          );
        }
      }
    }
  }

  /** Writes the file of --write, which may only exist with --overwrite */
  private async writeOut(name: string, file: string, text: string) {
    try {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, text, { flag: this.options.overwrite ? 'w' : 'wx' });
    } catch (error) {
      this.fail(name, `can't write ${this.options.write}: ${(error as Error).message}`);
      return;
    }
    this.print(this.options.json ? { name, file } : `${name}: wrote ${file}`);
  }

  async printText(targets: string[]) {
    const write = this.writeTarget(targets, 'print');
    const definitions = await this.allNodes();
    for (const target of targets) {
      const loaded = await this.load(target);
      if (!loaded) continue;
      const { name, graph, invalid, issues } = loaded;
      if (!graph) {
        this.printIssues(name, issues);
        this.fail(name, invalid ?? 'the text has errors');
        continue;
      }
      let text;
      try {
        const settings = { ...graph.settings, ...loaded.settings };
        text = printGraph({ ...graph, settings }, definitions);
      } catch (error) {
        if (!(error instanceof PrintError)) throw error;
        this.fail(name, error.message);
        continue;
      }
      if (write !== undefined) await this.writeOut(name, write, text);
      else this.print(this.options.json ? { name, text } : text.trimEnd());
    }
  }

  async compile(targets: string[]) {
    const write = this.writeTarget(targets, 'compile');
    for (const target of targets) {
      const loaded = await this.load(target);
      if (!loaded) continue;
      if (loaded.source.text === undefined) {
        this.fail(loaded.name, 'compile takes a text (.nds), this is a graph already');
        continue;
      }
      const prepared = await this.prepare(target, loaded);
      if (!prepared) continue;
      const text = stringifyGraph(printedGraph(prepared.graph, prepared.settings)) + '\n';
      if (write !== undefined) await this.writeOut(prepared.name, write, text);
      else this.print(text.trimEnd());
    }
  }

  async fmt(targets: string[]) {
    for (const target of targets) {
      const name = target === '-' ? 'stdin' : target;
      let text;
      try {
        text = target === '-' ? await readStdinText() : await readFile(this.path(target), 'utf8');
      } catch (error) {
        if (error instanceof CliError) throw error;
        this.fail(name, `can't read ${target}: ${(error as Error).message}`);
        continue;
      }
      const formatted = formatSource(text);
      if (!formatted.ok) {
        this.exitCode = 1;
        for (const d of formatted.diagnostics) console.error(formatDiagnostic(name, text, d));
        continue;
      }
      const changed = formatted.text !== text;
      if (this.options.check) {
        if (changed) {
          this.exitCode = 1;
          this.print(this.options.json ? { name, formatted: false } : `${name}: not formatted`);
        }
      } else if (this.options.write !== undefined && target !== '-') {
        if (changed) await writeFile(this.path(target), formatted.text);
        this.print(
          this.options.json
            ? { name, changed }
            : `${name}: ${changed ? 'formatted' : 'already formatted'}`
        );
      } else {
        this.print(this.options.json ? { name, text: formatted.text } : formatted.text.trimEnd());
      }
    }
  }

  async probe([target, node, ...rest]: string[]) {
    if (!target || node === undefined || rest.length) {
      throw new CliError(
        `probe takes a graph and one of its nodes, by its id or in a text by its name\n\n${USAGE}`
      );
    }
    const prepared = await this.prepare(target);
    if (!prepared) return;
    let report;
    try {
      report = await probeGraph(
        this.registry,
        prepared.graph,
        this.settings(prepared),
        nodeOf(node, prepared.graph, prepared.parts),
        prepared.parts
      );
    } catch (error) {
      this.fail(prepared.name, messageOf(error, prepared));
      return;
    }
    if (this.options.json) this.print({ name: prepared.name, ...report });
    else this.print(probeLines(prepared.name, report, lengthUnit(prepared.graph)).join('\n'));
  }

  async render(targets: string[]) {
    const out = this.paths.root === undefined
      ? this.options.out ?? join(process.cwd(), 'screenshots')
      : this.path(this.options.out ?? 'screenshots');
    const focus = this.options.focus
      ? (numbers(this.options.focus, 3, 'focus') as [number, number, number])
      : undefined;
    const probe = this.options.node?.match(/^(.+?)(?::(\d+))?$/);
    if (this.options.node && !probe) {
      throw new CliError(`--node takes a node and an output, like 4, 4:1 or stems:0`);
    }
    const views = viewList(this.options.views);
    const seeds = numberList(this.options.seeds, 'seeds', true);
    const times = numberList(this.options.times, 'times');
    const sheet = seeds !== undefined || times !== undefined;
    if (this.options.name !== undefined) {
      baseName(this.options.name);
      if (targets.length > 1) throw new CliError('--name names one PNG, render got several graphs');
    }
    const size = Number(this.options.size ?? (sheet ? 256 : 512));
    await mkdir(out, { recursive: true });

    for (const target of targets) {
      const prepared = await this.prepare(target);
      if (!prepared) continue;
      const { name } = prepared;
      let nodeId: number | undefined;
      try {
        nodeId = probe ? nodeOf(probe[1], prepared.graph, prepared.parts) : undefined;
      } catch (error) {
        this.fail(name, (error as Error).message);
        continue;
      }
      const node = probe ? { id: nodeId!, output: Number(probe[2] ?? 0) } : undefined;
      const names = nodeId === undefined ? {} : textNames(nodeId, prepared.parts);
      // a readable name has `:`, spaces and `/`, which a file name had better not
      const suffix = nodeId === undefined
        ? ''
        : names.name === undefined
        ? `-node${nodeId}`
        : `-${names.name.replace(/[^\w.,-]+/g, '_')}`;
      const file = this.options.name ?? `${name}${suffix}${sheet ? '-sheet' : ''}`;
      const screenshot = join(out, `${file}.png`);
      // a link of that name inside the folder would lead the PNG elsewhere
      if (this.paths.root !== undefined) this.path(screenshot);
      const options = { size, below: this.options.below, views, focus, node };
      if (sheet) {
        await this.renderSheet(prepared, screenshot, options, seeds, times);
        continue;
      }
      let rendered;
      try {
        rendered = await renderGraph(
          this.registry,
          prepared.graph,
          this.settings(prepared),
          options
        );
      } catch (error) {
        this.fail(name, messageOf(error, prepared));
        continue;
      }
      await writeFile(screenshot, rendered.png);
      const line = {
        name,
        ...(nodeId === undefined ? {} : { node: nodeId, ...names, type: rendered.type }),
        screenshot,
        ...rendered.stats
      };
      if (this.options.json) this.print(line);
      else {
        const { stats } = rendered;
        const parts = [`${stats.triangles} triangles`];
        if (stats.instances) parts.push(`${stats.instances} instances`);
        const unit = lengthUnit(prepared.graph);
        this.print(
          `${name}: ${screenshot}, ${parts.join(', ')}, ${
            inUnit(stats.height, unit)
          } ${unit} high, `
            + `${inUnit(stats.width, unit)} ${unit} wide`
        );
      }
    }
  }

  /** A row per time, a column per seed, the --time and --seed of the command for the one missing */
  private async renderSheet(
    prepared: Prepared,
    screenshot: string,
    options: RenderGraphOptions,
    seeds?: number[],
    times?: number[]
  ) {
    const { name, graph } = prepared;
    const timeList = times
      ?? [this.options.time === undefined ? undefined : Number(this.options.time)];
    const seedList = seeds ?? [Number(this.options.seed)];
    const runs = timeList.flatMap((time) => seedList.map((seed) => ({ seed, time })));
    let rendered;
    try {
      rendered = await renderGraphSheet(this.registry, graph, this.settings(prepared), runs, {
        ...options,
        columns: seeds ? seedList.length : timeList.length
      });
    } catch (error) {
      this.fail(name, messageOf(error, prepared));
      return;
    }
    const { png, cells, type, ...layout } = rendered;
    await writeFile(screenshot, png);
    const node = options.node === undefined
      ? {}
      : { node: options.node.id, ...textNames(options.node.id, prepared.parts), type };
    if (this.options.json) {
      this.print({ name, ...node, screenshot, ...layout, cells });
      return;
    }
    this.print(`${name}: ${screenshot}, a sheet of ${layout.columns} × ${layout.rows} cells`);
    this.print({ cells });
  }

  async link(targets: string[]) {
    const base = this.options.base ?? GRAPH_LINK_BASE;
    if (!/^https?:\/\/[^/]/.test(base)) {
      throw new CliError(`--base takes an http(s) address, not ${base}`);
    }
    const changed = this.sets.props.length > 0 || Object.keys(this.sets.settings).length > 0;
    for (const target of targets) {
      const loaded = await this.load(target);
      const prepared = loaded && await this.prepare(target, loaded);
      if (!prepared) continue;
      const { name } = prepared;
      // a text links as the text, under half the length; one changed by --set as its graph
      const text = loaded.source.text;
      const link = text !== undefined && !changed
        ? await sourceLink(text, base)
        : await linkGraph(prepared.graph, name, prepared.settings, base);
      this.print(this.options.json ? { name, link, length: link.length } : link);
    }
  }

  async format(targets: string[]) {
    const definitions = await this.allNodes();
    // a header, a row per input that is shown, roughly as the editor draws a node
    const height = (node: { type: string }) => {
      const inputs = Object.values(definitions.get(node.type)?.inputs ?? {});
      const shown = inputs.filter((i) =>
        !i.hidden && !i.setting && i.type !== 'seed' && i.type !== 'creator'
      );
      return 10 + 10 * shown.length;
    };
    for (const target of targets) {
      let source: GraphSource;
      try {
        source = await this.read(target);
      } catch (error) {
        this.fail(targetName(target), error instanceof Error ? error.message : String(error));
        continue;
      }
      if (source.text !== undefined) {
        this.fail(
          source.name,
          'a text has no positions, the app places its nodes when it loads it'
        );
        continue;
      }
      const written = writtenGraph(source.json) as Graph;
      if (!written || !Array.isArray(written.nodes)) {
        this.fail(source.name, 'no graph in it, a graph has nodes and edges');
        continue;
      }
      const levels = [written, ...(written.groups ?? [])];
      const unplaced = levels.flatMap((level) =>
        level.nodes.filter((n) => !Array.isArray(n.position))
      );
      if (this.options.check) {
        if (unplaced.length) {
          this.exitCode = 1;
          this.print(`${source.name}: ${unplaced.length} nodes have no position`);
        }
        continue;
      }
      const placed = placeNodes(
        { ...written, edges: written.edges ?? [], groups: written.groups ?? [] },
        { height }
      );
      const graph = { ...written, nodes: placed.nodes, groups: written.groups && placed.groups };
      const json = written === source.json ? graph : { ...(source.json as object), graph };
      const text = stringifyGraph(json) + '\n';
      if (source.file) {
        if (unplaced.length) await writeFile(source.file, text);
        this.print(`${source.name}: placed ${unplaced.length} nodes`);
      } else {
        this.print(text.trimEnd());
      }
    }
  }
}

const MCP_SDK_MISSING = 'nodarium mcp needs the MCP SDK: npm install @modelcontextprotocol/sdk, '
  + 'or start it with npx -p @nodarium/cli -p @modelcontextprotocol/sdk nodarium mcp';

/** Starts the server of `nodarium mcp`, which keeps running after this returns */
async function serveMcp(dir: string) {
  let mcp;
  try {
    // the SDK is an optional peer dependency, only this command loads it
    mcp = await import('./mcp/server');
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ERR_MODULE_NOT_FOUND'
      && String((error as Error).message).includes('@modelcontextprotocol/sdk');
    if (!missing) throw error;
    console.error(MCP_SDK_MISSING);
    return 1;
  }
  await mcp.serveStdio(dir);
  return 0;
}

/** The rule for the paths of a command, with what `--root` refuses */
function rootOf(options: Options, command: string) {
  const roots = options.root ?? [];
  if (roots.length === 0) return new PathRule();
  if (roots.length > 1) throw new CliError('--root is given once');
  // the nodes are the code that runs, under --root they are those of the package
  if (options.nodes !== undefined) throw new CliError('--nodes is not allowed with --root');
  // mcp takes no paths, and a server on stdin is nothing a command in a folder starts
  if (command === 'mcp') throw new CliError('mcp is not allowed with --root');
  return new PathRule(roots[0]);
}

/** The first positional argument: the command, after the options and their values before it */
function commandOf(args: string[]) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') return args[i + 1];
    if (!arg.startsWith('-')) return arg;
    const option = OPTIONS[arg.slice(2) as keyof typeof OPTIONS];
    if (arg.startsWith('--') && !arg.includes('=') && option?.type === 'string') i++;
  }
  return undefined;
}

/** Runs the command line `args` (without `node` and the script), returns the exit code */
export async function main(args: string[]): Promise<number> {
  let parsed;
  // fmt --write rewrites the files it formats, it takes no file of its own
  const fmtArgs = commandOf(args) === 'fmt'
    ? args.map((a) => (a === '--write' ? '--write=' : a))
    : args;
  try {
    parsed = parseArgs({ args: fmtArgs, options: OPTIONS, allowPositionals: true });
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : error}\n\n${USAGE}`);
    return 1;
  }
  const options = parsed.values as Options;
  const [command, ...rest] = parsed.positionals;
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  if (!command) {
    console.error(USAGE);
    return 1;
  }

  let paths;
  try {
    paths = rootOf(options, command);
  } catch (error) {
    if (!(error instanceof CliError || error instanceof OutsideRootError)) throw error;
    console.error(error.message);
    return 1;
  }

  if (command === 'mcp') return serveMcp(options.nodes ?? nodesDir);

  const cli = new Cli(options, options.nodes ?? nodesDir, paths);
  // the runtime logs the migrations of a graph, a graph without a version gets a warning instead
  const info = console.info;
  console.info = () => {};
  try {
    switch (command) {
      case 'nodes':
        await cli.nodes(rest);
        break;
      case 'probe':
        await cli.probe(rest);
        break;
      case 'docs':
        cli.docs(rest);
        break;
      case 'parts':
        cli.parts(rest);
        break;
      case 'check':
      case 'run':
      case 'render':
      case 'format':
      case 'link':
      case 'compile':
      case 'fmt':
        if (rest.length === 0) throw new CliError(`${command} takes a graph\n\n${USAGE}`);
        await cli[command](rest);
        break;
      case 'print':
        if (rest.length === 0) throw new CliError(`print takes a graph\n\n${USAGE}`);
        await cli.printText(rest);
        break;
      default:
        throw new CliError(`there is no command ${command}\n\n${USAGE}`);
    }
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    console.error(error.message);
    return 1;
  } finally {
    console.info = info;
  }
  return cli.exitCode;
}
