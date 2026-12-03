import {
  CURRENT_GRAPH_VERSION,
  DEBUG_NODE,
  findNodes,
  type Frame,
  getOutputLabel,
  getOutputType,
  type Graph,
  GROUP_INPUT,
  GROUP_INSTANCE,
  GROUP_OUTPUT,
  type GroupDefinition,
  inputAccepts,
  migrateGraph,
  type NodeDefinition,
  type NodeInput,
  type SerializedNode
} from '@nodarium/runtime';
import type { Arg, CallExpr, Entry, Expr, Param, Program, Statement } from './ast';
import type { Span } from './diagnostics';
import { formatProgram } from './format';
import type { Unit } from './lexer';
import { CLAMP_CURVE, GROUP_TYPES, groupLabel, SUGAR, withDebugNode } from './lower';

export type PrintOptions = {
  /** the column the lines are kept within, 100 by default */
  width?: number;
  /**
   * The name a node of the graph (`group` undefined) or of a group was bound to in the text it
   * came from; its binding keeps that name while no other binding has it
   */
  names?: (id: number, group?: number) => string | undefined;
  /**
   * Binds every node `names` gives a name, also one read once, in place where it is read or
   * cut out of its pipe, which the printer would write without a `let`. It does nothing
   * without `names`. A name that is no identifier is ignored; one another binding or a node has
   * gives the node a name of its own. Never bound: the nodes the text writes as a word (`time`,
   * `alpha`, `path_info`), the output, `debug` and the input of a group.
   */
  keepBindings?: boolean;
};

/** Thrown for a graph the text can't hold yet */
export class PrintError extends Error {}

type Dim = 'length' | 'angle' | undefined;

const SPAN: Span = { start: 0, end: 0 };

const VALUE_NODES = new Set([
  'max/core/math',
  'max/core/random',
  'max/core/random_int',
  'max/core/curve',
  'max/core/wave',
  'max/core/round',
  'max/core/mix_color',
  'max/core/time',
  'max/core/alpha',
  'max/core/float',
  'max/core/vec3',
  'max/plantarium/path_info'
]);

/** Nodes written as a word; a copy per reader builds the same, so they are never bound */
const WORD_NODES = new Set(['max/core/time', 'max/core/alpha', 'max/plantarium/path_info']);

const ALPHA = 'max/core/alpha';
const MATH = 'max/core/math';
const READS_ALPHA = new Set(['max/core/curve', 'max/core/wave']);
const OUTPUT = 'max/core/output';
const TO_GEOMETRY = 'max/plantarium/to_geometry';

const UNIT_INPUTS: Record<string, string[]> = {
  'max/core/math': ['a', 'b'],
  'max/core/random': ['min', 'max'],
  'max/core/curve': ['min', 'max'],
  'max/core/float': ['value'],
  'max/core/vec3': ['x', 'y', 'z']
};

const OPS = ['+', '-', '*', '/'] as const;

const KEYWORDS = [
  'let',
  'frame',
  'group',
  'return',
  'in',
  'meta',
  'settings',
  'nodarium',
  'true',
  'false',
  'pi',
  'tau',
  'golden',
  'time',
  'alpha',
  'path',
  ...Object.keys(SUGAR)
];

/** What the generator at the head of a chain makes */
const NOUNS: Record<string, string> = {
  leaf: 'leaves',
  leaf_surface: 'leaves',
  stem: 'stems',
  branch: 'branches',
  branch_from_points: 'branches',
  instance: 'instances',
  instance_from_points: 'instances',
  spiral: 'points',
  points_on_path: 'points',
  revolve: 'bodies',
  hyphae_to_mesh: 'mesh'
};

/** A node that ends its level: the output of the graph or of a group */
function isEnd(node: SerializedNode) {
  return node.type === OUTPUT || node.type === GROUP_OUTPUT;
}

/** A node written as a statement of its own, like the output: `debug(stems)` */
function isStatement(node: SerializedNode) {
  return node.type === OUTPUT || node.type === DEBUG_NODE;
}

function shortName(type: string) {
  return type.split('/').pop() ?? type;
}

function inputDim(input: NodeInput | undefined): Dim {
  const unit = input && 'unit' in input ? input.unit : undefined;
  return unit === 'm' ? 'length' : unit === 'rad' ? 'angle' : undefined;
}

function round10(value: number) {
  return Number(value.toPrecision(10));
}

/** The value of a prop as the fingerprint compares it, for leaving out defaults */
function normalized(value: unknown, input: NodeInput): unknown {
  if (input.type === 'select' && typeof value === 'string') {
    const index = (input.options ?? []).findIndex((o) =>
      (typeof o === 'string' ? o : o.label) === value
    );
    const option = input.options?.[index];
    return index < 0 ? value : typeof option === 'string' ? index : option!.value;
  }
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return round10(value);
  if (Array.isArray(value)) return value.map((v) => (typeof v === 'number' ? round10(v) : v));
  return value;
}

function sameValue(a: unknown, b: unknown, input: NodeInput) {
  return JSON.stringify(normalized(a, input)) === JSON.stringify(normalized(b, input));
}

function snake(text: string) {
  return text.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '_').replace(
    /^_+|_+$/g,
    ''
  );
}

function singular(word: string) {
  if (word.endsWith('leaves')) return `${word.slice(0, -3)}f`;
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.endsWith('ss') || !word.endsWith('s')) return word;
  return word.slice(0, -1);
}

/**
 * The shortest decimal that gives `value` back when read with `read`, up to a few units in the
 * last place: 5.44cm is 0.054400000000000004 m, not 0.0544
 */
function shortest(value: number, scaled: number, read: (n: number) => number) {
  for (let p = 1; p <= 15; p++) {
    const candidate = Number(scaled.toPrecision(p));
    if (Math.abs(read(candidate) - value) <= 4 * Number.EPSILON * Math.abs(value)) {
      return candidate;
    }
  }
  return undefined;
}

const ANGLE_CONSTANTS: [number, string][] = [[Math.PI, 'pi'], [2 * Math.PI, 'tau'], [
  2.3998,
  'golden'
]];

const LENGTH_UNITS: Record<string, { unit: Unit; factor: number }> = {
  mm: { unit: 'mm', factor: 1000 },
  cm: { unit: 'cm', factor: 100 },
  m: { unit: 'm', factor: 1 }
};

function numberExpr(value: number, unit?: Unit): Expr {
  const magnitude: Expr = { kind: 'number', value: Math.abs(value), unit, span: SPAN };
  return value < 0 || Object.is(value, -0)
    ? { kind: 'negate', value: magnitude, span: SPAN }
    : magnitude;
}

function name(text: string): Expr {
  return { kind: 'name', name: text, span: SPAN };
}

function field(target: Expr, key: string): Expr {
  return { kind: 'field', target, field: key, span: SPAN };
}

function call(callee: Expr, args: Arg[]): CallExpr {
  return { kind: 'call', callee, args, span: SPAN };
}

function arg(value: Expr, key?: string): Arg {
  return key === undefined ? { value, span: SPAN } : { name: key, value, span: SPAN };
}

type Use = { node: SerializedNode; key: string };

/** The types of inputs whose values the text writes */
const LITERAL_TYPES = ['float', 'integer', 'boolean', 'color', 'vec3', 'curve', 'shape', 'seed'];

/**
 * The compiler reads the unit of a parameter from its values, so one of them is written with it:
 * a 0, which a number is written without, gets it when no other value has one
 */
function carryUnit(param: Param, dim: Dim, lengthUnit: Unit) {
  const carries = (expr: Expr | undefined): boolean =>
    !!expr && (
      (expr.kind === 'number' && !!expr.unit)
      || (expr.kind === 'negate' && carries(expr.value))
      || (expr.kind === 'call' && expr.args.some((a) => carries(a.value)))
    );
  if (carries(param.value) || carries(param.min) || carries(param.max)) return;
  const unit: Unit = dim === 'length' ? lengthUnit : 'deg';
  const zero = (expr: Expr | undefined): Expr | undefined => {
    if (expr?.kind === 'number' && expr.value === 0) return { ...expr, unit };
    if (expr?.kind === 'call') {
      const i = expr.args.findIndex((a) => a.value.kind === 'number' && a.value.value === 0);
      if (i < 0) return undefined;
      const args = [...expr.args];
      args[i] = { ...args[i], value: { ...(args[i].value as Expr & { kind: 'number' }), unit } };
      return { ...expr, args };
    }
    return undefined;
  };
  for (const key of ['value', 'min', 'max'] as const) {
    const withUnit = zero(param[key]);
    if (withUnit) {
      param[key] = withUnit;
      return;
    }
  }
}

type Binding = { node: SerializedNode; frame?: number; name?: string; dim: Dim };

type Level = { nodes: SerializedNode[]; edges: Graph['edges']; frames?: Frame[] };

/** A group as the text writes it */
type GroupInfo = {
  group: GroupDefinition;
  name: string;
  /** the group node as a call sees it: the inputs of the group, the outputs named by its results */
  call: NodeDefinition;
  /** the Group Input node, an output per parameter */
  input: NodeDefinition;
  /** the Group Output node, an input out_N per result */
  output: NodeDefinition;
};

/** What every level of a graph prints with */
type Context = {
  definitions: Map<string, NodeDefinition>;
  groups: Map<number, GroupInfo>;
  lengthUnit: { unit: Unit; factor: number };
  /** names no binding gets */
  reserved: Set<string>;
  names: PrintOptions['names'];
  keepBindings: boolean;
};

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Prints a graph as the text of the language (docs/LANGUAGE.md). Compiling the text again builds
 * what the graph builds (the same fingerprint), with other ids.
 */
export function printGraph(
  graph: Graph,
  definitions: Map<string, NodeDefinition>,
  options: PrintOptions = {}
): string {
  const migrated = migrateGraph(graph);
  const context = printContext(migrated, withDebugNode(definitions), options);
  const root = new Printer(migrated, context);
  const program: Program = {
    version: { value: CURRENT_GRAPH_VERSION, span: SPAN },
    meta: root.meta(migrated),
    settings: root.settings(migrated),
    statements: [
      ...groupOrder(context).map((info) => new Printer(info.group, context, info).groupStatement()),
      ...root.statements()
    ]
  };
  return formatProgram(program, { width: options.width });
}

/**
 * The value of an input as the text writes it: an option as a word, a color in hex, a length in
 * `lengthUnit` and an angle in deg
 */
export function valueExpr(value: unknown, input: NodeInput, lengthUnit: Unit = 'cm'): Expr {
  const context: Context = {
    definitions: new Map(),
    groups: new Map(),
    lengthUnit: LENGTH_UNITS[lengthUnit] ?? LENGTH_UNITS.cm,
    reserved: new Set(),
    names: undefined,
    keepBindings: false
  };
  return new Printer({ nodes: [], edges: [] }, context).literal(value, input, inputDim(input));
}

function printContext(
  graph: Graph,
  definitions: Map<string, NodeDefinition>,
  options: PrintOptions
): Context {
  const definitionList = [...definitions.values()];
  const reserved = new Set([
    ...KEYWORDS,
    ...definitionList.map((d) => shortName(d.id)),
    ...definitionList.flatMap((d) => d.id.split('/')),
    ...definitionList.flatMap((d) =>
      Object.entries(d.inputs ?? {}).filter(([, i]) => i.type === 'boolean').map(([k]) => k)
    )
  ]);
  const groups = new Map<number, GroupInfo>();
  for (const group of graph.groups ?? []) {
    if (groups.has(group.id)) continue;
    const name = groupName(group, reserved);
    reserved.add(name);
    const keys = Object.keys(group.inputs ?? {});
    for (const key of keys) {
      if (!IDENTIFIER.test(key) || KEYWORDS.includes(key)) {
        throw new PrintError(`the input ${key} of group ${name} has no name the text can hold`);
      }
    }
    const inputs = Object.values(group.inputs ?? {});
    for (const input of inputs) groupType(input.type, name);
    const results = resultNames(group);
    const outputs = (group.outputs ?? []).map((o, i) => ({
      type: groupType(o.type, name),
      label: results[i]
    }));
    const node = (fields: Partial<NodeDefinition>) =>
      ({ id: `group/${name}`, ...fields }) as NodeDefinition;
    groups.set(group.id, {
      group,
      name,
      call: node({ inputs: group.inputs ?? {}, outputs }),
      input: node({
        inputs: {},
        outputs: inputs.map((input, i) => ({ type: input.type, label: keys[i] }))
      }),
      output: node({
        inputs: Object.fromEntries(
          outputs.map((o, i) => [`out_${i}`, { type: o.type } as NodeInput])
        ),
        outputs: []
      })
    });
  }
  return {
    definitions,
    groups,
    lengthUnit: LENGTH_UNITS[graph.meta?.unit ?? 'cm'] ?? LENGTH_UNITS.cm,
    reserved,
    names: options.names,
    keepBindings: !!options.keepBindings
  };
}

/** The name of a group in the text: "Birch leaf" is `BirchLeaf` */
export function groupName(group: GroupDefinition, taken: Set<string> = new Set()) {
  const words = (group.name ?? '').split(/[^A-Za-z0-9]+/).filter(Boolean);
  let base = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('') || 'Group';
  if (!/^[A-Za-z]/.test(base)) base = `Group${base}`;
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}${i}`;
  return name;
}

function groupType(type: string, group: string) {
  const written = type === '*' ? 'any' : type;
  if (!GROUP_TYPES.includes(written)) {
    throw new PrintError(`group ${group} has a ${type}, a type the text can't write`);
  }
  return type;
}

/** The names of the outputs of a group, from their labels: "Cap radius" is `cap_radius` */
function resultNames(group: GroupDefinition) {
  const taken = new Set<string>();
  return (group.outputs ?? []).map((output) => {
    let base = snake(output.label ?? output.type) || 'out';
    if (!/^[a-z_]/.test(base)) base = `out_${base}`;
    let name = base;
    for (let i = 2; taken.has(name); i++) name = `${base}${i}`;
    taken.add(name);
    return name;
  });
}

/** The groups, every one after the groups it uses, otherwise in the order of the graph */
function groupOrder(context: Context) {
  const order: GroupInfo[] = [];
  const seen = new Set<number>();
  const visit = (info: GroupInfo) => {
    if (seen.has(info.group.id)) return;
    seen.add(info.group.id);
    for (const node of info.group.nodes) {
      const inner = node.type === GROUP_INSTANCE
        ? context.groups.get(node.props?.groupId as number)
        : undefined;
      if (inner) visit(inner);
    }
    order.push(info);
  };
  for (const info of context.groups.values()) visit(info);
  return order;
}

class Printer {
  private byId = new Map<number, SerializedNode>();
  private into = new Map<number, Map<string, [number, number]>>();
  private uses = new Map<number, Use[]>();
  private frameOf = new Map<number, number>();
  /** where a node comes in a walk from the output, which doesn't depend on ids */
  private rank = new Map<number, number>();
  private bindings = new Map<number, Binding>();
  private definitions: Map<string, NodeDefinition>;
  private lengthUnit: { unit: Unit; factor: number };
  private reserved: Set<string>;

  /** prints the graph, or with `group` the nodes of that group */
  constructor(private level: Level, private context: Context, private group?: GroupInfo) {
    this.definitions = context.definitions;
    this.lengthUnit = context.lengthUnit;
    this.reserved = new Set([
      ...context.reserved,
      ...Object.keys(group?.group.inputs ?? {})
    ]);
    for (const node of level.nodes) this.byId.set(node.id, node);
    for (const node of level.nodes) this.definition(node);
    for (const [from, output, to, edgeKey] of level.edges) {
      const source = this.byId.get(from);
      const target = this.byId.get(to);
      if (!source || !target) continue;
      // older groups named their single output Out
      const key = target.type === GROUP_OUTPUT && edgeKey === 'Out' ? 'out_0' : edgeKey;
      // a curve reads alpha anyway when nothing is linked into its value
      const alongAlpha = source.type === ALPHA && !source.props?.direction;
      if (alongAlpha && key === 'value' && READS_ALPHA.has(target.type)) continue;
      if (!this.definition(target).inputs?.[key]) continue;
      if (!this.into.has(to)) this.into.set(to, new Map());
      this.into.get(to)!.set(key, [from, output]);
      this.uses.set(from, [...(this.uses.get(from) ?? []), { node: target, key }]);
    }
    for (const frame of level.frames ?? []) {
      for (const id of frame.nodes) this.frameOf.set(id, frame.id);
    }
  }

  private definition(node: SerializedNode): NodeDefinition {
    if (node.type === GROUP_INSTANCE) {
      const info = this.context.groups.get(node.props?.groupId as number);
      if (!info) {
        throw new PrintError(
          `node ${node.id} is a group node of group ${node.props?.groupId}, which the graph doesn't have`
        );
      }
      return info.call;
    }
    if (node.type === GROUP_INPUT || node.type === GROUP_OUTPUT) {
      if (!this.group) throw new PrintError(`node ${node.id} is a ${node.type} outside of a group`);
      return node.type === GROUP_INPUT ? this.group.input : this.group.output;
    }
    const definition = this.definitions.get(node.type);
    if (!definition) {
      throw new PrintError(`the catalog has no ${node.type}, node ${node.id} uses it`);
    }
    return definition;
  }

  private inputs(node: SerializedNode) {
    return Object.entries(this.definition(node).inputs ?? {}).filter(([, input]) =>
      input.type !== 'creator'
    );
  }

  private inputIndex(node: SerializedNode, key: string) {
    return Object.keys(this.definition(node).inputs ?? {}).indexOf(key);
  }

  private linked(node: SerializedNode, key: string) {
    return this.into.get(node.id)?.get(key);
  }

  private outputType(node: SerializedNode, output: number) {
    return getOutputType(this.definition(node).outputs?.[output]);
  }

  /** A word node with nothing linked into it, which the text writes as `time`, `path.age` */
  private isWord(node: SerializedNode) {
    return WORD_NODES.has(node.type) && !this.into.get(node.id)?.size;
  }

  /** The input of `reader` that `a |> reader(…)` feeds, when the link from `source` is that one */
  private pipes(source: SerializedNode, output: number, reader: SerializedNode, key: string) {
    if (VALUE_NODES.has(reader.type) || VALUE_NODES.has(source.type)) return false;
    // output(to_geometry(plant)) and debug(plant) end a graph, not a chain
    if (
      reader.type === OUTPUT || reader.type === TO_GEOMETRY || reader.type === GROUP_OUTPUT
      || reader.type === DEBUG_NODE
    ) {
      return false;
    }
    const type = this.outputType(source, output);
    if (!type) return false;
    const target = this.inputs(reader).find(([, input]) =>
      !input.internal && inputAccepts(input, type)
    );
    if (target?.[0] !== key) return false;
    // join(a, b) reads better than a |> join(b)
    const inputType = target[1].type;
    return !this.inputs(reader).some(([k, input]) =>
      k !== key && input.type === inputType && this.linked(reader, k)
    );
  }

  private frameKey(node: SerializedNode) {
    return isEnd(node) ? undefined : this.frameOf.get(node.id);
  }

  /** The link into `node` that `a |> node(…)` writes, its source and the input */
  private pipedInput(node: SerializedNode) {
    for (const [key] of this.inputs(node)) {
      const link = this.linked(node, key);
      if (!link) continue;
      const source = this.byId.get(link[0])!;
      if (this.pipes(source, link[1], node, key)) return { source, output: link[1], key };
    }
    return undefined;
  }

  /** Whether a node is written in place where it is read, so with nothing bound */
  private inline(node: SerializedNode) {
    const uses = this.uses.get(node.id) ?? [];
    return uses.length === 1 && this.frameKey(uses[0].node) === this.frameKey(node);
  }

  private keepsName(node: SerializedNode) {
    if (!this.context.keepBindings) return false;
    const kept = this.context.names?.(node.id, this.group?.group.id);
    return !!kept && IDENTIFIER.test(kept);
  }

  /**
   * Whether a node gets a `let`: more than one reader, a reader in another frame, or a chain of
   * pipes that would stand inside the arguments of another node
   */
  private needsBinding(node: SerializedNode) {
    const uses = this.uses.get(node.id) ?? [];
    if (
      isEnd(node) || node.type === DEBUG_NODE || node.type === GROUP_INPUT
      || (this.isWord(node) && uses.length)
    ) {
      return false;
    }
    if (!this.inline(node) || this.keepsName(node)) return true;
    if (VALUE_NODES.has(node.type)) return false;
    const { node: reader, key } = uses[0];
    const link = this.linked(reader, key)!;
    if (this.pipes(node, link[1], reader, key)) return false;
    const piped = this.pipedInput(node);
    return !!piped && this.inline(piped.source) && !this.isWord(piped.source);
  }

  /** The statements of the level: its frames, the bindings without a frame, then the output */
  statements(): Statement[] {
    const nodes = this.level.nodes.filter((node) =>
      // an alpha only a curve read is gone with its link
      !(node.type === ALPHA && !this.uses.has(node.id)
        && this.level.edges.some((e) => e[0] === node.id))
    );
    for (const node of nodes) {
      if (this.needsBinding(node)) {
        this.bindings.set(node.id, {
          node,
          frame: this.frameKey(node),
          dim: this.bindingDim(node)
        });
      }
    }

    const order = this.order(nodes);
    this.name(order);

    const statementOf = (node: SerializedNode): Statement => {
      if (isStatement(node)) return { kind: 'expr', value: this.nodeExpr(node), span: SPAN };
      if (node.type === GROUP_OUTPUT) return this.return(node);
      const binding = this.bindings.get(node.id)!;
      return {
        kind: 'let',
        names: [{ name: binding.name!, span: SPAN }],
        tuple: false,
        value: this.nodeExpr(node, binding.dim),
        span: SPAN
      };
    };

    // a debug node stands in the frame it is in, the output after every frame
    const frameOfStatement = (node: SerializedNode) =>
      node.type === DEBUG_NODE ? this.frameKey(node) : this.bindings.get(node.id)?.frame;
    const statements: Statement[] = [];
    for (const frame of this.frameOrder()) {
      const body = order.filter((n) =>
        (this.bindings.has(n.id) || n.type === DEBUG_NODE) && frameOfStatement(n) === frame.id
      ).map(statementOf);
      if (!body.length) continue;
      this.string(frame.label, 'the label of a frame');
      statements.push({ kind: 'frame', label: frame.label, color: frame.color, body, span: SPAN });
    }
    for (const node of order) {
      const binding = this.bindings.get(node.id);
      if (binding && binding.frame === undefined) statements.push(statementOf(node));
    }
    for (const node of order) {
      if (node.type === DEBUG_NODE && this.frameKey(node) === undefined) {
        statements.push(statementOf(node));
      }
    }
    for (const node of order) if (node.type === OUTPUT) statements.push(statementOf(node));
    if (this.group?.group.outputs?.length) {
      const output = order.find((node) => node.type === GROUP_OUTPUT);
      if (!output) throw new PrintError(`group ${this.group.name} has no Group Output node`);
      statements.push(statementOf(output));
    }
    return statements;
  }

  private return(node: SerializedNode): Statement {
    const { name: group, group: { outputs = [] } } = this.group!;
    const values = outputs.map((_, i) => {
      const link = this.linked(node, `out_${i}`);
      if (!link) throw new PrintError(`nothing goes into output ${i} of group ${group}`);
      return this.read(link[0], link[1], undefined);
    });
    return { kind: 'return', values, span: SPAN };
  }

  /** The group as a statement: its parameters, results and the statements of its nodes */
  groupStatement(): Statement {
    const { name: groupName, group, call } = this.group!;
    const params: Param[] = Object.entries(group.inputs ?? {}).map(([key, input]) => {
      const dim = inputDim(input);
      const param: Param = {
        name: key,
        type: input.type === '*' ? 'any' : input.type,
        typeSpan: SPAN,
        span: SPAN
      };
      const limits = { type: input.type === 'integer' ? 'integer' : 'float' } as NodeInput;
      const value = (v: unknown, as: NodeInput) =>
        v === undefined || v === null || !LITERAL_TYPES.includes(as.type)
          ? undefined
          : this.literal(v, as, dim);
      param.value = value(input.value, input);
      if ('min' in input && 'max' in input) {
        param.min = value(input.min, limits);
        param.max = value(input.max, limits);
      }
      if (dim) carryUnit(param, dim, this.lengthUnit.unit);
      for (const key of ['value', 'min', 'max'] as const) if (!param[key]) delete param[key];
      if (!param.min || !param.max) {
        delete param.min;
        delete param.max;
      }
      const description = input.description?.split(/\s+/).filter(Boolean).join(' ');
      if (description) param.description = description;
      return param;
    });
    const results = (call.outputs ?? []).map((output) => ({
      name: getOutputLabel(output)!,
      type: getOutputType(output) === '*' ? 'any' : getOutputType(output)!,
      typeSpan: SPAN,
      span: SPAN
    }));
    return {
      kind: 'group',
      name: groupName,
      nameSpan: SPAN,
      params,
      results,
      body: this.statements(),
      span: SPAN
    };
  }

  meta(graph: Graph): Entry[] {
    const entries: Entry[] = [];
    for (const [key, value] of Object.entries(graph.meta ?? {})) {
      if (key === 'lastModified' || value === undefined) continue;
      const text = String(value);
      const word = key === 'unit' && /^[a-z]+$/.test(text);
      entries.push({
        key,
        value: word ? name(text) : this.string(text, `meta ${key}`),
        span: SPAN
      });
    }
    return entries;
  }

  private string(text: string, what: string): Expr {
    if (/["\n]/.test(text)) throw new PrintError(`${what} holds a " or a line break: ${text}`);
    return { kind: 'string', value: text, span: SPAN };
  }

  settings(graph: Graph): Entry[] {
    return Object.entries(graph.settings ?? {}).map(([key, value]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(key)) {
        throw new PrintError(`the setting ${key} has no name the text can hold`);
      }
      const expr = typeof value === 'number'
        ? numberExpr(value)
        : typeof value === 'boolean'
        ? name(String(value))
        : this.string(String(value), `the setting ${key}`);
      return { key, value: expr, span: SPAN };
    });
  }

  /** Frames in reading order: by their leftmost node, then their top one */
  private frameOrder() {
    const frames = this.level.frames ?? [];
    const corner = (frame: (typeof frames)[number]) => {
      const positions = frame.nodes.map((id) => this.byId.get(id)?.position);
      if (!positions.length || positions.some((p) => !p)) return undefined;
      return [
        Math.min(...positions.map((p) => p![0])),
        Math.min(...positions.map((p) => p![1]))
      ];
    };
    const corners = frames.map(corner);
    // a compiled graph has no positions, its frames are in the order of the text
    if (corners.some((c) => !c)) return frames;
    return frames.map((frame, i) => ({ frame, corner: corners[i]! }))
      .sort((a, b) => a.corner[0] - b.corner[0] || a.corner[1] - b.corner[1])
      .map(({ frame }) => frame);
  }

  /**
   * The bound nodes and outputs, every one after the nodes it reads: the output first, its inputs
   * in the order of the definition, then what leads nowhere
   */
  private order(nodes: SerializedNode[]) {
    const order: SerializedNode[] = [];
    const seen = new Set<number>();
    const visit = (node: SerializedNode) => {
      if (seen.has(node.id)) return;
      seen.add(node.id);
      this.rank.set(node.id, this.rank.size);
      for (const [key] of this.inputs(node)) {
        const link = this.linked(node, key);
        if (link) visit(this.byId.get(link[0])!);
      }
      if (isEnd(node) || node.type === DEBUG_NODE || this.bindings.has(node.id)) order.push(node);
    };
    for (const node of nodes) if (isEnd(node)) visit(node);
    const ends = nodes.filter((n) => !seen.has(n.id) && !this.uses.has(n.id));
    const keys = new Map(ends.map((n) => [n.id, this.structure(n)]));
    ends.sort((a, b) => (keys.get(a.id)! < keys.get(b.id)! ? -1 : 1));
    for (const node of ends) visit(node);
    // the first reader of a node is the same in the graph and in its text compiled again
    for (const uses of this.uses.values()) {
      uses.sort((a, b) =>
        this.rank.get(a.node.id)! - this.rank.get(b.node.id)!
        || this.inputIndex(a.node, a.key) - this.inputIndex(b.node, b.key)
      );
    }
    return order;
  }

  /** A text of what a node builds, without ids, to order the nodes that lead nowhere */
  private structure(node: SerializedNode, depth = 0): string {
    if (depth > 64) return '';
    const links = this.inputs(node).map(([key]) => {
      const link = this.linked(node, key);
      return link ? `${key}<${this.structure(this.byId.get(link[0])!, depth + 1)}` : '';
    });
    const { groupId, ...props } = node.props ?? {};
    const type = node.type === GROUP_INSTANCE
      ? `${node.type}:${this.context.groups.get(groupId as number)?.name}`
      : node.type;
    return `${type}${JSON.stringify(props)}(${links.join(',')})`;
  }

  /** A value binding gets the unit of its inputs when every reader takes the same one directly */
  private bindingDim(node: SerializedNode): Dim {
    if (!VALUE_NODES.has(node.type)) return undefined;
    const dims = (this.uses.get(node.id) ?? []).map(({ node: reader, key }) =>
      VALUE_NODES.has(reader.type) ? undefined : inputDim(this.definition(reader).inputs?.[key])
    );
    return dims.length && dims.every((d) => d && d === dims[0]) ? dims[0] : undefined;
  }

  // ---- names

  private name(order: SerializedNode[]) {
    const taken = new Set(this.reserved);
    const unique = (base: string) => {
      let candidate = /^[a-z_]/.test(base) ? base : `n_${base}`;
      if (taken.has(candidate)) {
        let i = 2;
        while (taken.has(`${candidate}${i}`)) i++;
        candidate = `${candidate}${i}`;
      }
      taken.add(candidate);
      return candidate;
    };
    const frameLabels = new Map((this.level.frames ?? []).map((f) => [f.id, snake(f.label)]));
    const labelOf = (binding: Binding) =>
      binding.frame === undefined ? undefined : frameLabels.get(binding.frame);
    const bound = order.map((node) => this.bindings.get(node.id)!).filter(Boolean);
    for (const binding of bound) {
      const kept = this.context.names?.(binding.node.id, this.group?.group.id);
      if (kept && IDENTIFIER.test(kept) && !taken.has(kept)) binding.name = unique(kept);
    }
    // first the frames name what they end in, then the rest is named
    const finals = new Set<number>();
    for (const binding of bound) {
      const { node, frame } = binding;
      const label = labelOf(binding);
      if (VALUE_NODES.has(node.type) || !label || finals.has(frame!)) continue;
      if ((this.uses.get(node.id) ?? []).some(({ node: r }) => this.frameKey(r) === frame)) {
        continue;
      }
      finals.add(frame!);
      if (binding.name) continue;
      const noun = this.noun(node);
      binding.name = unique(
        taken.has(label) && singular(noun) === singular(label) ? noun : label
      );
    }
    for (const binding of bound) {
      if (binding.name) continue;
      const { node } = binding;
      const label = labelOf(binding);
      if (VALUE_NODES.has(node.type)) {
        binding.name = unique(this.valueName(node));
        continue;
      }
      const noun = this.noun(node);
      binding.name = unique(
        label && (taken.has(noun) || singular(noun) !== singular(label))
          ? `${singular(label)}_${noun}`
          : noun
      );
    }
  }

  /** What a chain makes: the last node that makes something, back along the pipes */
  private noun(node: SerializedNode): string {
    const seen = new Set<number>();
    for (let current: SerializedNode | undefined = node; current && !seen.has(current.id);) {
      seen.add(current.id);
      if (current.type === GROUP_INSTANCE) {
        return snake(groupLabel(this.definition(current).id.slice('group/'.length)));
      }
      const noun = NOUNS[shortName(current.type)];
      if (noun) return noun;
      current = this.pipedInput(current)?.source;
    }
    const short = shortName(node.type);
    return short.endsWith('s') ? short : `${short}s`;
  }

  /** A value binding is named after the frame of the node it ends in and what it is there */
  private valueName(node: SerializedNode) {
    let reader: Use | undefined = this.uses.get(node.id)?.[0];
    while (reader && VALUE_NODES.has(reader.node.type)) {
      const next: Use | undefined = this.uses.get(reader.node.id)?.[0];
      if (!next) break;
      reader = next;
    }
    const frame = reader && this.frameKey(reader.node);
    const label = frame === undefined
      ? undefined
      : snake(this.level.frames!.find((f) => f.id === frame)!.label);
    const what = this.readsTime(node)
      ? 'age'
      : this.outputType(node, 0) === 'color'
      ? 'color'
      : reader?.key ?? 'value';
    return label ? `${singular(label)}_${what}` : what;
  }

  private readsTime(node: SerializedNode, seen = new Set<number>()): boolean {
    if (seen.has(node.id)) return false;
    seen.add(node.id);
    if (node.type === 'max/core/time') return true;
    if (node.type === 'max/plantarium/path_info') {
      const info = node.props?.info;
      return info === 6 || info === 7;
    }
    return [...(this.into.get(node.id)?.values() ?? [])].some(([from]) =>
      this.readsTime(this.byId.get(from)!, seen)
    );
  }

  // ---- expressions

  private calleeOf(node: SerializedNode): Expr {
    return node.type === GROUP_INSTANCE
      ? name(this.definition(node).id.slice('group/'.length))
      : this.callee(node.type);
  }

  private callee(type: string): Expr {
    const parts = type.split('/');
    const all = [...this.definitions.values()];
    for (let k = 1; k <= parts.length; k++) {
      // lerp and clamp are helpers, a node of that name is written with its collection
      if (k === 1 && Object.hasOwn(SUGAR, parts.at(-1)!)) continue;
      const found = findNodes(all, parts.slice(-k).join('/'));
      if (found.length === 1 && found[0].id === type) {
        return parts.slice(-k).slice(1).reduce((e, part) => field(e, part), name(parts.at(-k)!));
      }
    }
    return parts.slice(1).reduce((e, part) => field(e, part), name(parts[0]));
  }

  /** The output of a node where it is read: its name, or the node written in place */
  private read(id: number, output: number, dim: Dim): Expr {
    const node = this.byId.get(id)!;
    if (node.type === GROUP_INPUT) return name(getOutputLabel(this.group!.input.outputs![output])!);
    const binding = this.bindings.get(id);
    const expr = binding ? name(binding.name!) : this.nodeExpr(node, dim);
    if (output === 0) return expr;
    const outputs = this.definition(node).outputs ?? [];
    const label = getOutputLabel(outputs[output]);
    const byLabel = label !== undefined
      && /^[A-Za-z_][A-Za-z0-9_]*$/.test(label)
      && outputs.findIndex((o) => getOutputLabel(o) === label) === output;
    return field(expr, byLabel ? label : String(output));
  }

  /** The prop of an input with its default filled in */
  private prop(node: SerializedNode, key: string) {
    return node.props?.[key] ?? this.definition(node).inputs?.[key]?.value;
  }

  /** Whether an input holds a value other than its default */
  private written(node: SerializedNode, key: string, input: NodeInput) {
    const value = node.props?.[key];
    if (value === undefined) return false;
    return input.value === undefined || !sameValue(value, input.value, input);
  }

  /** An input as an expression: the node linked into it or its value */
  private input(node: SerializedNode, key: string, dim: Dim): Expr {
    const link = this.linked(node, key);
    if (link) return this.read(link[0], link[1], dim);
    const input = this.definition(node).inputs![key];
    return this.literal(this.prop(node, key), input, dim);
  }

  literal(value: unknown, input: NodeInput, dim: Dim): Expr {
    switch (input.type) {
      case 'select': {
        const options = input.options ?? [];
        const index = typeof value === 'string'
          ? options.findIndex((o) => (typeof o === 'string' ? o : o.label) === value)
          : options.findIndex((o, i) => (typeof o === 'string' ? i : o.value) === value);
        if (index < 0) return numberExpr(Number(value));
        const option = options[index];
        const label = typeof option === 'string' ? option : option.label;
        const word = label.replace(/ /g, '_');
        return /^[A-Za-z_][A-Za-z0-9_]*$/.test(word)
          ? name(word)
          : this.string(label, `the option ${label}`);
      }
      case 'boolean':
        return name(value ? 'true' : 'false');
      case 'color': {
        const rgb = value as number[];
        const hex = rgb.slice(0, 3).map((c) =>
          Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')
        ).join('').toUpperCase();
        return { kind: 'color', hex, span: SPAN };
      }
      case 'vec3':
        return call(name('vec3'), (value as number[]).map((v) => arg(this.number(v, dim))));
      case 'curve':
      case 'shape':
        return {
          kind: 'list',
          items: (value as number[]).map((v) => numberExpr(v)),
          span: SPAN
        };
      default:
        return this.number(Number(value), dim);
    }
  }

  /** A number in the unit of its input: a length in the unit of the project, an angle in deg */
  private number(value: number, dim: Dim): Expr {
    if (!dim || value === 0 || !Number.isFinite(value)) return numberExpr(value);
    const magnitude = Math.abs(value);
    const sign = (expr: Expr): Expr =>
      value < 0 ? { kind: 'negate', value: expr, span: SPAN } : expr;
    if (dim === 'length') {
      const { unit, factor } = this.lengthUnit;
      const scaled = shortest(magnitude, magnitude * factor, (n) => n / factor);
      if (scaled !== undefined && unit !== 'm') {
        return sign({ kind: 'number', value: scaled, unit, span: SPAN });
      }
      return sign({ kind: 'number', value: magnitude, unit: 'm', span: SPAN });
    }
    const constant = ANGLE_CONSTANTS.find(([v]) => v === magnitude);
    if (constant) return sign(name(constant[1]));
    const degrees = magnitude * 180 / Math.PI;
    for (let p = 1; p <= 9; p++) {
      const candidate = Number(degrees.toPrecision(p));
      if (
        Math.abs(candidate - degrees) < 1e-9
        && round10(candidate * (Math.PI / 180)) === round10(magnitude)
      ) {
        return sign({ kind: 'number', value: candidate, unit: 'deg', span: SPAN });
      }
    }
    return sign({ kind: 'number', value: magnitude, unit: 'rad', span: SPAN });
  }

  /** Whether an input of a value node can carry the unit of what the node gives */
  private carries(node: SerializedNode, key: string): boolean {
    const link = this.linked(node, key);
    if (link) {
      if (this.fixedDim(link[0], link[1])) return true;
      const source = this.byId.get(link[0])!;
      return !this.bindings.has(source.id) && this.canCarry(source);
    }
    const value = this.prop(node, key);
    const input = this.definition(node).inputs![key];
    if (node.type === 'max/core/random' || node.type === 'max/core/math') {
      return typeof value === 'number' && value !== 0;
    }
    return this.written(node, key, input) && typeof value === 'number' && value !== 0;
  }

  /**
   * The unit an output has in the compiled text whatever the printer writes: a parameter of the
   * group has the unit of its input, and passes it on through the value nodes
   */
  private fixedDim(id: number, output: number, seen = new Set<number>()): Dim {
    const node = this.byId.get(id)!;
    if (node.type === GROUP_INPUT) {
      return inputDim(Object.values(this.group!.group.inputs ?? {})[output]);
    }
    const keys = UNIT_INPUTS[node.type];
    if (!keys || seen.has(id)) return undefined;
    seen.add(id);
    const dimOf = (key: string) => {
      const link = this.linked(node, key);
      return link ? this.fixedDim(link[0], link[1], seen) : undefined;
    };
    if (node.type !== 'max/core/math') return keys.map(dimOf).find(Boolean);
    const a = dimOf('a');
    const b = dimOf('b');
    if (OPS[Number(this.prop(node, 'op_type'))] !== '/') return a ?? b;
    return b ? (a === b ? undefined : a) : a;
  }

  private canCarry(node: SerializedNode): boolean {
    return (UNIT_INPUTS[node.type] ?? []).some((key) => this.carries(node, key));
  }

  /** The unit each input of a value node gets when the node gives `dim` */
  private dims(node: SerializedNode, dim: Dim): Record<string, Dim> {
    const keys = UNIT_INPUTS[node.type] ?? [];
    if (!dim || !keys.length) return {};
    if (node.type !== 'max/core/math') return Object.fromEntries(keys.map((k) => [k, dim]));
    const op = OPS[Number(this.prop(node, 'op_type'))];
    if (op === '+' || op === '-') return { a: dim, b: dim };
    if (op === '/') return { a: dim };
    // a product carries the unit on one factor: a number, else the first one that can; a
    // parameter with a unit carries it already
    const fixed = (key: string) => {
      const link = this.linked(node, key);
      return !!link && !!this.fixedDim(link[0], link[1]);
    };
    if (fixed('a') || fixed('b')) return {};
    const literal = (key: string) => !this.linked(node, key) && this.carries(node, key);
    const carrier = literal('b')
      ? 'b'
      : literal('a')
      ? 'a'
      : this.carries(node, 'a')
      ? 'a'
      : this.carries(node, 'b')
      ? 'b'
      : undefined;
    return carrier ? { [carrier]: dim } : {};
  }

  /** The node written as an expression, giving `dim` */
  private nodeExpr(node: SerializedNode, dim: Dim = undefined): Expr {
    const dims = this.dims(node, dim);
    const inputDims = (key: string) =>
      VALUE_NODES.has(node.type)
        ? dims[key]
        : inputDim(this.definition(node).inputs?.[key]);

    switch (node.type) {
      case 'max/core/time':
        if (this.isWord(node)) return name('time');
        break;
      case 'max/core/alpha':
      case 'max/plantarium/path_info':
        if (this.isWord(node)) {
          const key = node.type === ALPHA ? 'direction' : 'info';
          const input = this.definition(node).inputs![key];
          const option = this.literal(this.prop(node, key) ?? 0, input, undefined);
          const word = node.type === ALPHA ? 'alpha' : 'path';
          if (node.type === ALPHA && !node.props?.direction) return name('alpha');
          if (option.kind === 'name') return field(name(word), option.name);
        }
        break;
      case 'max/core/math': {
        const lerp = this.lerp(node, dims);
        if (lerp) return lerp;
        const op = OPS[Number(this.prop(node, 'op_type'))];
        if (op && (this.linked(node, 'a') || this.linked(node, 'b'))) {
          const b = this.input(node, 'b', dims.b);
          if (op === '-' && !this.linked(node, 'a') && Number(this.prop(node, 'a')) === 0) {
            return { kind: 'negate', value: b, span: SPAN };
          }
          return { kind: 'binary', op, left: this.input(node, 'a', dims.a), right: b, span: SPAN };
        }
        break;
      }
      case 'max/core/random':
      case 'max/core/random_int':
        return call(name(shortName(node.type)), [
          arg(this.input(node, 'min', dims.min)),
          arg(this.input(node, 'max', dims.max)),
          ...this.args(node, inputDims, new Set(['min', 'max']))
        ]);
      case 'max/core/curve': {
        const clamp = this.clamp(node, dims);
        if (clamp) return clamp;
        const args: Arg[] = [];
        const input = this.definition(node).inputs!.curve;
        if (this.written(node, 'curve', input)) {
          args.push(arg(this.literal(node.props!.curve, input, undefined)));
        }
        if (this.linked(node, 'value')) args.push(arg(this.input(node, 'value', undefined)));
        return call(name('curve'), [
          ...args,
          ...this.args(node, inputDims, new Set(['curve', 'value']))
        ]);
      }
      case 'max/core/mix_color': {
        const inputs = this.definition(node).inputs!;
        const shown = (key: string) =>
          !!this.linked(node, key) || this.written(node, key, inputs[key]);
        if (shown('a') && shown('b')) {
          return call(name('mix_color'), [
            arg(this.input(node, 'a', undefined)),
            arg(this.input(node, 'b', undefined)),
            ...this.args(node, inputDims, new Set(['a', 'b']))
          ]);
        }
        break;
      }
      case 'max/core/round':
        if (this.linked(node, 'value')) {
          return call(name('round'), [arg(this.input(node, 'value', undefined))]);
        }
        break;
      case 'max/plantarium/shape':
        return call(this.callee(node.type), [
          arg(this.input(node, 'shape', undefined))
        ]);
    }
    if (node.type === OUTPUT && this.linked(node, 'input')) {
      return call(name('output'), [arg(this.input(node, 'input', undefined))]);
    }

    // any other node is a call with named arguments, a vec3 node too: vec3(0, 1, 0) would be a
    // plain value, not a node
    const positional = this.positional(node);
    const skip = new Set<string>(positional);
    const pipe = this.pipedInput(node);
    const piped = pipe && this.read(pipe.source.id, pipe.output, inputDims(pipe.key));
    if (pipe) skip.add(pipe.key);
    const args = [
      ...positional.map((key) => arg(this.input(node, key, inputDims(key)))),
      ...this.args(node, inputDims, skip)
    ];
    // to_geometry(leaves) rather than leaves |> to_geometry(), when the input is the first one
    // and the only one
    const first = this.inputs(node).find(([, input]) => !input.internal)?.[0];
    if (
      piped && piped.kind !== 'pipe' && !args.length && first !== undefined && skip.has(first)
    ) {
      return call(this.calleeOf(node), [arg(piped)]);
    }
    const callExpr = call(this.calleeOf(node), args);
    return piped ? { kind: 'pipe', value: piped, call: callExpr, span: SPAN } : callExpr;
  }

  /**
   * The math node of `op` linked into `key` of `node`, when it is written nowhere else: a part of
   * a helper
   */
  private part(node: SerializedNode, key: string, op: (typeof OPS)[number]) {
    const link = this.linked(node, key);
    if (!link || link[1] !== 0) return undefined;
    const source = this.byId.get(link[0])!;
    if (source.type !== MATH || OPS[Number(this.prop(source, 'op_type'))] !== op) return undefined;
    return this.bindings.has(source.id) || !this.inline(source) ? undefined : source;
  }

  /** Whether two inputs get the same: a link from the same output, or the same value */
  private same(a: SerializedNode, aKey: string, b: SerializedNode, bKey: string) {
    const fromA = this.linked(a, aKey);
    const fromB = this.linked(b, bKey);
    if (fromA || fromB) return !!fromA && !!fromB && fromA[0] === fromB[0] && fromA[1] === fromB[1];
    return round10(Number(this.prop(a, aKey))) === round10(Number(this.prop(b, bKey)));
  }

  /** `a + (b - a) * t` as `lerp(a, b, t)`, the shape the helper compiles to */
  private lerp(node: SerializedNode, dims: Record<string, Dim>): Expr | undefined {
    if (OPS[Number(this.prop(node, 'op_type'))] !== '+') return undefined;
    const step = this.part(node, 'b', '*');
    const range = step && this.part(step, 'a', '-');
    if (!step || !range || !this.same(range, 'b', node, 'a')) return undefined;
    // of numbers alone the helper compiles to a number
    const linked = [[node, 'a'], [range, 'a'], [step, 'b']] as const;
    if (!linked.some(([n, key]) => this.linked(n, key))) return undefined;
    return call(name('lerp'), [
      arg(this.input(node, 'a', dims.a)),
      arg(this.input(range, 'a', dims.a)),
      arg(this.input(step, 'b', undefined))
    ]);
  }

  /** A straight curve read at `(x - min) / (max - min)` as `clamp(x, min, max)` */
  private clamp(node: SerializedNode, dims: Record<string, Dim>): Expr | undefined {
    const curve = this.definition(node).inputs!.curve;
    if (!sameValue(this.prop(node, 'curve'), CLAMP_CURVE, curve)) return undefined;
    const value = this.part(node, 'value', '/');
    const offset = value && this.part(value, 'a', '-');
    if (!value || !offset || !this.same(offset, 'b', node, 'min')) return undefined;
    const range = this.part(value, 'b', '-');
    if (range) {
      if (!this.same(range, 'a', node, 'max') || !this.same(range, 'b', node, 'min')) {
        return undefined;
      }
    } else {
      if (this.linked(value, 'b') || this.linked(node, 'min') || this.linked(node, 'max')) {
        return undefined;
      }
      const [min, max] = [Number(this.prop(node, 'min')), Number(this.prop(node, 'max'))];
      if (min === max || round10(Number(this.prop(value, 'b'))) !== round10(max - min)) {
        return undefined;
      }
    }
    const linked = [[offset, 'a'], [node, 'min'], [node, 'max']] as const;
    if (!linked.some(([n, key]) => this.linked(n, key))) return undefined;
    return call(name('clamp'), [
      arg(this.input(offset, 'a', dims.min)),
      arg(this.input(node, 'min', dims.min)),
      arg(this.input(node, 'max', dims.max))
    ]);
  }

  /** The inputs written without their name, in the order of the node */
  private positional(node: SerializedNode): string[] {
    const keys = this.inputs(node).map(([key]) => key);
    if (node.type === 'max/plantarium/join') {
      const linked = keys.filter((key) => this.linked(node, key));
      return linked.every((key, i) => keys[i] === key) ? linked : [];
    }
    // to_geometry(plant): a node given first goes into the first input that takes a node
    const first = this.inputs(node).find(([, input]) => !input.internal)?.[0];
    return first !== undefined && this.linked(node, first) && !this.pipedInput(node) ? [first] : [];
  }

  /** The named arguments of the inputs that are linked or hold a value other than the default */
  private args(node: SerializedNode, dims: (key: string) => Dim, skip: Set<string>): Arg[] {
    const args: Arg[] = [];
    for (const [key, input] of this.inputs(node)) {
      if (skip.has(key)) continue;
      if (this.linked(node, key)) {
        args.push(arg(this.input(node, key, dims(key)), key));
        continue;
      }
      if (!this.written(node, key, input)) continue;
      // unlinked, a curve or a wave reads alpha and not its value
      if (key === 'value' && READS_ALPHA.has(node.type)) continue;
      const value = node.props![key];
      if (input.type === 'boolean') {
        args.push(value ? arg(name(key)) : arg(name('false'), key));
        continue;
      }
      if (
        !['float', 'integer', 'seed', 'select', 'color', 'vec3', 'curve', 'shape'].includes(
          input.type
        )
      ) continue;
      args.push(arg(this.literal(value, input, dims(key)), key));
    }
    return args;
  }
}
