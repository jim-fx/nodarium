// Lets language models write plant graphs once as JSON and once as Nodscript text (#560), with the
// nodarium command line as their tool, and measures how they do. Every run gets the same task in
// a fresh folder, the docs of its format (the JSON section of docs/GRAPHS.md, or
// docs/LANGUAGE.md), the list of `nodarium nodes`, and four tools: write_file, edit_file,
// read_file and nodarium (nodes, check, run, render and probe, under --root of the folder). The
// model talks to an OpenAI-compatible chat API, OpenRouter by default, with the key in the
// environment variable EVAL_API_KEY (no key is ever written to a file).
//
// Usage: pnpm eval-language --out dir [--models a,b] [--modes json,text] [--tasks t,...] [--reps n]
//          [--rounds n] [--budget usd] [--concurrency n] [--temperature t] [--base-url url]
//        pnpm eval-language --out dir --summary
//        pnpm eval-language --grade <task> <file> [--start file]
//        pnpm eval-language --out dir --refs <project> [--render-images] [--rounds 25]
//        pnpm eval-language --out dir --refs <project> --judge <model>
//   --out          the folder of the results: results.jsonl (a line per run), runs/<run>/ with
//                  the files and the transcript of every run, renders/<run>.png of its last file.
//                  Runs already in results.jsonl are skipped, so a stopped evaluation goes on
//   --models       OpenRouter model ids, the three cheap ones of #560 by default
//   --modes        json, text or both (default)
//   --tasks        the ids of TASKS below, all by default
//   --reps         how often every model, mode and task runs, 2 by default
//   --rounds       the most model calls of one run, 15 by default
//   --budget       stops starting runs, and stops a run, once the cost of all runs in
//                  results.jsonl reaches this many dollars, 5 by default
//   --concurrency  runs at the same time, 6 by default
//   --temperature  0.2 by default
//   --summary      prints the tables of the results in results.jsonl as Markdown
//   --grade        runs the check of a task on a file, without a model; a task that changes a
//                  plant compares with its start file, --start gives another one
//   --refs         the folder of a project of nodarium-modeller (project.json, description.md,
//                  template.md, refs/*.small.jpg): the one task is then to copy that plant from
//                  its description and photos, which go with the first message, starting from
//                  the template of the project
//   --render-images  sends what render draws back to the model as a picture
//   --judge        scores every render in <out>/renders against the first four photos of --refs
//                  with this vision model, which isn't told how the plant was written; into
//                  judged.jsonl, with its cost in the budget. Its criteria are those of the
//                  common poppy (Papaver rhoeas), it refuses another project. --summary then
//                  adds the table of the scores
//
// A run counts:
//   first_check_ok   the first version of the plant file the model wrote has no errors in check
//   build_round      the model call after which the plant file first checked and built
//   success          the last plant file passes the check of the task
//   tokens_in, tokens_out, cost (from the usage of the API), ms
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { inflateSync } from 'node:zlib';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TSX = join(repo, 'node_modules', '.bin', 'tsx');
const CLI = join(repo, 'packages', 'cli', 'src', 'cli.ts');
const TEMPLATES = join(repo, 'packages', 'runtime', 'templates');

const DEFAULT_MODELS = [
  'z-ai/glm-5.3-flash',
  'qwen/qwen3.8-flash',
  'deepseek/deepseek-v4.1-flash-1017'
];

type Mode = 'json' | 'text';

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string' },
    models: { type: 'string', default: DEFAULT_MODELS.join(',') },
    modes: { type: 'string', default: 'json,text' },
    tasks: { type: 'string' },
    reps: { type: 'string', default: '2' },
    rounds: { type: 'string', default: '15' },
    budget: { type: 'string', default: '5' },
    concurrency: { type: 'string', default: '6' },
    temperature: { type: 'string', default: '0.2' },
    'base-url': { type: 'string', default: 'https://openrouter.ai/api/v1' },
    summary: { type: 'boolean', default: false },
    grade: { type: 'boolean', default: false },
    start: { type: 'string' },
    refs: { type: 'string' },
    'render-images': { type: 'boolean', default: false },
    judge: { type: 'string' }
  }
});

// ---------------------------------------------------------------------------------------------
// the command line

type CliResult = { code: number; stdout: string; stderr: string };

function cli(dir: string, args: string[], timeout = 120_000): Promise<CliResult> {
  return new Promise((done) => {
    execFile(
      TSX,
      [CLI, ...args, '--root', dir],
      { cwd: dir, timeout, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
        done({ code, stdout, stderr: error?.killed ? `${stderr}\n(timed out)` : stderr });
      }
    );
  });
}

function parseJson<T>(text: string): T | undefined {
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

type Issue = { severity: string; message: string; line?: number; column?: number; code?: string };
type CheckResult = { ok: boolean; issues: Issue[] };
type Stats = { min: number; max: number; mean: number };
type RunResult = {
  instances: number;
  height: number;
  width: number;
  instancers?: { count: number }[];
};
type ProbeData = {
  paths?: { depth: number; count: number; length: Stats }[];
  instances?: { count: number }[];
};

async function checkFile(dir: string, file: string) {
  const result = await cli(dir, ['check', file, '--json']);
  const parsed = parseJson<CheckResult & { error?: string }>(result.stdout);
  // a file that doesn't load has an error and no issues
  if (parsed?.issues) return parsed;
  if (parsed?.error) return { ok: false, issues: [{ severity: 'error', message: parsed.error }] };
  return {
    ok: false,
    issues: [{ severity: 'error', message: (result.stderr || result.stdout).trim() }]
  };
}

async function runFile(dir: string, file: string, seed = 1) {
  const result = await cli(dir, ['run', file, '--json', '--seed', String(seed)]);
  return result.code === 0 ? parseJson<RunResult>(result.stdout) : undefined;
}

/** The JSON graph of a plant file, compiled when it is a text */
async function graphOf(dir: string, file: string) {
  if (file.endsWith('.json')) return parseJson<Graph>(await readFile(join(dir, file), 'utf8'));
  const result = await cli(dir, ['compile', file]);
  return result.code === 0 ? parseJson<Graph>(result.stdout) : undefined;
}

type Graph = {
  // a model's file may lack either
  nodes?: { id: number; type: string; props?: Record<string, unknown> }[];
  edges?: [number, number, number, string][];
};

/** The paths and instances that go into the to_geometry nodes of the graph */
async function outputPaths(dir: string, file: string, seed = 1) {
  const graph = await graphOf(dir, file);
  if (!graph) return undefined;
  const json = 'graded.json';
  await writeFile(join(dir, json), JSON.stringify(graph));
  const toGeometry = new Set(
    (graph.nodes ?? []).filter((n) => n.type?.endsWith('/to_geometry')).map((n) => n.id)
  );
  const sources = (graph.edges ?? []).filter((e) => toGeometry.has(e[2])).map((e) => e[0]);
  const paths: NonNullable<ProbeData['paths']> = [];
  const instances: NonNullable<ProbeData['instances']> = [];
  for (const source of new Set(sources)) {
    const result = await cli(dir, [
      'probe',
      json,
      String(source),
      '--json',
      '--seed',
      String(seed)
    ]);
    const probe = parseJson<{ outputs: { data?: ProbeData }[] }>(result.stdout);
    for (const output of probe?.outputs ?? []) {
      paths.push(...(output.data?.paths ?? []));
      instances.push(...(output.data?.instances ?? []));
    }
  }
  await rm(join(dir, json));
  return { paths, instances };
}

// ---------------------------------------------------------------------------------------------
// the renders, read back to look at their colours

function decodePng(png: Buffer) {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const data: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    if (png.toString('ascii', at + 4, at + 8) === 'IDAT') {
      data.push(png.subarray(at + 8, at + 8 + length));
    }
    at += length + 12;
  }
  const rows = inflateSync(Buffer.concat(data));
  const pixels = Buffer.alloc(width * height * 3);
  // the renderer writes RGB rows with filter 0
  for (let y = 0; y < height; y++) {
    rows.copy(pixels, y * width * 3, y * (width * 3 + 1) + 1, (y + 1) * (width * 3 + 1));
  }
  return { width, height, pixels };
}

/** The share of the pixels of the plant (not the background) that are red */
async function redShare(dir: string, file: string) {
  const result = await cli(dir, [
    'render',
    file,
    '--out',
    'grade',
    '--name',
    'colors',
    '--size',
    '256'
  ]);
  if (result.code !== 0) return undefined;
  const { width, height, pixels } = decodePng(await readFile(join(dir, 'grade', 'colors.png')));
  const background = [pixels[0], pixels[1], pixels[2]];
  let plant = 0;
  let red = 0;
  for (let i = 0; i < width * height * 3; i += 3) {
    const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
    if (
      Math.abs(r - background[0]) + Math.abs(g - background[1]) + Math.abs(b - background[2]) < 12
    ) {
      continue;
    }
    plant++;
    if (r > 1.5 * g && r > 1.5 * b && r > 30) red++;
  }
  await rm(join(dir, 'grade'), { recursive: true });
  return plant === 0 ? 0 : red / plant;
}

// ---------------------------------------------------------------------------------------------
// the tasks

type Grade = { pass: boolean; note: string };
type Task = {
  id: string;
  prompt: string;
  /** a template the run starts from, given in the format of the run */
  start?: string;
  /** pictures that go with the task */
  images?: string[];
  grade: (dir: string, file: string, start?: string) => Promise<Grade>;
};

const SEEDS = [1, 2, 3];

async function meanOverSeeds(dir: string, file: string, of: (run: RunResult) => number) {
  let sum = 0;
  for (const seed of SEEDS) {
    const run = await runFile(dir, file, seed);
    if (!run) return undefined;
    sum += of(run);
  }
  return sum / SEEDS.length;
}

async function meanStemLength(dir: string, file: string) {
  let sum = 0;
  for (const seed of SEEDS) {
    const result = await outputPaths(dir, file, seed);
    const depths = result?.paths ?? [];
    if (depths.length === 0) return undefined;
    const lowest = depths.reduce((a, b) => (b.depth < a.depth ? b : a));
    sum += lowest.length.mean;
  }
  return sum / SEEDS.length;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

const TASKS: Task[] = [
  {
    id: 'fern',
    prompt:
      'Make a fern: 12 fronds that rise from one point and arch outward, each frond with small leaflets along both sides.',
    async grade(dir, file) {
      const result = await outputPaths(dir, file);
      const run = await runFile(dir, file);
      if (!result || !run) return { pass: false, note: 'does not build' };
      const counts = result.paths.map((p) => `${p.count} at depth ${p.depth}`).join(', ');
      const twelve = result.paths.some((p) => p.count === 12);
      return {
        pass: twelve && run.instances >= 24,
        note: `paths ${counts || 'none'}, ${run.instances} instances`
      };
    }
  },
  {
    id: 'rosette',
    prompt:
      'Make a plant with a rosette of exactly 8 leaves at its base and one flower stalk, about 40 cm tall, with a flower at its top.',
    async grade(dir, file) {
      const run = await runFile(dir, file);
      if (!run) return { pass: false, note: 'does not build' };
      const counts = (run.instancers ?? []).map((i) => i.count);
      const pass = counts.includes(8) && counts.length >= 2 && run.height >= 0.2
        && run.height <= 0.8;
      return {
        pass,
        note: `instancers ${counts.join(', ') || 'none'}, height ${round2(run.height)} m`
      };
    }
  },
  {
    id: 'tree',
    prompt:
      'Make a small tree about 2 m tall: a trunk with three levels of branches (branches on the trunk, smaller branches on those, and twigs on the smaller branches). It needs no leaves.',
    async grade(dir, file) {
      const result = await outputPaths(dir, file);
      const run = await runFile(dir, file);
      if (!result || !run) return { pass: false, note: 'does not build' };
      const depths = new Set(result.paths.map((p) => p.depth));
      const pass = depths.size >= 4 && run.height >= 1 && run.height <= 4;
      return { pass, note: `${depths.size} path depths, height ${round2(run.height)} m` };
    }
  },
  {
    id: 'longer',
    start: 'default-plant',
    prompt: 'Make the main stems of this plant about twice as long. Keep everything else as it is.',
    async grade(dir, file, start) {
      const after = await meanStemLength(dir, file);
      const before = start ? await meanStemLength(dir, start) : undefined;
      if (after === undefined || before === undefined) {
        return { pass: false, note: 'does not build' };
      }
      const ratio = after / before;
      return { pass: ratio >= 1.6 && ratio <= 2.6, note: `stems ${round2(ratio)}× as long` };
    }
  },
  {
    id: 'leaves',
    start: 'default-plant',
    prompt: 'Give this plant twice as many leaves. Keep everything else as it is.',
    async grade(dir, file, start) {
      const after = await meanOverSeeds(dir, file, (r) => r.instances);
      const before = start ? await meanOverSeeds(dir, start, (r) => r.instances) : undefined;
      if (after === undefined || before === undefined) {
        return { pass: false, note: 'does not build' };
      }
      const ratio = after / before;
      return { pass: ratio >= 1.6 && ratio <= 2.6, note: `${round2(ratio)}× the leaves` };
    }
  },
  {
    id: 'red',
    start: 'default-plant',
    prompt: 'Make the leaves of this plant dark red. Keep everything else as it is.',
    async grade(dir, file, start) {
      const share = await redShare(dir, file);
      const after = await runFile(dir, file);
      const before = start ? await runFile(dir, start) : undefined;
      if (share === undefined || !after || !before) return { pass: false, note: 'does not build' };
      const ratio = after.instances / before.instances;
      return {
        pass: share >= 0.3 && ratio > 0.8 && ratio < 1.25,
        note: `${Math.round(share * 100)} % red, ${round2(ratio)}× the leaves`
      };
    }
  }
];

type Project = {
  title: string;
  template: string;
  taxon?: { name: string };
  references: { modelFile?: string; attribution?: string }[];
};

/** The task to copy the plant of a project of nodarium-modeller */
async function referenceTask(dir: string): Promise<Task> {
  const project = JSON.parse(await readFile(join(dir, 'project.json'), 'utf8')) as Project;
  const description = await readFile(join(dir, 'description.md'), 'utf8');
  const template = await readFile(join(dir, 'template.md'), 'utf8');
  const name = project.taxon ? `${project.title} (${project.taxon.name})` : project.title;
  return {
    id: 'copy',
    start: project.template,
    images: project.references.flatMap((
      r
    ) => (r.modelFile ? [join(dir, 'refs', r.modelFile)] : [])),
    prompt:
      `Copy this plant, ${name}, as closely as you can: the photos show it, and this is its description.\n\n${description}\n\nThe file is the template ${project.template}, start from it and change it into the ${project.title}. This is how the template is built:\n\n${template}`,
    async grade(dir, file) {
      const run = await runFile(dir, file);
      if (!run) return { pass: false, note: 'does not build' };
      return { pass: true, note: `${round2(run.height)} m high, ${run.instances} instances` };
    }
  };
}

const imagePart = async (path: string) => ({
  type: 'image_url',
  image_url: {
    url: `data:image/${path.endsWith('.png') ? 'png' : 'jpeg'};base64,${
      (await readFile(path)).toString('base64')
    }`
  }
});

// ---------------------------------------------------------------------------------------------
// what a model gets

async function docsFor(mode: Mode) {
  const graphs = await readFile(join(repo, 'docs', 'GRAPHS.md'), 'utf8');
  // the shapes of a plant hold for both formats, the rest of the intro is about the text
  const shapes = graphs.slice(graphs.indexOf('Every graph ends'), graphs.indexOf('Then the loop'));
  if (mode === 'json') return `${shapes}\n${graphs.slice(graphs.indexOf('## The JSON'))}`;
  return `${shapes}\n${await readFile(join(repo, 'docs', 'LANGUAGE.md'), 'utf8')}`;
}

async function startFile(template: string, mode: Mode) {
  if (mode === 'text') {
    return readFile(join(TEMPLATES, 'source', `${template}.nds`), 'utf8');
  }
  const graph = JSON.parse(await readFile(join(TEMPLATES, `${template}.json`), 'utf8'));
  // positions are only where the editor draws a node, the text has none either
  for (const node of [graph, ...(graph.groups ?? [])].flatMap((g) => g.nodes)) {
    delete node.position;
  }
  return JSON.stringify(graph, null, 2) + '\n';
}

function systemPrompt(mode: Mode, docs: string, nodes: string) {
  const file = mode === 'json' ? 'plant.json' : 'plant.nds';
  const format = mode === 'json' ? 'a JSON graph (a .json file)' : 'Nodscript text (a .nds file)';
  return `You build 3D plants in Nodarium, a node editor for procedural plants. A plant is a graph of nodes, written as ${format}. You work in a folder of your own with four tools: write_file, edit_file and read_file for the files in the folder, and nodarium, the command line of Nodarium with the commands nodes, check, run, render and probe on the files in the folder.

Write the plant into ${file}. Run \`check\` on it and fix every error, then \`run\` or \`render\` it to see its size (${
    options['render-images']
      ? 'render prints the size, and the picture it draws follows as a message'
      : "render saves a picture you can't see and prints the size"
  }). When the plant is done, answer with one short sentence and no tool call.

# The format

${docs}

# The nodes

\`nodarium nodes\` lists every node, \`nodarium nodes <name>\` shows the inputs of a node with their descriptions:

${nodes}`;
}

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Writes a file in the work folder, replacing it when it exists.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'a file name like plant.nds' },
          content: { type: 'string' }
        },
        required: ['path', 'content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Replaces old_text, which must occur exactly once in the file, by new_text.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          old_text: { type: 'string' },
          new_text: { type: 'string' }
        },
        required: ['path', 'old_text', 'new_text']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Reads a file of the work folder.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'nodarium',
      description:
        'Runs the nodarium command line in the work folder and returns what it prints, e.g. ["check", "plant.nds"], ["run", "plant.nds"], ["render", "plant.nds"], ["probe", "plant.nds", "stems"], ["nodes", "stem", "leaf"]. Commands: nodes, check, run, render, probe. Graphs are files of the folder.',
      parameters: {
        type: 'object',
        properties: { args: { type: 'array', items: { type: 'string' } } },
        required: ['args']
      }
    }
  }
];

const COMMANDS = new Set(['nodes', 'check', 'run', 'render', 'probe']);
const FILE_NAME = /^[\w.-]+\.(nds|json|txt)$/;
const MAX_TOOL_OUTPUT = 6000;

function clip(text: string, max = MAX_TOOL_OUTPUT) {
  return text.length > max
    ? `${text.slice(0, max)}\n… (${text.length - max} more characters)`
    : text;
}

async function callTool(dir: string, name: string, rawArgs: string): Promise<string> {
  const args = parseJson<Record<string, unknown>>(rawArgs || '{}');
  if (!args) return `error: the arguments are no valid JSON: ${rawArgs.slice(0, 200)}`;
  const path = typeof args.path === 'string' ? args.path.replace(/^\.\//, '') : '';
  switch (name) {
    case 'write_file': {
      if (!FILE_NAME.test(path)) {
        return 'error: give a plain file name ending in .nds, .json or .txt';
      }
      if (typeof args.content !== 'string') return 'error: content must be a string';
      await writeFile(join(dir, path), args.content);
      return `wrote ${path} (${args.content.length} characters)`;
    }
    case 'edit_file': {
      if (!FILE_NAME.test(path) || !existsSync(join(dir, path))) return `error: no file ${path}`;
      const text = await readFile(join(dir, path), 'utf8');
      const oldText = String(args.old_text ?? '');
      const count = oldText ? text.split(oldText).length - 1 : 0;
      if (count !== 1) {
        return `error: old_text occurs ${count} times in ${path}, it must occur once`;
      }
      await writeFile(join(dir, path), text.replace(oldText, () => String(args.new_text ?? '')));
      return `edited ${path}`;
    }
    case 'read_file': {
      if (!FILE_NAME.test(path) || !existsSync(join(dir, path))) return `error: no file ${path}`;
      // the whole file, the JSON of a template is several times the size of its text
      return clip(await readFile(join(dir, path), 'utf8'), 200_000);
    }
    case 'nodarium': {
      const list = Array.isArray(args.args) ? args.args.map(String) : [];
      if (list[0] === 'nodarium') list.shift();
      const [command, target] = list;
      if (!COMMANDS.has(command)) {
        return 'error: the commands are nodes, check, run, render and probe';
      }
      if (
        command !== 'nodes' && !(target && FILE_NAME.test(target) && existsSync(join(dir, target)))
      ) {
        return `error: ${command} takes a file of the work folder first, like ${command} plant.nds`;
      }
      const rest = list.filter((a, i) =>
        !(a === '--out' || list[i - 1] === '--out' || a === '--root')
      );
      const result = await cli(dir, command === 'render' ? [...rest, '--out', 'renders'] : rest);
      const text = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join('\n');
      return clip(`${text || '(no output)'}\nexit code ${result.code}`);
    }
  }
  return `error: no tool ${name}`;
}

// ---------------------------------------------------------------------------------------------
// one run

type Message = Record<string, unknown> & { role: string };
type ToolCall = { id: string; function: { name: string; arguments: string } };
type Usage = { prompt_tokens?: number; completion_tokens?: number; cost?: number };

type Record_ = {
  id: string;
  model: string;
  mode: Mode;
  task: string;
  rep: number;
  rounds: number;
  writes: { round: number; ok: boolean; builds: boolean; errors: string[] }[];
  first_check_ok: boolean;
  build_round: number | null;
  model_render_round: number | null;
  success: boolean;
  note: string;
  tokens_in: number;
  tokens_out: number;
  cost: number;
  ms: number;
  stop: string;
  /** answers cut off at the token limit */
  cut_off: number;
};

const readIfExists = (path: string) => (existsSync(path) ? readFile(path, 'utf8') : undefined);

class BudgetError extends Error {}

const budget = Number(options.budget);
let spent = 0;

async function chat(model: string, messages: Message[], tools: unknown[] | undefined = TOOLS) {
  const key = process.env.EVAL_API_KEY;
  if (!key) throw new Error('EVAL_API_KEY is not set');
  for (let attempt = 0;; attempt++) {
    if (spent >= budget) throw new BudgetError(`the budget of $${budget} is spent`);
    let failure: string;
    try {
      // the timeout also covers reading the body, an answer that streams for minutes may abort there
      const response = await fetch(`${options['base-url']}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model,
          messages,
          tools,
          temperature: Number(options.temperature),
          max_tokens: 32000,
          usage: { include: true }
        }),
        signal: AbortSignal.timeout(600_000)
      });
      if (response.ok) {
        const body = await response.json();
        if (body.choices?.[0]?.message) {
          return body as { choices: { message: Message; finish_reason: string }[]; usage?: Usage };
        }
        failure = `no answer: ${JSON.stringify(body)}`;
      } else {
        failure = `the API failed: ${response.status} ${await response.text()}`;
      }
    } catch (error) {
      failure = `the API failed: ${(error as Error).message}`;
    }
    if (attempt >= 3) throw new Error(failure.slice(0, 300));
    await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
  }
}

async function runOne(
  out: string,
  model: string,
  mode: Mode,
  task: Task,
  rep: number,
  context: { docs: string; nodes: string }
): Promise<Record_> {
  const id = `${model.replace(/[^\w.-]+/g, '_')}__${mode}__${task.id}__${rep}`;
  const dir = join(out, 'runs', id);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const file = mode === 'json' ? 'plant.json' : 'plant.nds';
  const start = mode === 'json' ? 'start.json' : 'start.nds';
  let prompt = task.prompt;
  // the start the grade compares with is written only after the rounds, out of the model's reach
  const baseline = task.start ? await startFile(task.start, mode) : undefined;
  if (baseline !== undefined) {
    await writeFile(join(dir, file), baseline);
    prompt = `${file} holds a plant. ${task.prompt}`;
  }

  const messages: Message[] = [
    { role: 'system', content: systemPrompt(mode, context.docs, context.nodes) },
    {
      role: 'user',
      content: task.images
        ? [{ type: 'text', text: prompt }, ...(await Promise.all(task.images.map(imagePart)))]
        : prompt
    }
  ];
  const record: Record_ = {
    id,
    model,
    mode,
    task: task.id,
    rep,
    rounds: 0,
    writes: [],
    first_check_ok: false,
    build_round: null,
    model_render_round: null,
    success: false,
    note: '',
    tokens_in: 0,
    tokens_out: 0,
    cost: 0,
    ms: 0,
    stop: 'done',
    cut_off: 0
  };
  const began = Date.now();
  const rounds = Number(options.rounds);
  try {
    for (let round = 1; round <= rounds; round++) {
      const response = await chat(model, messages);
      record.rounds = round;
      record.tokens_in += response.usage?.prompt_tokens ?? 0;
      record.tokens_out += response.usage?.completion_tokens ?? 0;
      record.cost += response.usage?.cost ?? 0;
      spent += response.usage?.cost ?? 0;
      const message = response.choices[0].message;
      messages.push(message);
      const calls = (message.tool_calls as ToolCall[] | undefined) ?? [];
      if (calls.length === 0) {
        // a whole JSON file written in one answer can run into the limit, and a model that
        // reasons long sometimes answers nothing; neither is a plant it calls done
        const empty = !String(message.content ?? '').trim();
        if (response.choices[0].finish_reason !== 'length' && !empty) break;
        if (++record.cut_off > 3) break;
        // providers refuse an assistant message without content in the history
        if (empty) messages.pop();
        messages.push({
          role: 'user',
          content:
            'Your answer was cut off or empty. Go on, and change the file in smaller steps with edit_file.'
        });
        continue;
      }
      const before = await readIfExists(join(dir, file));
      const renders: string[] = [];
      for (const call of calls) {
        // the folder is no business of the model, and its path names the user
        const result = (await callTool(dir, call.function.name, call.function.arguments))
          .replaceAll(dir, '.');
        messages.push({ role: 'tool', tool_call_id: call.id, content: result });
        if (
          call.function.name === 'nodarium' && record.model_render_round === null
          && /"render"/.test(call.function.arguments) && /exit code 0$/.test(result)
        ) {
          record.model_render_round = round;
        }
        const png = /\.\/(renders\/[\w.-]+\.png)/.exec(result)?.[1];
        if (options['render-images'] && png && /exit code 0$/.test(result)) renders.push(png);
      }
      // a tool result carries no picture, the renders follow as a message of their own
      if (renders.length > 0) {
        messages.push({
          role: 'user',
          content: [
            {
              type: 'text',
              text: `What render drew (${renders.join(', ')}): front, side and top view.`
            },
            ...(await Promise.all(renders.map((png) => imagePart(join(dir, png)))))
          ]
        });
      }
      // the file as it is after a round counts, an edit in several steps is one change
      const after = await readIfExists(join(dir, file));
      if (after !== undefined && after !== before) {
        const check = await checkFile(dir, file);
        const builds = check.ok && (await runFile(dir, file)) !== undefined;
        const errors = check.issues.filter((i) => i.severity === 'error').map((i) => i.message)
          .slice(0, 5);
        record.writes.push({ round, ok: check.ok, builds, errors });
        if (builds && record.build_round === null) record.build_round = round;
      }
      if (round === rounds) record.stop = 'rounds';
    }
  } catch (error) {
    record.stop = error instanceof BudgetError ? 'budget' : `error: ${(error as Error).message}`;
  }
  record.ms = Date.now() - began;
  record.first_check_ok = record.writes[0]?.ok ?? false;
  await writeFile(join(dir, 'transcript.json'), JSON.stringify(messages, null, 1));

  if (!existsSync(join(dir, file)) || (task.start && record.writes.length === 0)) {
    record.note = task.start ? 'left the file as it was' : 'wrote no file';
    return record;
  }
  try {
    if (baseline !== undefined) await writeFile(join(dir, start), baseline);
    const grade = await task.grade(dir, file, task.start ? start : undefined);
    record.success = grade.pass;
    record.note = grade.note;
    const render = await cli(dir, [
      'render',
      file,
      '--out',
      'final',
      '--name',
      id,
      '--size',
      '256'
    ]);
    if (render.code === 0) {
      await mkdir(join(out, 'renders'), { recursive: true });
      await copyFile(join(dir, 'final', `${id}.png`), join(out, 'renders', `${id}.png`));
    }
  } catch (error) {
    record.success = false;
    record.note = `grading failed: ${(error as Error).message}`;
  }
  return record;
}

// ---------------------------------------------------------------------------------------------
// the tables

const median = (values: number[]) => {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const percent = (part: number, all: number) => (all ? `${Math.round((100 * part) / all)} %` : '–');
const short = (model: string) => model.split('/').pop()!;

function summary(records: Record_[]) {
  const lines: string[] = [];
  const models = [...new Set(records.map((r) => r.model))];
  const tasks = [...new Set(records.map((r) => r.task))];
  lines.push(
    '| model | mode | runs | first check ok | builds | task passed | median rounds to build | median tokens in / out | cost |',
    '|---|---|---|---|---|---|---|---|---|'
  );
  for (const model of models) {
    for (const mode of ['json', 'text'] as Mode[]) {
      const rs = records.filter((r) => r.model === model && r.mode === mode);
      if (rs.length === 0) continue;
      const built = rs.filter((r) => r.build_round !== null);
      lines.push(
        `| ${short(model)} | ${mode} | ${rs.length} | ${
          percent(rs.filter((r) => r.first_check_ok).length, rs.length)
        } | ${percent(built.length, rs.length)} | ${
          percent(rs.filter((r) => r.success).length, rs.length)
        } | ${built.length ? median(built.map((r) => r.build_round!)) : '–'} | ${
          Math.round(median(rs.map((r) => r.tokens_in)) / 1000)
        }k / ${Math.round(median(rs.map((r) => r.tokens_out)) / 100) / 10}k | $${
          rs.reduce((s, r) => s + r.cost, 0).toFixed(3)
        } |`
      );
    }
  }
  lines.push(
    '',
    '| task | mode | runs | first check ok | builds | task passed | median rounds to build |',
    '|---|---|---|---|---|---|---|'
  );
  for (const task of tasks) {
    for (const mode of ['json', 'text'] as Mode[]) {
      const rs = records.filter((r) => r.task === task && r.mode === mode);
      if (rs.length === 0) continue;
      const built = rs.filter((r) => r.build_round !== null);
      lines.push(
        `| ${task} | ${mode} | ${rs.length} | ${
          percent(rs.filter((r) => r.first_check_ok).length, rs.length)
        } | ${percent(built.length, rs.length)} | ${
          percent(rs.filter((r) => r.success).length, rs.length)
        } | ${built.length ? median(built.map((r) => r.build_round!)) : '–'} |`
      );
    }
  }
  const total = records.reduce((s, r) => s + r.cost, 0);
  lines.push('', `${records.length} runs, $${total.toFixed(3)} in all.`);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------
// the judge

const CRITERIA = ['likeness', 'flower', 'buds', 'stem', 'leaves', 'proportions'] as const;
type Judged = {
  id: string;
  scores: Record<(typeof CRITERIA)[number], number>;
  why: string;
  cost: number;
};

// The criteria are those of the common poppy, the one project #560 judged. Another plant needs
// criteria of its own, so --judge refuses any other project.
const JUDGED_SPECIES = 'Papaver rhoeas';

const JUDGE_PROMPT =
  `The first pictures are photos of a plant. The last picture is a render of a 3D model of it: front, side and top view, side by side, on a plain background. Score how well the model copies the plant, each from 1 (not at all) to 5 (very well):

- likeness: the overall likeness of the model to the plant of the photos
- flower: flowers with four broad red petals and a dark spot at the base of each
- buds: buds, nodding on their stalks
- stem: thin, upright, branched stems, hairy
- leaves: the shape of the leaves and their lobes
- proportions: height, the share of stems, leaves and flowers

Judge only what the render shows. Answer with JSON alone: {"likeness": n, "flower": n, "buds": n, "stem": n, "leaves": n, "proportions": n, "why": "one sentence"}`;

async function judgeRenders(out: string, model: string, task: Task) {
  const done = new Set((await readJudged(out)).map((j) => j.id));
  // four photos show the plant well enough, every one more is paid again for every render
  const photos = await Promise.all((task.images ?? []).slice(0, 4).map(imagePart));
  for (const file of (await readdir(join(out, 'renders'))).filter((f) => f.endsWith('.png'))) {
    const id = file.slice(0, -4);
    if (done.has(id)) continue;
    const content = [
      { type: 'text', text: JUDGE_PROMPT },
      ...photos,
      await imagePart(join(out, 'renders', file))
    ];
    const response = await chat(model, [{ role: 'user', content }], undefined);
    spent += response.usage?.cost ?? 0;
    const text = String(response.choices[0].message.content ?? '');
    const answer = parseJson<Record<string, unknown>>(/\{[\s\S]*\}/.exec(text)?.[0] ?? '');
    if (!answer) {
      console.error(`${id}: the judge answered no JSON: ${text.slice(0, 200)}`);
      continue;
    }
    const scores = Object.fromEntries(
      CRITERIA.map((c) => [c, Number(answer[c])])
    ) as Judged['scores'];
    const line: Judged = {
      id,
      scores,
      why: String(answer.why ?? ''),
      cost: response.usage?.cost ?? 0
    };
    await appendFile(join(out, 'judged.jsonl'), JSON.stringify(line) + '\n');
    console.log(
      `${id}: ${CRITERIA.map((c) => `${c} ${scores[c]}`).join(', ')}, total $${spent.toFixed(3)}`
    );
  }
}

function judgeSummary(records: Record_[], judged: Judged[]) {
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  const spread = (v: number[]) => Math.sqrt(mean(v.map((x) => (x - mean(v)) ** 2)));
  const cell = (v: number[]) => `${mean(v).toFixed(1)} ± ${spread(v).toFixed(1)}`;
  const lines = [
    `| model | mode | judged | ${CRITERIA.join(' | ')} | mean of all |`,
    `|---|---|---|${CRITERIA.map(() => '---|').join('')}---|`
  ];
  for (const group of new Set(records.map((r) => `${r.model} ${r.mode}`))) {
    const ids = new Set(records.filter((r) => `${r.model} ${r.mode}` === group).map((r) => r.id));
    const js = judged.filter((j) => ids.has(j.id));
    if (js.length === 0) continue;
    const [model, mode] = group.split(' ');
    lines.push(
      `| ${short(model)} | ${mode} | ${js.length} | ${
        CRITERIA.map((c) => cell(js.map((j) => j.scores[c]))).join(' | ')
      } | ${cell(js.map((j) => mean(CRITERIA.map((c) => j.scores[c]))))} |`
    );
  }
  // renders of no run, like the result of the modeller to compare with
  for (const j of judged.filter((j) => !records.some((r) => r.id === j.id))) {
    lines.push(
      `| ${j.id} | | 1 | ${CRITERIA.map((c) => j.scores[c]).join(' | ')} | ${
        mean(CRITERIA.map((c) => j.scores[c])).toFixed(1)
      } |`
    );
  }
  lines.push('', `The judge cost $${judged.reduce((s, j) => s + j.cost, 0).toFixed(3)}.`);
  return lines.join('\n');
}

async function readJudged(out: string) {
  const path = join(out, 'judged.jsonl');
  if (!existsSync(path)) return [];
  return (await readFile(path, 'utf8')).split('\n').filter(Boolean).map((l) =>
    JSON.parse(l) as Judged
  );
}

/** A run stopped by the budget or an error didn't finish: a resume runs it again */
function finished(record: Record_) {
  return record.stop !== 'budget' && !record.stop?.startsWith('error:');
}

/** The finished runs in results.jsonl, or all of them, for their cost, when `all` */
async function readRecords(out: string, all = false): Promise<Record_[]> {
  const path = join(out, 'results.jsonl');
  if (!existsSync(path)) return [];
  if (!all) return (await readRecords(out, true)).filter(finished);
  return (await readFile(path, 'utf8')).split('\n').filter(Boolean).map((l) =>
    JSON.parse(l) as Record_
  );
}

// ---------------------------------------------------------------------------------------------

async function main() {
  if (options.grade) {
    const [taskId, file] = positionals;
    const task = TASKS.find((t) => t.id === taskId);
    if (!task || !file) {
      throw new Error('Usage: pnpm eval-language --grade <task> <file> [--start file]');
    }
    const dir = dirname(resolve(file));
    let start = options.start ? basename(options.start) : undefined;
    if (task.start && !start) {
      const mode: Mode = file.endsWith('.json') ? 'json' : 'text';
      start = `start.${mode === 'json' ? 'json' : 'nds'}`;
      await writeFile(join(dir, start), await startFile(task.start, mode));
    }
    console.log(await task.grade(dir, basename(file), start));
    return;
  }
  if (!existsSync(join(repo, 'packages', 'runtime', 'nodes'))) {
    throw new Error('the CLI needs the nodes of the runtime: pnpm -C packages/runtime build');
  }
  if (!options.out) throw new Error('--out is needed');
  const out = resolve(options.out);
  await mkdir(out, { recursive: true });
  const judged = await readJudged(out);
  if (options.summary) {
    console.log(summary(await readRecords(out)));
    if (judged.length > 0) console.log(`\n${judgeSummary(await readRecords(out), judged)}`);
    return;
  }

  const done = new Set((await readRecords(out)).map((r) => r.id));
  spent = (await readRecords(out, true)).reduce((s, r) => s + r.cost, 0)
    + judged.reduce((s, j) => s + j.cost, 0);
  const reference = options.refs ? await referenceTask(resolve(options.refs)) : undefined;
  if (options.judge) {
    if (!reference) throw new Error('--judge needs the photos of --refs');
    const project = JSON.parse(
      await readFile(join(resolve(options.refs!), 'project.json'), 'utf8')
    );
    if (project.taxon?.name !== JUDGED_SPECIES) {
      throw new Error(
        `the criteria of --judge are those of ${JUDGED_SPECIES}, not of ${project.title}`
      );
    }
    await judgeRenders(out, options.judge, reference);
    return;
  }
  const nodes = (await cli(out, ['nodes'])).stdout;
  const docs = { json: await docsFor('json'), text: await docsFor('text') };
  const models = options.models.split(',');
  const modes = options.modes.split(',') as Mode[];
  const tasks = reference
    ? [reference]
    : options.tasks
    ? TASKS.filter((t) => options.tasks!.split(',').includes(t.id))
    : TASKS;

  const jobs: (() => Promise<void>)[] = [];
  // the first repetition of everything before the second, so a spent budget leaves whole sets
  for (let rep = 1; rep <= Number(options.reps); rep++) {
    for (const task of tasks) {
      for (const model of models) {
        for (const mode of modes) {
          const id = `${model.replace(/[^\w.-]+/g, '_')}__${mode}__${task.id}__${rep}`;
          if (done.has(id)) continue;
          jobs.push(async () => {
            if (spent >= budget) return;
            let record: Record_;
            try {
              record = await runOne(out, model, mode, task, rep, { docs: docs[mode], nodes });
            } catch (error) {
              console.error(`${id}: ${(error as Error).message}`);
              return;
            }
            // a run stopped at the budget is written too, so its cost stays in the ledger
            await appendFile(join(out, 'results.jsonl'), JSON.stringify(record) + '\n');
            if (record.stop === 'budget') return;
            console.log(
              `${id}: ${record.success ? 'pass' : 'fail'} (${record.note}), first check ${
                record.first_check_ok ? 'ok' : 'failed'
              }, built in round ${record.build_round ?? '–'}, ${record.rounds} rounds, $${
                record.cost.toFixed(4)
              }, total $${spent.toFixed(3)}`
            );
          });
        }
      }
    }
  }
  const queue = [...jobs];
  await Promise.all(
    Array.from({ length: Number(options.concurrency) }, async () => {
      while (queue.length > 0) await queue.shift()!();
    })
  );
  console.log(`\n${summary(await readRecords(out))}`);
}

await main();
