import { describe, expect, it } from 'vitest';
import { summarizeInstances } from './probe';

/** Instances of a segment from the origin 1 m along -z, turned by `angles` around y, on `paths` */
function segments(angles: number[], paths: number[]) {
  const positions = [0, 0, 0, 0, 0, -1];
  const normals = [0, 1, 0, 0, 1, 0];
  const matrices = angles.flatMap((a) => [
    Math.cos(a),
    0,
    -Math.sin(a),
    0,
    0,
    1,
    0,
    0,
    Math.sin(a),
    0,
    Math.cos(a),
    0,
    0,
    0,
    0,
    1
  ]);
  const floats = new Float32Array([...positions, ...normals, ...matrices]);
  return new Int32Array([
    2,
    2,
    0,
    angles.length,
    -1,
    ...new Int32Array(floats.buffer),
    ...paths
  ]);
}

describe('summarizeInstances', () => {
  it('measures the span of the instances on one path, the diameter of a ring', () => {
    const quarter = Math.PI / 2;
    const ring = segments([0, quarter, 2 * quarter, 3 * quarter], [7, 7, 7, 7]);
    const summary = summarizeInstances([ring]);
    expect(summary).toMatchObject({ count: 4, paths: 1 });
    expect(summary.length!.mean).toBeCloseTo(1);
    expect(summary.across!.max).toBeCloseTo(2);
  });

  it('measures every path on its own and joins the blocks of one node', () => {
    const first = segments([0, Math.PI], [7, 7]);
    const second = segments([0], [8]);
    const summary = summarizeInstances([first, second]);
    expect(summary).toMatchObject({ count: 3, paths: 2 });
    expect(summary.across!.max).toBeCloseTo(2);
    expect(summary.across!.min).toBeCloseTo(1);
  });
});
