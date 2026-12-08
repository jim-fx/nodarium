import type {
  Graph,
  NodeDefinition,
  NodeInput,
  NodeRegistry,
  NodeValue,
  SerializedNode
} from '@nodarium/types';
import { getOutputType, inputAccepts, isDebugNode, isOutputNode } from '@nodarium/types';
import { createLogger, hashString53 } from '@nodarium/utils';
import { GraphCycleError } from './errors';
import { getValue, toCreatorId } from './inputs';

const log = createLogger('runtime-plan');
log.mute();

/** A node an input reads from, nodes without a definition are not in the plan but can be read */
export type PlanSource = Pick<PlanNode, 'id' | 'type' | 'cacheKey'>;

export type PlannedInput = Int32Array | { node: PlanSource; output: number };

/** Outputs up to this many words are keyed by their value, see {@link PlanNode.valueKeyOf} */
export const VALUE_KEY_WORDS = 64;
const SCALAR_TYPES: ReadonlySet<string> = new Set(['float', 'integer', 'boolean', 'vec3']);
/** A node that took longer than this (ms) is not run to learn its value, when nothing else needs it */
const CHEAP_MS = 0.25;

// the key is two 32-bit lanes, hashString53 of the words that went in
let h1 = 0;
let h2 = 0;

function mixStart(lo: number, hi: number) {
  h1 = lo;
  h2 = hi;
}

function mixWord(word: number) {
  h1 = Math.imul(h1 ^ word, 2654435761);
  h2 = Math.imul(h2 ^ word, 1597334677);
}

/** The lanes of the state after the words, the state itself goes on */
function mixEnd() {
  const a = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  const b = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  const lo = a ^ Math.imul(b ^ (b >>> 13), 3266489909);
  const hi = b ^ Math.imul(lo ^ (lo >>> 13), 3266489909);
  return [lo, hi & 2097151] as const;
}

const laneOfNumber = (n: number) => [n >>> 0, Math.floor(n / 4294967296) | 0] as const;

type SlotKind = 'seed' | 'creator' | 'setting' | 'value';

/** An input nothing is connected to: its value comes from the seed, a setting, props or default */
type Slot = {
  key: string;
  input: NodeInput;
  index: number;
  kind: SlotKind;
  ready: boolean;
  raw: unknown;
  /** a copy of an array raw, the graph may change one in place */
  rawCopy?: unknown[];
  missing: boolean;
  lo: number;
  hi: number;
};

type Link = { slot: number; source: PlanNode | PlanSource; output: number };

function sameRaw(slot: Slot, raw: unknown) {
  if (!Array.isArray(raw)) return !slot.rawCopy && slot.raw === raw;
  const copy = slot.rawCopy;
  if (!copy || copy.length !== raw.length) return false;
  for (let i = 0; i < raw.length; i++) if (copy[i] !== raw[i]) return false;
  return true;
}

/** What the runs of a node showed, kept for a graph whose plan is built again every run */
export type NodeHistory = {
  /** a setting or a prop of it changed once: it is read from something that moves */
  live: boolean;
  /** it ran and took little time, undefined until it ran */
  cheap: boolean | undefined;
};

/** A node of the plan: what it runs with, and what it needs again every run, kept between runs */
export class PlanNode {
  /** a node that has no output a consumer reads has no value keys */
  readonly valueLo: Int32Array;
  readonly valueHi: Int32Array;
  readonly hasValue: Uint8Array;

  /** one per input of the definition, in its order */
  readonly inputs: PlannedInput[];

  readonly slots: Slot[] = [];
  readonly links: Link[] = [];

  /** only with a cache */
  cacheKey?: number;
  keyLo = 0;
  keyHi = 0;
  /** the entry of the cache, made again when the key changes */
  entry = '';
  entryKey = -1;

  /** the output a debug node shows, if one is connected */
  debugOutput?: number;
  index = -1;

  // the state of the key after the type and the inputs nothing is connected to
  private base1 = 0;
  private base2 = 0;
  /** an input of this run is not the one of the last run, not counting the first run */
  changed = false;
  /** it is keyed to a value that moves, and the nodes that read it by the value of its output */
  valued = false;
  /** nodes that read it by value, those whose result depends on their inputs alone */
  pureReaders = 0;
  /** its result depends on its inputs alone, see {@link NodeDefinition.pure} */
  readonly pure: boolean;
  /** every output is a number or a few of them, by its type: the values can be hashed */
  readonly scalar: boolean;

  constructor(
    readonly id: number,
    readonly type: string,
    readonly kind: 'node' | 'debug' | 'output',
    readonly definition: NodeDefinition,
    readonly source: SerializedNode,
    readonly history: NodeHistory
  ) {
    this.inputs = [];
    const outputTypes = (definition.outputs ?? []).map(getOutputType);
    this.scalar = outputTypes.length > 0 && outputTypes.every(type => SCALAR_TYPES.has(type!));
    this.pure = definition.pure ?? definition.memoryBytes !== undefined;
    const outputs = Math.max(definition.outputs?.length ?? 1, 1);
    this.valueLo = new Int32Array(outputs);
    this.valueHi = new Int32Array(outputs);
    this.hasValue = new Uint8Array(outputs);
  }

  /** inputs that fell back to an empty value, nodes may panic on these */
  get missingInputs() {
    return this.slots.filter(slot => slot.missing).map(slot => slot.key);
  }

  /** Reads what the inputs nothing is connected to hold now, true when one of them changed */
  refresh(settings: Record<string, unknown>, seed: number) {
    let changed = false;
    let moved = false;
    for (const slot of this.slots) {
      let raw: unknown;
      switch (slot.kind) {
        case 'seed':
          raw = seed;
          break;
        case 'setting':
          raw = settings[slot.input.setting!];
          break;
        case 'value':
          raw = this.source.props?.[slot.key];
          break;
        default:
          if (slot.ready) continue;
      }
      if (slot.ready) {
        if (sameRaw(slot, raw)) continue;
        moved = true;
      }
      this.resolve(slot, raw);
      changed = true;
    }
    if (changed) this.rebase();
    this.changed = moved;
  }

  private resolve(slot: Slot, raw: unknown) {
    const { input } = slot;
    let value;
    slot.missing = false;
    if (slot.kind === 'seed') value = raw as number;
    else if (slot.kind === 'creator') value = toCreatorId(this.id);
    else if (slot.kind === 'setting' || raw !== undefined) value = getValue(input, raw);
    else {
      if (!('value' in input) || input.value === undefined) slot.missing = true;
      value = getValue(input);
    }
    if (slot.ready) {
      // a graph that is edited once and then left alone is not a signal
      if (slot.kind !== 'seed') this.history.live = true;
    }
    slot.ready = true;
    slot.raw = raw;
    slot.rawCopy = Array.isArray(raw) ? [...raw] : undefined;

    const words = typeof value === 'number' ? Int32Array.of(value) : value instanceof Int32Array
      ? value
      : Int32Array.from(value);
    this.inputs[slot.index] = words;
    mixStart(0x1234567, 0x7654321);
    for (let i = 0; i < words.length; i++) mixWord(words[i]);
    mixWord(words.length);
    [slot.lo, slot.hi] = mixEnd();
  }

  private rebase() {
    const [lo, hi] = laneOfNumber(hashString53(this.type));
    mixStart(lo, hi);
    for (const slot of this.slots) {
      mixWord(slot.index);
      mixWord(slot.lo);
      mixWord(slot.hi);
    }
    this.base1 = h1;
    this.base2 = h2;
  }

  /**
   * The key from the inputs, a node an input is connected to counts by the value of its output
   * when it has one, else by its own key: so a source that moves but gives the value it gave
   * before leaves the nodes below it where they are.
   */
  computeKey() {
    mixStart(this.base1, this.base2);
    for (const link of this.links) {
      mixWord(link.slot);
      mixWord(link.output);
      const source = link.source;
      if (this.pure && source instanceof PlanNode && source.hasValue[link.output] === 1) {
        mixWord(1);
        mixWord(source.valueLo[link.output]);
        mixWord(source.valueHi[link.output]);
      } else if (source.cacheKey === undefined) {
        mixWord(0);
        mixWord(0);
      } else {
        const lo = source instanceof PlanNode ? source.keyLo : source.cacheKey >>> 0;
        const hi = source instanceof PlanNode
          ? source.keyHi
          : Math.floor(source.cacheKey / 4294967296);
        mixWord(2);
        mixWord(lo);
        mixWord(hi);
      }
    }
    const [lo, hi] = mixEnd();
    this.keyLo = lo;
    this.keyHi = hi;
    this.cacheKey = 4294967296 * hi + (lo >>> 0);
    if (this.cacheKey !== this.entryKey) {
      this.entryKey = this.cacheKey;
      this.entry = `node-${this.id}-${this.cacheKey}`;
    }
  }

  /** The value keys of the outputs that are small, the others are keyed by the node */
  setValueKeys(values: NodeValue[]) {
    const count = Math.min(values.length, this.hasValue.length);
    for (let o = 0; o < count; o++) {
      const value = values[o];
      const length = value instanceof Int32Array ? value.length : value.len;
      if (length > VALUE_KEY_WORDS) {
        this.hasValue[o] = 0;
        continue;
      }
      const words = value instanceof Int32Array
        ? value
        : new Int32Array(value.memory.buffer, value.ptr, value.len);
      mixStart(0x2345671, 0x6543217);
      for (let i = 0; i < length; i++) mixWord(words[i]);
      mixWord(length);
      const [lo, hi] = mixEnd();
      this.valueLo[o] = lo;
      this.valueHi[o] = hi;
      this.hasValue[o] = 1;
    }
    for (let o = count; o < this.hasValue.length; o++) this.hasValue[o] = 0;
  }

  /** What a run of the node showed of the nodes that read it */
  learn(ms: number) {
    this.history.cheap = ms <= CHEAP_MS;
  }

  /** Whether the nodes that read it are keyed by what it gives instead of by what it was made of */
  decideValued() {
    if (this.kind !== 'node' || this.pureReaders === 0 || !this.scalar) {
      this.valued = false;
      return;
    }
    let valued = this.history.live;
    if (!valued) {
      for (const link of this.links) {
        if (link.source instanceof PlanNode && link.source.valued) {
          valued = true;
          break;
        }
      }
    }
    this.valued = valued;
  }

  clearValueKeys() {
    this.hasValue.fill(0);
  }
}

/** Which nodes of a graph run, in which order and with which inputs, kept while the graph stays */
export class Plan {
  readonly results: (NodeValue[] | undefined)[];
  /** one byte per node: see the flags of the executor */
  readonly flags: Uint8Array;

  constructor(
    /** deepest first, the order they run in */
    readonly nodes: PlanNode[],
    readonly output: PlanSource,
    readonly definitions: Map<string, NodeDefinition>,
    readonly origins: Map<number, number>,
    private fingerprint?: Fingerprint
  ) {
    nodes.forEach((node, index) => node.index = index);
    this.results = new Array(nodes.length).fill(undefined);
    this.flags = new Uint8Array(nodes.length);
  }

  /** Whether the graph is as it was when the plan was built */
  matches(graph: Graph, registry: NodeRegistry) {
    return this.fingerprint !== undefined && this.fingerprint.matches(graph)
      && this.fingerprint.definitionsMatch(registry);
  }
}

type Connection = { node: LinkedNode; output: number };

/** A node of the graph while the plan is built */
type LinkedNode = {
  id: number;
  type: string;
  kind: PlanNode['kind'];
  source: SerializedNode;
  muted: boolean;
  definition: NodeDefinition | undefined;
  depth: number;
  /** by the key of the input */
  connections: Record<string, Connection>;
  parents: LinkedNode[];
  debugOutput?: number;
};

/** What a graph looked like when a plan was built of it, to tell whether the plan still holds */
export class Fingerprint {
  private nodes: SerializedNode[];
  private ids: number[];
  private types: string[];
  private muted: boolean[];
  private edgeWords: (string | number)[];
  private version: number | undefined;
  private definitions: [string, NodeDefinition | undefined][];

  constructor(graph: Graph, definitions: Map<string, NodeDefinition>) {
    this.nodes = [...graph.nodes];
    this.ids = graph.nodes.map(n => n.id);
    this.types = graph.nodes.map(n => n.type);
    this.muted = graph.nodes.map(n => n.muted === true);
    this.edgeWords = graph.edges.flat();
    this.version = graph.version;
    this.definitions = [...new Set(this.types)].map(type => [type, definitions.get(type)]);
  }

  matches(graph: Graph) {
    const { nodes, edges } = graph;
    if (graph.version !== this.version || nodes.length !== this.nodes.length) return false;
    if (edges.length * 4 !== this.edgeWords.length || (graph.groups?.length ?? 0) !== 0) {
      return false;
    }
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (
        node !== this.nodes[i] || node.id !== this.ids[i] || node.type !== this.types[i]
        || (node.muted === true) !== this.muted[i]
      ) return false;
    }
    let w = 0;
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i];
      if (edge.length !== 4) return false;
      if (
        edge[0] !== this.edgeWords[w] || edge[1] !== this.edgeWords[w + 1]
        || edge[2] !== this.edgeWords[w + 2] || edge[3] !== this.edgeWords[w + 3]
      ) return false;
      w += 4;
    }
    return true;
  }

  /** The registry gives the definitions the plan was built with, every type has one */
  definitionsMatch(registry: NodeRegistry) {
    for (const [type, definition] of this.definitions) {
      if (definition === undefined || registry.getNode(type) !== definition) return false;
    }
    return true;
  }
}

/**
 * Which nodes of a graph run, in which order and with which inputs. The graph is read, not
 * written, it has to be migrated and its groups expanded.
 */
export function buildPlan(
  graph: Graph,
  definitions: Map<string, NodeDefinition>,
  origins: Map<number, number>,
  histories: Map<number, NodeHistory>,
  fingerprint?: Fingerprint
): Plan {
  const history = (id: number) => {
    let known = histories.get(id);
    if (!known) histories.set(id, known = { live: false, cheap: undefined });
    return known;
  };
  const linked = linkNodes(graph, definitions);
  const output = linked.find(n => n.kind === 'output');
  if (!output) {
    throw new Error('No output node found');
  }
  const ordered = orderByDepth(output, bypassMuted(linked));

  const planned = new Map<LinkedNode, PlanNode>();
  const sourceOf = (node: LinkedNode): PlanSource =>
    planned.get(node) ?? { id: node.id, type: node.type };
  const nodes: PlanNode[] = [];
  for (const node of ordered) {
    const definition = node.definition;
    if (!definition?.execute) {
      log.warn(`Node ${node.id} has no definition`);
      continue;
    }

    const planNode = new PlanNode(
      node.id,
      node.type,
      node.kind,
      definition,
      node.source,
      history(node.id)
    );
    planNode.debugOutput = node.debugOutput;
    Object.entries(definition.inputs || {}).forEach(([key, input], index) => {
      const connection = node.connections[key];
      if (connection && !input.setting && input.type !== 'seed' && input.type !== 'creator') {
        const source = sourceOf(connection.node);
        planNode.inputs[index] = { node: source, output: connection.output };
        planNode.links.push({ slot: index, source, output: connection.output });
        return;
      }
      const kind: SlotKind = input.type === 'seed'
        ? 'seed'
        : input.type === 'creator'
        ? 'creator'
        : input.setting
        ? 'setting'
        : 'value';
      planNode.slots.push({
        key,
        input,
        index,
        kind,
        ready: false,
        raw: undefined,
        missing: false,
        lo: 0,
        hi: 0
      });
      if (kind === 'setting') planNode.history.live = true;
    });
    if (planNode.pure) {
      for (const link of planNode.links) {
        if (link.source instanceof PlanNode) link.source.pureReaders++;
      }
    }
    planned.set(node, planNode);
    nodes.push(planNode);
  }

  return new Plan(nodes, sourceOf(output), definitions, origins, fingerprint);
}

function linkNodes(graph: Graph, definitions: Map<string, NodeDefinition>): LinkedNode[] {
  const linked = graph.nodes.map((node): LinkedNode => ({
    id: node.id,
    type: node.type,
    kind: isOutputNode(node.type) ? 'output' : isDebugNode(node.type) ? 'debug' : 'node',
    source: node,
    muted: node.muted === true,
    definition: definitions.get(node.type),
    depth: 0,
    connections: {},
    parents: []
  }));
  const byId = new Map(linked.map(node => [node.id, node]));

  for (const [parentId, output, childId, key] of graph.edges) {
    const parent = byId.get(parentId);
    const child = byId.get(childId);
    if (parent && child) child.connections[key] = { node: parent, output };
  }
  return linked;
}

/**
 * Leaves out the muted nodes, a muted node passes the node connected to its first input through
 * to its children. A passed value is dropped if the child cannot accept its type.
 */
function bypassMuted(nodes: LinkedNode[]): LinkedNode[] {
  const isBypassed = (node: LinkedNode) => node.muted && node.kind === 'node';

  const resolveSource = (connection: Connection): Connection | undefined => {
    const seen = new Set<LinkedNode>();
    let { node: current, output } = connection;
    while (isBypassed(current)) {
      if (seen.has(current)) return undefined;
      seen.add(current);
      const firstInput: string | undefined = Object.keys(current.definition?.inputs || {})[0];
      const next: Connection | undefined = firstInput ? current.connections[firstInput] : undefined;
      if (!next) return undefined;
      current = next.node;
      output = next.output;
    }
    return { node: current, output };
  };

  const live = nodes.filter(node => !isBypassed(node));
  for (const node of live) {
    const connections: Record<string, Connection> = {};
    for (const [key, connection] of Object.entries(node.connections)) {
      const source = resolveSource(connection);
      if (!source) continue;
      if (source.node !== connection.node) {
        const input = node.definition?.inputs?.[key];
        const sourceType = getOutputType(source.node.definition?.outputs?.[source.output]);
        if (!input || !inputAccepts(input, sourceType)) continue;
      }
      connections[key] = source;
    }
    node.connections = connections;
    node.parents = Object.values(connections).map(c => c.node);
  }
  return live;
}

/**
 * The nodes the output and the debug nodes need, deepest first. A node that feeds several nodes
 * runs before the deepest of them.
 */
function orderByDepth(output: LinkedNode, nodes: LinkedNode[]): LinkedNode[] {
  const debugNodes = nodes.filter(n => n.kind === 'debug');
  const reached = new Map<number, LinkedNode>();

  const roots = [output, ...debugNodes];
  const stack = [...roots];
  while (stack.length) {
    const node = stack.pop()!;
    for (const parent of node.parents) {
      if (parent.depth > node.depth) continue;
      parent.depth = node.depth + 1;
      // no path without a cycle is longer than the number of nodes
      if (parent.depth >= nodes.length) throw cycleError(roots);
      stack.push(parent);
    }
    reached.set(node.id, node);
  }

  for (const node of debugNodes) {
    const shown = node.connections['input'];
    if (!shown) continue;
    // after the input it shows and the nodes an exposed amount or clip comes from
    node.depth = Math.min(...node.parents.map(p => p.depth)) - 1;
    shown.node.debugOutput = shown.output;
  }

  return [...reached.values()].sort((a, b) => b.depth - a.depth);
}

function cycleError(roots: LinkedNode[]) {
  const path: LinkedNode[] = [];
  const done = new Set<LinkedNode>();
  const findCycle = (node: LinkedNode): LinkedNode[] | undefined => {
    const index = path.indexOf(node);
    if (index !== -1) return [...path.slice(index), node];
    if (done.has(node)) return undefined;
    path.push(node);
    for (const parent of node.parents) {
      const cycle = findCycle(parent);
      if (cycle) return cycle;
    }
    path.pop();
    done.add(node);
    return undefined;
  };
  for (const root of roots) {
    const cycle = findCycle(root);
    // the path runs against the edges, from a node to the nodes it reads from
    if (cycle) return new GraphCycleError(cycle.reverse().map(n => ({ id: n.id, type: n.type })));
  }
  return new GraphCycleError([]);
}
