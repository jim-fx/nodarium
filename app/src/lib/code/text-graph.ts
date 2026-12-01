import {
  type Compiled,
  compileGraph,
  fingerprint,
  groupLines,
  nodeLines,
  type Span
} from '@nodarium/lang';
import {
  type Frame,
  type Graph,
  GROUP_INPUT,
  GROUP_INSTANCE,
  type GroupDefinition,
  type NodeDefinition,
  type SerializedNode
} from '@nodarium/runtime';
import { hashString53 } from '@nodarium/utils';

/**
 * Where the nodes of the open graph stand in the text of the Code panel, from the last compile of
 * the text or from a compile of its print. The panel keeps it, it is not saved.
 */
export type TextIndex = {
  /** the id in the graph of the node at a name path, `Stipe/stipe` for one of a group */
  nodes: Map<string, number>;
  /** the id in the graph of the group with a name of the text */
  groups: Map<string, number>;
  /** the range of the text that made the node at a name path */
  spans: Map<string, Span>;
};

type Level = { nodes: SerializedNode[]; edges: Graph['edges']; frames?: Frame[] };
type Lines = Map<number, { hash: number }>;

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const WORD_NODES = new Set(['max/core/time', 'max/core/alpha', 'max/plantarium/path_info']);

/** The name of a group in the text, from the path of its Group Input node: `Stipe/(input)` */
function textNames(compiled: Compiled) {
  const names = new Map<number, string>();
  for (const group of compiled.graph.groups) {
    const input = group.nodes.find((node) => node.type === GROUP_INPUT);
    const path = input && compiled.paths.get(input.id);
    if (path) names.set(group.id, path.slice(0, path.lastIndexOf('/')));
  }
  return names;
}

function spansOf(compiled: Compiled) {
  const spans = new Map<string, Span>();
  for (const [id, path] of compiled.paths) {
    const span = compiled.sourceMap.get(id);
    if (span) spans.set(path, span);
  }
  return spans;
}

/** The nodes of a level by what they are, with all they read, and where they go up to the end */
function keys(level: Level, lines: Lines) {
  const readers = new Map<number, Graph['edges']>();
  for (const edge of level.edges) readers.set(edge[0], [...(readers.get(edge[0]) ?? []), edge]);
  const downs = new Map<number, number>();
  const down = (id: number): number => {
    if (!downs.has(id)) {
      downs.set(id, 0);
      const ways = (readers.get(id) ?? [])
        .filter(([, , to]) => lines.has(to))
        .map(([, output, to, key]) => `${output}>${key}.${lines.get(to)!.hash}.${down(to)}`);
      downs.set(id, hashString53(ways.sort().join(' ')));
    }
    return downs.get(id)!;
  };
  const byKey = new Map<string, number[]>();
  for (const [id, { hash }] of lines) {
    const key = `${hash} ${down(id)}`;
    byKey.set(key, [...(byKey.get(key) ?? []), id]);
  }
  return byKey;
}

/** Pairs of a node of `level` and one of `like` that are the same and go the same way */
function sameNodes(
  level: Level,
  lines: Lines,
  like: Level,
  likeLines: Lines,
  matched = new Set<number>(),
  likeMatched = new Set<number>()
) {
  const theirs = keys(like, likeLines);
  const pairs = new Map<number, number>();
  for (const [key, own] of keys(level, lines)) {
    const free = (theirs.get(key) ?? []).filter((likeId) => !likeMatched.has(likeId));
    for (const id of own) {
      if (matched.has(id)) continue;
      const match = free.shift();
      if (match === undefined) break;
      pairs.set(id, match);
    }
  }
  return pairs;
}

/** The groups of `graph` that are those of `like`, by what they hold */
function sameGroups(
  graph: Graph,
  like: Graph,
  definitions: Map<string, NodeDefinition>,
  taken = new Set<number>()
) {
  const likeGroups = groupLines(like, definitions);
  const pairs = new Map<number, number>();
  for (const [id, { hash }] of groupLines(graph, definitions)) {
    const match = [...likeGroups].find(([other, line]) => line.hash === hash && !taken.has(other));
    if (!match) continue;
    pairs.set(id, match[0]);
    taken.add(match[0]);
  }
  return pairs;
}

/**
 * The index of a graph from a text that builds the same, like its print: the nodes of the
 * compiled text are matched to those of the graph by what they are and where they go
 */
export function indexOfText(
  graph: Graph,
  text: string,
  definitions: Map<string, NodeDefinition>
): TextIndex {
  const compiled = compileGraph(text, definitions, { validate: false });
  const index: TextIndex = { nodes: new Map(), groups: new Map(), spans: spansOf(compiled) };
  const names = textNames(compiled);
  const groups = sameGroups(compiled.graph, graph, definitions);
  const add = (pairs: Map<number, number>) => {
    for (const [id, graphId] of pairs) {
      const path = compiled.paths.get(id);
      if (path !== undefined) index.nodes.set(path, graphId);
    }
  };
  add(sameNodes(
    compiled.graph,
    nodeLines(compiled.graph, definitions),
    graph,
    nodeLines(graph, definitions)
  ));
  const compiledLines = groupLines(compiled.graph, definitions);
  const graphLines = groupLines(graph, definitions);
  for (const group of compiled.graph.groups) {
    const graphId = groups.get(group.id);
    const graphGroup = graph.groups.find((g) => g.id === graphId);
    const name = names.get(group.id);
    if (!graphGroup || name === undefined) continue;
    index.groups.set(name, graphGroup.id);
    add(sameNodes(
      group,
      compiledLines.get(group.id)!.nodes,
      graphGroup,
      graphLines.get(graphGroup.id)!.nodes
    ));
  }
  return index;
}

/** The name path of every node of the index, by `group:id`, the group empty at the root */
function pathsOf(index: TextIndex) {
  const paths = new Map<string, string>();
  for (const [path, id] of index.nodes) {
    const slash = path.indexOf('/');
    const group = slash < 0 ? undefined : index.groups.get(path.slice(0, slash));
    if (slash < 0 || group !== undefined) paths.set(`${group ?? ''}:${id}`, path);
  }
  return paths;
}

/** The names the bindings of the text had, for `printGraph` */
export function bindingNames(index: TextIndex) {
  const paths = pathsOf(index);
  return (id: number, group?: number) => {
    const path = paths.get(`${group ?? ''}:${id}`);
    const name = path?.slice(path.indexOf('/') + 1);
    return name && IDENTIFIER.test(name) ? name : undefined;
  };
}

/**
 * Pairs a node of a chain with the node of the old text at the same place of the chain:
 * `stems<` is the node before the last of the chain `stems`, a node added to the chain moves
 * the others
 */
function sameInChain(
  nodes: SerializedNode[],
  paths: Map<number, string>,
  oldNodes: SerializedNode[],
  oldPaths: (id: number) => string | undefined
) {
  const places = new Map<string, { own: [number, string][]; old: [number, string][] }>();
  const placeOf = (node: SerializedNode, path: string) => {
    const key = `${node.type} ${path.replaceAll('<', '')}`;
    if (!places.has(key)) places.set(key, { own: [], old: [] });
    return places.get(key)!;
  };
  for (const node of nodes) {
    const path = paths.get(node.id);
    if (path !== undefined) placeOf(node, path).own.push([node.id, path]);
  }
  for (const node of oldNodes) {
    const path = oldPaths(node.id);
    if (path !== undefined) {
      places.get(`${node.type} ${path.replaceAll('<', '')}`)?.old.push([node.id, path]);
    }
  }
  // from the head of the chain on, the head has the most `<`
  const inOrder = (list: [number, string][]) =>
    list.sort((a, b) => b[1].split('<').length - a[1].split('<').length).map(([id]) => id);
  const pairs = new Map<number, number>();
  for (const { own, old } of places.values()) {
    const olds = inOrder(old);
    inOrder(own).forEach((id, i) => {
      if (olds[i] !== undefined) pairs.set(id, olds[i]);
    });
  }
  return pairs;
}

/**
 * What a text says about a graph, the nodes and the frames it builds, without ids and positions:
 * two graphs with the same key print as the same text
 */
export function graphKey(graph: Graph, definitions: Map<string, NodeDefinition>) {
  const frames = (level: Level) => (level.frames ?? []).map((f) => `${f.label}/${f.color ?? ''}`);
  return JSON.stringify([
    fingerprint(graph, definitions),
    frames(graph),
    graph.groups.map(frames)
  ]);
}

/**
 * The items in the order the old level had them, the new ones after: the undo history keeps the
 * changes of a level, a reordered list would be a change of every item
 */
function inOldOrder<T>(items: T[], old: T[], key: (item: T) => string) {
  const place = new Map(old.map((item, i) => [key(item), i]));
  const rank = (item: T) => place.get(key(item)) ?? old.length;
  return items.map((item, i) => ({ item, i })).sort((a, b) =>
    rank(a.item) - rank(b.item) || a.i - b.i
  )
    .map(({ item }) => item);
}

/** The props of a word node without the zeros, which are its defaults */
function wordProps(node: SerializedNode) {
  return JSON.stringify(Object.entries(node.props ?? {}).filter(([, v]) => v !== 0).sort());
}

function nextFree(id: number, taken: Set<number>) {
  while (taken.has(id)) id++;
  taken.add(id);
  return id;
}

/**
 * The graph a valid compile of the text makes of `graph`. A compiled node takes the node of the
 * graph that had its name path and type, or else one that is the same and goes the same way, and
 * keeps its id (and with it its random values), its position, whether it is muted and its exposed
 * inputs. The other compiled nodes are new and have no position; the nodes of the graph that none
 * took are gone. The groups likewise, by their name in the text or by what they hold.
 */
export function mergeCompiled(
  graph: Graph,
  compiled: Compiled,
  index: TextIndex,
  definitions: Map<string, NodeDefinition>
): { graph: Graph; index: TextIndex } {
  const names = textNames(compiled);
  const groupIds = new Map<number, number>();
  const takenGroups = new Set<number>();
  for (const group of compiled.graph.groups) {
    const name = names.get(group.id);
    const id = name === undefined ? undefined : index.groups.get(name);
    if (id !== undefined && graph.groups.some((g) => g.id === id) && !takenGroups.has(id)) {
      groupIds.set(group.id, id);
      takenGroups.add(id);
    }
  }
  const unnamed: Graph = {
    ...compiled.graph,
    groups: compiled.graph.groups.filter((g) => !groupIds.has(g.id))
  };
  for (const [id, graphId] of sameGroups(unnamed, graph, definitions, takenGroups)) {
    groupIds.set(id, graphId);
  }

  const compiledGroupLines = groupLines(compiled.graph, definitions);
  const graphGroupLines = groupLines(graph, definitions);
  const levels = [
    {
      level: compiled.graph as Level,
      lines: nodeLines(compiled.graph, definitions) as Lines,
      old: graph as Level | undefined,
      oldLines: nodeLines(graph, definitions) as Lines
    },
    ...compiled.graph.groups.map((group) => {
      const old = graph.groups.find((g) => g.id === groupIds.get(group.id));
      return {
        level: group as Level,
        lines: compiledGroupLines.get(group.id)!.nodes as Lines,
        old: old as Level | undefined,
        oldLines: (old ? graphGroupLines.get(old.id)!.nodes : new Map()) as Lines
      };
    })
  ];

  // first every match, then new ids that no kept node or group has
  const taken = new Set<number>(groupIds.values());
  const oldPaths = pathsOf(index);
  const matches = levels.map(({ level, lines, old, oldLines }, i) => {
    const oldGroup = i === 0 ? undefined : (old as GroupDefinition | undefined)?.id;
    const pairs = new Map<number, SerializedNode>();
    if (!old) return pairs;
    const oldById = new Map(old.nodes.map((node) => [node.id, node]));
    const used = new Set<number>();
    for (const node of level.nodes) {
      const path = compiled.paths.get(node.id);
      const oldId = path === undefined ? undefined : index.nodes.get(path);
      const oldNode = oldId === undefined ? undefined : oldById.get(oldId);
      if (!oldNode || oldNode.type !== node.type || used.has(oldNode.id)) continue;
      pairs.set(node.id, oldNode);
      used.add(oldNode.id);
    }
    const inChain = sameInChain(
      level.nodes.filter((node) => !pairs.has(node.id)),
      compiled.paths,
      old.nodes.filter((node) => !used.has(node.id)),
      (id) => oldPaths.get(`${oldGroup ?? ''}:${id}`)
    );
    for (const [id, oldId] of inChain) {
      pairs.set(id, oldById.get(oldId)!);
      used.add(oldId);
    }
    const same = sameNodes(level, lines, old, oldLines, new Set(pairs.keys()), used);
    for (const [id, oldId] of same) {
      pairs.set(id, oldById.get(oldId)!);
      used.add(oldId);
    }
    // a word like `time` makes a node where it is read, one of them takes the node it was
    for (const node of level.nodes) {
      if (pairs.has(node.id) || !WORD_NODES.has(node.type)) continue;
      const oldNode = old.nodes.find((o) =>
        o.type === node.type && !used.has(o.id) && wordProps(o) === wordProps(node)
      );
      if (!oldNode) continue;
      pairs.set(node.id, oldNode);
      used.add(oldNode.id);
    }
    for (const id of used) taken.add(id);
    return pairs;
  });
  for (const group of compiled.graph.groups) {
    if (!groupIds.has(group.id)) groupIds.set(group.id, nextFree(group.id, taken));
  }

  const nextIndex: TextIndex = { nodes: new Map(), groups: new Map(), spans: spansOf(compiled) };
  for (const [id, name] of names) nextIndex.groups.set(name, groupIds.get(id)!);

  const merged = levels.map(({ level, old }, i) => {
    const pairs = matches[i];
    const ids = new Map<number, number>();
    for (const node of level.nodes) {
      ids.set(node.id, pairs.get(node.id)?.id ?? nextFree(node.id, taken));
    }
    const nodes = level.nodes.map((node): SerializedNode => {
      const id = ids.get(node.id)!;
      const path = compiled.paths.get(node.id);
      if (path !== undefined) nextIndex.nodes.set(path, id);
      const props = node.type === GROUP_INSTANCE && node.props?.groupId !== undefined
        ? { ...node.props, groupId: groupIds.get(node.props.groupId as number)! }
        : node.props;
      const kept = pairs.get(node.id);
      return {
        id,
        type: node.type,
        ...(props && { props }),
        ...(kept?.position && { position: kept.position }),
        ...(kept?.muted && { muted: true }),
        ...(kept?.exposed?.length && { exposed: kept.exposed }),
        ...(kept?.meta && { meta: kept.meta })
      };
    });
    const oldFrames = old?.frames ?? [];
    const frameIds = new Set<number>();
    const frames = level.frames?.map((frame) => {
      const same = oldFrames.find((f) => f.label === frame.label && !frameIds.has(f.id));
      const id = same ? same.id : 0;
      if (same) frameIds.add(id);
      return { ...frame, id, nodes: frame.nodes.map((n) => ids.get(n)!) };
    });
    for (const frame of frames ?? []) {
      if (!frame.id) frame.id = nextFree(1, frameIds);
    }
    const edges = level.edges.map(([from, output, to, key]) =>
      [ids.get(from)!, output, ids.get(to)!, key] as Graph['edges'][number]
    );
    return {
      nodes: inOldOrder(nodes, old?.nodes ?? [], (node) => String(node.id)),
      edges: inOldOrder(edges, old?.edges ?? [], (edge) => edge.join('-')),
      ...(frames?.length && { frames })
    };
  });

  const [root, ...groupLevels] = merged;
  const groups = compiled.graph.groups.map((group, i): GroupDefinition => {
    const old = graph.groups.find((g) => g.id === groupIds.get(group.id));
    // the text doesn't hold the labels and steps of the inputs
    const inputs = group.inputs && Object.fromEntries(
      Object.entries(group.inputs).map(([key, input]) => {
        const before = old?.inputs?.[key];
        if (before?.type !== input.type) return [key, input];
        return [key, {
          ...input,
          ...(before.label !== undefined && { label: before.label }),
          ...('step' in before && before.step !== undefined && { step: before.step })
        }];
      })
    );
    return {
      ...group,
      id: groupIds.get(group.id)!,
      ...(old?.name !== undefined && names.get(group.id) === textName(old, index)
        && { name: old.name }),
      ...(inputs && { inputs }),
      ...groupLevels[i]
    };
  });

  const { lastModified } = graph.meta ?? {};
  return {
    graph: {
      ...compiled.graph,
      id: graph.id,
      meta: { ...compiled.graph.meta, ...(lastModified && { lastModified }) },
      groups,
      ...root
    },
    index: nextIndex
  };
}

function textName(group: GroupDefinition, index: TextIndex) {
  for (const [name, id] of index.groups) if (id === group.id) return name;
  return undefined;
}

/** A node of the open graph: its id and the group it is in, none at the root */
export type NodeRef = { id: number; group?: number };

/** The range of the text that made a node, undefined for a node the text doesn't have */
export function spanOfNode(index: TextIndex, { id, group }: NodeRef) {
  const path = pathsOf(index).get(`${group ?? ''}:${id}`);
  return path === undefined ? undefined : index.spans.get(path);
}

function refOf(index: TextIndex, path: string): NodeRef | undefined {
  const id = index.nodes.get(path);
  if (id === undefined) return;
  const slash = path.indexOf('/');
  if (slash < 0) return { id };
  const group = index.groups.get(path.slice(0, slash));
  return group === undefined ? undefined : { id, group };
}

/** The offset of the `}` that closes the first `{` from `start` on */
function closingBrace(text: string, start: number) {
  let depth = 0;
  for (let i = text.indexOf('{', start); i >= 0 && i < text.length; i++) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') i = text.indexOf('\n', i) >>> 0;
    else if (c === '"') i = text.indexOf('"', i + 1) >>> 0;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return text.length;
}

/** `Stipe/` when the offset is inside the group Stipe, else empty */
function scopeAt(index: TextIndex, text: string, offset: number) {
  for (const [path, span] of index.spans) {
    // the Group Input node of a group stands for its head
    if (!path.endsWith('/(input)') || offset < span.start) continue;
    if (offset <= closingBrace(text, span.end)) return path.slice(0, path.indexOf('/') + 1);
  }
  return '';
}

/**
 * The node at an offset of the text the index is of: the one a binding name at the offset is
 * bound to, else the one of the smallest call around it
 */
export function nodeAtOffset(index: TextIndex, text: string, offset: number) {
  let start = offset;
  let end = offset;
  while (start > 0 && /\w/.test(text[start - 1])) start--;
  while (end < text.length && /\w/.test(text[end])) end++;
  const word = text.slice(start, end);
  // `stem(` calls the node stem, it is not the binding of that name
  if (IDENTIFIER.test(word) && text[end] !== '(') {
    const scope = scopeAt(index, text, offset);
    for (const path of index.spans.keys()) {
      if (!path.startsWith(scope) || path.includes('/', scope.length)) continue;
      if (path.slice(scope.length).split(',').includes(word)) return refOf(index, path);
    }
  }

  let smallest: [string, Span] | undefined;
  for (const [path, span] of index.spans) {
    if (span.start > offset || offset > span.end) continue;
    if (!smallest || span.end - span.start < smallest[1].end - smallest[1].start) {
      smallest = [path, span];
    }
  }
  return smallest && refOf(index, smallest[0]);
}
