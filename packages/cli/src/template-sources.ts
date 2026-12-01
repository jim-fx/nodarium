import { printGraph } from '@nodarium/lang';
import type { NodeDefinition } from '@nodarium/runtime';
import { FileNodeRegistry, listNodes } from '@nodarium/runtime/node';
import { templates, unlistedTemplates } from '@nodarium/runtime/templates';
import { fileURLToPath } from 'node:url';

export const SOURCE_DIR = fileURLToPath(
  new URL('../../runtime/templates/source/', import.meta.url)
);

export const PRINT_TEMPLATES = 'pnpm -C packages/cli print-templates';

const NODES_DIR = fileURLToPath(new URL('../../../app/static/nodes', import.meta.url));

export async function appNodes() {
  const nodes = await listNodes(NODES_DIR, new FileNodeRegistry(NODES_DIR));
  return new Map<string, NodeDefinition>(nodes.map((node) => [node.id, node]));
}

/** `<id>.nds` of every template, as `nodarium print <id>` prints it */
export async function templateSources(definitions: Map<string, NodeDefinition>) {
  const sources = new Map<string, string>();
  for (const template of [...templates, ...unlistedTemplates]) {
    sources.set(`${template.id}.nds`, printGraph(await template.load(), definitions));
  }
  return sources;
}
