import type { Graph, NodeDefinition, NodeValue } from '@nodarium/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRuntimeExecutor, toCreatorId } from './runtime-executor';
import { MemoryRuntimeCache } from './runtime-executor-cache';
import { createMockNodeRegistry } from './test-utils';

// Every node sums its inputs, so results depend on everything the cache key
// has to cover. `calls` counts how often each node type really executed.
let calls: Record<string, number> = {};

function sumNode(id: string, inputs: NodeDefinition['inputs']): NodeDefinition {
  return {
    id: id as NodeDefinition['id'],
    inputs,
    outputs: ['float'],
    execute: vi.fn((values: NodeValue[]) => {
      calls[id] = (calls[id] ?? 0) + 1;
      let sum = 0;
      for (const value of values) sum += (value as Int32Array)[0];
      return Int32Array.of(sum);
    }),
    reset: vi.fn()
  } as NodeDefinition;
}

const output = sumNode('test/cache/output', { input: { type: 'float' } });
const add = sumNode('test/cache/add', { a: { type: 'integer' }, b: { type: 'integer' } });
const left = sumNode('test/cache/left', { value: { type: 'integer', value: 1 } });
const right = sumNode('test/cache/right', { value: { type: 'integer', value: 2 } });
const seeded = sumNode('test/cache/seeded', { seed: { type: 'seed' } });
const creator = sumNode('test/cache/creator', { creator: { type: 'creator' } });
const setting = sumNode('test/cache/setting', {
  value: { type: 'integer', setting: 'resolution' }
});

const BIG_BYTES = 4096;
// a result of BIG_BYTES filled with the seed
const bigSeeded = {
  id: 'test/cache/big-seeded',
  inputs: { seed: { type: 'seed' } },
  outputs: ['float'],
  execute: vi.fn((values: NodeValue[]) => {
    calls['test/cache/big-seeded'] = (calls['test/cache/big-seeded'] ?? 0) + 1;
    return new Int32Array(BIG_BYTES / 4).fill((values[0] as Int32Array)[0]);
  }),
  reset: vi.fn()
} as NodeDefinition;

const registry = createMockNodeRegistry([
  output,
  add,
  left,
  right,
  seeded,
  creator,
  setting,
  bigSeeded
]);

// output <- add <- (left, right)
function graph(leftProps?: Record<string, number>): Graph {
  return {
    id: 0,
    nodes: [
      { id: 0, type: output.id, position: [0, 0] },
      { id: 1, type: add.id, position: [0, 0] },
      { id: 2, type: left.id, position: [0, 0], ...(leftProps ? { props: leftProps } : {}) },
      { id: 3, type: right.id, position: [0, 0] }
    ],
    edges: [
      [1, 0, 0, 'input'],
      [2, 0, 1, 'a'],
      [3, 0, 1, 'b']
    ]
  } as Graph;
}

function singleNodeGraph(type: string): Graph {
  return {
    id: 0,
    nodes: [
      { id: 0, type: output.id, position: [0, 0] },
      { id: 1, type, position: [0, 0] }
    ],
    edges: [[1, 0, 0, 'input']]
  } as Graph;
}

function createExecutor() {
  return new MemoryRuntimeExecutor(registry, new MemoryRuntimeCache());
}

describe('runtime cache keys', () => {
  beforeEach(() => {
    calls = {};
  });

  it('serves an unchanged graph from the cache, except the output node', async () => {
    const executor = createExecutor();
    const first = await executor.execute(graph(), {});
    calls = {};

    const second = await executor.execute(graph(), {});

    expect(second).toEqual(first);
    expect(calls).toEqual({ [output.id]: 1 });
  });

  it('re-runs only the changed node and the nodes that depend on it', async () => {
    const executor = createExecutor();
    await executor.execute(graph(), {});
    calls = {};

    const result = await executor.execute(graph({ value: 5 }), {});

    expect(result).toEqual(Int32Array.of(7));
    expect(calls).toEqual({ [left.id]: 1, [add.id]: 1, [output.id]: 1 });
  });

  it('uses the default value of an unconnected input in the key', async () => {
    const executor = createExecutor();
    await executor.execute(graph(), {});
    calls = {};

    // the same value as the default, so the result can't change
    await executor.execute(graph({ value: 1 }), {});

    expect(calls).toEqual({ [output.id]: 1 });
  });

  it('returns to the cached result when a change is undone', async () => {
    const executor = createExecutor();
    await executor.execute(graph(), {});
    await executor.execute(graph({ value: 5 }), {});
    calls = {};

    const result = await executor.execute(graph(), {});

    expect(result).toEqual(Int32Array.of(3));
    expect(calls).toEqual({ [output.id]: 1 });
  });

  it('re-runs nodes that read a changed setting', async () => {
    const executor = createExecutor();
    await executor.execute(singleNodeGraph(setting.id), { resolution: 4 });
    calls = {};

    await executor.execute(singleNodeGraph(setting.id), { resolution: 4 });
    expect(calls).toEqual({ [output.id]: 1 });

    const result = await executor.execute(singleNodeGraph(setting.id), { resolution: 8 });
    expect(result).toEqual(Int32Array.of(8));
    expect(calls[setting.id]).toBe(1);
  });

  it('keeps the nodes beside a changed setting cached', async () => {
    // like time -> expand <- gills, a change of the time must not re-run gills
    const timed = (resolution: number) => {
      const g = graph();
      g.nodes[3] = { id: 3, type: setting.id, position: [0, 0] } as Graph['nodes'][number];
      return [g, { resolution }] as const;
    };
    const executor = createExecutor();
    await executor.execute(...timed(4));
    calls = {};

    const result = await executor.execute(...timed(8));

    expect(result).toEqual(Int32Array.of(9));
    expect(calls).toEqual({ [setting.id]: 1, [add.id]: 1, [output.id]: 1 });
  });

  it('re-runs seeded nodes when the seed changes', async () => {
    const executor = createExecutor();
    await executor.execute(singleNodeGraph(seeded.id), { seed: 1 });
    calls = {};

    await executor.execute(singleNodeGraph(seeded.id), { seed: 1 });
    expect(calls[seeded.id]).toBeUndefined();

    const result = await executor.execute(singleNodeGraph(seeded.id), { seed: 2 });
    expect(result).toEqual(Int32Array.of(2));
    expect(calls[seeded.id]).toBe(1);
  });
});

describe('seed setting', () => {
  it('passes the seed from the settings to seeded nodes', async () => {
    const result = await createExecutor().execute(singleNodeGraph(seeded.id), { seed: 7 });
    expect(result).toEqual(Int32Array.of(7));
  });

  it('defaults to 0 for graphs without a seed', async () => {
    const result = await createExecutor().execute(singleNodeGraph(seeded.id), {});
    expect(result).toEqual(Int32Array.of(0));
  });

  it('gives the same result in every executor with the same seed', async () => {
    const first = await createExecutor().execute(singleNodeGraph(seeded.id), { seed: 42 });
    const second = await createExecutor().execute(singleNodeGraph(seeded.id), { seed: 42 });
    expect(second).toEqual(first);
  });
});

describe('creator inputs', () => {
  beforeEach(() => {
    calls = {};
  });

  it('receive the id of the node they belong to', async () => {
    const executor = createExecutor();
    const result = await executor.execute(singleNodeGraph(creator.id), {});

    // the node under test has id 1
    expect(result).toEqual(Int32Array.of(1));
  });

  it('are the same in every run, so ids made from them stay', async () => {
    const executor = createExecutor();
    const first = await executor.execute(singleNodeGraph(creator.id), { seed: 1 });
    const second = await executor.execute(singleNodeGraph(creator.id), { seed: 1 });

    expect(second).toEqual(first);
  });
});

describe('toCreatorId', () => {
  it('keeps ids that fit into 32 bits', () => {
    expect(toCreatorId(0)).toBe(0);
    expect(toCreatorId(42)).toBe(42);
    expect(toCreatorId(2 ** 31 - 1)).toBe(2 ** 31 - 1);
  });

  it('folds the ids of expanded group nodes into an i32 without losing the difference', () => {
    const a = 2 ** 40 + 5;
    const b = 2 ** 41 + 5;

    for (const id of [a, b, Number.MAX_SAFE_INTEGER]) {
      const folded = toCreatorId(id);
      expect(Number.isInteger(folded)).toBe(true);
      expect(folded).toBeGreaterThanOrEqual(-(2 ** 31));
      expect(folded).toBeLessThan(2 ** 31);
    }
    expect(toCreatorId(a)).not.toBe(toCreatorId(b));
  });
});

describe('runtime reset', () => {
  it('resets modules of node types that left the graph', async () => {
    const executor = createExecutor();
    await executor.execute(singleNodeGraph(seeded.id), {});
    vi.mocked(seeded.reset!).mockClear();

    await executor.execute(singleNodeGraph(setting.id), { resolution: 1 });

    expect(seeded.reset).toHaveBeenCalledTimes(1);
  });
});

describe('runtime node timings', () => {
  it('times every executed node and keeps the time of cached nodes', async () => {
    const executor = createExecutor();
    await executor.execute(graph(), {});
    const first = executor.getNodeTimings();

    expect(Object.keys(first).map(Number).sort()).toEqual([0, 1, 2, 3]);

    await executor.execute(graph({ value: 5 }), {});
    const second = executor.getNodeTimings();

    expect(second[3]).toBe(first[3]);
    expect(Object.keys(second).map(Number).sort()).toEqual([0, 1, 2, 3]);
  });

  it('keeps the times of the nodes that ran apart from the cached ones', async () => {
    const executor = createExecutor();
    await executor.execute(graph(), {});
    expect(Object.keys(executor.getRunTimings()).map(Number).sort()).toEqual([0, 1, 2, 3]);

    await executor.execute(graph({ value: 5 }), {});
    expect(Object.keys(executor.getRunTimings()).map(Number).sort()).toEqual([0, 1, 2]);
  });

  it('gives a group node the sum of the nodes inside it', async () => {
    const executor = createExecutor();
    await executor.execute(
      {
        id: 0,
        nodes: [
          { id: 0, type: output.id, position: [0, 0] },
          { id: 5, type: '__internal/group/instance', position: [0, 0], props: { groupId: 9 } }
        ],
        edges: [[5, 0, 0, 'input']],
        groups: [{
          id: 9,
          nodes: [
            { id: 1, type: add.id, position: [0, 0] },
            { id: 2, type: left.id, position: [0, 0] },
            { id: 3, type: right.id, position: [0, 0] },
            { id: 4, type: '__internal/group/output', position: [0, 0] }
          ],
          edges: [[2, 0, 1, 'a'], [3, 0, 1, 'b'], [1, 0, 4, 'Out']],
          outputs: [{ type: 'float' }]
        }]
      } as Graph,
      {}
    );
    const timings = executor.getNodeTimings();
    const inside = Object.entries(timings).filter(([id]) => id !== '0' && id !== '5');

    expect(inside).toHaveLength(3);
    expect(timings[5]).toBeCloseTo(inside.reduce((sum, [, time]) => sum + time, 0));
    expect(executor.getRunTimings()[5]).toBeCloseTo(timings[5]);
  });

  it('drops nodes that left the graph', async () => {
    const executor = createExecutor();
    await executor.execute(graph(), {});
    await executor.execute(singleNodeGraph(left.id), {});

    expect(Object.keys(executor.getNodeTimings()).map(Number).sort()).toEqual([0, 1]);
  });
});

const MB = 2 ** 20;

describe('MemoryRuntimeCache', () => {
  const bytes = (n: number) => [new Int32Array(n / 4)];

  it('removes the least recently used values once they hold more than maxBytes', () => {
    const cache = new MemoryRuntimeCache(10, 100);
    cache.set('a', bytes(40));
    cache.set('b', bytes(40));
    cache.get('a');
    cache.set('c', bytes(40));

    expect(cache.get('a')).toBeDefined();
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('c')).toBeDefined();
    expect(cache.bytes).toBe(80);
  });

  it('counts a replaced value only once', () => {
    const cache = new MemoryRuntimeCache(10, 100);
    cache.set('a', bytes(40));
    cache.set('a', bytes(60));

    expect(cache.bytes).toBe(60);
  });

  it('removes values right away when its limits are lowered', () => {
    const cache = new MemoryRuntimeCache();
    cache.set('a', bytes(40));
    cache.set('b', bytes(40));
    cache.set('c', bytes(40));

    cache.maxBytes = 80;
    expect(cache.get('a')).toBeUndefined();
    expect(cache.bytes).toBe(80);

    cache.size = 1;
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('c')).toBeDefined();
  });

  it('forgets the bytes of cleared values', () => {
    const cache = new MemoryRuntimeCache();
    cache.set('a', bytes(40));
    cache.clear();

    expect(cache.bytes).toBe(0);
  });

  it('keeps small values, and big ones only when they took at least 1 ms per MB', () => {
    const cache = new MemoryRuntimeCache();
    cache.set('small', bytes(MB), 0);
    cache.set('cheap', bytes(64 * MB), 32);
    cache.set('slow', bytes(64 * MB), 128);

    expect(cache.keeps(64 * MB, 32)).toBe(false);
    expect(cache.get('small')).toBeDefined();
    expect(cache.get('cheap')).toBeUndefined();
    expect(cache.get('slow')).toBeDefined();
    expect(cache.bytes).toBe(65 * MB);
  });

  it('keeps a big value on its first time only when it is twice the limit', () => {
    const cache = new MemoryRuntimeCache();
    cache.set('twice', bytes(4 * MB), 8);
    cache.set('once', bytes(4 * MB), 6);

    expect(cache.keeps(4 * MB, 6)).toBe(false);
    expect(cache.get('twice')).toBeDefined();
    expect(cache.get('once')).toBeUndefined();

    cache.set('once', bytes(4 * MB), 5);
    expect(cache.get('once')).toBeDefined();
  });

  it('decides a value it turned away by the least of its times', () => {
    const cache = new MemoryRuntimeCache();
    expect(cache.keeps(4 * MB, 3, 'a')).toBe(false);
    expect(cache.keeps(4 * MB, 7, 'a')).toBe(false);
    expect(cache.keeps(4 * MB, 9, 'a')).toBe(false);

    cache.clear();
    expect(cache.keeps(4 * MB, 9, 'a')).toBe(true);
  });

  it('makes the same decision whichever of a slow and a fast time comes first', () => {
    // 4 MB that take 3 or 5 ms, and 7 ms in a run that is interrupted
    const decide = (times: number[]) => {
      const cache = new MemoryRuntimeCache();
      for (const time of times) {
        if (cache.get('a') === undefined) cache.set('a', bytes(4 * MB), time);
      }
      return cache.get('a') !== undefined;
    };

    expect(decide([3, 7])).toBe(false);
    expect(decide([7, 3])).toBe(false);
    expect(decide([7, 3, 7, 7])).toBe(false);
    expect(decide([5, 7])).toBe(true);
    expect(decide([7, 5])).toBe(true);
  });

  it('forgets the oldest values it turned away beyond its size', () => {
    const cache = new MemoryRuntimeCache(2);
    cache.keeps(4 * MB, 1, 'a');
    cache.keeps(4 * MB, 1, 'b');
    cache.keeps(4 * MB, 1, 'c');

    expect(cache.keeps(4 * MB, 9, 'c')).toBe(false);
    expect(cache.keeps(4 * MB, 9, 'a')).toBe(true);
  });

  it('keeps the values of the current run over older ones', () => {
    const cache = new MemoryRuntimeCache();
    cache.startRun();
    cache.set('old', bytes(40), 1000);
    cache.startRun();
    cache.set('new', bytes(40), 1);

    cache.maxBytes = 40;
    expect(cache.get('old')).toBeUndefined();
    expect(cache.get('new')).toBeDefined();
  });

  it('counts a value read in this run as part of it', () => {
    const cache = new MemoryRuntimeCache();
    cache.startRun();
    cache.set('read', bytes(40), 1);
    cache.set('unread', bytes(40), 1000);
    cache.startRun();
    cache.get('read');

    cache.maxBytes = 40;
    expect(cache.get('unread')).toBeUndefined();
    expect(cache.get('read')).toBeDefined();
  });

  it('removes the older value that saves the least time per byte first', () => {
    const cache = new MemoryRuntimeCache();
    cache.startRun();
    cache.set('big', bytes(80), 10);
    cache.set('small', bytes(40), 10);
    cache.startRun();

    cache.maxBytes = 80;
    expect(cache.get('big')).toBeUndefined();
    expect(cache.get('small')).toBeDefined();
  });

  it('lets a value that saves much go once it was not used for a few runs', () => {
    const cache = new MemoryRuntimeCache();
    cache.startRun();
    cache.set('slow', bytes(40), 10);
    cache.startRun();
    cache.set('fast', bytes(40), 3);
    cache.startRun();

    cache.maxBytes = 40;
    // `slow` saves 10 for 2 runs, `fast` 3 for 1
    expect(cache.get('fast')).toBeUndefined();

    cache.clear();
    cache.maxBytes = Infinity;
    cache.startRun();
    cache.set('slow', bytes(40), 10);
    cache.startRun();
    cache.set('fast', bytes(40), 6);
    cache.startRun();

    cache.maxBytes = 40;
    expect(cache.get('slow')).toBeUndefined();
  });

  it('removes the least recently used of older runs when it holds too many values', () => {
    const cache = new MemoryRuntimeCache(2);
    cache.startRun();
    cache.set('a', bytes(4), 1);
    cache.set('b', bytes(4), 1);
    cache.startRun();
    cache.get('a');
    cache.set('c', bytes(4), 1);

    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBeDefined();
    expect(cache.get('c')).toBeDefined();
  });
});

describe('runtime cache by cost', () => {
  const MB_INTS = 2 ** 18;
  // a mesh that is passed on: 4 MB, made at once
  const bigCheap = {
    id: 'test/cache/big-cheap',
    inputs: { value: { type: 'integer', value: 1 } },
    outputs: ['float'],
    execute: vi.fn((values: NodeValue[]) => {
      calls['test/cache/big-cheap'] = (calls['test/cache/big-cheap'] ?? 0) + 1;
      return new Int32Array(4 * MB_INTS).fill((values[0] as Int32Array)[0]);
    })
  } as NodeDefinition;
  const first = sumNode('test/cache/first', { input: { type: 'float' } });
  const costRegistry = createMockNodeRegistry([output, add, right, first, bigCheap]);

  beforeEach(() => {
    calls = {};
  });

  function costGraph(rightProps?: Record<string, number>): Graph {
    // output <- add <- (first <- big cheap, right)
    return {
      id: 0,
      nodes: [
        { id: 0, type: output.id, position: [0, 0] },
        { id: 1, type: add.id, position: [0, 0] },
        { id: 2, type: first.id, position: [0, 0] },
        { id: 3, type: bigCheap.id, position: [0, 0] },
        { id: 4, type: right.id, position: [0, 0], ...(rightProps ? { props: rightProps } : {}) }
      ],
      edges: [
        [1, 0, 0, 'input'],
        [2, 0, 1, 'a'],
        [3, 0, 2, 'input'],
        [4, 0, 1, 'b']
      ]
    } as Graph;
  }

  it('does not store a big result that is quick to make', async () => {
    // filling 4 MB can take longer than 4 ms on a slow runner, which would make it worth keeping
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      const cache = new MemoryRuntimeCache();
      const executor = new MemoryRuntimeExecutor(
        createMockNodeRegistry([output, bigCheap]),
        cache
      );
      await executor.execute(singleNodeGraph(bigCheap.id), {});
      calls = {};
      await executor.execute(singleNodeGraph(bigCheap.id), {});

      expect(calls).toEqual({ [bigCheap.id]: 1, [output.id]: 1 });
      expect(cache.bytes).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not run a node when the cache has the results of the nodes it feeds', async () => {
    const executor = new MemoryRuntimeExecutor(costRegistry, new MemoryRuntimeCache());
    await executor.execute(costGraph(), {});
    calls = {};

    const result = await executor.execute(costGraph({ value: 5 }), {});

    expect(result).toEqual(Int32Array.of(6));
    expect(calls).toEqual({ [right.id]: 1, [add.id]: 1, [output.id]: 1 });
    expect(executor.getRunTimings()).not.toHaveProperty('3');
    expect(executor.getNodeTimings()).toHaveProperty('3');
  });

  it('counts the warm time of a node that had to be instantiated again', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      let memory = 0;
      const coldOrWarm = {
        ...bigCheap,
        id: 'test/cache/cold-or-warm',
        execute: vi.fn((values: NodeValue[]) => {
          calls['test/cache/cold-or-warm'] = (calls['test/cache/cold-or-warm'] ?? 0) + 1;
          // 4 MB in 1 ms warm, in 40 ms with the instance to set up first
          vi.advanceTimersByTime(memory ? 1 : 40);
          memory = 1;
          return new Int32Array(4 * MB_INTS).fill((values[0] as Int32Array)[0]);
        }),
        memoryBytes: () => memory,
        release: () => {
          memory = 0;
        }
      } as NodeDefinition;
      const executor = new MemoryRuntimeExecutor(
        createMockNodeRegistry([output, coldOrWarm]),
        new MemoryRuntimeCache()
      );
      const run = (value: number) =>
        executor.execute(
          {
            ...singleNodeGraph(coldOrWarm.id),
            nodes: [
              { id: 0, type: output.id, position: [0, 0] },
              { id: 1, type: coldOrWarm.id, position: [0, 0], props: { value } }
            ]
          } as Graph,
          {}
        );

      await run(1);
      await run(2);
      executor.releaseInstances();
      await run(3);
      calls = {};
      await run(3);

      expect(calls[coldOrWarm.id]).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('runtime cache by the times of a node', () => {
  const MB_INTS = 2 ** 18;
  let times: number[] = [];
  // 4 MB in the next of `times` ms
  const timed = {
    id: 'test/cache/timed',
    inputs: { value: { type: 'integer', value: 1 } },
    outputs: ['float'],
    execute: vi.fn((values: NodeValue[]) => {
      calls['test/cache/timed'] = (calls['test/cache/timed'] ?? 0) + 1;
      vi.advanceTimersByTime(times.shift() ?? 0);
      return new Int32Array(4 * MB_INTS).fill((values[0] as Int32Array)[0]);
    })
  } as NodeDefinition;
  // a mesh that is only passed on, never kept, so the node before it runs whenever it isn't kept
  const passOn = {
    id: 'test/cache/pass-on',
    inputs: { input: { type: 'float' } },
    outputs: ['float'],
    execute: vi.fn((values: NodeValue[]) => new Int32Array(values[0] as Int32Array))
  } as NodeDefinition;
  const timedRegistry = createMockNodeRegistry([output, passOn, timed]);
  // output <- pass on <- timed
  const timedGraph = {
    id: 0,
    nodes: [
      { id: 0, type: output.id, position: [0, 0] },
      { id: 1, type: passOn.id, position: [0, 0] },
      { id: 2, type: timed.id, position: [0, 0] }
    ],
    edges: [
      [1, 0, 0, 'input'],
      [2, 0, 1, 'input']
    ]
  } as Graph;

  async function runsOf(nodeTimes: number[]) {
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      calls = {};
      times = [...nodeTimes];
      const executor = new MemoryRuntimeExecutor(timedRegistry, new MemoryRuntimeCache());
      for (let run = 0; run < 6; run++) await executor.execute(timedGraph, {});
      return calls[timed.id];
    } finally {
      vi.useRealTimers();
    }
  }

  it('runs a node under the limit again in every run, whichever of its runs is slow', async () => {
    // the skirt of the fly agaric: 0.93 ms for 1.2 MB, once in a while twice that long
    for (let slow = 0; slow < 6; slow++) {
      const nodeTimes = Array.from({ length: 6 }, (_, run) => (run === slow ? 7 : 3));
      expect(await runsOf(nodeTimes)).toBe(6);
    }
  });

  it('keeps a node over the limit from its second run, or its first when that took twice as long', async () => {
    expect(await runsOf([5, 5, 5])).toBe(2);
    expect(await runsOf([7, 5, 5])).toBe(2);
    expect(await runsOf([9, 5, 5])).toBe(1);
  });
});

describe('runtime cache size', () => {
  beforeEach(() => {
    calls = {};
  });

  it('keeps the results of new seeds to twice those of one run', async () => {
    // a run that measures slower than the others would outlive the seed before the last one
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      const cache = new MemoryRuntimeCache();
      const executor = new MemoryRuntimeExecutor(registry, cache);

      for (let seed = 0; seed < 5; seed++) {
        await executor.execute(singleNodeGraph(bigSeeded.id), { seed });
        expect(cache.bytes).toBeLessThanOrEqual(2 * BIG_BYTES);
      }
      expect(cache.maxBytes).toBe(2 * BIG_BYTES);

      // the seed before the last one is still cached, so going back runs nothing
      calls = {};
      await executor.execute(singleNodeGraph(bigSeeded.id), { seed: 3 });
      expect(calls[bigSeeded.id]).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps every result of a bigger graph than the last one', async () => {
    const cache = new MemoryRuntimeCache();
    const executor = new MemoryRuntimeExecutor(registry, cache);
    await executor.execute(singleNodeGraph(seeded.id), {});

    // output <- add <- (big, big), both big results are over the limit of the last run
    const bigGraph = {
      id: 0,
      nodes: [
        { id: 0, type: output.id, position: [0, 0] },
        { id: 1, type: add.id, position: [0, 0] },
        { id: 2, type: bigSeeded.id, position: [0, 0] },
        { id: 3, type: bigSeeded.id, position: [0, 0] }
      ],
      edges: [
        [1, 0, 0, 'input'],
        [2, 0, 1, 'a'],
        [3, 0, 1, 'b']
      ]
    } as Graph;
    await executor.execute(bigGraph, {});
    calls = {};
    await executor.execute(bigGraph, {});

    expect(calls).toEqual({ [output.id]: 1 });
  });
});

// reads a setting that moves, gives it in steps of ten
const stepped = {
  id: 'test/cache/stepped',
  inputs: { frame: { type: 'integer', value: 0, setting: 'frame' } },
  outputs: ['float'],
  execute: vi.fn((values: NodeValue[]) => {
    calls['test/cache/stepped'] = (calls['test/cache/stepped'] ?? 0) + 1;
    return Int32Array.of(Math.floor((values[0] as Int32Array)[0] / 10));
  }),
  reset: vi.fn()
} as NodeDefinition;

const pureAdd = { ...add, pure: true } as NodeDefinition;
const steppedRegistry = createMockNodeRegistry([output, pureAdd, left, stepped]);

// output <- add <- (stepped, left)
function steppedGraph(): Graph {
  return {
    id: 0,
    nodes: [
      { id: 0, type: output.id, position: [0, 0] },
      { id: 1, type: add.id, position: [0, 0] },
      { id: 2, type: stepped.id, position: [0, 0] },
      { id: 3, type: left.id, position: [0, 0] }
    ],
    edges: [
      [1, 0, 0, 'input'],
      [2, 0, 1, 'a'],
      [3, 0, 1, 'b']
    ]
  } as Graph;
}

describe('a graph that is run again and again', () => {
  beforeEach(() => {
    calls = {};
  });

  it('reads the props of its nodes again every run', async () => {
    const executor = new MemoryRuntimeExecutor(registry, new MemoryRuntimeCache());
    const g = graph();
    expect(await executor.execute(g, {})).toEqual(Int32Array.of(3));

    g.nodes[2].props = { value: 5 };
    expect(await executor.execute(g, {})).toEqual(Int32Array.of(7));
    g.nodes[2].props.value = 6;
    expect(await executor.execute(g, {})).toEqual(Int32Array.of(8));
    delete g.nodes[2].props.value;
    expect(await executor.execute(g, {})).toEqual(Int32Array.of(3));
  });

  it('reads the settings again every run', async () => {
    const executor = new MemoryRuntimeExecutor(registry, new MemoryRuntimeCache());
    const g = singleNodeGraph(setting.id);
    expect(await executor.execute(g, { resolution: 4 })).toEqual(Int32Array.of(4));
    expect(await executor.execute(g, { resolution: 9 })).toEqual(Int32Array.of(9));
    expect(await executor.execute(g, { resolution: 4 })).toEqual(Int32Array.of(4));
  });

  it('sees edges and nodes that were changed in place', async () => {
    const executor = new MemoryRuntimeExecutor(registry, new MemoryRuntimeCache());
    const g = graph();
    expect(await executor.execute(g, {})).toEqual(Int32Array.of(3));

    g.edges[1] = [3, 0, 1, 'a'];
    expect(await executor.execute(g, {})).toEqual(Int32Array.of(4));

    g.nodes[3].type = left.id;
    expect(await executor.execute(g, {})).toEqual(Int32Array.of(2));

    g.nodes[3].muted = true;
    const fresh = await new MemoryRuntimeExecutor(registry).execute(structuredClone(g), {});
    expect(await executor.execute(g, {})).toEqual(fresh);
  });

  it('sees a node type the registry defines again', async () => {
    const swapped = createMockNodeRegistry([output, add, left, right]);
    const executor = new MemoryRuntimeExecutor(swapped);
    const g = graph();
    expect(await executor.execute(g, {})).toEqual(Int32Array.of(3));

    const twice = { ...left, execute: () => Int32Array.of(10) } as unknown as NodeDefinition;
    const registry2 = createMockNodeRegistry([output, add, twice, right]);
    (swapped as { getNode: unknown }).getNode = registry2.getNode;
    expect(await executor.execute(g, {})).toEqual(Int32Array.of(12));
  });
});

describe('nodes below a value that moves', () => {
  beforeEach(() => {
    calls = {};
  });

  it('stay cached while the value is the same', async () => {
    const executor = new MemoryRuntimeExecutor(steppedRegistry, new MemoryRuntimeCache());
    const g = steppedGraph();
    for (let frame = 0; frame < 3; frame++) await executor.execute(g, { frame });
    calls = {};

    for (let frame = 3; frame < 8; frame++) {
      expect(await executor.execute(g, { frame })).toEqual(Int32Array.of(1));
    }

    expect(calls).toEqual({ [stepped.id]: 5, [output.id]: 5 });
  });

  it('run again when the value changes, and not again when it comes back', async () => {
    const executor = new MemoryRuntimeExecutor(steppedRegistry, new MemoryRuntimeCache());
    const g = steppedGraph();
    for (let frame = 0; frame < 3; frame++) await executor.execute(g, { frame });
    calls = {};

    expect(await executor.execute(g, { frame: 10 })).toEqual(Int32Array.of(2));
    expect(calls[add.id]).toBe(1);
    expect(await executor.execute(g, { frame: 11 })).toEqual(Int32Array.of(2));
    expect(calls[add.id]).toBe(1);
    expect(await executor.execute(g, { frame: 25 })).toEqual(Int32Array.of(3));
    expect(calls[add.id]).toBe(2);
  });
});

describe('nodes that are not pure', () => {
  it('run again when the node they read from does, whatever its value', async () => {
    const impure = createMockNodeRegistry([output, add, left, stepped]);
    const executor = new MemoryRuntimeExecutor(impure, new MemoryRuntimeCache());
    const g = steppedGraph();
    for (let frame = 0; frame < 3; frame++) await executor.execute(g, { frame });
    calls = {};

    await executor.execute(g, { frame: 3 });

    expect(calls).toEqual({ [stepped.id]: 1, [add.id]: 1, [output.id]: 1 });
  });
});
