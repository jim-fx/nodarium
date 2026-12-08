import type {
  Graph,
  NodeDefinition,
  NodeRegistry,
  NodeValue,
  RuntimeExecutor,
  SyncCache
} from '@nodarium/types';
import { INTERNAL_PREFIX } from '@nodarium/types';
import { createLogger, type PerformanceStore, readNodeValue } from '@nodarium/utils';
import { type CacheRun, startCacheRun } from './cache-run';
import { DebugCollector } from './debug-data';
import {
  getErrorInfo,
  GraphValidationError,
  NodeExecutionError,
  type RuntimeErrorInfo
} from './errors';
import { expandGroups } from './expand-groups';
import { migrateGraph } from './graph-migrations';
import { InstanceTracker } from './instances';
import { buildPlan, Fingerprint, type NodeHistory, type Plan, PlanNode } from './plan';
import type { RunResult } from './types';
import { validateGraph } from './validate-graph';

export { toCreatorId } from './inputs';

const log = createLogger('runtime-executor');
log.mute();

type Timings = Record<number, number>;

/** What a node of the plan is in a run */
const CACHED = 1;
const RAN = 2;
const NEEDED = 4;

function byteLength(values: NodeValue[]) {
  let bytes = 0;
  for (const value of values) {
    bytes += value instanceof Int32Array
      ? value.byteLength
      : value.len * 4;
  }
  return bytes;
}

/** The nodes of a group run under ids the editor doesn't know, their group node shows the sum */
function addGroupTimings(timings: Timings, origins: Map<number, number>) {
  for (const [id, origin] of origins) {
    if (id in timings) timings[origin] = (timings[origin] ?? 0) + timings[id];
  }
}

/** The state of one run of a plan */
class PlanRun {
  readonly debug = new DebugCollector();
  readonly nodeTimings: Timings = {};
  readonly runTimings: Timings = {};
  readonly outputBytes: Record<number, number> = {};
  /** ms of the nodes that ran while the keys were made */
  aheadMs = 0;

  constructor(
    private plan: Plan,
    private cache: CacheRun,
    private origins: Map<number, number>,
    readonly previousTimings: Timings,
    private perf: PerformanceStore | undefined,
    private beforeNode: ((id: number) => void) | undefined
  ) {}

  private error(node: PlanNode, cause: unknown) {
    return new NodeExecutionError(
      cause,
      { id: this.origins.get(node.id) ?? node.id, type: node.type },
      node.definition,
      node.missingInputs
    );
  }

  /** The values of the inputs of a node. A node that has not run yet runs first. */
  gather(node: PlanNode) {
    const { inputs } = node;
    const args: NodeValue[] = new Array(inputs.length);
    const { results } = this.plan;
    for (let index = 0; index < inputs.length; index++) {
      const input = inputs[index];
      if (input instanceof Int32Array) {
        args[index] = input;
        continue;
      }
      const source = input.node;
      let values = source instanceof PlanNode ? results[source.index] : undefined;
      if (values === undefined && source instanceof PlanNode) values = this.run(source);
      const value = values?.[input.output];
      if (value === undefined) {
        const key = Object.keys(node.definition.inputs || {})[index];
        throw this.error(
          node,
          `input "${key}" did not receive output ${input.output} from ${source.type}#${source.id}`
        );
      }
      args[index] = value;
    }
    return args;
  }

  /** Runs the node, with the nodes it reads from if they have no result yet */
  run(node: PlanNode): NodeValue[] {
    const { plan, cache } = this;
    const { definition } = node;
    const known = plan.results[node.index];
    if (known !== undefined) return known;

    const inputs = this.gather(node);
    try {
      // a module that has to be instantiated first takes longer than it will the next time
      const cold = definition.memoryBytes?.() === 0;
      this.beforeNode?.(this.origins.get(node.id) ?? node.id);
      const a = performance.now();
      const result = definition.execute(inputs);
      const values = Array.isArray(result) ? result : [result];
      plan.results[node.index] = values;
      plan.flags[node.index] |= RAN;
      // counts into the time of the node, by which the cache decides whether it keeps the result
      this.debug.record(node, values);
      const b = performance.now();

      const isOutput = node.id === plan.output.id;
      if (node.cacheKey !== undefined && !isOutput) {
        const cost = cold && node.id in this.previousTimings
          ? Math.min(b - a, this.previousTimings[node.id])
          : b - a;
        // an entry of a node that is keyed by a value that moves every run is not read again
        if (!(node.valued && node.changed)) cache.store(node.entry, values, cost);
      }

      const ms = b - a;
      this.nodeTimings[node.id] = ms;
      this.runTimings[node.id] = ms;
      this.outputBytes[node.id] = byteLength(values);
      node.learn(ms);
      this.perf?.addPoint('node/' + definition.id, ms);
      return values;
    } catch (e) {
      throw this.error(node, e);
    }
  }
}

export class MemoryRuntimeExecutor implements RuntimeExecutor {
  private instances = new InstanceTracker();

  // what the getters read, of the last run that succeeded. Its result belongs to the caller
  private last?: Omit<RunResult, 'result'>;
  private lastError: RuntimeErrorInfo | undefined;

  perf?: PerformanceStore;

  /** Called with the id of every node right before it runs, the group instance for its nodes */
  beforeNode?: (id: number) => void;

  /**
   * Every graph is checked by {@link validateGraph} before it runs, a graph with an error throws
   * a {@link GraphValidationError}
   */
  validate = false;

  constructor(
    private registry: NodeRegistry,
    public cache?: SyncCache<Int32Array[]>
  ) {}

  /** Bytes of memory a node may keep after a run, see {@link RELEASE_INSTANCES_OVER} */
  get releaseInstancesOver() {
    return this.instances.releaseOver;
  }

  set releaseInstancesOver(bytes: number) {
    this.instances.releaseOver = bytes;
  }

  /** Instances kept after a run, see {@link KEEP_INSTANCES} */
  get keepInstances() {
    return this.instances.keep;
  }

  set keepInstances(count: number) {
    this.instances.keep = count;
  }

  private async loadDefinitions(graph: Graph) {
    // Only load non-virtual types (virtual nodes are resolved locally)
    const nonVirtualTypes = graph.nodes
      .map(node => node.type)
      .filter(t => !t.startsWith(INTERNAL_PREFIX));
    await this.registry.load(nonVirtualTypes);

    const typeMap = new Map<string, NodeDefinition>();
    for (const node of graph.nodes) {
      if (!typeMap.has(node.type)) {
        const type = this.registry.getNode(node.type);
        if (type) typeMap.set(node.type, type);
      }
    }
    return typeMap;
  }

  private async assertValid(graph: Graph) {
    const types = [...graph.nodes, ...(graph.groups ?? []).flatMap(g => g.nodes)]
      .map(node => node.type)
      .filter(type => !type.startsWith(INTERNAL_PREFIX));
    // a node type that doesn't exist is reported by the validation, not by the registry
    await Promise.allSettled([...new Set(types)].map(type => this.registry.load([type])));
    const definitions = new Map<string, NodeDefinition>(
      this.registry.getAllNodes().map(definition => [definition.id, definition])
    );
    const issues = validateGraph(graph, definitions);
    if (issues.some(issue => issue.severity === 'error')) throw new GraphValidationError(issues);
  }

  async execute(graph: Graph, settings: Record<string, unknown>) {
    return (await this.run(graph, settings)).result;
  }

  /** Like {@link execute}, with the debug data and the timings of this run */
  async run(graph: Graph, settings: Record<string, unknown>): Promise<RunResult> {
    this.lastError = undefined;
    const run = this.instances.enterRun();
    try {
      if (this.validate) await this.assertValid(graph);
      return await this.executeGraph(graph, settings, run);
    } catch (error) {
      this.lastError = getErrorInfo(error);
      throw error;
    } finally {
      this.instances.leaveRun();
    }
  }

  /** Releases the instances of all nodes that ran, once no run is going any more */
  releaseInstances() {
    this.instances.releaseAll();
  }

  /**
   * The plan of a graph is kept while the graph, its definitions and its groups stay as they
   * were, only the props of a node may change without making a new one. A graph that has to be
   * migrated or has groups is a new graph every run.
   */
  private plans = new WeakMap<Graph, Plan>();
  // by graph and node id, a graph with groups gets a new plan every run and keeps what it learned
  private histories = new WeakMap<Graph, Map<number, NodeHistory>>();

  private knownPlan(graph: Graph) {
    const plan = this.plans.get(graph);
    return plan?.matches(graph, this.registry) ? plan : undefined;
  }

  private async makePlan(graph: Graph) {
    const origins = new Map<number, number>();
    const migrated = migrateGraph(graph);
    const expanded = expandGroups(migrated, origins);
    const definitions = await this.loadDefinitions(expanded);
    let histories = this.histories.get(graph);
    if (!histories) this.histories.set(graph, histories = new Map());
    const keep = expanded === graph;
    const plan = buildPlan(
      expanded,
      definitions,
      origins,
      histories,
      keep ? new Fingerprint(graph, definitions) : undefined
    );
    if (keep) this.plans.set(graph, plan);
    return plan;
  }

  private async executeGraph(
    graph: Graph,
    settings: Record<string, unknown>,
    run: number
  ): Promise<RunResult> {
    this.perf?.addPoint('runtime');
    const startedAt = performance.now();

    // nothing below this may await
    const plan = this.knownPlan(graph) ?? await this.makePlan(graph);
    this.perf?.addPoint('collect-metadata', performance.now() - startedAt);
    this.instances.resetFor(plan.definitions, run);

    try {
      const { result, debug, nodeTimings, runTimings, outputBytes } = this.runPlan(plan, settings);
      this.last = { debugData: debug.data, nodeTimings, runTimings, outputBytes };
      this.perf?.endPoint('runtime');
      return { result: result as unknown as Int32Array, ...this.last };
    } finally {
      plan.results.fill(undefined);
    }
  }

  private runPlan(plan: Plan, settings: Record<string, unknown>) {
    const { nodes, results, flags } = plan;
    const cache = startCacheRun(this.cache, nodes.length);
    const state = new PlanRun(
      plan,
      cache,
      plan.origins,
      this.last?.nodeTimings ?? {},
      this.perf,
      this.beforeNode
    );
    const { debug, nodeTimings, runTimings, outputBytes } = state;
    const perf = this.perf;
    flags.fill(0);

    const seed = typeof settings['seed'] === 'number' && Number.isFinite(settings['seed'])
      ? Math.floor(settings['seed'])
      : 0;

    let a = performance.now();
    for (const node of nodes) node.refresh(settings, seed);
    perf?.addPoint('collected-inputs', performance.now() - a);

    // a structural key: from the input values and the keys of the input nodes, never the results
    if (cache.enabled) {
      a = performance.now();
      const outputId = plan.output.id;
      for (const node of nodes) {
        if (node.valued) node.clearValueKeys();
        node.decideValued();
        node.computeKey();
        const cached = node.id !== outputId ? cache.read(node.entry) : undefined;
        if (cached !== undefined) {
          results[node.index] = cached;
          flags[node.index] |= CACHED;
        }
        // a node that is slow is not run just to know its value, the nodes below it are keyed by it
        if (node.valued && (cached || node.history.cheap !== false)) {
          node.setValueKeys(cached ?? state.run(node));
        }
      }
      perf?.addPoint('hash-inputs', performance.now() - a);
    }

    // from the output back: a node runs when the cache doesn't have its result and a node that
    // runs, or a debug node, needs it. So a value the cache doesn't keep is only made again when
    // something below it changed. Every entry of the graph is read, they all belong to this run.
    const outputNode = nodes.find(node => node.id === plan.output.id);
    if (outputNode) flags[outputNode.index] |= NEEDED;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i];
      if (node.kind === 'debug') flags[i] |= NEEDED;
      if (!(flags[i] & NEEDED)) continue;
      // a debug node shows its inputs, and the amount and clip from them
      if (flags[i] & (CACHED | RAN) && node.kind !== 'debug') continue;
      for (const input of node.inputs) {
        if (!(input instanceof Int32Array) && input.node instanceof PlanNode) {
          flags[input.node.index] |= NEEDED;
        }
      }
    }

    for (const node of nodes) {
      const flag = flags[node.index];
      const needed = (flag & NEEDED) !== 0;
      const cached = (flag & CACHED) !== 0;
      const ran = (flag & RAN) !== 0;
      if ((!needed || cached) && !ran) {
        if (needed) perf?.addPoint('cache-hit', 1);
        if (node.id in state.previousTimings) {
          nodeTimings[node.id] = state.previousTimings[node.id];
        }
      }
      if (!needed) continue;

      if (node.kind === 'debug') debug.applyView(node, state.gather(node));
      if (cached) {
        debug.record(node, results[node.index]!);
        continue;
      }
      perf?.addPoint('cache-hit', 0);
      if (!ran) state.run(node);
    }

    debug.preview();
    cache.finish();

    addGroupTimings(nodeTimings, plan.origins);
    addGroupTimings(runTimings, plan.origins);

    const outputResult = outputNode ? results[outputNode.index]?.[0] : undefined;
    const result = outputResult && readNodeValue(outputResult);
    return { result, debug, nodeTimings, runTimings, outputBytes };
  }

  getDebugData() {
    return this.last?.debugData ?? {};
  }

  getPerformanceData() {
    return this.perf?.get();
  }

  getNodeTimings() {
    return this.last?.nodeTimings ?? {};
  }

  getRunTimings() {
    return this.last?.runTimings ?? {};
  }

  /** Details of the error of the last run, if it failed */
  getLastError() {
    return this.lastError;
  }
}
