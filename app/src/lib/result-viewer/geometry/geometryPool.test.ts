import { NO_CREATOR } from '@nodarium/runtime';
import {
  Box3,
  Color,
  ColorManagement,
  Group,
  type InstancedMesh,
  type Material,
  type Mesh,
  MeshBasicMaterial,
  MeshMatcapMaterial,
  MeshStandardMaterial,
  ShaderMaterial,
  SRGBColorSpace,
  Texture
} from 'three';
import { describe, expect, it, vi } from 'vitest';
import { HIGHLIGHT } from '../provenance/highlight';
import {
  createInstancedGeometryPool,
  createResultPools,
  exportGeometry,
  takeGroups,
  takeVertexColors,
  withVertexColors
} from './geometryPool';

// [2, vertices, faces, instances, creator, ...faces, ...positions, ...normals, ...matrices]
// with a single triangle, every instance moved along x by its index times `offset`
function instances(count: number, vertexCount = 3, offset = 1, creator = NO_CREATOR) {
  const faces = [0, 1, 2];
  const positions = Array.from({ length: vertexCount * 3 }, (_, i) => i % 3 === 0 ? i / 3 : 0);
  const normals = Array.from({ length: vertexCount * 3 }, (_, i) => i % 3 === 1 ? 1 : 0);
  const matrices = Array.from({ length: count }, (_, i) => [
    1,
    0,
    0,
    0,
    0,
    1,
    0,
    0,
    0,
    0,
    1,
    0,
    i * offset,
    0,
    0,
    1
  ]).flat();

  const data = new Int32Array(5 + 3 + vertexCount * 6 + count * 16);
  data.set([2, vertexCount, 1, count, creator, ...faces]);
  new Float32Array(data.buffer).set([...positions, ...normals, ...matrices], 8);
  return data;
}

function setup() {
  const group = new Group();
  const pool = createInstancedGeometryPool(group, new MeshBasicMaterial());
  const meshes = () => group.children[0].children as InstancedMesh[];
  return { pool, meshes };
}

describe('createInstancedGeometryPool', () => {
  it('keeps every input on its own mesh when a mesh has to grow', () => {
    const { pool, meshes } = setup();
    pool.update([instances(2), instances(2, 4)]);
    pool.update([instances(8), instances(2, 4)]);

    const shown = meshes().map((m) => [m.count, m.geometry.userData.vertexCount]);
    expect(shown).toContainEqual([8, 3]);
    expect(shown).toContainEqual([2, 4]);
  });

  it('shows a mesh again that was hidden for a graph with fewer inputs', () => {
    const { pool, meshes } = setup();
    pool.update([instances(2), instances(2)]);
    pool.update([instances(2)]);
    pool.update([instances(2), instances(2)]);

    expect(meshes().every((m) => m.visible)).toBe(true);
  });

  it('bounds the instances moved by their matrices', () => {
    const { pool, meshes } = setup();
    pool.update([instances(2, 3, 10)]);

    // the triangle spans x from 0 to 2, the second instance sits at x = 10
    expect(meshes()[0].boundingBox?.max.x).toBe(12);
    expect(meshes()[0].boundingSphere?.center.x).toBe(6);
  });

  it('reports the bounds of what is shown and nothing hidden', () => {
    const { pool } = setup();
    pool.update([instances(2, 3, 10), instances(2, 4)]);
    expect(pool.update([instances(2, 4)]).bounds.max.x).toBe(4);
  });

  it('groups every instance by the path it sits on', () => {
    const { pool, meshes } = setup();
    const data = new Int32Array([...instances(2), 0x100_0007, 9]);
    pool.update([data]);
    expect([...meshes()[0].geometry.getAttribute('instanceGroup').array]).toEqual([7, 9]);
    pool.update([instances(3)]);
    expect([...meshes()[0].geometry.getAttribute('instanceGroup').array]).toEqual([0, 0, 0]);
  });

  it('highlights and bounds the instances of the node that placed them', () => {
    const { pool, meshes } = setup();
    pool.update([instances(2, 3, 10, 41), instances(2, 4)]);
    const creators = new Set<number>();
    pool.collectCreators(creators);
    expect([...creators]).toEqual([41]);

    pool.setHighlight({
      paths: new Map(),
      instances: new Map(),
      creators: new Map([[41, HIGHLIGHT.hover]]),
      rest: HIGHLIGHT.dimmed
    });
    const modes = (mesh: InstancedMesh) => [
      ...mesh.geometry.getAttribute('instanceHighlight').array
    ];
    expect(modes(meshes()[0])).toEqual([HIGHLIGHT.hover, HIGHLIGHT.hover]);
    expect(modes(meshes()[1])).toEqual([HIGHLIGHT.dimmed, HIGHLIGHT.dimmed]);

    const bounds = new Box3();
    pool.unionBounds(new Set(), bounds, new Set([41]));
    expect(bounds.max.x).toBe(12);
  });

  it('keeps the other inputs on their meshes when one is removed', () => {
    const { pool, meshes } = setup();
    pool.update([instances(2, 3), instances(2, 4), instances(2, 5)]);
    const [a, , c] = meshes();
    pool.update([instances(2, 3), instances(2, 5)]);

    expect(meshes()[0]).toBe(a);
    expect(meshes()[2]).toBe(c);
    expect(meshes().map((m) => m.visible)).toEqual([true, false, true]);
  });
});

const COLORS = 1;
const GROUPS = 4;

// [1, vertices, faces, path id, flags, ...faces, ...positions, ...normals, ...colors?, ...groups]
// with a single triangle and groups, like a mushroom, without colors when `color` is null
function myzelMesh(color: number | null = 0xff00_80ff, x = 0, groups = [0, 0, 0]) {
  const colors = color === null ? [] : [color, color, color];
  const data = new Int32Array(5 + 3 + 3 * 6 + colors.length + 3);
  data.set([1, 3, 1, -1, GROUPS | (color === null ? 0 : COLORS), 0, 1, 2]);
  const floats = new Float32Array(data.buffer);
  floats.set([x, 0, 0, x + 1, 0, 0, x, 1, 0], 8);
  floats.set([0, 0, 1, 0, 0, 1, 0, 0, 1], 17);
  data.set([...colors, ...groups], 26);
  return data;
}

// [1, vertices, faces, path id, flags, ...faces, ...positions, ...normals, ...colors?] with a
// single triangle, like a plant
function plantGeometry(pathId: number, colors: number[] = []) {
  const data = new Int32Array(5 + 3 + 3 * 6 + colors.length);
  data.set([1, 3, 1, pathId, colors.length ? COLORS : 0, 0, 1, 2]);
  new Float32Array(data.buffer).set([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1], 8);
  data.set(colors, 26);
  return data;
}

// instances of a single triangle whose vertices have colors, after the path ids
function coloredInstances(count: number, color: number) {
  const plain = instances(count);
  const data = new Int32Array(plain.length + count + 3);
  data.set(plain);
  data.fill(-1, plain.length, plain.length + count);
  data.fill(color, plain.length + count);
  return data;
}

function shownMeshes(group: Group) {
  return group.children.flatMap((pool) => pool.children as Mesh[]).filter((m) => m.visible);
}

describe('createResultPools', () => {
  it('shows meshes with their colors next to plain geometry', () => {
    const group = new Group();
    const material = takeVertexColors(new MeshBasicMaterial());
    const pools = createResultPools(group, material);
    const stats = pools.update([myzelMesh(0xffff_ffff, 2)]);
    expect(stats.totalVertices).toBe(3);
    expect(stats.bounds.max.x).toBe(3);

    const meshes = shownMeshes(group);
    expect(meshes).toHaveLength(1);
    const colors = meshes[0].geometry.getAttribute('color');
    expect(colors.getX(0)).toBeCloseTo(1);
    expect((meshes[0].material as MeshBasicMaterial).vertexColors).toBe(true);
    expect(material.vertexColors).toBe(false);
  });

  it('keeps the alpha of the colors, vertices without a color of their own have 0', () => {
    const group = new Group();
    createResultPools(group, new MeshBasicMaterial()).update([myzelMesh(0x00ff_ffff)]);
    const colors = shownMeshes(group)[0].geometry.getAttribute('color');
    expect(colors.itemSize).toBe(4);
    expect([colors.getX(0), colors.getY(0), colors.getZ(0), colors.getW(0)]).toEqual([1, 1, 1, 0]);
  });

  it('keeps the look of the material where a vertex has no color', () => {
    const compile = (material: Material, fragmentShader: string) => {
      const shader = { fragmentShader, vertexShader: '', uniforms: {} };
      material.onBeforeCompile(shader as never, undefined as never);
      return shader.fragmentShader;
    };
    // a tint of its own still runs, the colors mix in by their alpha
    const tinted = takeVertexColors(new MeshStandardMaterial());
    tinted.onBeforeCompile = (shader) => {
      shader.fragmentShader += ' tinted';
    };
    const tintedColors = withVertexColors(tinted);
    expect(tintedColors.vertexColors).toBe(true);
    expect(compile(tintedColors, '#include <color_fragment>')).toMatch(
      /mix\(diffuseColor.rgb, diffuseColor.rgb \* vColor.rgb, vColor.a\)[\s\S]* tinted$/
    );
    expect(tintedColors.customProgramCacheKey()).not.toBe(tinted.customProgramCacheKey());

    // a color gets the light of the environment without the ambient light and neutral tone mapping
    const lit = compile(
      withVertexColors(takeVertexColors(new MeshStandardMaterial())),
      '#include <lights_fragment_end>\n#include <tonemapping_fragment>'
    );
    expect(lit).toMatch(/irradiance \*= 1.0 - vColor.a;\s*#endif\s*#include <lights_fragment_end>/);
    expect(lit).toMatch(/mix\(\s*toneMapping\(gl_FragColor.rgb\),\s*NeutralToneMapping\(/);

    // the matcap stays for vertices without a color
    const matcap = takeVertexColors(new MeshMatcapMaterial({ matcap: new Texture() }));
    const matcapColors = withVertexColors(matcap) as MeshMatcapMaterial;
    expect(matcapColors.matcap).toBe(matcap.matcap);
    expect(
      compile(
        matcapColors,
        '#include <color_fragment>\nvec3 outgoingLight = diffuseColor.rgb * matcapColor.rgb;'
      )
    ).toMatch(/^\n\s*vec3 colorShade[\s\S]*mix\(matcapColor.rgb, colorShade, vColor.a\)/);
  });

  it('ignores the colors with materials that do not take them', () => {
    for (
      const material of [new MeshBasicMaterial(), new MeshMatcapMaterial(), new ShaderMaterial()]
    ) {
      expect(withVertexColors(material)).toBe(material);
      expect(material.vertexColors).toBe(false);
    }

    const group = new Group();
    const material = new MeshStandardMaterial();
    const pools = createResultPools(group, material);
    pools.update([myzelMesh(0xffff_ffff)]);
    expect(shownMeshes(group)[0].material).toBe(material);

    // switching to a material that takes colors shows them again
    const colored = takeVertexColors(new MeshStandardMaterial());
    pools.setMaterial(colored);
    expect((shownMeshes(group)[0].material as Material).vertexColors).toBe(true);
    pools.setMaterial(material);
    expect(shownMeshes(group)[0].material).toBe(material);
  });

  it('updates the colors when only they changed', () => {
    const group = new Group();
    const pools = createResultPools(group, new MeshBasicMaterial());
    pools.update([myzelMesh(0xffff_ffff)]);
    pools.update([myzelMesh(0xff00_0000)]);
    const mesh = shownMeshes(group)[0];
    expect(mesh.geometry.getAttribute('color').getX(0)).toBe(0);
  });

  it('shows meshes without colors with the material as it is', () => {
    const group = new Group();
    const material = takeVertexColors(new MeshMatcapMaterial({ matcap: new Texture() }));
    const pools = createResultPools(group, material);
    pools.update([myzelMesh(0xffff_ffff)]);
    pools.update([myzelMesh(null)]);
    const mesh = shownMeshes(group)[0];
    expect(mesh.geometry.getAttribute('color')).toBeUndefined();
    expect(mesh.material).toBe(material);

    const other = new MeshBasicMaterial();
    pools.setMaterial(other);
    expect(mesh.material).toBe(other);
  });

  it('gives every vertex the group of its mesh', () => {
    const group = new Group();
    const pools = createResultPools(group, takeGroups(new MeshBasicMaterial()));
    pools.update([myzelMesh(null, 0, [0, 3, 5])]);
    expect([...shownMeshes(group)[0].geometry.getAttribute('group').array]).toEqual([0, 3, 5]);
    pools.update([myzelMesh(null, 0, [1, 1, 1])]);
    expect([...shownMeshes(group)[0].geometry.getAttribute('group').array]).toEqual([1, 1, 1]);
  });

  it('picks a geometry with groups by its groups and one without by its path', () => {
    const pools = createResultPools(new Group(), new MeshBasicMaterial());
    pools.setPicking(true);
    pools.update([plantGeometry(5), myzelMesh(null, 0, [0, 1, 1])]);
    expect(pools.pickables().map((p) => p.kind)).toEqual(['geometry', 'groups']);
    expect(pools.pickables()[1].object.geometry.getAttribute('group')).toBeDefined();
    expect(pools.pickables()[0].object.geometry.getAttribute('group')).toBeUndefined();
  });

  it('groups plant geometry by its path, keeping 24 bits of the id', () => {
    const group = new Group();
    const pools = createResultPools(group, takeGroups(new MeshBasicMaterial()));
    pools.update([plantGeometry(0x7f12_3456)]);
    expect([...shownMeshes(group)[0].geometry.getAttribute('group').array]).toEqual(
      [0x12_3456, 0x12_3456, 0x12_3456]
    );
  });

  it('shows plant geometry and instances with their colors', () => {
    const group = new Group();
    const material = takeVertexColors(new MeshBasicMaterial());
    const pools = createResultPools(group, material);
    pools.update([plantGeometry(5, [-1, -1, -1]), coloredInstances(2, 0xff00_00ff), instances(1)]);
    const meshes = shownMeshes(group);
    expect(meshes).toHaveLength(3);
    const [geometry, colored, plain] = meshes;
    expect(geometry.geometry.getAttribute('color').getX(0)).toBeCloseTo(1);
    expect((geometry.material as Material).vertexColors).toBe(true);
    expect(colored.geometry.getAttribute('color').getX(0)).toBeCloseTo(1);
    expect(colored.geometry.getAttribute('color').getY(0)).toBeCloseTo(0);
    expect((colored.material as Material).vertexColors).toBe(true);
    expect(plain.geometry.getAttribute('color')).toBeUndefined();
    expect(plain.material).toBe(material);

    // without colors the same instances take the material as it is again
    pools.update([plantGeometry(5), instances(2), instances(1)]);
    expect(shownMeshes(group)[1].geometry.getAttribute('color')).toBeUndefined();
    expect(shownMeshes(group)[1].material).toBe(material);
  });
});

describe('the vertex format', () => {
  it('keeps the colors as the bytes of the result', () => {
    const group = new Group();
    createResultPools(group, new MeshBasicMaterial()).update([myzelMesh(0x8040_20ff)]);
    const colors = shownMeshes(group)[0].geometry.getAttribute('color');
    expect(colors.array).toBeInstanceOf(Uint8Array);
    expect(colors.normalized).toBe(true);
    expect([...colors.array.slice(0, 4)]).toEqual([0xff, 0x20, 0x40, 0x80]);
  });

  it('converts the colors to linear in the shader like Color does on the cpu', () => {
    const material = withVertexColors(takeVertexColors(new MeshStandardMaterial()));
    const shader = { vertexShader: '#include <color_vertex>', fragmentShader: '', uniforms: {} };
    material.onBeforeCompile(shader as never, undefined as never);
    const glsl = shader.vertexShader;
    expect(glsl).toMatch(/#include <color_vertex>\s*#ifdef USE_COLOR\s*vColor.rgb = mix\(/);

    // the expression of the shader, evaluated for every byte
    const [low, scale, offset, power, edge] = [
      /vColor.rgb \* ([\d.]+),/,
      /pow\(vColor.rgb \* ([\d.]+)/,
      /\+ ([\d.]+), vec3/,
      /vec3\(([\d.]+)\)\),/,
      /step\(vec3\(([\d.]+)\)/
    ].map((pattern) => Number(glsl.match(pattern)![1]));
    const shaded = (c: number) => c < edge ? c * low : (c * scale + offset) ** power;
    for (let byte = 0; byte < 256; byte++) {
      const c = byte / 255;
      expect(shaded(c)).toBeCloseTo(new Color().setRGB(c, 0, 0, SRGBColorSpace).r, 6);
    }
  });

  it('leaves the colors as they are while color management is off, like Color does', () => {
    const material = withVertexColors(takeVertexColors(new MeshStandardMaterial()));
    const managedKey = material.customProgramCacheKey();
    ColorManagement.enabled = false;
    try {
      const shader = { vertexShader: '#include <color_vertex>', fragmentShader: '', uniforms: {} };
      material.onBeforeCompile(shader as never, undefined as never);
      expect(shader.vertexShader).toBe('#include <color_vertex>');
      expect(material.customProgramCacheKey()).not.toBe(managedKey);
      expect(new Color().setRGB(0.5, 0, 0, SRGBColorSpace).r).toBe(0.5);
    } finally {
      ColorManagement.enabled = true;
    }
  });

  it('makes the group attribute only for a material that shows the groups', () => {
    const group = new Group();
    const plain = new MeshBasicMaterial();
    const pools = createResultPools(group, plain);
    pools.update([myzelMesh(null, 0, [0, 3, 5])]);
    const geometry = shownMeshes(group)[0].geometry;
    expect(geometry.getAttribute('group')).toBeUndefined();

    pools.setMaterial(takeGroups(new MeshBasicMaterial()));
    expect([...geometry.getAttribute('group').array]).toEqual([0, 3, 5]);
    pools.update([myzelMesh(null, 1, [2, 2, 2])]);
    expect([...geometry.getAttribute('group').array]).toEqual([2, 2, 2]);

    const freed = vi.fn();
    geometry.addEventListener('dispose', freed);
    pools.setMaterial(plain);
    expect(geometry.getAttribute('group')).toBeUndefined();
    expect(freed).toHaveBeenCalled();
  });

  it('exports linear float colors and the groups', () => {
    const group = new Group();
    createResultPools(group, new MeshBasicMaterial()).update([
      myzelMesh(0xff80_40ff, 0, [0, 3, 5])
    ]);
    const geometry = shownMeshes(group)[0].geometry;
    const exported = exportGeometry(geometry);
    expect(exported.getAttribute('position')).toBe(geometry.getAttribute('position'));
    const colors = exported.getAttribute('color');
    expect(colors.array).toBeInstanceOf(Float32Array);
    const linear = new Color().setRGB(1, 0x40 / 255, 0x80 / 255, SRGBColorSpace);
    expect([colors.getX(0), colors.getY(0), colors.getZ(0)]).toEqual([
      Math.fround(linear.r),
      Math.fround(linear.g),
      Math.fround(linear.b)
    ]);
    expect(colors.getW(0)).toBeCloseTo(1);
    expect([...exported.getAttribute('group').array]).toEqual([0, 3, 5]);
  });
});

// a geometry with groups of `vertexCount` vertices without colors, `x` for every coordinate
function bigMesh(vertexCount: number, x = 0) {
  const faceCount = vertexCount;
  const data = new Int32Array(5 + faceCount * 3 + vertexCount * 7);
  data.set([1, vertexCount, faceCount, -1, GROUPS]);
  for (let i = 0; i < faceCount * 3; i++) data[5 + i] = i % vertexCount;
  new Float32Array(data.buffer, (5 + faceCount * 3) * 4, vertexCount * 3).fill(x);
  return data;
}

describe('freeing hidden objects', () => {
  it('frees a hidden mesh of more than a MB and its buffers', () => {
    const group = new Group();
    const pools = createResultPools(group, new MeshBasicMaterial());
    pools.update([bigMesh(40_000), plantGeometry(5)]);
    const big = shownMeshes(group)[0];
    const freed = vi.fn();
    big.geometry.addEventListener('dispose', freed);

    pools.update([plantGeometry(5)]);
    expect(freed).toHaveBeenCalled();
    const all = group.children.flatMap((pool) => pool.children);
    expect(all).not.toContain(big);
    expect(all).toHaveLength(1);
  });

  it('keeps small hidden meshes for reuse', () => {
    const group = new Group();
    const pools = createResultPools(group, new MeshBasicMaterial());
    pools.update([plantGeometry(1), plantGeometry(2)]);
    const [, second] = shownMeshes(group);
    pools.update([plantGeometry(1)]);
    expect(second.visible).toBe(false);
    pools.update([plantGeometry(1), plantGeometry(2)]);
    expect(shownMeshes(group)[1]).toBe(second);
  });

  it('keeps a limited number of small hidden meshes and frees the others', () => {
    const { pool, meshes } = setup();
    pool.update(Array.from({ length: 1000 }, () => instances(1)));
    const freed = vi.fn();
    for (const mesh of meshes()) mesh.geometry.addEventListener('dispose', freed);

    pool.update([instances(1), instances(1)]);
    expect(meshes().filter((m) => m.visible)).toHaveLength(2);
    expect(meshes()).toHaveLength(2 + 256);
    expect(freed).toHaveBeenCalledTimes(1000 - 258);

    pool.update(Array.from({ length: 1000 }, () => instances(1)));
    expect(meshes()).toHaveLength(1000);
    expect(meshes().every((m) => m.visible)).toBe(true);
  });

  it('writes a result of the same size into the arrays it has, without freeing them', () => {
    const group = new Group();
    const pools = createResultPools(group, new MeshBasicMaterial());
    pools.update([bigMesh(40_000, 1)]);
    const geometry = shownMeshes(group)[0].geometry;
    const positions = geometry.getAttribute('position').array;
    const freed = vi.fn();
    geometry.addEventListener('dispose', freed);

    pools.update([bigMesh(40_000, 2)]);
    expect(geometry.getAttribute('position').array).toBe(positions);
    expect(positions[0]).toBe(2);
    expect(freed).not.toHaveBeenCalled();

    // other sizes get new arrays, the buffers of the old ones are freed right away
    pools.update([bigMesh(30_000, 3)]);
    expect(freed).toHaveBeenCalled();
    expect(geometry.getAttribute('position').array).not.toBe(positions);
  });
});
