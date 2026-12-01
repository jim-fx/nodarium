import type { NodeDefinition } from '@nodarium/types';
import { readdirSync, readFileSync } from 'node:fs';

/** The definitions of every node of the repository, read from their definition.json */
export function allDefinitions() {
  const root = new URL('../../../../nodes/max/', import.meta.url);
  const definitions = new Map<string, NodeDefinition>();
  for (const collection of readdirSync(root)) {
    for (const node of readdirSync(new URL(`${collection}/`, root))) {
      const url = new URL(`${collection}/${node}/src/definition.json`, root);
      try {
        const definition = JSON.parse(readFileSync(url, 'utf8')) as NodeDefinition;
        if (typeof definition.id === 'string') definitions.set(definition.id, definition);
      } catch {
        // a folder without a node
      }
    }
  }
  return definitions;
}
