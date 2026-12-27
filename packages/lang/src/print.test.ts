import { CURRENT_GRAPH_VERSION, type Graph } from '@nodarium/runtime';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareFingerprints,
  compileGraph,
  fingerprint,
  formatDiagnostic,
  formatSource,
  PrintError,
  printGraph
} from './index';
import { allDefinitions } from './lang-test-utils';

const definitions = allDefinitions();

function template(id: string): Graph {
  return JSON.parse(
    readFileSync(new URL(`../../runtime/templates/${id}.json`, import.meta.url), 'utf8')
  );
}

function compiled(text: string) {
  const result = compileGraph(text, definitions);
  expect(result.diagnostics.map((d) => formatDiagnostic('t', text, d))).toEqual([]);
  return result.graph;
}

/** The text of a graph written as text, printed back */
function reprint(text: string) {
  return printGraph(compiled(`nodarium ${CURRENT_GRAPH_VERSION}\n${text}`), definitions);
}

/** The statements of a printed text, without the header */
function body(text: string) {
  return text.split('\n').slice(2).join('\n').trim();
}

function graph(nodes: Graph['nodes'], edges: Graph['edges'] = []): Graph {
  return { id: 0, version: CURRENT_GRAPH_VERSION, nodes, edges, groups: [] };
}

describe('printGraph', () => {
  it.each(['fern', 'daisy'])('prints the %s as text that builds the same', (id) => {
    const graph = template(id);
    const text = printGraph(graph, definitions);
    const differences = compareFingerprints(
      fingerprint(graph, definitions),
      fingerprint(compiled(text), definitions)
    );
    expect(differences).toEqual([]);
  });

  it.each(['fern', 'daisy'])('prints the %s compiled again as the same text', (id) => {
    const text = printGraph(template(id), definitions);
    expect(printGraph(compiled(text), definitions)).toBe(text);
    expect(formatSource(text).text).toBe(text);
  });

  it('writes lengths in the unit of the project, angles in deg when exact, else in rad', () => {
    expect(body(reprint(
      'meta { unit: cm }\n'
        + 'let s = stem(origin: vec3(0, 2mm, 0), length: 40cm, thickness: 0.0123456789)\n'
        + '  |> rotate(angle: 90deg) |> rotate(angle: 0.3rad) |> rotate(angle: golden)\n'
        + 'output(to_geometry(s))'
    ))).toBe(
      'let stems = stem(origin: vec3(0, 0.2cm, 0), length: 40cm, thickness: 1.23456789cm)\n'
        + '  |> rotate(angle: 90deg)\n'
        + '  |> rotate(angle: 0.3rad)\n'
        + '  |> rotate(angle: golden)\n\n'
        + 'output(to_geometry(stems))'
    );
  });

  it('puts the unit on one factor of a product, and on both sides of a sum', () => {
    const text = reprint(
      'meta { unit: mm }\n'
        + 'let a = stem(length: random(4cm, 7cm) * time, thickness: 2mm * curve(time))\n'
        + '  |> rotate(angle: (curve(min: 40, max: 80) + random(-8, 8)) * 1deg)\n'
        + 'output(to_geometry(a))'
    );
    expect(text).toContain('length: random(40mm, 70mm) * time');
    expect(text).toContain('thickness: 2mm * curve(time)');
    expect(text).toContain('angle: (curve(min: 40, max: 80) + random(-8, 8)) * 1deg');
  });

  it('leaves out defaults, but not the min and max of random', () => {
    const text = reprint(
      'output(to_geometry(stem(length: random(1, 2), thickness: 0.2m, amount: 1)))'
    );
    expect(body(text)).toBe('output(to_geometry(stem(length: random(100cm, 200cm))))');
  });

  it('writes colours as hex, selects and flags by name', () => {
    const text = reprint(
      'let s = stem() |> rotate(axis: y, spread) |> set_color(mix_color(#58802e, #3E682A))\n'
        + 'output(to_geometry(s |> instance(geometry: leaf(), pick: index, face: path)))'
    );
    expect(text).toContain('rotate(axis: y, spread)');
    expect(text).toContain('set_color(color: mix_color(#58802E, #3E682A))');
    expect(text).toContain('pick: index');
    expect(text).toContain('face: path');
  });

  it('binds a node read twice and writes one read once where it is read', () => {
    expect(body(reprint(
      'let age = time * random(1, 2)\n'
        + 'let s = stem(length: curve(age), thickness: curve(age, max: 0.01))\n'
        + 'output(to_geometry(join(s |> gravity(), s |> noise())))'
    ))).toBe([
      'let age = time * random(1, 2)',
      'let stems = stem(length: curve(age), thickness: curve(age, max: 1cm))',
      'output(to_geometry(join(gravity(stems), noise(stems))))'
    ].join('\n'));
  });

  it('names a binding after its frame or what it makes, never twice the same', () => {
    const text = reprint(
      'frame "Fronds" brown {\n'
        + '  let a = stem(length: random(1, 2) * time)\n'
        + '  let b = a |> branch(length: 1cm)\n'
        + '  let c = a |> noise()\n'
        + '  let d = leaf()\n'
        + '}\n'
        + 'output(to_geometry(join(b, c, b |> instance(geometry: d), c |> instance(geometry: d))))'
    );
    const names = [...text.matchAll(/let ([a-z_0-9]+)/g)].map((m) => m[1]);
    expect(names).toEqual(['frond_stems', 'fronds', 'frond_stems2', 'frond_leaves']);
  });

  it('keeps the names it is given while they are free', () => {
    const text = `nodarium ${CURRENT_GRAPH_VERSION}\n`
      + 'frame "Fronds" brown {\n'
      + '  let a = stem(length: random(1, 2) * time)\n'
      + '  let b = a |> branch(length: 1cm)\n'
      + '  let c = a |> noise()\n'
      + '  debug(b)\n'
      + '}\n'
      + 'output(to_geometry(join(b, c)))';
    const result = compileGraph(text, definitions);
    const kept = new Map([...result.paths].map(([id, path]) => [id, path]));
    // `stem` names a node, no binding may take it
    for (const [id, path] of kept) if (path === 'c') kept.set(id, 'stem');
    const printed = printGraph(result.graph, definitions, { names: (id) => kept.get(id) });
    const names = [...printed.matchAll(/let ([a-z_0-9]+)/g)].map((m) => m[1]);
    expect(names).toEqual(['a', 'b', 'fronds']);
    expect(printed).toContain('debug(b)');
  });

  it('keeps every binding of a text with keepBindings, also one read once', () => {
    const text = `nodarium ${CURRENT_GRAPH_VERSION}\n`
      + 'let radius = random(1, 2)\n'
      + 'let trunk = stem(length: radius)\n'
      + 'let bent = trunk |> noise()\n'
      + 'output(to_geometry(bent))';
    const result = compileGraph(text, definitions);
    const names = (id: number) => result.paths.get(id);
    const plain = printGraph(result.graph, definitions, { names });
    const kept = printGraph(result.graph, definitions, { names, keepBindings: true });
    expect(plain).not.toContain('let radius');
    expect(plain).not.toContain('let trunk');
    expect([...kept.matchAll(/let ([a-z_0-9]+)/g)].map((m) => m[1])).toEqual([
      'radius',
      'trunk',
      'bent'
    ]);
    expect(printGraph(result.graph, definitions, { keepBindings: true })).toBe(
      printGraph(result.graph, definitions)
    );
    const again = compileGraph(kept, definitions);
    expect(again.diagnostics).toEqual([]);
    expect(
      compareFingerprints(
        fingerprint(again.graph, definitions),
        fingerprint(result.graph, definitions)
      )
    ).toEqual([]);
    expect(
      compareFingerprints(
        fingerprint(compileGraph(plain, definitions).graph, definitions),
        fingerprint(result.graph, definitions)
      )
    ).toEqual([]);
  });

  it('prints the frames in reading order, then the free nodes, then the output', () => {
    const plant = compiled([
      `nodarium ${CURRENT_GRAPH_VERSION}`,
      'frame "Stems" { let stems = stem() }',
      'frame "Bend" { let bent = stems |> gravity(elasticity: 0.5) }',
      'frame "Branches" { let twigs = bent |> branch(amount: 4) }',
      'output(to_geometry(twigs))'
    ].join('\n'));
    plant.frames!.forEach((frame, i) => {
      for (const node of plant.nodes) {
        if (frame.nodes.includes(node.id)) node.position = [i * 100, 0];
      }
    });
    const reversed = { ...plant, frames: [...plant.frames!].reverse() };
    const frames = [...printGraph(reversed, definitions).matchAll(/frame "([^"]+)"/g)];
    expect(frames.map((m) => m[1])).toEqual(['Stems', 'Bend', 'Branches']);
  });

  it('drops values an edge replaces, defaults and the alpha a curve reads anyway', () => {
    const text = printGraph(
      graph([
        { id: 1, type: 'max/core/output' },
        { id: 2, type: 'max/plantarium/to_geometry' },
        { id: 3, type: 'max/plantarium/stem', props: { length: 9, thickness: 0.2, taper: 0.5 } },
        { id: 4, type: 'max/core/curve', props: { min: 0, max: 0.5, value: 0.3 } },
        { id: 5, type: 'max/core/alpha', props: { direction: 0 } }
      ], [[3, 0, 2, 'input'], [2, 0, 1, 'input'], [4, 0, 3, 'length'], [5, 0, 4, 'value']]),
      definitions
    );
    expect(body(text)).toBe(
      'output(to_geometry(stem(length: curve(max: 50cm), taper: 0.5)))'
    );
  });

  it('drops props of inputs a node no longer has, they build nothing', () => {
    const old = graph([
      { id: 1, type: 'max/core/output' },
      { id: 2, type: 'max/plantarium/to_geometry' },
      { id: 3, type: 'max/plantarium/stem' },
      { id: 4, type: 'max/plantarium/gravity', props: { depth: 1, mode: 1, elasticity: 0.5 } }
    ], [[3, 0, 4, 'plant'], [4, 0, 2, 'input'], [2, 0, 1, 'input']]);
    const text = printGraph(old, definitions);
    expect(body(text)).toBe(
      'let stems = stem() |> gravity(elasticity: 0.5)\noutput(to_geometry(stems))'
    );
    expect(compareFingerprints(
      fingerprint(old, definitions),
      fingerprint(compiled(text), definitions)
    )).toEqual([]);
  });

  it('keeps a node that leads nowhere', () => {
    const text = printGraph(
      graph([
        { id: 1, type: 'max/core/output' },
        { id: 2, type: 'max/plantarium/to_geometry' },
        { id: 3, type: 'max/plantarium/stem' },
        { id: 4, type: 'max/plantarium/leaf' }
      ], [[3, 0, 2, 'input'], [2, 0, 1, 'input']]),
      definitions
    );
    expect(body(text)).toBe('let leaves = leaf()\noutput(to_geometry(stem()))');
  });

  it('prints the groups first, a group after those it uses, then the frames', () => {
    const text = 'group Stipe(\n'
      + '  // how far it has grown, from 0 = not come up yet to 1 = an old funnel with a wavy\n'
      + '  // margin\n'
      + '  age: float = 1 in 0..1,\n'
      + '  length: float = 0 in 0..20cm,\n'
      + '  places: points,\n'
      + ') -> (stipe: path, strands: path) {\n'
      + '  let stipe = places |> stem(length: length * age) |> Bend()\n\n'
      + '  return (stipe, stipe |> strands())\n'
      + '}\n\n'
      + 'group Bend(stipe: path, strength: float = 0.3) -> (stipe: path) {\n'
      + '  return stipe |> gravity(strength: strength)\n'
      + '}\n\n'
      + 'frame "Stipe" brown {\n'
      + '  let stipe = Stipe(age: random(0.3, 1, once), length: 8cm)\n'
      + '}\n\n'
      + 'output(to_geometry(join(stipe, stipe.strands)))';
    expect(body(reprint(text))).toBe(
      'group Bend(stipe: path, strength: float = 0.3) -> (stipe: path) {\n'
        + '  return stipe |> gravity(strength: strength)\n'
        + '}\n\n'
        + 'group Stipe(\n'
        + '  // how far it has grown, from 0 = not come up yet to 1 = an old funnel with a wavy margin\n'
        + '  age: float = 1 in 0..1,\n'
        + '  length: float = 0 in 0..20cm,\n'
        + '  places: points,\n'
        + ') -> (stipe: path, strands: path) {\n'
        + '  let bend = places |> stem(length: length * age) |> Bend()\n'
        + '  return (bend, strands(bend))\n'
        + '}\n\n'
        + 'frame "Stipe" brown {\n'
        + '  let stipe = Stipe(random(0.3, 1, once), length: 8cm)\n'
        + '}\n\n'
        + 'output(to_geometry(join(stipe, stipe.strands)))'
    );
  });

  it('keeps the unit of a parameter on one of its values, a 0 if no other has one', () => {
    const text = 'group G(a: float = 0cm, b: float = 0deg, c: float = 0 in 0..2cm) -> (p: path) {\n'
      + '  return stem(length: a + c, thickness: b)\n'
      + '}\n\n'
      + 'output(to_geometry(G()))';
    const group = compiled(`nodarium ${CURRENT_GRAPH_VERSION}\n${text}`).groups[0];
    expect(Object.values(group.inputs!).map((input) => 'unit' in input && input.unit)).toEqual([
      'm',
      'rad',
      'm'
    ]);
    expect(reprint(text)).toContain(
      'group G(a: float = 0cm, b: float = 0deg, c: float = 0 in 0..2cm)'
    );
  });

  it('writes lerp and clamp again, also when their parts are bound', () => {
    const text = 'meta { unit: cm }\n'
      + 'let age = random(0.2, 1)\n'
      + 'let s = stem(\n'
      + '  length: lerp(age, 40cm, curve(time)),\n'
      + '  thickness: clamp(time * 1cm, 0.5cm, age * 2cm),\n'
      + '  taper: lerp(0.2, 0.8, alpha),\n'
      + ')\n'
      + 'output(to_geometry(s))';
    const printed = reprint(text);
    expect(body(printed)).toBe([
      'let length = random(0.2, 1)',
      'let thickness = length * 0.02',
      '',
      'output(',
      '  to_geometry(',
      '    stem(',
      '      length: lerp(length, 40cm, curve(time)),',
      '      thickness: clamp(time * 1cm, 0.5cm, thickness),',
      '      taper: lerp(0.2, 0.8, alpha),',
      '    ),',
      '  ),',
      ')'
    ].join('\n'));
    const graph = compiled(`nodarium ${CURRENT_GRAPH_VERSION}\n${text}`);
    expect(compareFingerprints(
      fingerprint(graph, definitions),
      fingerprint(compiled(printed), definitions)
    )).toEqual([]);
    expect(printGraph(compiled(printed), definitions)).toBe(printed);
  });

  it('writes the arithmetic of a lerp that misses a part as it is', () => {
    expect(body(reprint('output(to_geometry(stem(length: 0.2 + (0.8 - time) * time)))'))).toBe(
      'output(to_geometry(stem(length: 20cm + (80cm - time) * time)))'
    );
  });

  it('writes a debug node as a statement of its own, in its frame', () => {
    const text = 'frame "Stems" brown {\n'
      + '  let stems = stem()\n'
      + '  debug(gravity(stems), amount: 0.5)\n'
      + '}\n\n'
      + 'debug(stems)\n'
      + 'output(to_geometry(stems))';
    expect(body(reprint(text))).toBe(text);
  });

  it('writes a short name two collections have with its collection', () => {
    const twoJoins = new Map(definitions);
    twoJoins.set('max/myzel/join', {
      ...definitions.get('max/plantarium/join')!,
      id: 'max/myzel/join'
    });
    twoJoins.set('max/core/lerp', {
      ...definitions.get('max/plantarium/stem')!,
      id: 'max/core/lerp'
    });
    const text = printGraph(
      graph([
        { id: 1, type: 'max/core/output' },
        { id: 2, type: 'max/plantarium/to_geometry' },
        { id: 3, type: 'max/myzel/join' },
        { id: 4, type: 'max/plantarium/stem' },
        { id: 5, type: 'max/core/lerp' as Graph['nodes'][0]['type'] }
      ], [[4, 0, 3, 'a'], [5, 0, 3, 'b'], [3, 0, 2, 'input'], [2, 0, 1, 'input']]),
      twoJoins
    );
    expect(body(text)).toBe('output(to_geometry(myzel.join(stem(), b: core.lerp())))');
    expect(compileGraph(text, twoJoins).diagnostics).toEqual([]);
  });

  it('refuses a group node of a group the graph does not have', () => {
    const withGroup: Graph = {
      ...graph([{
        id: 1,
        type: '__internal/group/instance' as Graph['nodes'][0]['type'],
        props: { groupId: 2 }
      }]),
      groups: [{ id: 1, nodes: [], edges: [] }]
    };
    expect(() => printGraph(withGroup, definitions)).toThrow(PrintError);
  });
});
