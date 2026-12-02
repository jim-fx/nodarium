import { DEBUG_NODE, type Graph } from '@nodarium/types';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { CURRENT_GRAPH_VERSION } from '../graph-migrations';
import { FileNodeRegistry } from '../registry/file-node-registry';
import { MemoryRuntimeExecutor } from '../runtime-executor';
import { renderSheetToPng, renderToPng } from '.';

const nodesDir = fileURLToPath(new URL('../../../../app/static/nodes', import.meta.url));

async function stem() {
  const runtime = new MemoryRuntimeExecutor(new FileNodeRegistry(nodesDir));
  const graph: Graph = {
    id: 0,
    version: CURRENT_GRAPH_VERSION,
    nodes: [
      { id: 1, type: 'max/plantarium/stem', props: { length: 0.5, thickness: 0.05 } },
      { id: 2, type: 'max/core/output' },
      { id: 3, type: 'max/plantarium/to_geometry' }
    ],
    edges: [[1, 0, 3, 'input'], [3, 0, 2, 'input']],
    groups: []
  };
  return (await runtime.run(graph, { seed: 1 })).result;
}

/** The RGB pixel at x, y of a PNG that `encodePng` wrote */
function pixel(png: Uint8Array, x: number, y: number) {
  const buffer = Buffer.from(png);
  const width = buffer.readUInt32BE(16);
  const rows = inflateSync(buffer.subarray(41, buffer.length - 16));
  const at = y * (width * 3 + 1) + 1 + x * 3;
  return [...rows.subarray(at, at + 3)];
}

describe('renderToPng', () => {
  it('draws the views of the default when they are named', async () => {
    const result = await stem();
    const plain = renderToPng(result, { size: 48 })!;
    expect(renderToPng(result, { size: 48, views: ['front', 'side', 'top'] })!.png).toEqual(
      plain.png
    );
    expect(renderToPng(result, { size: 48, views: ['front', 'side', 'top', 'below'] })!.png)
      .toEqual(renderToPng(result, { size: 48, below: true })!.png);
    expect(() => renderToPng(result, { views: [] })).toThrow('the views are front, side');
  });
});

/** A stem in a gradient from red at its base to green at its tip, the paths as set_color gives them */
async function gradientStem() {
  const runtime = new MemoryRuntimeExecutor(new FileNodeRegistry(nodesDir));
  const graph: Graph = {
    id: 0,
    version: CURRENT_GRAPH_VERSION,
    nodes: [
      { id: 1, type: 'max/plantarium/stem', props: { length: 0.5, thickness: 0.05 } },
      { id: 2, type: 'max/plantarium/set_color' },
      { id: 3, type: 'max/core/mix_color', props: { a: [255, 0, 0], b: [0, 255, 0] } },
      { id: 4, type: 'max/core/curve', props: { curve: [0, 0, 1, 1] } },
      { id: 5, type: 'max/core/output' },
      { id: 6, type: 'max/plantarium/to_geometry' },
      { id: 7, type: DEBUG_NODE, props: {} }
    ],
    edges: [
      [1, 0, 2, 'plant'],
      [4, 0, 3, 'factor'],
      [3, 0, 2, 'color'],
      [2, 0, 6, 'input'],
      [6, 0, 5, 'input'],
      [2, 0, 7, 'input']
    ],
    groups: []
  };
  return (await runtime.run(graph, { seed: 1 })).debugData[2].data;
}

describe('renderToPng with paths', () => {
  it('draws a path in the colors set_color gave its points', async () => {
    const { png } = renderToPng(await gradientStem(), { size: 64, views: ['front'], paths: true })!;
    const background = pixel(png, 0, 0).join();
    const column = Array.from({ length: 64 }, (_, y) => pixel(png, 32, y))
      .filter((rgb) => rgb.join() !== background);
    const [base, tip] = [column.at(-1)!, column[0]];
    expect(base[0]).toBeGreaterThan(base[1]);
    expect(tip[1]).toBeGreaterThan(tip[0]);
  });
});

describe('renderSheetToPng', () => {
  it('leaves a cell without a result empty and labels every cell', async () => {
    const result = await stem();
    const sheet = renderSheetToPng(
      [{ result, label: 's1' }, { label: 's2' }],
      { size: 64, views: ['front'] }
    )!;
    expect(sheet).toMatchObject({ width: 130, height: 64, columns: 2, rows: 1 });
    expect(sheet.cells[1]).toEqual({ column: 1, row: 0, x: 66, y: 0, stats: null });
    expect(sheet.cells[0].stats!.height).toBeCloseTo(0.5, 2);
    // the top bar of the "s" of the label, two pixels per pixel of the font
    expect(pixel(sheet.png, 66 + 6, 6 + 2)).toEqual([70, 62, 52]);
    expect(pixel(sheet.png, 66 + 40, 40)).toEqual([236, 233, 224]);
    expect(pixel(sheet.png, 64, 10)).toEqual([205, 200, 188]);

    expect(renderSheetToPng([{ label: 's1' }])).toBeNull();
  });
});
