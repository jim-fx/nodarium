import { CURRENT_GRAPH_VERSION } from '@nodarium/runtime';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stringifyGraph } from './graph-commands';
import { main } from './main';

const nodesDir = fileURLToPath(new URL('../../../app/static/nodes', import.meta.url));

// --root takes no --nodes, the nodes of the package are those of the app here
vi.mock('@nodarium/runtime/node', async (importOriginal) => {
  const { fileURLToPath } = await import('node:url');
  return {
    ...(await importOriginal<object>()),
    nodesDir: fileURLToPath(new URL('../../../app/static/nodes/', import.meta.url))
  };
});

// a stem with noise, written by hand: no positions
const handWritten = {
  version: CURRENT_GRAPH_VERSION,
  nodes: [
    { id: 1, type: 'max/plantarium/stem', props: { length: 0.5, thickness: 0.02 } },
    { id: 2, type: 'max/plantarium/noise', props: { strength: 0.01 } },
    { id: 3, type: 'max/core/output' },
    { id: 7, type: 'max/plantarium/to_geometry' }
  ],
  edges: [[1, 0, 2, 'plant'], [2, 0, 7, 'input'], [7, 0, 3, 'input']]
};

let dir: string;
let stdout: string[];
let stderr: string[];

async function run(...args: string[]) {
  stdout = [];
  stderr = [];
  const code = await main([...args, '--nodes', nodesDir]);
  return { code, out: stdout.join('\n'), err: stderr.join('\n') };
}

/** The command as it runs in a folder under `--root`, without --nodes */
async function inRoot(...args: string[]) {
  stdout = [];
  stderr = [];
  const code = await main(['--root', dir, ...args]);
  return { code, out: stdout.join('\n'), err: stderr.join('\n') };
}

/** The width and height of a PNG */
function pngSize(path: string) {
  const png = readFileSync(path);
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
}

async function file(name: string, content: unknown) {
  const path = join(dir, name);
  await writeFile(path, JSON.stringify(content));
  return path;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'nodarium-cli-'));
  vi.spyOn(console, 'log').mockImplementation((...args) => void stdout.push(args.join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...args) => void stderr.push(args.join(' ')));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true });
});

describe('nodarium', () => {
  it('prints its usage and exits with 1 without a command', async () => {
    expect((await run()).code).toBe(1);
    expect((await run('grow', 'fern')).code).toBe(1);
    expect(stderr.join()).toContain('there is no command grow');
  });

  it('lists the nodes and shows one with its inputs', async () => {
    const list = await run('nodes');
    expect(list.code).toBe(0);
    expect(list.out).toContain(
      'noise(plant: path, scale: float = 1, strength: float = 0.5, seed: seed, …) -> path\n'
        + '  max/plantarium/noise: Bends paths with smooth noise'
    );
    const headings = list.out.split('\n').filter((line) => line.startsWith('# '));
    expect(headings.map((line) => line.split(':')[0])).toEqual([
      '# core',
      '# plantarium',
      '# myzel'
    ]);

    const stem = await run('nodes', 'stem');
    expect(stem.out.split('\n')[0]).toBe('// max/plantarium/stem: Creates a stem');
    expect(stem.out).toContain(
      '  // The amount of stems to produce\n  amount: integer = 1 in 1..1000,'
    );
    expect(stem.out).toContain('  thickness: float = 20cm,\n');
    expect(stem.out).toContain('  taper: float = 1 in 0..1, // hidden\n');
    expect(stem.out).toMatch(/\) -> path$/);

    const meshes = JSON.parse((await run('nodes', '--type', 'geometry', '--json')).out);
    expect(meshes.map((n: { id: string }) => n.id)).toContain('max/myzel/hyphae_to_mesh');
    expect(meshes.find((n: { id: string }) => n.id === 'max/core/output')).toMatchObject({
      system: 'core',
      name: 'output',
      signature: 'output(input: geometry)'
    });

    expect((await run('nodes', 'stme')).code).toBe(1);
  });

  it('checks a graph, exits with 1 on an error and names all issues', async () => {
    expect(await run('check', 'fern')).toMatchObject({ code: 0, out: 'fern: no issues' });

    const broken = await file('broken.json', {
      ...handWritten,
      nodes: [{ id: 1, type: 'max/plantarium/stem', props: { lenght: 2 } }, handWritten.nodes[2]],
      edges: [[1, 0, 3, 'input']]
    });
    const { code, out } = await run('check', broken);
    expect(code).toBe(1);
    expect(out).toContain('broken: error unknown-prop: stem#1 has no input "lenght"');

    const json = JSON.parse((await run('check', broken, '--json')).out);
    expect(json).toMatchObject({ name: 'broken', ok: false });
    expect(json.issues[0].suggestion).toBe('length');
  });

  it('prints a graph as text and compiles the text to the same graph', async () => {
    const printed = await run('print', 'fern');
    expect(printed.code).toBe(0);
    expect(printed.out).toMatch(/^nodarium \d+\n/);
    expect(printed.out).toContain('output(to_geometry(leaflets))');

    const text = join(dir, 'fern.nds');
    expect((await run('print', 'fern', '--write', text)).out).toBe(`fern: wrote ${text}`);
    expect(await readFile(text, 'utf8')).toBe(`${printed.out}\n`);
    expect((await run('print', 'fern', '--write', text)).code).toBe(1);

    const json = join(dir, 'fern.json');
    expect(await run('compile', text, '--write', json)).toMatchObject({ code: 0 });
    expect((await run('check', json)).out).toBe('fern: no issues');
    expect((await run('print', json)).out).toBe(printed.out);
    expect((await run('print', 'fern', '--set', 'resolution.curve=16')).out).toContain(
      'resolution.curve: 16'
    );

    expect((await run('compile', json)).err).toContain('compile takes a text');
    const groups = await run('print', 'porcini');
    expect(groups.code).toBe(0);
    expect(groups.out).toMatch(/^group Stipe\(/m);
  });

  it('formats a text, rewrites it with --write and reports it with --check', async () => {
    const plant = join(dir, 'plant.nds');
    await writeFile(
      plant,
      'nodarium 19\n// stems\nlet s=stem( length:40cm )|>gravity()\noutput(to_geometry(s))'
    );
    const formatted = 'nodarium 19\n\n// stems\nlet s = stem(length: 40cm) |> gravity()\n'
      + 'output(to_geometry(s))';
    expect(await run('fmt', plant)).toMatchObject({ code: 0, out: formatted });
    expect(await run('fmt', plant, '--check')).toMatchObject({
      code: 1,
      out: `${plant}: not formatted`
    });
    expect((await run('fmt', plant, '--write')).out).toBe(`${plant}: formatted`);
    expect(await readFile(plant, 'utf8')).toBe(`${formatted}\n`);
    expect((await run('fmt', plant, '--check')).code).toBe(0);

    // --write takes no file also with an option before the command
    await writeFile(plant, 'nodarium 19\nlet s=stem()\noutput(to_geometry(s))');
    expect(await inRoot('fmt', 'plant.nds', '--write')).toMatchObject({
      code: 0,
      out: 'plant.nds: formatted'
    });
    expect(await readFile(plant, 'utf8')).toBe(
      'nodarium 19\n\nlet s = stem()\noutput(to_geometry(s))\n'
    );

    await writeFile(plant, 'nodarium 19\nlet s = stem(\n');
    const broken = await run('fmt', plant, '--write');
    expect(broken.code).toBe(1);
    expect(broken.err).toContain(`${plant}:2:9: error syntax`);
    expect(await readFile(plant, 'utf8')).toBe('nodarium 19\nlet s = stem(\n');
  });

  it('checks, runs and renders a graph written as text, its mistakes at their line', async () => {
    const text = 'nodarium 19\nlet stems = stem(length: 50cm, thickness: 2cm)\n'
      + '  |> noise(strength: 0.01)\noutput(to_geometry(stems))\n';
    const plant = join(dir, 'plant.nds');
    await writeFile(plant, text);
    expect(await run('check', plant)).toMatchObject({ code: 0, out: 'plant: no issues' });
    const summary = JSON.parse((await run('run', plant, '--json')).out);
    expect(summary.height).toBeCloseTo(0.5, 1);
    const printed = JSON.parse((await run('run', plant, '--print-graph')).out);
    expect(printed.nodes.map((n: { type: string }) => n.type).sort()).toEqual([
      'max/core/output',
      'max/plantarium/noise',
      'max/plantarium/stem',
      'max/plantarium/to_geometry'
    ]);

    await writeFile(plant, text.replace('strength', 'strenght'));
    const { code, out } = await run('check', plant);
    expect(code).toBe(1);
    expect(out).toBe(
      'plant:3:12: error unknown-input: noise has no input strenght, did you mean "strength"?'
    );
  });

  it('sets the inputs of a text by the names of its bindings', async () => {
    const text =
      'nodarium 19\nlet stems = stem(length: 50cm, thickness: 2cm, amount: random_int(2, 3))\n'
      + '  |> noise(strength: 0.01)\n  |> gravity(strength: 0.1)\noutput(to_geometry(stems))\n';
    const plant = join(dir, 'named.nds');
    await writeFile(plant, text);
    const printed = (...sets: string[]) =>
      run('run', plant, '--print-graph', ...sets.flatMap((s) => ['--set', s]));
    const graph = JSON.parse(
      (await printed('stems.length=0.2', 'stems.amount=4', 'resolution.curve=8')).out
    );
    const stem = graph.nodes.find((n: { type: string }) => n.type === 'max/plantarium/stem');
    expect(stem.props).toMatchObject({ length: 0.2, amount: 4 });
    expect(graph.settings['resolution.curve']).toBe(8);
    expect(graph.settings['stems.length']).toBeUndefined();
    expect(stderr.join('\n')).toContain(
      'named: --set stems.amount replaces the edge from random_int (stems: stem, amount)'
    );
    expect(stderr.join('\n')).not.toContain('unreachable-node');

    const gravity = graph.nodes.find((n: { type: string }) => n.type === 'max/plantarium/gravity');
    expect(
      JSON.parse((await printed(`${gravity.id}.strength=0.5`)).out).nodes
        .find((n: { id: number }) => n.id === gravity.id).props.strength
    ).toBe(0.5);

    const twice = await printed('stems.strength=0.5');
    expect(twice.code).toBe(1);
    expect(twice.err).toContain('stems: noise.strength');
    const noise = JSON.parse((await printed('stems<.strength=0.5')).out).nodes
      .find((n: { type: string }) => n.type === 'max/plantarium/noise');
    expect(noise.props.strength).toBe(0.5);
    expect((await printed('stems.lenght=1')).err).toContain(
      'stems (stems: stem, then stems: noise, then gravity) has no input lenght'
    );
  });

  it('warns of a node that led nowhere before --set, not of one the --set cut off', async () => {
    const plant = join(dir, 'unused.nds');
    await writeFile(
      plant,
      'nodarium 19\nlet unused = random(0, 1)\n'
        + 'let stems = stem(length: 50cm, thickness: 2cm, amount: random_int(2, 3))\n'
        + 'output(to_geometry(stems))\n'
    );
    const { code, err } = await run('run', plant, '--print-graph', '--set', 'stems.amount=4');
    expect(code).toBe(0);
    expect(err).toContain('unreachable-node: random (unused) doesn');
    expect(err).not.toContain('unreachable-node: random_int');
  });

  it('sets the inputs of a node bound to several names and of a group node', async () => {
    const plant = join(dir, 'tuple.nds');
    await writeFile(
      plant,
      'nodarium 19\n\ngroup Stipe(age: float = 1 in 0..1, places: points) '
        + '-> (stipe: path, strands: path) {\n'
        + '  let stipe = places |> stem(length: 10cm * age, thickness: 1cm)\n'
        + '  return (stipe, stipe |> strands(amount: 8))\n}\n\n'
        + 'let (stipe, strands) = Stipe(age: 0.5, places: spiral(amount: 3).points)\n'
        + 'output(to_geometry(join(stipe, strands)))\n'
    );
    const printed = (set: string) => run('run', plant, '--print-graph', '--set', set);
    const instanceOf = (out: string) =>
      JSON.parse(out).nodes.find((n: { type: string }) => n.type === '__internal/group/instance');
    expect(instanceOf((await printed('stipe.age=0.9')).out).props.age).toBe(0.9);
    expect(instanceOf((await printed('strands.age=0.2')).out).props.age).toBe(0.2);
    const wrong = await printed('stipe.agee=1');
    expect(wrong.code).toBe(1);
    expect(wrong.err).toContain('stipe (Stipe) has no input agee');
  });

  it('runs a graph without positions and prints its size', async () => {
    const graph = await file('hand.json', handWritten);
    const { code, out } = await run('run', graph, '--json', '--timings');
    expect(code).toBe(0);
    const summary = JSON.parse(out);
    expect(summary.faces).toBeGreaterThan(0);
    expect(summary.height).toBeCloseTo(0.5, 1);
    expect(summary.nodes.map((n: { type: string }) => n.type)).toContain('max/plantarium/noise');
    expect(summary.nodes.every((n: { bytes: number }) => n.bytes > 0)).toBe(true);
  });

  it('changes settings and inputs with --set', async () => {
    const graph = await file('hand.json', handWritten);
    const short = JSON.parse((await run('run', graph, '--json', '--set', '1.length=0.2')).out);
    expect(short.height).toBeCloseTo(0.2, 1);
    expect((await run('run', graph, '--set', '9.length=1')).code).toBe(1);
  });

  it('sets a list with --set, in place of an edge into the input', async () => {
    const graph = await file('curved.json', {
      ...handWritten,
      nodes: [
        ...handWritten.nodes,
        { id: 4, type: 'max/core/curve', props: { max: 0.5 } },
        { id: 5, type: 'max/core/random', props: { min: 0.1, max: 0.2 } }
      ],
      edges: [...handWritten.edges, [4, 0, 1, 'length'], [5, 0, 4, 'value']]
    });
    const printed = await run('run', graph, '--print-graph', '--set', '4.curve=0,1,1,1');
    expect(printed.code).toBe(0);
    expect(JSON.parse(printed.out).nodes.find((n: { id: number }) => n.id === 4).props.curve)
      .toEqual([0, 1, 1, 1]);
    const set = await run('run', graph, '--json', '--set', '1.length=0.2');
    expect(set.err).toContain('curved: --set 1.length replaces the edge from curve#4');
    expect(JSON.parse(set.out).height).toBeCloseTo(0.2, 1);
  });

  it('takes the names of the options of a select and true or false for a boolean', async () => {
    const graph = await file('named.json', {
      ...handWritten,
      nodes: [...handWritten.nodes, {
        id: 4,
        type: 'max/core/math',
        props: { op_type: 'multiply' }
      }]
    });
    expect((await run('run', graph, '--print-graph')).out).toContain('"op_type": 2');
    const flagged = await file('flagged.json', {
      ...handWritten,
      nodes: [...handWritten.nodes, { id: 4, type: 'max/core/random', props: { once: true } }]
    });
    expect((await run('run', flagged, '--print-graph')).out).toContain('"once": 1');
    const wrong = await run('check', graph, '--set', '4.op_type=times');
    expect(wrong.code).toBe(1);
    expect(wrong.err).toContain('--set 4.op_type=times: math op_type is one of add, ');
    const set = await run('run', graph, '--print-graph', '--set', '4.op_type=divide');
    expect(JSON.parse(set.out).nodes.find((n: { id: number }) => n.id === 4).props.op_type)
      .toBe(3);
  });

  it('takes the values of --set as the text writes them, with their units', async () => {
    const plant = join(dir, 'units.nds');
    await writeFile(
      plant,
      'nodarium 19\nlet stems = stem(length: 50cm, thickness: 2cm, amount: 3)\n'
        + '  |> rotate(angle: 30deg)\n  |> set_color(color: #808080)\n'
        + 'output(to_geometry(stems))\n'
    );
    const props = async (...sets: string[]) => {
      const { code, out, err } = await run(
        'compile',
        plant,
        ...sets.flatMap((s) => ['--set', s])
      );
      expect(err).toBe('');
      expect(code).toBe(0);
      const nodes = JSON.parse(out).nodes as { type: string; props: Record<string, unknown> }[];
      return (name: string) => nodes.find((n) => n.type.endsWith(`/${name}`))!.props;
    };
    const set = await props(
      'stems.length=10cm',
      'stems<.thickness=4mm',
      'stems.color=#C8D2C2',
      'stems.angle=golden',
      'stems.axis=z'
    );
    expect(set('stem')).toMatchObject({ length: 0.1, thickness: 0.004 });
    expect(set('set_color').color).toEqual([200, 210, 194]);
    expect(set('rotate').angle).toBeCloseTo(2.3998);
    expect(set('rotate').axis).toBe(2);
    expect((await props('stems.angle=45deg'))('rotate').angle).toBeCloseTo(Math.PI / 4);

    const wrong = await run('compile', plant, '--set', 'stems.length=45deg');
    expect(wrong.code).toBe(1);
    expect(wrong.err).toContain(
      'wrong-unit: --set stems.length=45deg: stem length is a length, it got an angle'
    );
    const json = await file('hand.json', handWritten);
    const short = await run('run', json, '--print-graph', '--set', '1.length=20cm');
    expect(JSON.parse(short.out).nodes[0].props.length).toBeCloseTo(0.2);
    expect((await run('run', json, '--set', '1.length=1turn')).err).toContain('wrong-unit');
  });

  it('renders and probes what a group node gives', async () => {
    const grouped = await file('grouped.json', {
      version: CURRENT_GRAPH_VERSION,
      nodes: [
        { id: 1, type: '__internal/group/instance', props: { groupId: 5 } },
        { id: 3, type: 'max/core/output' },
        { id: 7, type: 'max/plantarium/to_geometry' }
      ],
      edges: [[1, 0, 7, 'input'], [7, 0, 3, 'input']],
      groups: [{
        id: 5,
        nodes: [
          { id: 10, type: '__internal/group/input' },
          { id: 11, type: 'max/plantarium/stem', props: { length: 0.5, thickness: 0.02 } },
          { id: 12, type: '__internal/group/output' }
        ],
        edges: [[11, 0, 12, 'out_0']],
        inputs: {},
        outputs: [{ type: 'path', label: 'Output 0' }]
      }]
    });
    const rendered = await run('render', grouped, '--node', '1', '--out', dir, '--size', '64');
    expect(rendered.err).toBe('');
    expect(rendered.code).toBe(0);
    const probed = JSON.parse((await run('probe', grouped, '1', '--json')).out);
    expect(probed.outputs[0].data.paths[0]).toMatchObject({ depth: 1, count: 1 });
  });

  it('probes a group call by its binding in a text', async () => {
    const text = join(dir, 'grouped.nds');
    await writeFile(
      text,
      `group Bent(shape: path) -> (bent: path) {
  let out = shape |> noise(strength: 0.01)
  return out
}

let star = stem(length: 0.5, thickness: 0.02) |> Bent()
output(to_geometry(star))
`
    );
    const probed = JSON.parse((await run('probe', text, 'star', '--json')).out);
    expect(probed.outputs[0].data.paths[0]).toMatchObject({ depth: 1, count: 1 });
    expect((await run('render', text, '--node', 'star', '--out', dir, '--size', '64')).code).toBe(
      0
    );
  });

  it('probes the values of a node and the paths of another', async () => {
    const graph = await file('probed.json', {
      ...handWritten,
      nodes: [
        ...handWritten.nodes,
        { id: 4, type: 'max/core/random', props: { min: 0.01, max: 0.02 } }
      ],
      edges: [...handWritten.edges, [4, 0, 2, 'strength']]
    });
    const values = await run('probe', graph, '4');
    expect(values.code).toBe(0);
    expect(values.out).toMatch(
      /^probed: random#4\n {2}output 0 \(float\): read \d+ times\n {4}into noise#2 strength: /
    );
    const paths = await run('probe', graph, '1', '--json');
    expect(JSON.parse(paths.out).outputs[0].data.paths[0]).toMatchObject({ depth: 1, count: 1 });
    expect((await run('probe', graph, '9')).code).toBe(1);
    expect((await run('probe', graph)).code).toBe(1);
  });

  it('names the nodes of a text by their binding in probe, render --node and run', async () => {
    const plant = join(dir, 'names.nds');
    await writeFile(
      plant,
      'nodarium 19\nlet stems = stem(length: 50cm, thickness: 2cm, amount: random_int(2, 3))\n'
        + '  |> noise(strength: random(0.01, 0.02))\n  |> gravity(strength: random(0.1, 0.2))\n'
        + '  |> rotate(angle: 0.1rad)\n'
        + 'let leaves = stems |> instance(geometry: leaf(shape([0,0, 50,100, 100,0])), amount: 3)\n'
        + 'output(to_geometry(leaves))\n'
    );
    const probed = await run('probe', plant, 'stems.amount');
    expect(probed.code).toBe(0);
    expect(probed.out).toMatch(
      /^names: random_int \(stems: stem, amount\)\n.*\n {4}into stems: stem amount: /
    );
    const json = JSON.parse((await run('probe', plant, 'stems<<<', '--json')).out);
    expect(json).toMatchObject({
      path: 'stems<<<',
      name: 'stems: stem',
      type: 'max/plantarium/stem'
    });
    expect((await run('probe', plant, String(json.node))).out).toMatch(/^names: stems: stem\n/);
    expect((await run('probe', plant, 'stems:stem')).out).toMatch(/^names: stems: stem\n/);

    const twice = await run('probe', plant, 'stems.strength');
    expect(twice.code).toBe(1);
    expect(twice.err).toContain(
      'stems.strength fits more than one node, name one: stems: gravity, strength; '
        + 'stems: noise, strength'
    );
    const missing = await run('probe', plant, 'stem');
    expect(missing.err).toContain('the text has no node stem, its bindings are leaves, stems');
    const step = await run('probe', plant, 'stems: twist');
    expect(step.err).toContain(
      'the pipe stems has stems: stem, then stems: noise, then stems: gravity, then stems'
    );

    const rendered = JSON.parse(
      (await run(
        'render',
        plant,
        '--node',
        'stems: gravity',
        '--out',
        dir,
        '--size',
        '64',
        '--json'
      ))
        .out
    );
    expect(rendered).toMatchObject({
      path: 'stems<',
      name: 'stems: gravity',
      type: 'path',
      screenshot: join(dir, 'names-stems_gravity.png')
    });

    const ran = await run('run', plant, '--timings');
    expect(ran.out).toMatch(/^ {2}leaves \(instance of leaf\): \d+ instances/m);
    expect(ran.out).toMatch(/^ {2}stems: gravity +\d/m);
    expect(ran.out).not.toMatch(/#\d/);
    const ranJson = JSON.parse((await run('run', plant, '--timings', '--json')).out);
    expect(ranJson.instancers[0]).toMatchObject({
      path: 'leaves',
      name: 'leaves',
      geometry: 'leaf'
    });
    expect(ranJson.nodes.map((n: { path: string }) => n.path)).toContain('stems<<<');
  }, 60_000);

  it('lists the instance nodes inside groups by the binding of the group call', async () => {
    const text = 'nodarium 20\n\n'
      + 'group BractStar(places: path, amount: integer = 3) -> (crown: path) {\n'
      + '  let bracts = places |> instance(geometry: leaf(shape([0,0, 50,100, 100,0])), amount: amount)\n'
      + '  return bracts\n}\n\n'
      + 'group LeafRosette(places: path) -> (o: path) {\n'
      + '  let inner = BractStar(places: places, amount: 4)\n  return inner\n}\n\n'
      + 'let stems = stem(length: 50cm, thickness: 2cm, amount: 2)\n'
      + 'let first = stems |> BractStar(amount: 3)\n'
      + 'let second = stems |> BractStar(amount: 5)\n'
      + 'let nested = stems |> LeafRosette()\n'
      + 'let direct = stems |> instance(geometry: leaf(shape([0,0, 50,100, 100,0])), amount: 2)\n'
      + 'output(to_geometry(join(first, second, nested, direct)))\n';
    const file = join(dir, 'in-groups.nds');
    await writeFile(file, text);
    type Entry = {
      id: number;
      name?: string;
      path?: string;
      group?: string;
      call?: number;
      count: number;
      across?: unknown;
    };
    const json = JSON.parse((await run('run', file, '--json')).out);
    const byName = new Map<string, Entry>(json.instancers.map((i: Entry) => [i.name!, i]));
    expect([...byName.keys()].sort()).toEqual([
      'direct',
      'first.bracts',
      'nested.inner.bracts',
      'second.bracts'
    ]);
    expect(byName.get('direct')).toMatchObject({ path: 'direct', count: 4 });
    expect(byName.get('direct')!.group).toBeUndefined();
    expect(byName.get('direct')!.call).toBeUndefined();
    expect(byName.get('first.bracts')).toMatchObject({
      path: 'first.bracts',
      group: 'BractStar',
      geometry: 'leaf',
      count: 6,
      paths: 2
    });
    expect(byName.get('second.bracts')).toMatchObject({ group: 'BractStar', count: 10 });
    expect(byName.get('second.bracts')!.call).not.toBe(byName.get('first.bracts')!.call);
    expect(byName.get('nested.inner.bracts')).toMatchObject({ group: 'BractStar', count: 8 });
    expect(byName.get('first.bracts')!.across).toBeDefined();

    const ran = await run('run', file);
    expect(ran.out).toMatch(/^ {2}direct \(instance of leaf\): 4 instances/m);
    expect(ran.out).toMatch(/^ {2}first\.bracts \(instance of leaf\) in BractStar: 6 instances/m);
    expect(ran.out).toMatch(
      /^ {2}nested\.inner\.bracts \(instance of leaf\) in BractStar: 8 instances/m
    );

    const compiled = (await run('compile', file)).out;
    const graphFile = join(dir, 'in-groups.json');
    await writeFile(graphFile, compiled);
    const bare = JSON.parse((await run('run', graphFile, '--json')).out);
    const inGroups = bare.instancers.filter((i: Entry) => i.call !== undefined);
    expect(inGroups).toHaveLength(3);
    for (const i of inGroups) expect(i.name).toMatch(/^\d+(\.\d+)+$/);
    expect(inGroups.map((i: Entry) => i.count).sort((a: number, b: number) => a - b)).toEqual([
      6,
      8,
      10
    ]);
  }, 60_000);

  it(
    'names chained instance nodes inside groups by binding, numbered across group calls of one pipe',
    async () => {
      const leaf = 'leaf(shape([0,0, 50,100, 100,0]))';
      const text = 'nodarium 20\n\n'
        + 'group Crown(places: path, amount: integer = 3) -> (rings: path) {\n'
        + `  let rings = places |> instance(geometry: ${leaf}, amount: amount)\n`
        + `    |> instance(geometry: ${leaf}, amount: 2, lowest_instance: 0, highest_instance: 0)\n`
        + '  return rings\n}\n\n'
        + 'group Single(places: path) -> (tips: path) {\n'
        + `  let tips = places |> instance(geometry: ${leaf}, amount: 2)\n`
        + '  return tips\n}\n\n'
        + 'group Wrapped(places: path) -> (cups: path) {\n'
        + '  let cups = places |> instance(\n'
        + `    geometry: stem(length: 5cm, thickness: 1cm, amount: 1) |> instance(geometry: ${leaf}, amount: 2),\n`
        + '    amount: 2\n  )\n'
        + '  return cups\n}\n\n'
        + 'frame "Stars" violet {\n'
        + '  let star = stem(length: 50cm, thickness: 2cm, amount: 2) |> Crown(amount: 4)\n'
        + '}\n'
        + 'let one = stem(length: 50cm, thickness: 2cm, amount: 2) |> Single()\n'
        + 'let twice = stem(length: 50cm, thickness: 2cm, amount: 2) |> Single() |> Single()\n'
        + 'let wrapped = stem(length: 50cm, thickness: 2cm, amount: 2) |> Wrapped()\n'
        + 'let flat = stem(length: 50cm, thickness: 2cm, amount: 2)\n'
        + `  |> instance(geometry: ${leaf}, amount: 2)\n`
        + `  |> instance(geometry: ${leaf}, amount: 3, lowest_instance: 0, highest_instance: 0)\n`
        + 'output(to_geometry(join(join(star, one, twice), join(wrapped, flat))))\n';
      const file = join(dir, 'chained-in-groups.nds');
      await writeFile(file, text);
      const json = JSON.parse((await run('run', file, '--json')).out);
      const entries = json.instancers.map(
        (i: { name: string; path: string; group?: string }) => [i.name, i.path, i.group]
      );
      expect(entries).toHaveLength(9);
      expect(entries).toEqual(
        expect.arrayContaining([
          ['star.rings#1', 'star.rings#1', 'Crown'],
          ['star.rings', 'star.rings', 'Crown'],
          ['one.tips', 'one.tips', 'Single'],
          ['twice.tips#1', 'twice.tips#1', 'Single'],
          ['twice.tips', 'twice.tips', 'Single'],
          ['wrapped.cups#1', 'wrapped.cups#1', 'Wrapped'],
          ['wrapped.cups', 'wrapped.cups', 'Wrapped'],
          ['flat: instance of leaf', 'flat<', undefined],
          ['flat', 'flat', undefined]
        ])
      );
      expect(new Set(entries.map((e: string[]) => e[0])).size).toBe(entries.length);
    },
    60_000
  );

  it('names the steps of a pipe by what they place, in the unit of the meta', async () => {
    const plant = join(dir, 'parts.nds');
    await writeFile(
      plant,
      'nodarium 19\nmeta { unit: cm }\n'
        + 'let bract = leaf(shape([0,0, 50,100, 100,0]), size: 0.02)\n'
        + 'let ball = revolve(shape([0,0, 50,100, 100,0]), size: 0.01)\n'
        + 'let heads = stem(length: 10cm, thickness: 1cm, amount: 2)\n'
        + '  |> instance(geometry: ball, amount: 3, lowest_instance: 1)\n'
        + '  |> instance(geometry: bract, amount: 8, lowest_instance: 1, angle: 0)\n'
        + '  |> instance(geometry: bract, amount: 4, lowest_instance: 1, angle: 1)\n'
        + '  |> rotate(angle: 0.1rad)\n'
        + 'output(to_geometry(heads))\n'
    );
    const ran = await run('run', plant);
    expect(ran.code).toBe(0);
    expect(ran.out).toMatch(/^ {2}from \[.*\] to \[.*\] cm, [\d.]+ cm high/m);
    expect(ran.out).toMatch(/^ {2}heads: instance of ball: 6 instances on 2 paths, .* cm long/m);
    expect(ran.out).toMatch(
      /^ {2}heads: instance of bract 1: 16 instances on 2 paths, .* cm wide, [\d.]+( to [\d.]+)? cm( \(mean [\d.]+\))? across per path$/m
    );
    expect(ran.out).toMatch(/^ {2}heads: instance of bract 2: 8 instances/m);
    expect(ran.out).not.toContain('<');

    const json = JSON.parse((await run('run', plant, '--json')).out);
    const bracts = json.instancers.find((i: { name: string }) =>
      i.name === 'heads: instance of bract 1'
    );
    expect(bracts).toMatchObject({ path: 'heads<<', geometry: 'bract', count: 16, paths: 2 });
    // the eight bracts of a ring stick out flat, it is about twice as wide as one is long
    expect(bracts.across.mean).toBeGreaterThan(1.5 * bracts.length.mean);
    expect(json.height).toBeLessThan(1);

    const probed = await run('probe', plant, 'heads: bract 2');
    expect(probed.out).toMatch(/^parts: heads: instance of bract 2\n/);
    expect(probed.out).toMatch(/instances 3 of heads: instance of bract 2: 8 on 2 paths/);

    const amount = (sets: string[]) =>
      run('run', plant, '--print-graph', ...sets.flatMap((s) => ['--set', s]));
    const set = JSON.parse((await amount(['heads: instance of bract 2.amount=5'])).out);
    const counts = set.nodes.filter((n: { type: string }) => n.type === 'max/plantarium/instance')
      .map((n: { props: { amount: number } }) => n.props.amount);
    expect(counts.sort()).toEqual([3, 5, 8]);
    const which = await amount(['heads.amount=5']);
    expect(which.err).toContain(
      'name one: heads: stem.amount; heads: instance of ball.amount; heads: instance of bract 1.amount; '
        + 'heads: instance of bract 2.amount'
    );
  }, 60_000);

  it('probes and renders a node of a graph in JSON only by its id', async () => {
    const graph = await file('ids.json', handWritten);
    const named = await run('probe', graph, 'stems');
    expect(named.code).toBe(1);
    expect(named.err).toContain('stems is no node id');
    expect((await run('run', graph)).out).not.toContain('(');
  });

  it('prints the graph with a version and a position for every node', async () => {
    const graph = await file('hand.json', { ...handWritten, version: undefined });
    const { code, out, err } = await run(
      'run',
      graph,
      '--print-graph',
      '--set',
      'resolution.curve=8'
    );
    expect(code).toBe(0);
    expect(err).toContain('no-version');
    const printed = JSON.parse(out);
    expect(printed.version).toBe(CURRENT_GRAPH_VERSION);
    expect(printed.settings).toEqual({ 'resolution.curve': 8 });
    expect(printed.nodes.every((n: { position?: number[] }) => n.position?.length === 2)).toBe(
      true
    );
  });

  it('renders a graph and the output of one of its nodes', async () => {
    const graph = await file('hand.json', handWritten);
    const whole = JSON.parse(
      (await run('render', graph, '--out', dir, '--size', '64', '--json')).out
    );
    expect(whole.screenshot).toBe(join(dir, 'hand.png'));
    expect(existsSync(whole.screenshot)).toBe(true);

    const node = JSON.parse(
      (await run('render', graph, '--node', '1', '--out', dir, '--size', '64', '--json')).out
    );
    expect(node).toMatchObject({ node: 1, type: 'path', screenshot: join(dir, 'hand-node1.png') });
    expect(node.triangles).toBeGreaterThan(0);

    expect((await run('render', graph, '--node', '9', '--out', dir)).code).toBe(1);
  });

  it('does not run a graph with an error', async () => {
    const graph = await file('cycle.json', {
      ...handWritten,
      edges: [...handWritten.edges, [2, 0, 1, 'points']]
    });
    const { code, out, err } = await run('run', graph, '--json');
    expect(code).toBe(1);
    expect(JSON.parse(out).error).toContain('stem#1');
    expect(err).toContain('error');
  });

  it('writes a graph with every string as it was, lists of numbers and strings on one line', () => {
    const graph = {
      nodes: [{
        id: 1,
        position: [0, -2.5],
        props: { label: 'a,  b', names: ['a,  b', '[ 1, 2 ]'], empty: [], nested: [[1, 2], [3]] }
      }],
      edges: [[1, 0, 2, 'plant']],
      settings: {}
    };
    const text = stringifyGraph(graph);

    expect(JSON.parse(text)).toEqual(graph);
    expect(text).toContain('"position": [0, -2.5]');
    expect(text).toContain('[1, 0, 2, "plant"]');
    expect(text).toContain('"names": ["a,  b", "[ 1, 2 ]"]');
  });

  it('prints a link of a graph and reads the graph of a link', async () => {
    const graph = await file('hand.json', handWritten);
    const { code, out } = await run('link', graph, '--set', 'resolution.curve=8');
    expect(code).toBe(0);
    expect(out).toMatch(/^https:\/\/nodes\.max-richter\.dev\/#graph=[\w-]+$/);

    const linked = JSON.parse((await run('run', out, '--print-graph')).out);
    expect(linked.meta.title).toBe('hand');
    expect(linked.settings).toEqual({ 'resolution.curve': 8 });
    expect(linked.nodes.map((n: { props: unknown }) => n.props)).toEqual(
      handWritten.nodes.map((n) => n.props)
    );
    expect((await run('check', out)).out).toBe('hand: no issues');

    const preview = JSON.parse(
      (await run('link', 'fern', '--base', 'https://main.nodes.max-richter.dev/', '--json')).out
    );
    expect(preview.link).toMatch(/^https:\/\/main\.nodes\.max-richter\.dev\/#graph=/);
    expect(preview.length).toBe(preview.link.length);

    expect((await run('link', 'fern', '--base', 'nodes.dev')).code).toBe(1);
    expect((await run('check', `${out.slice(0, 80)}`)).code).toBe(1);
    expect(stderr.join()).toContain('the graph in the link is broken');
  });

  it('links a text as its text, under half the length of the link of its graph', async () => {
    const text = (await run('print', 'fern')).out + '\n';
    const nds = join(dir, 'fern.nds');
    await writeFile(nds, text);
    const { code, out } = await run('link', nds);
    expect(code).toBe(0);
    expect(out).toMatch(/^https:\/\/nodes\.max-richter\.dev\/#source=[\w-]+$/);
    expect(out.length).toBeLessThan((await run('link', 'fern')).out.length / 2);
    expect((await run('print', out)).out).toBe((await run('print', nds)).out);

    // a text changed by --set is no longer the text, its graph is linked
    expect((await run('link', nds, '--set', 'resolution.curve=8')).out).toContain('#graph=');
    const named = (await run('link', nds, '--set', 'fronds.taper=0.4')).out;
    expect(named).toContain('#graph=');
    expect((await run('print', named)).out).toContain('taper: 0.4');
  });

  it('places the nodes that have no position', async () => {
    const graph = await file('hand.json', handWritten);
    expect((await run('format', graph, '--check')).code).toBe(1);
    expect((await run('format', graph)).out).toBe('hand: placed 4 nodes');
    const formatted = JSON.parse(await readFile(graph, 'utf8'));
    expect(formatted.nodes.map((n: { position: number[] }) => n.position[0])).toEqual([
      -90,
      -60,
      0,
      -30
    ]);
    expect((await run('format', graph, '--check')).code).toBe(0);
  });

  it('lists the docs and prints one, with its links into the repository', async () => {
    const list = await run('docs');
    expect(list.code).toBe(0);
    expect(list.out.split('\n').map((line) => line.split(' ')[0])).toEqual([
      'graphs',
      'language',
      'plant-templates',
      'core',
      'plantarium',
      'myzel',
      'templates'
    ]);

    const myzel = await run('docs', 'myzel');
    expect(myzel.out).toMatch(/^# Myzel/);
    expect(myzel.out).toContain(
      '[Plantarium](https://git.max-richter.dev/max/nodarium/src/branch/main/docs/PLANTARIUM.md) '
        + '(`nodarium docs plantarium`)'
    );
    expect(myzel.out).not.toContain('](./');
    expect((await run('docs', 'PLANT_TEMPLATES.md')).out).toMatch(/^# Plant Templates/);
    expect((await run('docs', 'templates')).out).toMatch(
      /^fern: Fern \(Plants, cm\)\n {2}\S.*: \S/m
    );
    expect(JSON.parse((await run('docs', 'graphs', '--json')).out).text).toMatch(/^# Writing/);

    expect((await run('docs', 'gardening')).code).toBe(1);
    expect(stderr.join()).toContain('there is no doc gardening');
  });

  it('lists the parts and prints the text of the named ones', async () => {
    const list = await run('parts');
    expect(list.code).toBe(0);
    expect(list.out).toMatch(/^organ-age: \S/m);

    const two = await run('parts', 'organ-age', 'rosette');
    expect(two.out).toMatch(/^\/\/ organ-age: [^]*group OrganAge\([^]*\n\n\/\/ rosette: /);
    const [part] = JSON.parse((await run('parts', 'scapes', '--json')).out);
    expect(part).toMatchObject({ id: 'scapes', from: expect.stringContaining('dandelion') });

    expect((await run('parts', 'stemm')).code).toBe(1);
    expect(stderr.join()).toContain('there is no part stemm');
  });

  it('keeps frames through --print-graph, --write and a link, and checks them', async () => {
    const frames = [{ id: 1, label: 'Stem', color: 'brown', nodes: [1, 2] }];
    const graph = await file('framed.json', { ...handWritten, frames });
    expect(JSON.parse((await run('run', graph, '--print-graph')).out).frames).toEqual(frames);

    const target = join(dir, 'written.json');
    expect((await run('run', graph, '--print-graph', '--write', target)).code).toBe(0);
    expect(JSON.parse(await readFile(target, 'utf8')).frames).toEqual(frames);

    const link = (await run('link', graph)).out;
    expect(JSON.parse((await run('run', link, '--print-graph')).out).frames).toEqual(frames);

    const missing = await file('missing.json', {
      ...handWritten,
      frames: [{ id: 1, label: 'Stem', nodes: [1, 42] }]
    });
    expect((await run('check', missing)).out).toContain(
      'the frame "Stem" names the node 42, there is no such node'
    );
  });

  it('writes the graph of --print-graph into a new file', async () => {
    const target = join(dir, 'new', 'fern.json');
    const { code, out } = await run('run', 'fern', '--print-graph', '--write', target);
    expect(code).toBe(0);
    expect(out).toBe(`fern: wrote ${target}`);
    const written = await readFile(target, 'utf8');
    expect(written).toBe((await run('run', 'fern', '--print-graph')).out + '\n');

    expect(await run('run', 'fern', '--write', target, '--set', 'resolution.curve=8'))
      .toMatchObject(
        { code: 1, err: `${target} exists, --overwrite replaces it` }
      );
    expect(await readFile(target, 'utf8')).toBe(written);
    const replaced = await run(
      'run',
      'fern',
      '--write',
      target,
      '--overwrite',
      '--json',
      '--set',
      'resolution.curve=8'
    );
    expect(JSON.parse(replaced.out)).toEqual({ name: 'fern', file: target });
    expect(JSON.parse(await readFile(target, 'utf8')).settings['resolution.curve']).toBe(8);

    expect((await run('run', 'fern', 'daisy', '--write', join(dir, 'two.json'))).code).toBe(1);

    const dangling = join(dir, 'dangling.json');
    await symlink(join(dir, 'missing', 'fern.json'), dangling);
    const failed = await run('run', 'fern', '--write', dangling, '--overwrite');
    expect(failed.code).toBe(1);
    expect(failed.err).toMatch(new RegExp(`^fern: error can't write ${dangling}: ENOENT[^\\n]*$`));
    expect(existsSync(join(dir, 'two.json'))).toBe(false);
  });

  it('names the PNG with --name and draws the views of --views', async () => {
    const graph = await file('hand.json', handWritten);
    const named = JSON.parse(
      (await run('render', graph, '--out', dir, '--size', '64', '--name', 'try-2', '--json')).out
    );
    expect(named.screenshot).toBe(join(dir, 'try-2.png'));
    expect(pngSize(named.screenshot)).toEqual([192, 64]);

    const front = JSON.parse(
      (await run('render', graph, '--out', dir, '--size', '64', '--views', 'front', '--json')).out
    );
    expect(front.screenshot).toBe(join(dir, 'hand.png'));
    expect(pngSize(front.screenshot)).toEqual([64, 64]);
    await run('render', graph, '--out', dir, '--size', '64', '--views', 'side,top', '--below');
    expect(pngSize(join(dir, 'hand.png'))).toEqual([192, 64]);

    expect((await run('render', graph, '--views', 'back', '--out', dir)).code).toBe(1);
    expect((await run('render', graph, '--name', 'a/b', '--out', dir)).code).toBe(1);
    expect((await run('render', graph, 'fern', '--name', 'both', '--out', dir)).code).toBe(1);
    expect(stderr.join()).toContain('--name names one PNG');
  });

  it('draws the views of the default as they were without --views', async () => {
    const graph = await file('hand.json', handWritten);
    await run('render', graph, '--out', dir, '--size', '64', '--below', '--name', 'before');
    await run('render', graph, '--out', dir, '--size', '64', '--views', 'front,side,top,below');
    expect(await readFile(join(dir, 'hand.png'))).toEqual(await readFile(join(dir, 'before.png')));
  });

  it('draws a sheet of seeds and times and says which cell is which', async () => {
    const graph = await file('hand.json', {
      ...handWritten,
      nodes: [
        ...handWritten.nodes.slice(0, 1),
        { id: 2, type: 'max/plantarium/noise', props: { strength: 0.3 } },
        ...handWritten.nodes.slice(2)
      ]
    });
    const { code, out } = await run(
      'render',
      graph,
      '--out',
      dir,
      '--size',
      '64',
      '--views',
      'front',
      '--seeds',
      '1,2,3',
      '--times',
      '0.5,1',
      '--json'
    );
    expect(code).toBe(0);
    const sheet = JSON.parse(out);
    expect(sheet).toMatchObject({
      name: 'hand',
      screenshot: join(dir, 'hand-sheet.png'),
      columns: 3,
      rows: 2,
      cellWidth: 64,
      cellHeight: 64
    });
    expect(sheet.cells.map((c: { seed: number; time: number }) => [c.seed, c.time])).toEqual([
      [1, 0.5],
      [2, 0.5],
      [3, 0.5],
      [1, 1],
      [2, 1],
      [3, 1]
    ]);
    expect(sheet.cells[4]).toMatchObject({ column: 1, row: 1, x: 66, y: 66 });
    expect(sheet.cells[0].triangles).toBeGreaterThan(0);
    expect(pngSize(sheet.screenshot)).toEqual([sheet.width, sheet.height]);
    expect([sheet.width, sheet.height]).toEqual([3 * 64 + 2 * 2, 2 * 64 + 2]);

    const text = await run('render', graph, '--out', dir, '--seeds', '1,2', '--name', 'seeds');
    const [line, cells] = text.out.split('\n');
    expect(line).toBe(`hand: ${join(dir, 'seeds.png')}, a sheet of 2 × 1 cells`);
    expect(JSON.parse(cells).cells.map((c: { seed: number }) => c.seed)).toEqual([1, 2]);
    expect(pngSize(join(dir, 'seeds.png'))).toEqual([2 * 3 * 256 + 4, 256]);

    expect((await run('render', graph, '--seeds', '1,x', '--out', dir)).code).toBe(1);
    expect((await run('render', graph, '--seeds', '1.5', '--out', dir)).code).toBe(1);
  });

  describe('with --root', () => {
    let outside: string;

    beforeEach(async () => {
      outside = await mkdtemp(join(tmpdir(), 'nodarium-outside-'));
      await writeFile(join(outside, 'secret.json'), JSON.stringify(handWritten));
      await mkdir(join(dir, 'screenshots'));
    });

    afterEach(() => rm(outside, { recursive: true }));

    it('reads and writes inside the root, relative to it', async () => {
      await file('hand.json', handWritten);
      expect(await inRoot('check', 'hand.json')).toMatchObject({ code: 0, out: 'hand: no issues' });
      expect((await inRoot('check', join(dir, 'hand.json'))).code).toBe(0);
      expect((await inRoot('check', 'fern')).out).toBe('fern: no issues');

      expect((await inRoot('run', 'fern', '--write', 'graphs/fern.json')).code).toBe(0);
      expect(existsSync(join(dir, 'graphs', 'fern.json'))).toBe(true);
      const rendered = await inRoot(
        'render',
        'graphs/fern.json',
        '--out',
        'shots',
        '--name',
        'f',
        '--size',
        '64',
        '--json'
      );
      expect(JSON.parse(rendered.out).screenshot).toBe(join(dir, 'shots', 'f.png'));
      expect((await inRoot('docs', 'graphs')).code).toBe(0);
    });

    it('reads a graph from stdin', async () => {
      vi.spyOn(process, 'stdin', 'get').mockReturnValue(
        Readable.from([Buffer.from(JSON.stringify(handWritten))]) as unknown as typeof process.stdin
      );
      expect(await inRoot('check', '-')).toMatchObject({ code: 0, out: 'stdin: no issues' });
    });

    it('reads a graph written as text from stdin', async () => {
      const text = '// a stem\nnodarium 19\noutput(to_geometry(stem()))\n';
      vi.spyOn(process, 'stdin', 'get').mockReturnValue(
        Readable.from([Buffer.from(text)]) as unknown as typeof process.stdin
      );
      expect(await inRoot('check', '-')).toMatchObject({ code: 0, out: 'stdin: no issues' });
    });

    it('refuses a path that leads outside, one line and exit code 1', async () => {
      await symlink(outside, join(dir, 'out-link'));
      await symlink(join(outside, 'secret.json'), join(dir, 'secret.json'));
      await symlink(join(outside, 'new.json'), join(dir, 'dangling.json'));
      await symlink(join(outside, 'new.png'), join(dir, 'screenshots', 'fern.png'));

      for (
        const target of [
          '../secret.json',
          join(outside, 'secret.json'),
          'secret.json',
          'out-link/secret.json'
        ]
      ) {
        const { code, out } = await inRoot('check', target, '--json');
        expect(code, target).toBe(1);
        expect(JSON.parse(out).error, target).toMatch(/is outside the root/);
      }
      const refused = [
        ['render', 'fern', '--out', '..'],
        ['render', 'fern', '--out', outside],
        ['render', 'fern', '--out', 'out-link'],
        ['render', 'fern', '--size', '32'],
        ['run', 'fern', '--write', '../fern.json'],
        ['run', 'fern', '--write', join(outside, 'fern.json')],
        ['run', 'fern', '--write', 'out-link/fern.json'],
        ['run', 'fern', '--write', 'dangling.json', '--overwrite'],
        ['--root', outside, 'nodes'],
        ['--nodes', nodesDir, 'nodes'],
        ['mcp']
      ];
      for (const args of refused) {
        const { code, err } = await inRoot(...args);
        expect(code, args.join(' ')).toBe(1);
        expect(err.split('\n'), args.join(' ')).toHaveLength(1);
      }
      expect((await inRoot('render', 'fern', '--size', '32')).err).toBe(
        `${join(dir, 'screenshots', 'fern.png')} is a link to nothing`
      );
      expect((await inRoot('mcp')).err).toBe('mcp is not allowed with --root');
      expect(await main(['--root', join(dir, 'nope'), 'nodes'])).toBe(1);
      expect(await readdir(outside)).toEqual(['secret.json']);
    });
  });
});
