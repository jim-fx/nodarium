import { CURRENT_GRAPH_VERSION, type Graph } from '@nodarium/runtime';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareFingerprints,
  compileGraph,
  fingerprint,
  formatDiagnostic,
  isGraphText,
  printGraph
} from './index';
import { allDefinitions } from './lang-test-utils';

const definitions = allDefinitions();

function example(name: string) {
  return readFileSync(new URL(`../examples/${name}`, import.meta.url), 'utf8');
}

function template(id: string): Graph {
  return JSON.parse(
    readFileSync(new URL(`../../runtime/templates/${id}.json`, import.meta.url), 'utf8')
  );
}

/** A graph the text of an example was written from, frozen so that a change of the template doesn't touch it */
function frozen(id: string): Graph {
  return JSON.parse(readFileSync(new URL(`../fixtures/${id}.json`, import.meta.url), 'utf8'));
}

function compile(text: string) {
  const compiled = compileGraph(text, definitions);
  return { ...compiled, messages: compiled.diagnostics.map((d) => formatDiagnostic('t', text, d)) };
}

/** A graph of one stem, with `args` on the stem */
function stem(args: string, before = '') {
  return compile(`${before}\nlet s = stem(${args})\noutput(to_geometry(s))`);
}

function nodeOf(graph: Pick<Graph, 'nodes'>, type: string) {
  return graph.nodes.find((node) => node.type === `max/${type}`)!;
}

function linksInto(graph: Pick<Graph, 'nodes' | 'edges'>, node: { id: number }) {
  return graph.edges
    .filter((edge) => edge[2] === node.id)
    .map(([from, output, , input]) =>
      `${input}<-${graph.nodes.find((n) => n.id === from)!.type.split('/').pop()}.${output}`
    )
    .sort();
}

describe('compileGraph', () => {
  it.each(readdirSync(new URL('../examples/', import.meta.url)).filter((f) => f.endsWith('.nds')))(
    'compiles the example %s without an error',
    (file) => {
      const text = example(file);
      const errors = compileGraph(text, definitions).diagnostics.filter((d) =>
        d.severity === 'error'
      );
      expect(errors.map((d) => formatDiagnostic(file, text, d))).toEqual([]);
    }
  );

  it.each([['fern.nds', template('fern')], ['daisy.nds', frozen('daisy')]])(
    'builds what the graph builds from %s',
    (file, graph) => {
      const text = example(file);
      const compiled = compileGraph(text, definitions);
      expect(compiled.diagnostics.map((d) => formatDiagnostic(file, text, d))).toEqual([]);
      const differences = compareFingerprints(
        fingerprint(graph, definitions),
        fingerprint(compiled.graph, definitions)
      );
      expect(differences).toEqual([]);
    }
  );

  it('compiles every whole graph of docs/LANGUAGE.md', () => {
    const doc = readFileSync(new URL('../../../docs/LANGUAGE.md', import.meta.url), 'utf8');
    const blocks = [...doc.matchAll(/^```(\w*)\n([\s\S]*?)^```$/gm)];
    const graphs = blocks.map((m) => m[2]).filter(isGraphText);
    expect(graphs.length).toBeGreaterThan(0);
    // an nds block is a whole graph, so that it can be tried as it is
    expect(blocks.filter((m) => m[1] === 'nds' && !isGraphText(m[2]))).toEqual([]);
    for (const text of graphs) expect(compile(text).messages).toEqual([]);
  });

  it('stores lengths in meters and angles in radians', () => {
    const { graph, messages } = compile(
      'let s = stem(origin: vec3(0, 2mm, 0), length: 40cm, thickness: 0.01m) |> rotate(angle: 90deg)\n'
        + 'output(to_geometry(s |> rotate(angle: 0.25turn)))'
    );
    expect(messages).toEqual([]);
    expect(nodeOf(graph, 'plantarium/stem').props).toEqual({
      origin: [0, 0.002, 0],
      length: 0.4,
      thickness: 0.01
    });
    const angles = graph.nodes.filter((n) => n.type === 'max/plantarium/rotate').map((n) =>
      n.props!.angle
    );
    expect(angles).toEqual([Math.PI / 2, Math.PI / 2]);
  });

  it('passes a unit through value nodes and arithmetic to the input', () => {
    expect(stem('length: random(4cm, 7cm) * curve([0,0, 1,1]) + 1cm').messages).toEqual([]);
    expect(stem('length: random(4cm, 7cm) / 2').messages).toEqual([]);
    expect(stem('thickness: 4cm / 2cm * 1mm').messages).toEqual([]);
    expect(stem('length: random(4deg, 7deg)').messages).toEqual([
      't:2:14: error wrong-unit: stem length is a length, it got an angle'
    ]);
    expect(stem('length: 2cm + 3deg').messages).toEqual([
      't:2:22: error wrong-unit: a length + an angle'
    ]);
  });

  it('gives a geometry its length and an instance a scale', () => {
    const text = (args: string, version = '') =>
      compile(`${version}let s = stem() |> instance(${args})\noutput(to_geometry(s))`);
    const length = text('geometry: leaf(size: 3cm), scale: curve([0,1, 1,0.4])');
    expect(length.messages).toEqual([]);
    expect(nodeOf(length.graph, 'plantarium/leaf').props?.size).toBeCloseTo(0.03);

    const plain = text('geometry: leaf(size: 0.035)');
    expect(plain.ok).toBe(true);
    expect(plain.messages).toEqual([
      't:1:43: warning wrong-unit: leaf size is a length, 0.035 is read as 3.5cm; write the unit, like 3.5cm'
    ]);
    expect(text('geometry: leaf(), scale: 3cm').messages).toEqual([
      't:1:46: error wrong-unit: instance scale is a factor of the geometry, not a length; give the geometry its length, like leaf(size: 3cm), and scale it here with a plain number'
    ]);
    expect(text('geometry: leaf(), size: 2').messages[0]).toMatch(
      /^t:1:46: error unknown-input: instance has no input size, since graph version 20 it is scale/
    );
  });

  it('reads the organ sizes of a text before version 20 as that version stored them', () => {
    const old = compile(
      'nodarium 19\nlet s = stem() |> instance(geometry: leaf(size: 1cm), size: 0.5)\n'
        + 'output(to_geometry(s))'
    );
    expect(old.messages).toEqual([]);
    expect(nodeOf(old.graph, 'plantarium/leaf').props?.size).toBeCloseTo(1);
    const instance = nodeOf(old.graph, 'plantarium/instance');
    expect(instance.props?.size).toBeUndefined();
    const into = old.graph.edges.find((e) => e[2] === instance.id && e[3] === 'scale');
    const times = old.graph.nodes.find((n) => n.id === into?.[0]);
    expect(times).toMatchObject({ type: 'max/core/math', props: { op_type: 2, b: 0.5 } });
    expect(old.graph.nodes.some((n) => n.type === 'max/plantarium/path_info')).toBe(true);
    expect(
      compile('nodarium 19\nlet s = stem() |> instance(geometry: leaf(), scale: 2)\noutput(s)')
        .messages[0]
    ).toMatch(/error unknown-input: in a text of version 19 instance has size, scale came with/);
  });

  it('folds arithmetic of plain numbers and makes math nodes for the rest', () => {
    const { graph } = stem('length: 2 * pi / 4 * 1cm, thickness: time * 0.5 - 1mm');
    expect(nodeOf(graph, 'plantarium/stem').props).toEqual({ length: (2 * Math.PI / 4) * 0.01 });
    const math = graph.nodes.filter((n) => n.type === 'max/core/math');
    expect(math.map((n) => n.props)).toEqual([{ op_type: 2, b: 0.5 }, { op_type: 1, b: 0.001 }]);
    expect(linksInto(graph, math[0])).toEqual(['a<-time.0']);
    expect(linksInto(graph, math[1])).toEqual(['a<-math.0']);
  });

  it('pipes into the first input that takes the type, positional arguments skip it', () => {
    const { graph, messages } = compile(
      'let tips = spiral(amount: 5) |> branch_from_points(length: 3cm)\n'
        + 'let leaves = leaf() |> set_color(#58802E)\n'
        + 'output(to_geometry(tips |> instance(leaves, 12)))'
    );
    expect(messages).toEqual([]);
    expect(linksInto(graph, nodeOf(graph, 'plantarium/branch_from_points'))).toEqual([
      'points<-spiral.0'
    ]);
    expect(nodeOf(graph, 'plantarium/set_color').props).toEqual({ color: [0x58, 0x80, 0x2e] });
    expect(linksInto(graph, nodeOf(graph, 'plantarium/instance'))).toEqual([
      'geometry<-set_color.0',
      'plant<-branch_from_points.0'
    ]);
    expect(nodeOf(graph, 'plantarium/instance').props).toEqual({ amount: 12 });
  });

  it('reads bare words as flags of boolean inputs and options of select inputs', () => {
    const { graph, messages } = stem(
      'length: random(0.8, 1.2, uniform, once), thickness: path.parent_position * alpha.across',
      ''
    );
    expect(messages).toEqual([]);
    expect(nodeOf(graph, 'core/random').props).toEqual({ min: 0.8, max: 1.2, uniform: 1, once: 1 });
    expect(nodeOf(graph, 'plantarium/path_info').props).toEqual({ info: 4 });
    expect(nodeOf(graph, 'core/alpha').props).toEqual({ direction: 1 });
    const rotate = compile('output(to_geometry(stem() |> rotate(axis: y, spread)))').graph;
    expect(nodeOf(rotate, 'plantarium/rotate').props).toEqual({ axis: 1, spread: 1 });
  });

  it('gives a node positionally to the first input that can be linked: curve(time)', () => {
    const { graph, messages } = stem('length: curve(time, min: 2cm) + curve([0,1, 1,0], alpha)');
    expect(messages).toEqual([]);
    const curves = graph.nodes.filter((n) => n.type === 'max/core/curve');
    expect(curves.map((c) => linksInto(graph, c))).toEqual([['value<-time.0'], ['value<-alpha.0']]);
    expect(curves.map((c) => c.props)).toEqual([{ min: 0.02 }, { curve: [0, 1, 1, 0] }]);
  });

  it('makes one node of a binding used twice, and a node of every call', () => {
    const { graph } = compile(
      'let stems = stem()\nlet a = time\n'
        + 'output(to_geometry(join(stems |> gravity(strength: a), stems |> noise(strength: a, scale: time))))'
    );
    expect(graph.nodes.filter((n) => n.type === 'max/plantarium/stem')).toHaveLength(1);
    expect(graph.nodes.filter((n) => n.type === 'max/core/time')).toHaveLength(2);
  });

  it('reads an output of a node with several by its label, its number or a tuple', () => {
    const { graph, messages } = compile(
      'let (trunk, kinks) = trunk_kink(stem())\n'
        + 'let more = trunk_kink(trunk).points\n'
        + 'output(to_geometry(join(trunk, branch_from_points(points: kinks), branch_from_points(points: more))))'
    );
    expect(messages).toEqual([]);
    expect(graph.nodes.filter((n) => n.type === 'max/plantarium/trunk_kink')).toHaveLength(2);
    const outputs = graph.edges.filter(([, , , input]) => input === 'points').map(([, output]) =>
      output
    );
    expect(outputs).toEqual([1, 1]);
  });

  it('puts the nodes of a frame, inline ones too, into it', () => {
    const { graph } = compile(
      'frame "Stems" brown {\n  let s = stem(length: random(1, 2)) |> gravity()\n}\noutput(to_geometry(s))'
    );
    expect(graph.frames).toEqual([{
      id: 1,
      label: 'Stems',
      color: 'brown',
      nodes: expect.any(Array)
    }]);
    const inFrame = graph.frames![0].nodes.map((id) => graph.nodes.find((n) => n.id === id)!.type);
    expect(inFrame.sort()).toEqual([
      'max/core/random',
      'max/plantarium/gravity',
      'max/plantarium/stem'
    ]);
  });

  it('keeps the ids of the other nodes when a statement moves, is added or renamed', () => {
    const ids = (text: string) => {
      const { graph, paths } = compile(text);
      return new Map(graph.nodes.map((n) => [paths.get(n.id), n.id]));
    };
    const a = ids(
      'let s = stem(length: random(1, 2))\nlet g = s |> gravity()\noutput(to_geometry(g))'
    );
    const b = ids(
      'let g = s |> gravity()\nlet t = stem()\nlet s = stem(length: random(1, 2))\noutput(to_geometry(g))'
    );
    const c = ids(
      'let r = stem(length: random(1, 2))\nlet g = r |> gravity()\noutput(to_geometry(g))'
    );
    expect([...a.keys()].sort()).toEqual(['_output', '_output.input', 'g', 's', 's.length']);
    for (const [path, id] of a) expect(b.get(path)).toBe(id);
    expect(c.get('g')).toBe(a.get('g'));
    expect(c.get('r')).not.toBe(a.get('s'));
  });

  it('writes the header, meta and settings into the graph', () => {
    const { graph } = compile(
      'nodarium 20\nmeta { title: "Fern", unit: cm }\nsettings { time.t: 0.5 }\noutput(to_geometry(stem()))'
    );
    expect(graph).toMatchObject({
      version: 20,
      meta: { title: 'Fern', unit: 'cm' },
      settings: { 'time.t': 0.5 }
    });
  });

  describe('groups', () => {
    const stipe = 'group Stipe(\n'
      + '  // how far it has grown\n'
      + '  // from 0 to 1\n'
      + '  age: float = 1 in 0..1,\n'
      + '  length_open: float = 6cm in 0..20cm,\n'
      + '  color: color = #E8B04A,\n'
      + '  places: points,\n'
      + ') -> (stipe: path, strands: path) {\n'
      + '  frame "Shape" brown {\n'
      + '    let stipe = places |> stem(length: length_open * age) |> set_color(color)\n'
      + '  }\n'
      + '  return (stipe, stipe |> gravity())\n'
      + '}\n';

    it('compiles a group to its definition: inputs, outputs, nodes, edges and frames', () => {
      const { graph, messages } = compile(
        `${stipe}let (a, b) = Stipe(age: 0.5)\noutput(to_geometry(join(a, b)))`
      );
      expect(messages).toEqual([]);
      expect(graph.groups).toHaveLength(1);
      const [group] = graph.groups;
      expect(group.name).toBe('Stipe');
      expect(group.inputs).toEqual({
        age: {
          type: 'float',
          label: 'Age',
          description: 'how far it has grown from 0 to 1',
          value: 1,
          min: 0,
          max: 1
        },
        length_open: {
          type: 'float',
          label: 'Length open',
          unit: 'm',
          value: 0.06,
          min: 0,
          max: 0.2
        },
        color: { type: 'color', label: 'Color', value: [232, 176, 74] },
        places: { type: 'points', label: 'Places' }
      });
      expect(group.outputs).toEqual([
        { type: 'path', label: 'Stipe' },
        { type: 'path', label: 'Strands' }
      ]);
      const types = group.nodes.map((n) => n.type.split('/').pop()).sort();
      expect(types).toEqual(['gravity', 'input', 'math', 'output', 'set_color', 'stem']);
      const output = group.nodes.find((n) => n.type === '__internal/group/output')!;
      expect(linksInto(group, output)).toEqual(['out_0<-set_color.0', 'out_1<-gravity.0']);
      const stem = nodeOf(group, 'plantarium/stem');
      expect(linksInto(group, stem)).toEqual(['length<-math.0', 'points<-input.3']);
      expect(group.frames).toEqual([{
        id: 1,
        label: 'Shape',
        color: 'brown',
        nodes: expect.any(Array)
      }]);
    });

    it('makes a group node of a call, read by a tuple, a label or a number', () => {
      const { graph, messages } = compile(
        `${stipe}let (a, b) = Stipe(age: 0.5)\nlet s = Stipe(color: #FFFFFF)\n`
          + 'output(to_geometry(join(a, b, s.strands, Stipe().1)))'
      );
      expect(messages).toEqual([]);
      const instances = graph.nodes.filter((n) => n.type === '__internal/group/instance');
      expect(instances).toHaveLength(3);
      for (const node of instances) expect(node.props!.groupId).toBe(graph.groups[0].id);
      expect(instances.map((n) => n.props)).toContainEqual({
        groupId: graph.groups[0].id,
        age: 0.5
      });
      const join = nodeOf(graph, 'plantarium/join');
      expect(linksInto(graph, join)).toEqual([
        'a<-instance.0',
        'b<-instance.1',
        'c<-instance.1',
        'd<-instance.1'
      ]);
    });

    it('gives the nodes of a group ids of its name paths, none taken twice', () => {
      const { graph, paths } = compile(
        `${stipe}let stipe = Stipe()\noutput(to_geometry(stipe))`
      );
      const ids = [...graph.nodes, ...graph.groups[0].nodes].map((n) => n.id);
      expect(new Set(ids).size).toBe(ids.length);
      const named = graph.groups[0].nodes.map((n) => paths.get(n.id)).sort();
      expect(named).toEqual([
        'Stipe/(input)',
        'Stipe/(output)',
        'Stipe/return.1',
        'Stipe/stipe',
        'Stipe/stipe<',
        'Stipe/stipe<.length'
      ]);
      const again = compile(`let stipe = Stipe()\noutput(to_geometry(stipe))\n${stipe}`);
      expect(again.graph.groups[0].nodes.map((n) => n.id)).toEqual(
        graph.groups[0].nodes.map((n) => n.id)
      );
    });

    it('has a fingerprint that covers what is inside a group and the defaults of its inputs', () => {
      const print = (text: string) => fingerprint(compile(text).graph, definitions);
      const use = 'output(to_geometry(G()))';
      const base = print(
        `group G(a: float = 1) -> (p: path) {\n  return stem(length: a)\n}\n${use}`
      );
      const renamed = print(
        `group H(a: float = 1) -> (q: path) {\n  return stem(length: a)\n}\n`
          + 'output(to_geometry(H()))'
      );
      const inside = print(
        `group G(a: float = 1) -> (p: path) {\n  return stem(thickness: a)\n}\n${use}`
      );
      const value = print(
        `group G(a: float = 2) -> (p: path) {\n  return stem(length: a)\n}\n${use}`
      );
      expect(compareFingerprints(base, renamed)).toHaveLength(0);
      expect(compareFingerprints(base, inside)).not.toHaveLength(0);
      expect(compareFingerprints(base, value)).not.toHaveLength(0);
    });

    it('lets a group use another group, but not itself', () => {
      const inner = 'group Inner(p: path) -> (out: path) {\n  return p |> gravity()\n}\n';
      const outer = 'group Outer() -> (out: path) {\n  return stem() |> Inner()\n}\n';
      const ok = compile(`${outer}${inner}output(to_geometry(Outer()))`);
      expect(ok.messages).toEqual([]);
      const looped = compile(
        'group A() -> (out: path) {\n  return B()\n}\n'
          + 'group B() -> (out: path) {\n  return A()\n}\n'
          + 'output(to_geometry(A()))'
      );
      expect(looped.messages).toContain(
        "t:1:7: error cycle: A is used inside itself, a group can't hold itself"
      );
    });

    it('reports the mistakes of a group', () => {
      const messages = (text: string) => compile(`${text}\noutput(to_geometry(stem()))`).messages;
      expect(messages('group G(a: flaot) {}')).toEqual([
        't:1:12: error wrong-type: there is no type flaot, the types are float, integer, boolean, '
        + 'color, vec3, curve, shape, seed, geometry, path, points, force, pattern, any, '
        + 'did you mean "float"?'
      ]);
      expect(messages('group G(a: float = stem()) {}')).toEqual([
        't:1:20: error not-linkable: the default of a is a value, not a node'
      ]);
      expect(messages('group G(a: color = 2cm) {}')).toEqual([
        't:1:20: error wrong-unit: G a has no unit, it got a length; write the plain number'
      ]);
      expect(messages('group G() -> (a: path, b: path) {\n  return stem()\n}')).toEqual([
        't:2:3: error return: G has 2 results (a, b), the return gives 1'
      ]);
      expect(messages('group G() -> (a: path) {}')).toEqual([
        't:1:7: error return: G returns nothing, end it with return (a)'
      ]);
      expect(messages('return stem()')).toEqual([
        't:1:1: error return: return stands only in a group'
      ]);
      expect(messages('group G(a: float) {\n  let a = stem()\n}')).toEqual([
        't:2:7: error duplicate-binding: a is a parameter of G, rename the binding'
      ]);
      expect(messages('frame "F" {\n  group G() {}\n}')).toEqual([
        't:2:3: error syntax: a group is defined outside of every block'
      ]);
    });
  });

  describe('input spans', () => {
    function spans(text: string) {
      const compiled = compileGraph(text, definitions);
      const byPath = new Map<string, Record<string, string>>();
      for (const [id, inputs] of compiled.inputSpans) {
        byPath.set(
          compiled.paths.get(id)!,
          Object.fromEntries([...inputs].map(([key, s]) => [key, text.slice(s.start, s.end)]))
        );
      }
      return byPath;
    }

    it('gives the text of every written input, positional ones by their input', () => {
      const text = `let v = random(0.85, 1.2, uniform, once)
let s = stem(amount: random_int(1, 8), length: 4cm * v) |> gravity(strength: 0.05)
output(to_geometry(s))`;
      const found = spans(text);
      expect(found.get('v')).toEqual({
        min: '0.85',
        max: '1.2',
        uniform: 'uniform',
        once: 'once'
      });
      expect(found.get('s<')).toEqual({ amount: 'random_int(1, 8)', length: '4cm * v' });
      expect(found.get('s<.amount')).toEqual({ min: '1', max: '8' });
      expect(found.get('s<.length')).toEqual({ a: '4cm', b: 'v' });
      expect(found.get('s')).toEqual({ strength: '0.05' });
    });

    it('leaves out the value piped in and the inputs at their default', () => {
      const found = spans('let s = stem() |> noise(scale: 25)\noutput(to_geometry(s))');
      expect(found.get('s<')).toBeUndefined();
      expect(found.get('s')).toEqual({ scale: '25' });
    });

    it('lets a value be changed in place, the node keeps its id', () => {
      const text = 'let s = stem(amount: random_int(1, 8))\noutput(to_geometry(s))';
      const before = compileGraph(text, definitions);
      const id = [...before.paths].find(([, path]) => path === 's.amount')![0];
      const span = before.inputSpans.get(id)!.get('max')!;
      const after = compileGraph(
        text.slice(0, span.start) + '5' + text.slice(span.end),
        definitions
      );
      expect(after.graph.nodes.find((node) => node.id === id)?.props).toEqual({ min: 1, max: 5 });
    });
  });

  describe('the version header', () => {
    it('migrates a text of an older version: angles before 14 were degrees', () => {
      const old = stem('', 'nodarium 13').graph;
      const text = (version: number, angle: string) =>
        compile(
          `nodarium ${version}\nlet s = stem() |> branch(angle: ${angle}, rotation: 10)\n`
            + 'output(to_geometry(s))'
        );
      expect(old.version).toBe(CURRENT_GRAPH_VERSION);
      const v13 = text(13, '30');
      expect(v13.messages).toEqual([]);
      expect(v13.graph.version).toBe(CURRENT_GRAPH_VERSION);
      const branch = nodeOf(v13.graph, 'plantarium/branch');
      expect(branch.props!.angle).toBeCloseTo(Math.PI / 6, 6);
      expect(branch.props!.rotation).toBeCloseTo(Math.PI / 18, 6);
      // a unit says what a value is in every version
      const unit = nodeOf(text(13, '30deg').graph, 'plantarium/branch');
      expect(unit.props!.angle).toBeCloseTo(Math.PI / 6, 6);
      const today = nodeOf(text(CURRENT_GRAPH_VERSION, '30').graph, 'plantarium/branch');
      expect(today.props!.angle).toBe(30);
    });

    it('runs the migrations whose effect lives in values: to_geometry bakes before 17', () => {
      const bake = (version: number) =>
        nodeOf(stem('', `nodarium ${version}`).graph, 'plantarium/to_geometry').props!.bake;
      expect(bake(16)).toBe(1);
      expect(bake(17)).toBeUndefined();
    });

    it('keeps the ids and the names of the nodes a migration leaves', () => {
      const { graph, paths, sourceMap } = stem('length: 0.4', 'nodarium 16');
      const node = nodeOf(graph, 'plantarium/stem');
      expect(paths.get(node.id)).toBe('s');
      expect(sourceMap.get(node.id)).toBeDefined();
    });

    it('refuses an angle node into an old angle input, the migration would convert it twice', () => {
      expect(
        compile(
          'nodarium 13\nlet s = stem() |> branch(angle: random(10deg, 20deg))\noutput(to_geometry(s))'
        ).messages
      ).toEqual([
        't:2:26: error wrong-unit: in a text of version 13 branch angle takes degrees as plain '
        + 'numbers, the migration to radians would convert a node with an angle unit twice; write '
        + 'the angles without a unit, or the text for version 14'
      ]);
    });

    it('refuses a version that does not exist', () => {
      expect(stem('', `nodarium ${CURRENT_GRAPH_VERSION + 1}`).messages).toEqual([
        `t:1:10: error version: there is no graph version ${
          CURRENT_GRAPH_VERSION + 1
        }, the versions go from 0 to ${CURRENT_GRAPH_VERSION}`
      ]);
    });

    it.each(['fern', 'daisy', 'porcini'])(
      'compiles and migrates the text of the %s written for every older version',
      (id) => {
        const text = printGraph(template(id), definitions).replace(/^nodarium \d+/, '');
        for (let version = 0; version < CURRENT_GRAPH_VERSION; version++) {
          // before 14 an angle node with a unit is refused, the migration would scale it again,
          // and before 20 an instance has a size instead of the scale the text of today writes
          const errors = compile(`nodarium ${version}${text}`).diagnostics.filter((d) =>
            d.severity === 'error'
            && !(version < 14 && d.code === 'wrong-unit')
            && !(version < 20 && d.code === 'unknown-input' && d.suggestion === 'size')
          );
          expect(errors.map((d) => `${version}: ${d.message}`)).toEqual([]);
        }
      }
    );
  });

  describe('helpers', () => {
    const value = (expr: string) => compile(`output(to_geometry(stem(length: ${expr})))`);

    it('expands lerp(a, b, t) to a + (b - a) * t, a made once', () => {
      const { graph, paths, messages } = value('lerp(random(1cm, 2cm), 5cm, time)');
      expect(messages).toEqual([]);
      const named = new Map(graph.nodes.map((n) => [paths.get(n.id), n]));
      const [add, step, range] = ['.length', '.length.step', '.length.range'].map((p) =>
        named.get(`_output.input.input${p}`)!
      );
      expect([add, step, range].map((n) => n.props!.op_type)).toEqual([0, 2, 1]);
      expect(range.props!.a).toBe(0.05);
      const random = named.get('_output.input.input.length.a')!;
      expect(random.type).toBe('max/core/random');
      expect(linksInto(graph, add)).toEqual(['a<-random.0', 'b<-math.0']);
      expect(linksInto(graph, range)).toEqual(['b<-random.0']);
      expect(linksInto(graph, step)).toEqual(['a<-math.0', 'b<-time.0']);
    });

    it('expands clamp(x, min, max) to a straight curve read at (x - min) / (max - min)', () => {
      const { graph, paths, messages } = value('clamp(time * 3cm, 1cm, 2cm)');
      expect(messages).toEqual([]);
      const curve = nodeOf(graph, 'core/curve');
      expect(paths.get(curve.id)).toBe('_output.input.input.length');
      expect(curve.props).toEqual({ curve: [0, 0, 1, 1], min: 0.01, max: 0.02 });
      const divide = graph.nodes.find((n) => n.props?.op_type === 3)!;
      expect(divide.props!.b).toBeCloseTo(0.01, 12);
      expect(linksInto(graph, curve)).toEqual(['value<-math.0']);
    });

    it('folds a helper of numbers, and pipes into its first argument', () => {
      expect(nodeOf(value('lerp(1, 3, 0.25)').graph, 'plantarium/stem').props!.length).toBe(1.5);
      expect(nodeOf(value('clamp(5, 3, 1)').graph, 'plantarium/stem').props!.length).toBe(3);
      const piped = value('time |> clamp(0.2, 0.8)');
      expect(piped.messages).toEqual([]);
      expect(nodeOf(piped.graph, 'core/curve').props).toMatchObject({ min: 0.2, max: 0.8 });
    });

    it('reports the mistakes of a helper', () => {
      expect(value('lerp(1, 2)').messages).toEqual([
        't:1:33: error missing-argument: lerp(a, b, t) needs t'
      ]);
      expect(value('lerp(1, 2, time, 4)').messages).toEqual([
        't:1:50: error too-many-arguments: lerp(a, b, t) takes no more arguments'
      ]);
      expect(value('clamp(time, mni: 1, max: 2)').messages).toEqual([
        't:1:45: error unknown-input: clamp(x, min, max) has no input mni, did you mean "min"?',
        't:1:33: error missing-argument: clamp(x, min, max) needs min'
      ]);
      expect(value('lerp(1cm, 2deg, time)').messages).toEqual([
        't:1:33: error wrong-unit: lerp mixes lengths and angles'
      ]);
      expect(value('lerp(1cm, 2cm, time * 1cm)').messages).toEqual([
        't:1:48: error wrong-unit: lerp t has no unit, it goes from 0 at a to 1 at b'
      ]);
      expect(value('clamp(time, 1, 1)').messages).toEqual([
        't:1:33: error wrong-type: clamp min and max are the same number'
      ]);
    });

    it('lets a binding or a group take the name of a helper', () => {
      const group = compile(
        'group lerp() -> (p: path) {\n  return stem()\n}\noutput(to_geometry(lerp()))'
      );
      expect(group.messages).toEqual([]);
    });
  });

  it('makes debug(x) a debug node', () => {
    const { graph, messages } = compile(
      'let s = stem()\ndebug(s |> gravity())\noutput(to_geometry(s))'
    );
    expect(messages).toEqual([]);
    const debug = graph.nodes.find((n) => n.type === '__internal/node/debug')!;
    expect(linksInto(graph, debug)).toEqual(['input<-gravity.0']);
  });

  describe('ambiguous names', () => {
    const twoJoins = new Map(definitions);
    twoJoins.set('max/myzel/join', {
      ...definitions.get('max/plantarium/join')!,
      id: 'max/myzel/join'
    });

    it('refuses a short name two collections have, with the qualified names as the fix', () => {
      const text = 'output(to_geometry(join(stem(), stem())))';
      const compiled = compileGraph(text, twoJoins);
      expect(compiled.diagnostics.map((d) => formatDiagnostic('t', text, d))).toEqual([
        't:1:20: error ambiguous-node: join is plantarium.join or myzel.join, write one of them'
      ]);
      expect(compiled.diagnostics[0].suggestion).toBe('plantarium.join');
      const qualified = 'output(to_geometry(myzel.join(stem(), stem())))';
      expect(compileGraph(qualified, twoJoins).diagnostics).toEqual([]);
    });
  });

  it('maps the issues of validateGraph to the text of the node', () => {
    expect(compile('let s = stem()\nlet t = s |> gravity()\noutput(to_geometry(s))').messages)
      .toEqual([
        "t:2:14: warning unreachable-node: gravity (t) doesn't lead to the output, it never runs"
      ]);
  });
});
