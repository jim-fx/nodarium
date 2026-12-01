import { compileGraph, formatDiagnostic, printGraph } from '@nodarium/lang';
import { CURRENT_GRAPH_VERSION, type Graph, type NodeDefinition } from '@nodarium/runtime';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  bindingNames,
  graphKey,
  indexOfText,
  mergeCompiled,
  nodeAtOffset,
  spanOfNode,
  type TextIndex
} from './text-graph';

function readDefinitions() {
  const root = new URL('../../../../nodes/max/', import.meta.url);
  const definitions = new Map<string, NodeDefinition>();
  for (const collection of readdirSync(root)) {
    for (const node of readdirSync(new URL(`${collection}/`, root))) {
      try {
        const url = new URL(`${collection}/${node}/src/definition.json`, root);
        const definition = JSON.parse(readFileSync(url, 'utf8')) as NodeDefinition;
        if (typeof definition.id === 'string') definitions.set(definition.id, definition);
      } catch {
        // a folder without a node
      }
    }
  }
  return definitions;
}

const definitions = readDefinitions();

function compiled(body: string) {
  const text = `nodarium ${CURRENT_GRAPH_VERSION}\n${body}`;
  const result = compileGraph(text, definitions);
  expect(result.diagnostics.map((d) => formatDiagnostic('t', text, d))).toEqual([]);
  return result;
}

/** A graph as the editor has it: small ids, positions, a muted node and an exposed input */
function editorGraph(body: string): Graph {
  const graph = compiled(body).graph;
  let next = 0;
  const renumber = (level: Pick<Graph, 'nodes' | 'edges' | 'frames'>) => {
    const ids = new Map(level.nodes.map((node) => [node.id, next++]));
    level.nodes = level.nodes.map((node, i) => ({
      ...node,
      id: ids.get(node.id)!,
      position: [i * 10, i * 20]
    }));
    level.edges = level.edges.map(([a, o, b, k]) => [ids.get(a)!, o, ids.get(b)!, k]);
    level.frames = level.frames?.map((f) => ({ ...f, nodes: f.nodes.map((n) => ids.get(n)!) }));
  };
  const groupIds = new Map(graph.groups.map((group) => [group.id, next++]));
  renumber(graph);
  for (const group of graph.groups) renumber(group);
  for (const node of [...graph.nodes, ...graph.groups.flatMap((g) => g.nodes)]) {
    if (node.props?.groupId !== undefined) {
      node.props.groupId = groupIds.get(node.props.groupId as number)!;
    }
  }
  graph.groups = graph.groups.map((group) => ({ ...group, id: groupIds.get(group.id)! }));
  return graph;
}

/** The text of the graph as the panel shows it, and where its nodes stand in it */
function opened(graph: Graph, index?: TextIndex) {
  const text = printGraph(graph, definitions, { names: index && bindingNames(index) });
  return { text, index: indexOfText(graph, text, definitions) };
}

function apply(graph: Graph, index: TextIndex, text: string) {
  const result = compileGraph(text, definitions);
  expect(result.ok).toBe(true);
  return mergeCompiled(graph, result, index, definitions);
}

function byType(graph: Graph, type: string) {
  return graph.nodes.filter((node) => node.type === `max/${type}`);
}

const PLANT = 'frame "Stems" green {\n'
  + '  let stems = stem(length: random(1, 2) * time, thickness: 1cm)\n'
  + '    |> gravity(strength: 0.3)\n'
  + '}\n'
  + 'output(to_geometry(stems |> noise()))';

describe('mergeCompiled', () => {
  it('keeps the ids, positions, muted flags and exposed inputs of the nodes of the text', () => {
    const graph = editorGraph(PLANT);
    const stem = byType(graph, 'plantarium/stem')[0];
    stem.muted = true;
    stem.exposed = ['origin'];
    const { text, index } = opened(graph);
    expect(text).toContain('thickness: 1cm');

    const merged = apply(graph, index, text.replace('thickness: 1cm', 'thickness: 3cm')).graph;

    expect(merged.nodes.map((n) => [n.id, n.type, n.position]).sort()).toEqual(
      graph.nodes.map((n) => [n.id, n.type, n.position]).sort()
    );
    expect(merged.edges.sort()).toEqual(graph.edges.sort());
    const after = byType(merged, 'plantarium/stem')[0];
    expect(after.props?.thickness).toBeCloseTo(0.03);
    expect(after.muted).toBe(true);
    expect(after.exposed).toEqual(['origin']);
    expect(merged.frames?.map((f) => [f.label, f.nodes.sort()])).toEqual(
      graph.frames?.map((f) => [f.label, f.nodes.sort()])
    );
  });

  it('adds new nodes without a position and leaves out those the text lost', () => {
    const graph = editorGraph(PLANT);
    const { text, index } = opened(graph);
    const merged = apply(
      graph,
      index,
      text.replace('|> gravity(strength: 0.3)', '|> gravity(strength: 0.3) |> roll()')
        .replace('noise(stems)', 'stems')
    ).graph;

    const roll = byType(merged, 'plantarium/roll')[0];
    expect(roll.position).toBeUndefined();
    expect(graph.nodes.some((n) => n.id === roll.id)).toBe(false);
    expect(byType(merged, 'plantarium/noise')).toEqual([]);
    expect(byType(merged, 'plantarium/gravity')[0].id).toBe(
      byType(graph, 'plantarium/gravity')[0].id
    );
    expect(byType(merged, 'core/random')[0].id).toBe(byType(graph, 'core/random')[0].id);
  });

  it('keeps the ids of the nodes of a binding that was renamed', () => {
    const graph = editorGraph(PLANT);
    const { text, index } = opened(graph);
    const merged = apply(graph, index, text.replaceAll('stems', 'shoots'));
    expect(merged.graph.nodes.map((n) => n.id).sort()).toEqual(graph.nodes.map((n) => n.id).sort());
    expect(graphKey(merged.graph, definitions)).toBe(graphKey(graph, definitions));
  });

  it('keeps the names of the last compile when the graph is printed again', () => {
    const graph = editorGraph(PLANT);
    const { text, index } = opened(graph);
    expect(text).toContain('let stems =');
    const merged = apply(graph, index, text.replaceAll('stems', 'my_stems').replace('0.3', '0.5'));
    const reprinted = opened(merged.graph, merged.index).text;
    expect(reprinted).toContain('let my_stems =');
    expect(reprinted).toContain('strength: 0.5');
  });

  it('keeps the ids of a group and its nodes', () => {
    const graph = editorGraph(
      'group Bend(stipe: path, strength: float = 0.3) -> (stipe: path) {\n'
        + '  return stipe |> gravity(strength: strength)\n'
        + '}\n'
        + 'let stems = stem(length: 1) |> Bend(strength: 0.2)\n'
        + 'output(to_geometry(stems))'
    );
    graph.groups[0].inputs!.strength.label = 'How strong';
    const { text, index } = opened(graph);
    const merged = apply(
      graph,
      index,
      text.replace('|> gravity(strength: strength)', '|> gravity(strength: strength * 2)')
    ).graph;

    expect(merged.groups.map((g) => g.id)).toEqual(graph.groups.map((g) => g.id));
    const [before, after] = [graph.groups[0], merged.groups[0]];
    const gravity = (g: typeof before) => g.nodes.find((n) => n.type.endsWith('/gravity'))!;
    expect(gravity(after).id).toBe(gravity(before).id);
    expect(gravity(after).position).toEqual(gravity(before).position);
    expect(after.nodes.some((n) => n.type === 'max/core/math' && !n.position)).toBe(true);
    expect(after.inputs!.strength.label).toBe('How strong');
    const call = merged.nodes.find((n) => n.props?.groupId !== undefined)!;
    expect(call.props!.groupId).toBe(after.id);
    expect(call.id).toBe(graph.nodes.find((n) => n.props?.groupId !== undefined)!.id);
  });
});

describe('the source map of the panel', () => {
  const GROUPED = 'group Bend(stipe: path, strength: float = 0.3) -> (stipe: path) {\n'
    + '  let bent = stipe |> gravity(strength: strength)\n'
    + '  return bent\n'
    + '}\n'
    + 'let stems = stem(length: 30cm) |> Bend(strength: 0.2)\n'
    + 'output(to_geometry(stems))';

  it('finds the call of a node in the text, also of one inside a group', () => {
    const graph = editorGraph(GROUPED);
    const { text, index } = opened(graph);
    const span = (ref: { id: number; group?: number }) => {
      const found = spanOfNode(index, ref);
      return found && text.slice(found.start, found.end);
    };
    expect(span({ id: byType(graph, 'plantarium/stem')[0].id })).toBe('stem(length: 30cm)');
    const group = graph.groups[0];
    const gravity = group.nodes.find((n) => n.type.endsWith('/gravity'))!;
    expect(span({ id: gravity.id, group: group.id })).toBe('gravity(strength: strength)');
    expect(span({ id: gravity.id })).toBeUndefined();
  });

  it('finds the node at the cursor: a binding name or the smallest call around it', () => {
    const graph = editorGraph(GROUPED);
    // the text as it was typed, its print would name the bindings after the nodes
    const text = `nodarium ${CURRENT_GRAPH_VERSION}\n${GROUPED}`;
    const index = indexOfText(graph, text, definitions);
    const at = (needle: string, shift = 1) =>
      nodeAtOffset(index, text, text.indexOf(needle) + shift);
    const stem = byType(graph, 'plantarium/stem')[0].id;
    const call = graph.nodes.find((n) => n.props?.groupId !== undefined)!.id;
    const group = graph.groups[0];
    const gravity = group.nodes.find((n) => n.type.endsWith('/gravity'))!.id;

    expect(at('stem(length')).toEqual({ id: stem });
    expect(at('length: 30cm', 9)).toEqual({ id: stem });
    // the binding stems is the group call at the end of its chain
    expect(at('let stems', 5)).toEqual({ id: call });
    expect(at('(stems)', 2)).toEqual({ id: call });
    expect(at('let bent', 5)).toEqual({ id: gravity, group: group.id });
    expect(at('return bent', 8)).toEqual({ id: gravity, group: group.id });
    expect(at('nodarium', 0)).toBeUndefined();
  });

  it('moves with the text that was applied', () => {
    const graph = editorGraph(PLANT);
    const { text, index } = opened(graph);
    const edited = `// a comment\n${text}`;
    const merged = apply(graph, index, edited);
    const stem = byType(graph, 'plantarium/stem')[0].id;
    expect(spanOfNode(merged.index, { id: stem })!.start).toBe(edited.indexOf('stem('));
  });
});
