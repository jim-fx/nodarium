import type { NodeDefinition } from '@nodarium/runtime';
import { describe, expect, it } from 'vitest';
import { callName, nodeSignature, nodeSignatureLine } from './signature';

const instance = {
  id: 'max/plantarium/instance',
  inputs: {
    plant: { type: 'path' },
    geometry: { type: 'geometry', accepts: ['path'] },
    amount: { type: 'integer', value: 10, min: 1, max: 100, description: 'How many' },
    length: { type: 'float', value: 0.12, min: 0, max: 2, unit: 'm' },
    angle: { type: 'float', value: 0.7854, unit: 'rad', hidden: true },
    face: { type: 'select', options: ['up', 'path'], internal: true },
    seed: { type: 'seed' }
  },
  outputs: ['path']
} as unknown as NodeDefinition;

describe('signatures', () => {
  it('writes a node on one line as a call, without the inputs the editor hides', () => {
    expect(nodeSignatureLine(instance, 'instance')).toBe(
      'instance(plant: path, geometry: geometry | path, amount: integer = 10, length: float = 12cm, '
        + 'face: up | path = up, seed: seed, …) -> path'
    );
  });

  it('writes every input like the parameters of a group, with ranges and notes', () => {
    expect(nodeSignature(instance, 'instance')).toBe(
      [
        '// max/plantarium/instance',
        'instance(',
        '  plant: path,',
        '  geometry: geometry | path,',
        '  // How many',
        '  amount: integer = 10 in 1..100,',
        '  length: float = 12cm in 0..2m,',
        '  angle: float = 45deg, // hidden',
        '  face: up | path = up, // not linkable',
        '  seed: seed,',
        ') -> path'
      ].join('\n')
    );
  });

  it('names a node with its collection when another collection has the name', () => {
    const join = (id: string) => ({ id, inputs: {}, outputs: [] }) as unknown as NodeDefinition;
    const nodes = [join('max/plantarium/join'), join('max/myzel/join'), instance];
    expect(callName(nodes[0], nodes)).toBe('plantarium.join');
    expect(callName(instance, nodes)).toBe('instance');
    const blooms = [join('max/vj/fx/bloom'), join('max/vj/glow/bloom'), join('max/vj/fx/blur')];
    expect(callName(blooms[0], blooms)).toBe('vj.fx.bloom');
    expect(callName(blooms[2], blooms)).toBe('blur');
    const stipe = {
      id: 'max/myzel/stipe',
      outputs: [{ type: 'path', label: 'Stipe' }, { type: 'path', label: 'Gill strands' }]
    } as unknown as NodeDefinition;
    expect(nodeSignatureLine(stipe, 'stipe')).toBe('stipe() -> (stipe: path, gill_strands: path)');
  });
});
