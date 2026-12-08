import type { NodeInput } from '@nodarium/types';
import { encodeFloat } from '@nodarium/utils';

/**
 * The id a node writes into the paths it makes, so every path knows which node made it.
 * Node ids can be larger than 32 bits (nodes of a group instance), the wasm side reads an i32.
 */
export function toCreatorId(nodeId: number): number {
  return (nodeId | 0) ^ (Math.floor(nodeId / 2 ** 32) | 0);
}

export function getValue(input: NodeInput, value?: unknown) {
  if (value === undefined && 'value' in input) {
    value = input.value;
  }

  if (input.type === 'float') {
    return encodeFloat(value as number);
  }

  if (input.type === 'select' && typeof value !== 'number') {
    const index = input.options?.indexOf(value as string);
    if (index === undefined || index < 0) {
      // Default to the first option
      return 0;
    }
    return index;
  }

  if (Array.isArray(value)) {
    if (input.type === 'vec3' || input.type === 'shape' || input.type === 'curve') {
      return [
        0,
        value.length + 1,
        ...value.map((v) => encodeFloat(v)),
        1,
        1
      ] as number[];
    }
    return [0, value.length + 1, ...value, 1, 1] as number[];
  }

  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }

  if (typeof value === 'number') {
    return value;
  }

  if (value instanceof Int32Array) {
    return value;
  }

  // an unconnected input without a default, like the geometry of the output node
  if (value === undefined) {
    return [0, 1, 1, 1];
  }

  throw new Error(`Unknown input type ${input.type}`);
}
