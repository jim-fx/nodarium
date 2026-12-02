import {
  ANGLE_INPUTS,
  CURRENT_GRAPH_VERSION,
  DEBUG_NODE,
  debugNode,
  findNodes,
  FRAME_COLORS,
  type FrameColor,
  getOutputLabel,
  getOutputType,
  type Graph,
  GROUP_INPUT,
  GROUP_INSTANCE,
  GROUP_OUTPUT,
  type GroupDefinition,
  inputAccepts,
  type NodeDefinition,
  type NodeInput,
  ORGAN_SIZES_VERSION,
  RADIANS_VERSION,
  type SerializedNode
} from '@nodarium/runtime';
import type { CallExpr, Expr, Param, Program, Statement } from './ast';
import {
  closest,
  type Diagnostic,
  type DiagnosticCode,
  didYouMean,
  type Span
} from './diagnostics';
import type { Unit } from './lexer';

/** What a length or an angle is measured in; a value without one fits both and plain inputs */
type Dim = 'length' | 'angle' | undefined;

type Val =
  | { kind: 'number'; value: number; dim: Dim }
  | { kind: 'list'; values: number[]; dim: Dim }
  | { kind: 'color'; rgb: number[] }
  | { kind: 'bool'; value: boolean }
  | { kind: 'string'; value: string }
  | { kind: 'node'; id: number; output: number; type: string; dim: Dim; definition: NodeDefinition }
  /** a mistake already reported, it reports nothing more where it is used */
  | { kind: 'error' };

const ERROR: Val = { kind: 'error' };

const UNIT_VALUES: Record<Unit, { factor: number; dim: Dim; divide?: boolean }> = {
  mm: { factor: 1000, dim: 'length', divide: true },
  cm: { factor: 100, dim: 'length', divide: true },
  m: { factor: 1, dim: 'length' },
  deg: { factor: Math.PI / 180, dim: 'angle' },
  rad: { factor: 1, dim: 'angle' },
  turn: { factor: 2 * Math.PI, dim: 'angle' }
};

const CONSTANTS: Record<string, number> = { pi: Math.PI, tau: 2 * Math.PI, golden: 2.3998 };

const MATH = 'max/core/math';
const CURVE = 'max/core/curve';

/** Helpers that expand to value nodes, with their arguments; docs/LANGUAGE.md "Helpers" */
export const SUGAR: Record<string, string[]> = {
  lerp: ['a', 'b', 't'],
  clamp: ['x', 'min', 'max']
};

/** The curve a clamp reads its value through: a straight line, which holds x between 0 and 1 */
export const CLAMP_CURVE = [0, 0, 1, 1];

/** The definitions with the debug node, which the app and the runtime bring along */
export function withDebugNode(definitions: Map<string, NodeDefinition>) {
  if (definitions.has(DEBUG_NODE)) return definitions;
  return new Map([...definitions, [DEBUG_NODE, debugNode as unknown as NodeDefinition]]);
}
const OPS = { '+': 0, '-': 1, '*': 2, '/': 3 } as const;

/** Inputs of value nodes that pass a unit on to what the node gives: `random(4cm, 7cm)` is a length */
const UNIT_INPUTS: Record<string, string[]> = {
  'max/core/math': ['a', 'b'],
  'max/core/random': ['min', 'max'],
  'max/core/curve': ['min', 'max'],
  'max/core/float': ['value'],
  'max/core/vec3': ['x', 'y', 'z']
};

const DIM_NAMES = { length: 'a length', angle: 'an angle' } as const;

/**
 * Inputs graph version 20 renamed. A text of an older version still writes the old name, the
 * value goes into it as that version stored it and the migration converts it
 */
const RENAMED_INPUTS: Record<string, Record<string, string>> = {
  'max/plantarium/instance': { size: 'scale' },
  'max/plantarium/instance_from_points': { size: 'scale' },
  'max/plantarium/leaf_surface': { size: 'scale' }
};

/** What an input of an older version takes, the renamed ones are all plain numbers */
const OLD_INPUT: NodeInput = { type: 'float' };

function isScale(input: NodeInput) {
  return 'unit' in input && input.unit === 'scale';
}

function round(value: number) {
  return Number(value.toPrecision(6));
}

function inputDim(input: NodeInput): Dim {
  const unit = 'unit' in input ? input.unit : undefined;
  return unit === 'm' ? 'length' : unit === 'rad' ? 'angle' : undefined;
}

function shortName(id: string) {
  return id.split('/').pop() ?? id;
}

/** A node id from the name path of the node: 31 bits, clear of the small ids of written graphs */
function hashPath(path: string) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < path.length; i++) {
    hash ^= path.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return 1_000_000 + ((hash >>> 0) % 2_000_000_000);
}

type Binding = {
  name: string;
  span: Span;
  statement: Extract<Statement, { kind: 'let' }>;
  index: number;
  frame?: FrameState;
  state: 'new' | 'busy' | 'done';
  value?: Val;
};

type FrameState = { id: number; label: string; color?: FrameColor; nodes: number[] };

type GroupStatement = Extract<Statement, { kind: 'group' }>;

/** The types a parameter or a result of a group can have, `any` is the `*` of the graph */
export const GROUP_TYPES = [
  'float',
  'integer',
  'boolean',
  'color',
  'vec3',
  'curve',
  'shape',
  'seed',
  'geometry',
  'path',
  'points',
  'force',
  'pattern',
  'any'
];

type GroupState = {
  statement: GroupStatement;
  definition: GroupDefinition;
  /** the group node as a call sees it: the inputs of the group, the outputs named by its results */
  call: NodeDefinition;
  /** the Group Input node as the parameters see it, an output per parameter */
  input: NodeDefinition;
  inputId?: number;
  outputId?: number;
};

/** The graph or a group: what its statements make and the names they see */
type Scope = {
  nodes: SerializedNode[];
  edges: Graph['edges'];
  bindings: Map<string, Binding>;
  frames: FrameState[];
  anonymous: Map<string, number>;
  group?: GroupState;
};

function newScope(group?: GroupState): Scope {
  return {
    nodes: [],
    edges: [],
    bindings: new Map(),
    frames: [],
    anonymous: new Map(),
    ...(group && { group })
  };
}

/** The label of an input or an output from its name: `length_open` is "Length open" */
function labelOf(name: string) {
  const words = name.replace(/_+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The name of a group from its name in the text: `BirchLeaf` is "Birch leaf" */
export function groupLabel(name: string) {
  const words = name.replace(/_+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim();
  return words.charAt(0).toUpperCase()
    + words.slice(1).replace(/ ([A-Z])(?![A-Z])/g, (_, c: string) => ` ${c.toLowerCase()}`);
}

export type Lowered = {
  graph: Graph;
  /** the text each node came from */
  sourceMap: Map<number, Span>;
  /** the name path of each node, which its id is made of */
  paths: Map<number, string>;
  /** the text of the value of each input written in the call of a node or as an operand */
  inputSpans: Map<number, Map<string, Span>>;
};

/** Turns a parsed program into a graph, every mistake becomes a diagnostic */
export function lower(
  program: Program,
  definitions: NodeDefinition[],
  diagnostics: Diagnostic[]
): Lowered {
  return new Lowerer(definitions, diagnostics).program(program);
}

/**
 * The value a literal gives an input of a node as the text writes it there: `10cm`, `45deg`,
 * `golden`, `#C8D2C2`, `[0,0, 1,1]`, the name of an option or `true`. A literal that doesn't fit
 * the input gives the diagnostic the text would, and no value.
 */
export function inputLiteral(
  expr: Expr,
  node: { type: string; key: string; input: NodeInput },
  definitions: NodeDefinition[],
  diagnostics: Diagnostic[]
): unknown {
  return new Lowerer(definitions, diagnostics).literal(expr, node);
}

class Lowerer {
  private usedIds = new Set<number>();
  private usedGroupIds = new Set<number>();
  private sourceMap = new Map<number, Span>();
  private paths = new Map<number, string>();
  private inputSpans = new Map<number, Map<string, Span>>();
  private root = newScope();
  private scope = this.root;
  private groups = new Map<string, GroupState>();
  private groupOfCall = new Map<NodeDefinition, GroupState>();
  private definitionMap: Map<string, NodeDefinition>;
  private definitions: NodeDefinition[];
  /** the graph version the text is written for */
  private version = CURRENT_GRAPH_VERSION;

  private get bindings() {
    return this.scope.bindings;
  }

  constructor(definitions: NodeDefinition[], private diagnostics: Diagnostic[]) {
    this.definitionMap = withDebugNode(new Map(definitions.map((d) => [d.id as string, d])));
    this.definitions = [...this.definitionMap.values()];
  }

  private warn(code: DiagnosticCode, message: string, span: Span, suggestion?: string) {
    this.diagnostics.push({
      severity: 'warning',
      code,
      message,
      span,
      ...(suggestion && { suggestion })
    });
  }

  private error(code: DiagnosticCode, message: string, span: Span, suggestion?: string): Val {
    this.diagnostics.push({
      severity: 'error',
      code,
      message,
      span,
      ...(suggestion && { suggestion })
    });
    return ERROR;
  }

  program(program: Program): Lowered {
    const version = program.version;
    if (version) {
      const { value, span } = version;
      if (Number.isInteger(value) && value >= 0 && value <= CURRENT_GRAPH_VERSION) {
        this.version = value;
      } else {
        this.error(
          'version',
          `there is no graph version ${value}, the versions go from 0 to ${CURRENT_GRAPH_VERSION}`,
          span,
          `nodarium ${CURRENT_GRAPH_VERSION}`
        );
      }
    }
    for (const statement of program.statements) {
      if (statement.kind === 'group') this.declareGroup(statement);
      else this.declare(statement);
    }
    for (const statement of program.statements) {
      if (statement.kind === 'group') this.group(statement);
      else this.statement(statement);
    }
    this.checkGroupCycles();

    const graph: Graph = {
      id: 0,
      version: this.version,
      nodes: this.root.nodes,
      edges: this.root.edges,
      groups: [...this.groups.values()].map((g) => g.definition)
    };
    const meta = this.meta(program);
    if (meta) graph.meta = meta;
    const settings = this.settings(program);
    if (settings) graph.settings = settings;
    const frames = frameList(this.root);
    if (frames) graph.frames = frames;
    return { graph, sourceMap: this.sourceMap, paths: this.paths, inputSpans: this.inputSpans };
  }

  literal(expr: Expr, { type, key, input }: { type: string; key: string; input: NodeInput }) {
    const option = input.type === 'select' && expr.kind === 'name';
    if (!option && !this.isPlainValue(expr)) {
      this.error(
        'wrong-type',
        `${
          shortName(type)
        } ${key} takes a value like 10cm, 45deg, #58802E or [0,0, 1,1], not a node`,
        expr.span
      );
      return undefined;
    }
    const node: SerializedNode = { id: 0, type: type as SerializedNode['type'], props: {} };
    const value = this.argument(node, key, input, expr, key);
    if (value) this.assign(node, key, input, value, expr.span, !!UNIT_INPUTS[type]?.includes(key));
    return node.props![key];
  }

  // ---- groups

  /** The head of a group: its inputs and outputs, which calls before its body need */
  private declareGroup(statement: GroupStatement) {
    const { name } = statement;
    if (this.groups.has(name)) {
      this.error(
        'duplicate-binding',
        `there are two groups ${name}, rename one`,
        statement.nameSpan
      );
      return;
    }
    const inputs: NonNullable<GroupDefinition['inputs']> = {};
    for (const param of statement.params) {
      if (Object.hasOwn(inputs, param.name)) {
        this.error('duplicate-binding', `${name} has two parameters ${param.name}`, param.span);
        continue;
      }
      const input = this.groupInput(name, param);
      if (input) inputs[param.name] = input;
    }
    const outputs: NonNullable<GroupDefinition['outputs']> = statement.results.map((result) => ({
      type: this.groupType(result.type, result.typeSpan) ?? '*',
      label: labelOf(result.name)
    }));
    let id = hashPath(`(group)${name}`);
    while (this.usedGroupIds.has(id)) id++;
    this.usedGroupIds.add(id);
    const definition: GroupDefinition = {
      id,
      name: groupLabel(name),
      nodes: [],
      edges: [],
      inputs,
      outputs
    };
    const node = (outs: NodeDefinition['outputs']) =>
      ({ id: `group/${name}`, inputs, outputs: outs }) as unknown as NodeDefinition;
    const group: GroupState = {
      statement,
      definition,
      call: node(outputs.map((o, i) => ({ type: o.type, label: statement.results[i].name }))),
      input: node(Object.entries(inputs).map(([key, input]) => ({ type: input.type, label: key })))
    };
    this.groups.set(name, group);
    this.groupOfCall.set(group.call, group);
  }

  private groupType(type: string, span: Span) {
    if (GROUP_TYPES.includes(type)) return type === 'any' ? '*' : type;
    this.error(
      'wrong-type',
      `there is no type ${type}, the types are ${GROUP_TYPES.join(', ')}${
        didYouMean(type, GROUP_TYPES)
      }`,
      span,
      closest(type, GROUP_TYPES)
    );
    return undefined;
  }

  /** The input of a group a parameter stands for, its unit from the values written on it */
  private groupInput(group: string, param: Param): NodeInput | undefined {
    const type = this.groupType(param.type, param.typeSpan);
    if (!type) return undefined;
    const written: ['value' | 'min' | 'max', Expr][] = [];
    if (param.value) written.push(['value', param.value]);
    if (param.min && param.max) written.push(['min', param.min], ['max', param.max]);
    let dim: Dim;
    const values: ['value' | 'min' | 'max', Val, Span][] = [];
    for (const [key, expr] of written) {
      if (!isConstant(expr)) {
        this.error(
          'not-linkable',
          `the ${key === 'value' ? 'default' : key} of ${param.name} is a value, not a node`,
          expr.span
        );
        continue;
      }
      const val = this.expression(expr, '', undefined);
      if (val.kind === 'error') continue;
      const valueDim = valDim(val);
      if (valueDim && dim && valueDim !== dim) {
        this.error('wrong-unit', `${param.name} mixes lengths and angles`, expr.span);
        continue;
      }
      dim ??= valueDim;
      values.push([key, val, expr.span]);
    }
    // only numbers have a unit, a unit on another value is reported where it is written
    if (type !== 'float' && type !== 'vec3') dim = undefined;
    const unit = dim === 'length' ? 'm' : dim === 'angle' ? 'rad' : undefined;
    const input: Record<string, unknown> = {
      type,
      label: labelOf(param.name),
      ...(param.description && { description: param.description }),
      ...(unit && { unit })
    };
    const holder: SerializedNode = { id: 0, type: group as SerializedNode['type'], props: {} };
    for (const [key, val, span] of values) {
      const target = key === 'value'
        ? { type, unit }
        : { type: type === 'integer' ? type : 'float', unit };
      this.assign(holder, param.name, target as NodeInput, val, span, false);
      const value = holder.props![param.name];
      delete holder.props![param.name];
      if (value === undefined) continue;
      input[key] = type === 'boolean' && key === 'value' ? value === 1 : value;
    }
    return input as NodeInput;
  }

  /** The body of a group: its nodes between its Group Input and its Group Output node */
  private group(statement: GroupStatement) {
    const group = this.groups.get(statement.name);
    if (group?.statement !== statement) return;
    const outer = this.scope;
    const scope = newScope(group);
    this.scope = scope;
    group.inputId = this.addNode(GROUP_INPUT, '(input)', statement.nameSpan).id;
    group.outputId = this.addNode(GROUP_OUTPUT, '(output)', statement.nameSpan).id;
    for (const inner of statement.body) this.declare(inner);
    for (const param of statement.params) {
      const binding = scope.bindings.get(param.name);
      if (binding) {
        this.error(
          'duplicate-binding',
          `${param.name} is a parameter of ${statement.name}, rename the binding`,
          binding.span
        );
      }
    }
    for (const inner of statement.body) this.statement(inner);
    if (!returnsOf(statement.body).length && statement.results.length) {
      this.error(
        'return',
        `${statement.name} returns nothing, end it with return (${
          statement.results.map((r) => r.name).join(', ')
        })`,
        statement.nameSpan
      );
    }
    group.definition.nodes = scope.nodes;
    group.definition.edges = scope.edges;
    const frames = frameList(scope);
    if (frames) group.definition.frames = frames;
    this.scope = outer;
  }

  private return(statement: Extract<Statement, { kind: 'return' }>, frame?: FrameState) {
    const group = this.scope.group;
    if (!group) {
      this.error('return', 'return stands only in a group', statement.span);
      return;
    }
    const { name, results, body } = group.statement;
    if (returnsOf(body)[0] !== statement) {
      this.error('return', `${name} returns twice`, statement.span);
      return;
    }
    if (statement.values.length !== results.length) {
      this.error(
        'return',
        `${name} has ${results.length} result${results.length === 1 ? '' : 's'} (${
          results.map((r) => r.name).join(', ')
        }), the return gives ${statement.values.length}`,
        statement.span
      );
      return;
    }
    statement.values.forEach((expr, i) => {
      const result = results[i];
      const path = results.length === 1 ? 'return' : `return.${i}`;
      const value = this.expression(expr, path, frame);
      if (value.kind === 'error') return;
      if (value.kind !== 'node') {
        this.error('return', `the result ${result.name} is the output of a node`, expr.span);
        return;
      }
      const type = group.definition.outputs![i].type;
      if (!inputAccepts({ type }, value.type)) {
        this.error(
          'wrong-type',
          `the result ${result.name} is a ${type}, ${
            shortName(value.definition.id)
          } gives ${value.type}`,
          expr.span
        );
        return;
      }
      this.scope.edges.push([value.id, value.output, group.outputId!, `out_${i}`]);
    });
  }

  /** A group used inside itself never ends, the runtime refuses it */
  private checkGroupCycles() {
    const byId = new Map([...this.groups.values()].map((g) => [g.definition.id, g]));
    const done = new Set<number>();
    const onPath = new Set<number>();
    const cycles = (group: GroupState): boolean => {
      const { id } = group.definition;
      if (onPath.has(id)) return true;
      if (done.has(id)) return false;
      onPath.add(id);
      for (const node of group.definition.nodes) {
        const inner = node.type === GROUP_INSTANCE
          ? byId.get(node.props!.groupId as number)
          : undefined;
        if (inner && cycles(inner)) return true;
      }
      onPath.delete(id);
      done.add(id);
      return false;
    };
    for (const group of this.groups.values()) {
      onPath.clear();
      if (cycles(group)) {
        this.error(
          'cycle',
          `${group.statement.name} is used inside itself, a group can't hold itself`,
          group.statement.nameSpan
        );
        return;
      }
    }
  }

  private meta(program: Program) {
    if (!program.meta.length) return undefined;
    const meta: Record<string, string> = {};
    for (const { key, value, span } of program.meta) {
      if (value.kind === 'string') meta[key] = value.value;
      else if (value.kind === 'name') meta[key] = value.name;
      else this.error('wrong-type', `meta ${key} is a word or a text in quotes`, span);
    }
    return meta as Graph['meta'];
  }

  private settings(program: Program) {
    if (!program.settings.length) return undefined;
    const settings: Record<string, unknown> = {};
    for (const { key, value, span } of program.settings) {
      const val = this.expression(value, `settings.${key}`, undefined);
      if (val.kind === 'number') settings[key] = val.value;
      else if (val.kind === 'bool') settings[key] = val.value;
      else if (val.kind === 'string') settings[key] = val.value;
      else if (val.kind !== 'error') {
        this.error('wrong-type', `the setting ${key} takes a number`, span);
      }
    }
    return settings;
  }

  private declare(statement: Statement, frame?: FrameState) {
    if (statement.kind === 'frame') {
      let color: FrameColor | undefined;
      if (statement.color !== undefined) {
        if ((FRAME_COLORS as readonly string[]).includes(statement.color)) {
          color = statement.color as FrameColor;
        } else {
          this.error(
            'wrong-type',
            `a frame is ${FRAME_COLORS.join(', ')}, not ${statement.color}${
              didYouMean(statement.color, FRAME_COLORS)
            }`,
            statement.colorSpan!,
            closest(statement.color, FRAME_COLORS)
          );
        }
      }
      const state: FrameState = {
        id: this.scope.frames.length + 1,
        label: statement.label,
        color,
        nodes: []
      };
      this.scope.frames.push(state);
      frameOf.set(statement, state);
      for (const inner of statement.body) this.declare(inner, state);
      return;
    }
    if (statement.kind !== 'let') return;
    statement.names.forEach(({ name, span }, index) => {
      const earlier = this.bindings.get(name);
      if (earlier) {
        this.error('duplicate-binding', `${name} is bound twice, rename one of them`, span);
        return;
      }
      this.bindings.set(name, { name, span, statement, index, frame, state: 'new' });
    });
  }

  private statement(statement: Statement, frame?: FrameState) {
    if (statement.kind === 'frame') {
      const state = frameOf.get(statement)!;
      for (const inner of statement.body) this.statement(inner, state);
    } else if (statement.kind === 'return') {
      this.return(statement, frame);
    } else if (statement.kind === 'group') {
      this.error('syntax', 'a group is defined outside of every block', statement.nameSpan);
    } else if (statement.kind === 'let') {
      for (const { name } of statement.names) {
        const binding = this.bindings.get(name);
        if (binding?.statement === statement) this.binding(binding, statement.span);
      }
    } else {
      const base = `_${callName(statement.value) ?? 'value'}`;
      const count = (this.scope.anonymous.get(base) ?? 0) + 1;
      this.scope.anonymous.set(base, count);
      this.expression(statement.value, count === 1 ? base : `${base}#${count}`, frame);
    }
  }

  private binding(binding: Binding, use: Span): Val {
    if (binding.state === 'done') return binding.value!;
    if (binding.state === 'busy') {
      return this.error('cycle', `${binding.name} uses itself, a graph has no cycles`, use);
    }
    binding.state = 'busy';
    const { statement } = binding;
    let value: Val;
    if (!statement.tuple) {
      value = this.expression(statement.value, binding.name, binding.frame);
    } else {
      const path = statement.names.map((n) => n.name).join(',');
      // the node is made once, the other names of the tuple take it from the first
      const first = this.bindings.get(statement.names[0].name);
      const node =
        first && first !== binding && first.state === 'done' && first.value?.kind === 'node'
          ? { ...first.value, output: 0 }
          : this.expression(statement.value, path, binding.frame);
      value = this.output(node, binding.index, statement.span, binding.name);
    }
    binding.state = 'done';
    binding.value = value;
    return value;
  }

  private output(value: Val, index: number, span: Span, name: string): Val {
    if (value.kind === 'error') return value;
    if (value.kind !== 'node') {
      return this.error('wrong-type', `${name} takes an output of a node`, span);
    }
    const outputs = value.definition.outputs ?? [];
    if (index >= outputs.length) {
      return this.error(
        'unknown-output',
        `${shortName(value.definition.id)} has ${outputs.length} output${
          outputs.length === 1 ? '' : 's'
        }`,
        span
      );
    }
    return { ...value, output: index, type: getOutputType(outputs[index])! };
  }

  /**
   * A node with the id of its name path. Inside a group the path starts with the name of the
   * group, and no id is taken twice in the whole graph, the groups' nodes included.
   */
  private addNode(type: string, path: string, span: Span, frame?: FrameState): SerializedNode {
    const group = this.scope.group;
    const fullPath = group ? `${group.statement.name}/${path}` : path;
    let id = hashPath(fullPath);
    while (this.usedIds.has(id)) id++;
    this.usedIds.add(id);
    const node: SerializedNode = { id, type: type as SerializedNode['type'], props: {} };
    this.scope.nodes.push(node);
    this.sourceMap.set(id, span);
    this.paths.set(id, fullPath);
    frame?.nodes.push(id);
    return node;
  }

  private nodeVal(
    node: SerializedNode,
    dim: Dim = undefined,
    definition = this.definitionMap.get(node.type)!
  ): Val {
    return {
      kind: 'node',
      id: node.id,
      output: 0,
      type: getOutputType(definition.outputs?.[0]) ?? '',
      dim,
      definition
    };
  }

  /** A node of the catalog that every graph has, made by a word like `time` */
  private builtin(
    type: string,
    path: string,
    span: Span,
    frame: FrameState | undefined,
    props = {}
  ) {
    if (!this.definitionMap.has(type)) {
      return this.error('unknown-node', `the catalog has no ${type}`, span);
    }
    const node = this.addNode(type, path, span, frame);
    Object.assign(node.props!, props);
    return this.nodeVal(node);
  }

  expression(expr: Expr, path: string, frame: FrameState | undefined): Val {
    switch (expr.kind) {
      case 'number': {
        if (!expr.unit) return { kind: 'number', value: expr.value, dim: undefined };
        const unit = UNIT_VALUES[expr.unit];
        const value = unit.divide ? expr.value / unit.factor : expr.value * unit.factor;
        return { kind: 'number', value, dim: unit.dim };
      }
      case 'color':
        return {
          kind: 'color',
          rgb: [0, 2, 4].map((i) => parseInt(expr.hex.slice(i, i + 2), 16))
        };
      case 'string':
        return { kind: 'string', value: expr.value };
      case 'list':
        return this.list(expr, path, frame);
      case 'name':
        return this.name(expr, path, frame);
      case 'field':
        return this.field(expr, path, frame);
      case 'negate': {
        const value = this.expression(expr.value, `${path}.b`, frame);
        if (value.kind === 'number') return { ...value, value: -value.value };
        return this.math(
          '-',
          { kind: 'number', value: 0, dim: undefined },
          value,
          expr,
          path,
          frame
        );
      }
      case 'binary': {
        const left = this.expression(expr.left, `${path}.a`, frame);
        const right = this.expression(expr.right, `${path}.b`, frame);
        return this.math(expr.op, left, right, expr, path, frame);
      }
      case 'call':
        return this.call(expr, path, frame);
      case 'pipe':
        return this.call(expr.call, path, frame, expr.value);
    }
  }

  private list(expr: Extract<Expr, { kind: 'list' }>, path: string, frame?: FrameState): Val {
    const values: number[] = [];
    let dim: Dim;
    for (const [i, item] of expr.items.entries()) {
      const value = this.expression(item, `${path}.${i}`, frame);
      if (value.kind === 'error') return value;
      if (value.kind !== 'number') {
        return this.error(
          'wrong-type',
          'a list holds plain numbers, like [0,0, 0.5,1, 1,0]',
          item.span
        );
      }
      if (value.dim) {
        if (dim && dim !== value.dim) {
          return this.error('wrong-unit', 'the list mixes lengths and angles', item.span);
        }
        dim = value.dim;
      }
      values.push(value.value);
    }
    return { kind: 'list', values, dim };
  }

  /**
   * The output of the Group Input node a parameter of the group around stands for. It has no
   * unit: groups scale an angle into a strength or divide by a radius, which a unit would refuse.
   */
  private param(name: string): Val | undefined {
    const group = this.scope.group;
    const inputs = group?.definition.inputs ?? {};
    if (group?.inputId === undefined || !Object.hasOwn(inputs, name)) return undefined;
    return {
      kind: 'node',
      id: group.inputId,
      output: Object.keys(inputs).indexOf(name),
      type: inputs[name].type,
      dim: undefined,
      definition: group.input
    };
  }

  private name(expr: Extract<Expr, { kind: 'name' }>, path: string, frame?: FrameState): Val {
    const binding = this.bindings.get(expr.name);
    if (binding) return this.binding(binding, expr.span);
    const param = this.param(expr.name);
    if (param) return param;
    if (expr.name in CONSTANTS) {
      return { kind: 'number', value: CONSTANTS[expr.name], dim: undefined };
    }
    if (expr.name === 'true' || expr.name === 'false') {
      return { kind: 'bool', value: expr.name === 'true' };
    }
    if (expr.name === 'time') return this.builtin('max/core/time', path, expr.span, frame);
    if (expr.name === 'alpha') return this.builtin('max/core/alpha', path, expr.span, frame);
    if (expr.name === 'path') {
      return this.error(
        'unknown-name',
        'path is read by a field, like path.length or path.position',
        expr.span
      );
    }
    if (findNodes(this.definitions, expr.name).length) {
      return this.error(
        'unknown-name',
        `${expr.name} is a node, call it: ${expr.name}(…)`,
        expr.span,
        `${expr.name}()`
      );
    }
    const names = [
      ...this.bindings.keys(),
      ...Object.keys(this.scope.group?.definition.inputs ?? {}),
      ...Object.keys(CONSTANTS),
      'time',
      'alpha'
    ];
    return this.error(
      'unknown-name',
      `there is no ${expr.name}, no let binds it${didYouMean(expr.name, names)}`,
      expr.span,
      closest(expr.name, names)
    );
  }

  /** The option of a select input by its name, `parent_position` for "parent position" */
  private option(input: NodeInput, name: string) {
    if (input.type !== 'select') return undefined;
    const options = input.options ?? [];
    const index = options.findIndex((o) => {
      const label = typeof o === 'string' ? o : o.label;
      return label === name || label.replace(/ /g, '_') === name;
    });
    if (index < 0) return undefined;
    const option = options[index];
    return typeof option === 'string' ? index : option.value;
  }

  private optionNames(input: NodeInput) {
    if (input.type !== 'select') return [];
    return (input.options ?? []).map((o) =>
      (typeof o === 'string' ? o : o.label).replace(/ /g, '_')
    );
  }

  private field(expr: Extract<Expr, { kind: 'field' }>, path: string, frame?: FrameState): Val {
    const target = expr.target;
    if (target.kind === 'name' && !this.bindings.has(target.name) && !this.param(target.name)) {
      const selector = target.name === 'path'
        ? { type: 'max/plantarium/path_info', input: 'info' }
        : target.name === 'alpha'
        ? { type: 'max/core/alpha', input: 'direction' }
        : undefined;
      if (selector) {
        const input = this.definitionMap.get(selector.type)?.inputs?.[selector.input];
        if (!input) {
          return this.error('unknown-node', `the catalog has no ${selector.type}`, expr.span);
        }
        const option = this.option(input, expr.field);
        if (option === undefined) {
          const names = this.optionNames(input);
          return this.error(
            'unknown-name',
            `${target.name} has no ${expr.field}, it has ${names.join(', ')}${
              didYouMean(expr.field, names)
            }`,
            expr.span,
            closest(expr.field, names)
          );
        }
        // along is what alpha gives without a field, the node is written without the option
        const props = option === 0 ? {} : { [selector.input]: option };
        return this.builtin(selector.type, path, expr.span, frame, props);
      }
    }
    const value = this.expression(target, path, frame);
    if (value.kind === 'error') return value;
    if (value.kind !== 'node') {
      return this.error('unknown-output', `.${expr.field} reads an output of a node`, expr.span);
    }
    const outputs = value.definition.outputs ?? [];
    const index = /^[0-9]+$/.test(expr.field)
      ? Number(expr.field)
      : outputs.findIndex((o) => getOutputLabel(o) === expr.field);
    if (index < 0 || index >= outputs.length) {
      const labels = outputs.map((o, i) => getOutputLabel(o) ?? String(i));
      return this.error(
        'unknown-output',
        `${shortName(value.definition.id)} has no output ${expr.field}, it has ${
          labels.join(', ')
        }`,
        expr.span
      );
    }
    return { ...value, output: index, type: getOutputType(outputs[index])! };
  }

  private math(
    op: '+' | '-' | '*' | '/',
    left: Val,
    right: Val,
    expr: Expr,
    path: string,
    frame?: FrameState
  ): Val {
    if (left.kind === 'error' || right.kind === 'error') return ERROR;
    const dim = this.combine(op, valDim(left), valDim(right), expr.span);
    if (dim === null) return ERROR;
    if (left.kind === 'number' && right.kind === 'number') {
      const a = left.value;
      const b = right.value;
      const value = op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : a / b;
      return { kind: 'number', value, dim };
    }
    const spans = expr.kind === 'binary' ? [expr.left.span, expr.right.span] : undefined;
    return this.mathNode(op, left, right, expr.span, path, frame, dim, spans);
  }

  /** A math node of `left op right` that gives `dim`, also when both are numbers */
  private mathNode(
    op: '+' | '-' | '*' | '/',
    left: Val,
    right: Val,
    span: Span,
    path: string,
    frame: FrameState | undefined,
    dim: Dim,
    spans = [span, span]
  ): Val {
    const definition = this.definitionMap.get(MATH);
    if (!definition) return this.error('unknown-node', `the catalog has no ${MATH}`, span);
    const node = this.addNode(MATH, path, span, frame);
    node.props!.op_type = OPS[op];
    if (spans[0] !== span) this.inputSpan(node.id, 'a', spans[0]);
    if (spans[1] !== span) this.inputSpan(node.id, 'b', spans[1]);
    this.assign(node, 'a', definition.inputs!.a, left, spans[0], true);
    this.assign(node, 'b', definition.inputs!.b, right, spans[1], true);
    return this.nodeVal(node, dim);
  }

  /**
   * `lerp(a, b, t)` and `clamp(x, min, max)`, which expand to value nodes: lerp to
   * `a + (b - a) * t`, clamp to a straight curve from min to max read at
   * `(x - min) / (max - min)`. Their nodes have the name path of the helper and a word for each
   * part; the printer finds them by their shape and writes the helper again, so the parts are
   * made also where numbers could be folded.
   */
  private sugar(call: CallExpr, path: string, frame?: FrameState, piped?: Expr): Val {
    const name = (call.callee as Extract<Expr, { kind: 'name' }>).name;
    const keys = SUGAR[name];
    const signature = `${name}(${keys.join(', ')})`;
    const given = new Map<string, { value: Expr | Val; span: Span }>();
    if (piped) given.set(keys[0], { value: piped, span: piped.span });
    let next = 0;
    for (const arg of call.args) {
      let key = arg.name;
      if (key === undefined) {
        while (next < keys.length && given.has(keys[next])) next++;
        if (next >= keys.length) {
          this.error('too-many-arguments', `${signature} takes no more arguments`, arg.span);
          continue;
        }
        key = keys[next++];
      } else if (!keys.includes(key)) {
        this.error(
          'unknown-input',
          `${signature} has no input ${key}${didYouMean(key, keys)}`,
          arg.nameSpan ?? arg.span,
          closest(key, keys)
        );
        continue;
      }
      this.take(given, key, { value: arg.value, span: arg.span }, name);
    }
    const missing = keys.filter((key) => !given.has(key));
    if (missing.length) {
      return this.error(
        'missing-argument',
        `${signature} needs ${missing.join(' and ')}`,
        call.span
      );
    }
    const math = this.definitionMap.get(MATH);
    if (!math) return this.error('unknown-node', `the catalog has no ${MATH}`, call.span);
    const values: Val[] = [];
    for (const key of keys) {
      const { value: expr, span } = given.get(key)!;
      const value = this.expression(expr as Expr, `${path}.${key}`, frame);
      if (value.kind === 'error') return value;
      if (value.kind !== 'number' && value.kind !== 'node') {
        return this.error(
          'wrong-type',
          `${name} ${key} takes a number, not ${describeVal(value)}`,
          span
        );
      }
      if (value.kind === 'node' && !inputAccepts(math.inputs!.a, value.type)) {
        return this.error(
          'wrong-type',
          `${name} ${key} takes a number, ${shortName(value.definition.id)} gives ${value.type}`,
          span
        );
      }
      values.push(value);
    }
    const plain = values.every((v) => v.kind === 'number');
    const number = (v: Val) => (v as Extract<Val, { kind: 'number' }>).value;
    const { span } = call;
    // every argument but the t of lerp has the unit of what the helper gives
    const dims = new Set(values.slice(0, name === 'lerp' ? 2 : 3).map(valDim).filter(Boolean));
    const dim = dims.size > 1 ? null : [...dims][0];
    if (dim === null) return this.error('wrong-unit', `${name} mixes lengths and angles`, span);
    if (name === 'lerp') {
      const [a, b, t] = values;
      if (valDim(t)) {
        return this.error(
          'wrong-unit',
          'lerp t has no unit, it goes from 0 at a to 1 at b',
          given.get('t')!.span
        );
      }
      if (plain) {
        return { kind: 'number', value: number(a) + (number(b) - number(a)) * number(t), dim };
      }
      const range = this.mathNode('-', b, a, span, `${path}.range`, frame, dim);
      const step = this.mathNode('*', range, t, span, `${path}.step`, frame, dim);
      return this.mathNode('+', a, step, span, path, frame, dim);
    }
    const [x, min, max] = values;
    if (min.kind === 'number' && max.kind === 'number' && number(min) === number(max)) {
      return this.error('wrong-type', 'clamp min and max are the same number', span);
    }
    if (plain) {
      const [low, high] = [number(min), number(max)].sort((p, q) => p - q);
      return { kind: 'number', value: Math.min(Math.max(number(x), low), high), dim };
    }
    const curve = this.definitionMap.get(CURVE);
    if (!curve) return this.error('unknown-node', `the catalog has no ${CURVE}`, span);
    const offset = this.mathNode('-', x, min, span, `${path}.offset`, frame, dim);
    const range: Val = min.kind === 'number' && max.kind === 'number'
      ? { kind: 'number', value: number(max) - number(min), dim }
      : this.mathNode('-', max, min, span, `${path}.range`, frame, dim);
    const value = this.mathNode('/', offset, range, span, `${path}.value`, frame, undefined);
    const node = this.addNode(CURVE, path, span, frame);
    node.props!.curve = [...CLAMP_CURVE];
    this.assign(node, 'value', curve.inputs!.value, value, span, true);
    this.assign(node, 'min', curve.inputs!.min, min, given.get('min')!.span, true);
    this.assign(node, 'max', curve.inputs!.max, max, given.get('max')!.span, true);
    return this.nodeVal(node, dim, curve);
  }

  /** The unit of `a op b`, null when it has none (a length times a length) */
  private combine(op: '+' | '-' | '*' | '/', a: Dim, b: Dim, span: Span): Dim | null {
    if (op === '+' || op === '-') {
      if (a && b && a !== b) {
        this.error('wrong-unit', `${DIM_NAMES[a]} ${op} ${DIM_NAMES[b]}`, span);
        return null;
      }
      return a ?? b;
    }
    if (op === '*') {
      if (a && b) {
        this.error(
          'wrong-unit',
          `${DIM_NAMES[a]} times ${DIM_NAMES[b]} has no unit of an input`,
          span
        );
        return null;
      }
      return a ?? b;
    }
    if (b && a !== b) {
      this.error('wrong-unit', `dividing by ${DIM_NAMES[b]} gives no unit of an input`, span);
      return null;
    }
    return a === b ? undefined : a;
  }

  private nodeName(callee: Expr): string | undefined {
    if (callee.kind === 'name') return callee.name;
    if (callee.kind === 'field') {
      const target = this.nodeName(callee.target);
      return target === undefined ? undefined : `${target}/${callee.field}`;
    }
    return undefined;
  }

  private resolve(call: CallExpr): NodeDefinition | undefined {
    const name = this.nodeName(call.callee);
    if (name === undefined) {
      this.error(
        'unknown-node',
        'only a node can be called, like stem(length: 40cm)',
        call.callee.span
      );
      return undefined;
    }
    if (this.bindings.has(name)) {
      this.error(
        'unknown-node',
        `${name} is a value, not a node; pipe it: ${name} |> …`,
        call.callee.span
      );
      return undefined;
    }
    const group = this.groups.get(name);
    if (group) return group.call;
    const found = findNodes(this.definitions, name);
    if (found.length === 1) return found[0];
    const written = name.replace(/\//g, '.');
    if (found.length > 1) {
      const names = found.map((d) => d.id.split('/').slice(1).join('.'));
      this.error(
        'ambiguous-node',
        `${written} is ${names.join(' or ')}, write one of them`,
        call.callee.span,
        names[0]
      );
      return undefined;
    }
    const names = [...new Set(this.definitions.map((d) => shortName(d.id)))];
    this.error(
      'unknown-node',
      `there is no node ${written}${
        didYouMean(shortName(name), names)
      }; \`nodarium nodes\` lists them`,
      call.callee.span,
      closest(shortName(name), names)
    );
    return undefined;
  }

  private call(call: CallExpr, path: string, frame?: FrameState, piped?: Expr): Val {
    // a vector of plain numbers is a value, not a node
    if (call.callee.kind === 'name' && call.callee.name === 'vec3' && !piped) {
      const plain = call.args.every((arg) => !arg.name && isPlainNumber(arg.value));
      if (call.args.length === 3 && plain) {
        return this.list(
          { kind: 'list', items: call.args.map((a) => a.value), span: call.span },
          path,
          frame
        );
      }
    }

    if (call.callee.kind === 'name' && Object.hasOwn(SUGAR, call.callee.name)) {
      const word = call.callee.name;
      if (!this.bindings.has(word) && !this.groups.has(word)) {
        return this.sugar(call, path, frame, piped);
      }
    }

    const pipedValue = piped && this.expression(piped, `${path}<`, frame);
    const definition = this.resolve(call);
    if (!definition) return ERROR;
    const inputs = Object.entries(definition.inputs ?? {}).filter(([, input]) =>
      input.type !== 'creator'
    );
    const assigned = new Map<string, { value: Expr | Val; span: Span }>();
    const name = shortName(definition.id);

    if (pipedValue && piped) {
      if (pipedValue.kind === 'error') return ERROR;
      const type = pipedValue.kind === 'node' ? pipedValue.type : undefined;
      const target = type
        && inputs.find(([, input]) => !input.internal && inputAccepts(input, type));
      if (!target) {
        const takes = inputs.filter(([, i]) => !i.internal).map(([k, i]) => `${k}: ${i.type}`);
        return this.error(
          'no-pipe-input',
          `${name} has no input that takes ${type ? `a ${type}` : 'a plain value'} (${
            takes.join(', ')
          })`,
          piped.span
        );
      }
      assigned.set(target[0], { value: pipedValue, span: piped.span });
    }

    const positional = inputs.filter(([key]) => !assigned.has(key));
    let next = 0;
    for (const arg of call.args) {
      if (arg.name === undefined) {
        // a boolean input named alone is true: random(0, 1, uniform)
        const flag = arg.value.kind === 'name' ? definition.inputs?.[arg.value.name] : undefined;
        if (flag?.type === 'boolean' && arg.value.kind === 'name') {
          this.take(assigned, arg.value.name, {
            value: { kind: 'bool', value: true },
            span: arg.span
          }, name);
          continue;
        }
        // a node skips the inputs that take only a value written on the node: curve(time)
        const node = !this.isPlainValue(arg.value);
        while (
          next < positional.length
          && (assigned.has(positional[next][0]) || (node && positional[next][1].internal))
        ) next++;
        if (next >= positional.length) {
          this.error('too-many-arguments', `${name} takes no more arguments`, arg.span);
          continue;
        }
        this.take(assigned, positional[next][0], { value: arg.value, span: arg.span }, name);
        next++;
        continue;
      }
      const old = Object.entries(RENAMED_INPUTS[definition.id] ?? {}).find(([, to]) =>
        to === arg.name
      )?.[0];
      if (old && this.version < ORGAN_SIZES_VERSION) {
        this.error(
          'unknown-input',
          `in a text of version ${this.version} ${name} has ${old}, ${arg.name} came with version ${ORGAN_SIZES_VERSION}; write ${old}, or the text for version ${ORGAN_SIZES_VERSION}`,
          arg.nameSpan ?? arg.span,
          old
        );
        continue;
      }
      const renamed = RENAMED_INPUTS[definition.id]?.[arg.name];
      if (renamed && !definition.inputs?.[arg.name]) {
        if (this.version < ORGAN_SIZES_VERSION) {
          this.take(assigned, arg.name, { value: arg.value, span: arg.span }, name);
        } else {
          this.error(
            'unknown-input',
            `${name} has no input ${arg.name}, since graph version ${ORGAN_SIZES_VERSION} it is ${renamed}: a factor of the geometry, while the geometry has its real size, like leaf(size: 3cm); path.thickness + 0.01 scales by the thickness of the path as ${arg.name} did`,
            arg.nameSpan ?? arg.span,
            renamed
          );
        }
        continue;
      }
      if (!definition.inputs?.[arg.name] || definition.inputs[arg.name].type === 'creator') {
        const keys = inputs.map(([key]) => key);
        this.error(
          'unknown-input',
          `${name} has no input ${arg.name}${didYouMean(arg.name, keys)}`,
          arg.nameSpan ?? arg.span,
          closest(arg.name, keys)
        );
        continue;
      }
      this.take(assigned, arg.name, { value: arg.value, span: arg.span }, name);
    }

    const group = this.groupOfCall.get(definition);
    const node = this.addNode(group ? GROUP_INSTANCE : definition.id, path, call.span, frame);
    if (group) node.props!.groupId = group.definition.id;
    let dim: Dim;
    let mixed = false;
    const unitInputs = UNIT_INPUTS[definition.id] ?? [];
    for (const [key, { value, span }] of assigned) {
      // the piped value is the call before it in the chain, not text of this call
      if (!piped || span !== piped.span) {
        this.inputSpan(node.id, key, isExpr(value) ? value.span : span);
      }
      const input = definition.inputs![key] ?? OLD_INPUT;
      const val = this.argument(node, key, input, value, `${path}.${key}`, frame);
      if (!val) continue;
      const passes = unitInputs.includes(key);
      this.assign(node, key, input, val, span, passes);
      const valueDim = valDim(val);
      if (passes && valueDim) {
        if (dim && dim !== valueDim) {
          this.error('wrong-unit', `${name} mixes lengths and angles`, span);
          mixed = true;
        }
        dim = valueDim;
      }
    }
    return mixed ? ERROR : this.nodeVal(node, dim, definition);
  }

  private inputSpan(id: number, key: string, span: Span) {
    let spans = this.inputSpans.get(id);
    if (!spans) this.inputSpans.set(id, spans = new Map());
    spans.set(key, span);
  }

  /** Whether an expression is a value written on a node, not a node: a number, list or color */
  private isPlainValue(expr: Expr, seen = new Set<string>()): boolean {
    if (expr.kind === 'list' || expr.kind === 'color' || expr.kind === 'string') return true;
    if (expr.kind === 'name') {
      const binding = this.bindings.get(expr.name);
      if (!binding) return expr.name in CONSTANTS || expr.name === 'true' || expr.name === 'false';
      if (binding.statement.tuple || seen.has(expr.name)) return false;
      return this.isPlainValue(binding.statement.value, seen.add(expr.name));
    }
    if (expr.kind === 'number') return true;
    if (expr.kind === 'negate') return this.isPlainValue(expr.value, seen);
    if (expr.kind === 'binary') {
      return this.isPlainValue(expr.left, seen) && this.isPlainValue(expr.right, seen);
    }
    return false;
  }

  private take(
    assigned: Map<string, { value: Expr | Val; span: Span }>,
    key: string,
    entry: { value: Expr | Val; span: Span },
    name: string
  ) {
    if (assigned.has(key)) {
      this.error('argument-twice', `${name} gets ${key} twice`, entry.span);
      return;
    }
    assigned.set(key, entry);
  }

  /** The value of an argument; select and boolean inputs read a bare word as an option or flag */
  private argument(
    node: SerializedNode,
    key: string,
    input: NodeInput,
    value: Expr | Val,
    path: string,
    frame?: FrameState
  ): Val | undefined {
    if (!isExpr(value)) return value;
    if (input.type === 'select') {
      const word = value.kind === 'name'
        ? value.name
        : value.kind === 'string'
        ? value.value
        : undefined;
      if (word !== undefined) {
        const option = this.option(input, word);
        if (option !== undefined) {
          node.props![key] = option;
          return undefined;
        }
        const names = this.optionNames(input);
        this.error(
          'wrong-type',
          `${shortName(node.type)} ${key} is one of ${names.join(', ')}${didYouMean(word, names)}`,
          value.span,
          closest(word, names)
        );
        return undefined;
      }
    }
    return this.expression(value, path, frame);
  }

  /** The factor the migration to radians scales an input by, in a text from before it */
  private oldAngle(node: SerializedNode, key: string): number | undefined {
    return this.version < RADIANS_VERSION ? ANGLE_INPUTS[node.type]?.[key] : undefined;
  }

  /** A length on the scale of an instance: the length belongs on the geometry it places */
  private scaleGotLength(what: string, value: Val, span: Span) {
    const plain = value.kind === 'number' ? String(round(value.value)) : undefined;
    this.error(
      'wrong-unit',
      `${what} is a factor of the geometry, not a length; give the geometry its length, like leaf(size: 3cm), and scale it here with a plain number`,
      span,
      plain
    );
  }

  /** A plain number on the size of a leaf or revolve: meters, which is rarely what was meant */
  private sizeGotPlainNumber(what: string, value: number, span: Span) {
    if (this.version < ORGAN_SIZES_VERSION || value === 0) return;
    const cm = `${round(value * 100)}cm`;
    this.warn(
      'wrong-unit',
      `${what} is a length, ${round(value)} is read as ${cm}; write the unit, like ${cm}`,
      span,
      cm
    );
  }

  /** Sets an input to a value or links the node of the value into it */
  private assign(
    node: SerializedNode,
    key: string,
    input: NodeInput,
    value: Val,
    span: Span,
    passesUnit: boolean
  ) {
    if (value.kind === 'error') return;
    const name = shortName(node.type);
    const what = `${name} ${key}`;
    if (!passesUnit) {
      const dim = valDim(value);
      const wanted = inputDim(input);
      if (dim === 'length' && isScale(input)) {
        this.scaleGotLength(what, value, span);
        return;
      }
      if (key === 'size' && wanted === 'length' && value.kind === 'number' && !dim) {
        this.sizeGotPlainNumber(what, value.value, span);
      }
      if (dim && dim !== wanted) {
        this.error(
          'wrong-unit',
          wanted
            ? `${what} is ${DIM_NAMES[wanted]}, it got ${DIM_NAMES[dim]}`
            : `${what} has no unit, it got ${DIM_NAMES[dim]}; write the plain number`,
          span
        );
        return;
      }
    }
    switch (value.kind) {
      case 'node': {
        if (value.dim === 'angle' && this.oldAngle(node, key)) {
          this.error(
            'wrong-unit',
            `in a text of version ${this.version} ${what} takes degrees as plain numbers, the migration to radians would convert a node with an angle unit twice; write the angles without a unit, or the text for version ${RADIANS_VERSION}`,
            span
          );
          return;
        }
        if (input.internal) {
          this.error('not-linkable', `${what} takes a value written on the node, not a node`, span);
          return;
        }
        if (input.setting) {
          this.error(
            'not-linkable',
            `${what} is the setting ${input.setting}, set it in settings { }`,
            span
          );
          return;
        }
        if (input.type === 'select' || input.type === 'boolean' || input.type === 'seed') {
          this.error('not-linkable', `${what} is a ${input.type}, it takes no node`, span);
          return;
        }
        if (!inputAccepts(input, value.type)) {
          const takes = [input.type, ...(input.accepts ?? [])].join(' or ');
          this.error(
            'wrong-type',
            `${what} takes ${takes}, ${shortName(value.definition.id)} gives ${value.type}`,
            span
          );
          return;
        }
        this.scope.edges.push([value.id, value.output, node.id, key]);
        return;
      }
      case 'number':
        if (input.type === 'float' || input.type === 'seed') {
          // the migration to radians converts the old degrees, so 45deg stays 45 degrees
          const factor = value.dim === 'angle' ? this.oldAngle(node, key) : undefined;
          node.props![key] = factor ? Number((value.value / factor).toPrecision(12)) : value.value;
          return;
        }
        if (input.type === 'integer' || input.type === 'select') {
          if (!Number.isInteger(value.value)) {
            this.error(
              'wrong-type',
              `${what} is a whole number, not ${value.value}`,
              span,
              String(Math.round(value.value))
            );
            return;
          }
          node.props![key] = value.value;
          return;
        }
        if (input.type === 'boolean' && (value.value === 0 || value.value === 1)) {
          node.props![key] = value.value;
          return;
        }
        break;
      case 'bool':
        if (input.type === 'boolean') {
          node.props![key] = value.value ? 1 : 0;
          return;
        }
        break;
      case 'color':
        if (input.type === 'color') {
          node.props![key] = value.rgb;
          return;
        }
        break;
      case 'list':
        if (input.type === 'vec3') {
          if (value.values.length !== 3) {
            this.error(
              'wrong-type',
              `${what} is a vector of 3 numbers, like vec3(0, 1cm, 0)`,
              span
            );
            return;
          }
          node.props![key] = value.values;
          return;
        }
        if (input.type === 'curve' || input.type === 'shape') {
          if (value.values.length % 2) {
            this.error(
              'wrong-type',
              `${what} is points, x and y in turn, the list has an odd length`,
              span
            );
            return;
          }
          node.props![key] = value.values;
          return;
        }
        break;
    }
    this.error(
      'wrong-type',
      `${what} takes ${describeInput(input)}, not ${describeVal(value)}`,
      span
    );
  }
}

const frameOf = new WeakMap<Statement, FrameState>();

function frameList(scope: Scope) {
  if (!scope.frames.length) return undefined;
  return scope.frames.map(({ id, label, color, nodes }) => ({
    id,
    label,
    ...(color && { color }),
    nodes
  }));
}

/** The return statements of a group, also those inside its frames */
function returnsOf(body: Statement[]): Extract<Statement, { kind: 'return' }>[] {
  return body.flatMap((statement) =>
    statement.kind === 'return'
      ? [statement]
      : statement.kind === 'frame'
      ? returnsOf(statement.body)
      : []
  );
}

/** Whether an expression is a value written as it is, which a parameter can have as its default */
function isConstant(expr: Expr): boolean {
  switch (expr.kind) {
    case 'number':
    case 'color':
    case 'string':
      return true;
    case 'list':
      return expr.items.every(isConstant);
    case 'name':
      return expr.name in CONSTANTS || expr.name === 'true' || expr.name === 'false';
    case 'negate':
      return isConstant(expr.value);
    case 'binary':
      return isConstant(expr.left) && isConstant(expr.right);
    case 'call':
      return expr.callee.kind === 'name' && expr.callee.name === 'vec3' && expr.args.length === 3
        && expr.args.every((a) => !a.name && isPlainNumber(a.value));
    default:
      return false;
  }
}

function isExpr(value: Expr | Val): value is Expr {
  return 'span' in value;
}

function valDim(value: Val): Dim {
  return value.kind === 'number' || value.kind === 'list' || value.kind === 'node'
    ? value.dim
    : undefined;
}

/** Whether an expression is a plain number, made without any node */
function isPlainNumber(expr: Expr): boolean {
  if (expr.kind === 'number') return true;
  if (expr.kind === 'negate') return isPlainNumber(expr.value);
  if (expr.kind === 'name') return expr.name in CONSTANTS;
  if (expr.kind === 'binary') return isPlainNumber(expr.left) && isPlainNumber(expr.right);
  return false;
}

function callName(expr: Expr): string | undefined {
  if (expr.kind === 'pipe') return callName(expr.call);
  if (expr.kind === 'call') {
    const callee = expr.callee;
    return callee.kind === 'name'
      ? callee.name
      : callee.kind === 'field'
      ? callee.field
      : undefined;
  }
  return undefined;
}

function describeInput(input: NodeInput) {
  switch (input.type) {
    case 'float':
      return 'a number or a value node';
    case 'integer':
      return 'a whole number';
    case 'color':
      return 'a color like #58802E or mix_color(…)';
    case 'vec3':
      return 'a vector like vec3(0, 1cm, 0)';
    case 'curve':
    case 'shape':
      return 'points like [0,0, 0.5,1, 1,0]';
    case 'boolean':
      return 'true or false';
    default:
      return `a ${input.type}`;
  }
}

function describeVal(value: Val) {
  switch (value.kind) {
    case 'number':
      return `the number ${value.value}`;
    case 'list':
      return 'a list';
    case 'color':
      return 'a color';
    case 'bool':
      return String(value.value);
    case 'string':
      return `"${value.value}"`;
    default:
      return value.kind;
  }
}
