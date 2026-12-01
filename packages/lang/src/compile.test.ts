import type { Graph } from '@nodarium/runtime';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareFingerprints,
  compileGraph,
  fingerprint,
  formatDiagnostic,
  isGraphText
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

function compile(text: string) {
  const compiled = compileGraph(text, definitions);
  return { ...compiled, messages: compiled.diagnostics.map((d) => formatDiagnostic('t', text, d)) };
}

/** A graph of one stem, with `args` on the stem */
function stem(args: string, before = '') {
  return compile(`${before}\nlet s = stem(${args})\noutput(to_geometry(s))`);
}

function nodeOf(graph: Graph, type: string) {
  return graph.nodes.find((node) => node.type === `max/${type}`)!;
}

function linksInto(graph: Graph, node: { id: number }) {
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

  it.each([['fern.nds', 'fern'], ['daisy.nds', 'daisy']])(
    'builds what the template builds from %s',
    (file, id) => {
      const text = example(file);
      const compiled = compileGraph(text, definitions);
      expect(compiled.diagnostics.map((d) => formatDiagnostic(file, text, d))).toEqual([]);
      const differences = compareFingerprints(
        fingerprint(template(id), definitions),
        fingerprint(compiled.graph, definitions)
      );
      expect(differences).toEqual([]);
    }
  );

  it('compiles every whole graph of docs/LANGUAGE.md', () => {
    const doc = readFileSync(new URL('../../../docs/LANGUAGE.md', import.meta.url), 'utf8');
    const graphs = [...doc.matchAll(/^```\w*\n([\s\S]*?)^```$/gm)].map((m) => m[1]).filter(
      isGraphText
    );
    expect(graphs.length).toBeGreaterThan(0);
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
      'nodarium 19\nmeta { title: "Fern", unit: cm }\nsettings { time.t: 0.5 }\noutput(to_geometry(stem()))'
    );
    expect(graph).toMatchObject({
      version: 19,
      meta: { title: 'Fern', unit: 'cm' },
      settings: { 'time.t': 0.5 }
    });
  });

  it('maps the issues of validateGraph to the text of the node', () => {
    expect(compile('let s = stem()\nlet t = s |> gravity()\noutput(to_geometry(s))').messages)
      .toEqual([
        "t:2:14: warning unreachable-node: gravity (t) doesn't lead to the output, it never runs"
      ]);
  });
});
