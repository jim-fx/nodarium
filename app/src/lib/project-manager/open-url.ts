import { track } from '#lib/analytics.ts';
import type { RemoteNodeRegistry } from '#lib/node-registry/index.ts';
import type { UrlOptions } from '#lib/url-options.ts';
import { decodeGraph, decodeSource } from '@nodarium/runtime';
import { templates } from '@nodarium/runtime/templates';
import { toast } from '@nodarium/ui';
import type { ProjectManager } from './project-manager.svelte';

async function readTemplate(id: string) {
  const template = templates.find((t) => t.id === id);
  if (!template) throw new Error(`there is no template "${id}"`);
  return { input: await template.load(), title: template.name };
}

async function readSource(data: string, registry: RemoteNodeRegistry) {
  const text = await decodeSource(data);
  // the compiler is only loaded for a link of a text
  const { compileSource, firstError } = await import('#lib/code/compile-source.ts');
  const { compiled, diagnostics } = await compileSource(text, registry);
  if (!compiled.ok) {
    throw new Error(`the text of the link has a mistake, ${firstError(diagnostics)}`);
  }
  return compiled.graph;
}

/**
 * Opens the template or the graph of a link, as File → Import does with a file. A project with
 * the same graph is opened instead of a new one. A link that can't be opened shows a toast with
 * the reason and opens nothing.
 */
export async function openUrlProject(
  pm: ProjectManager,
  { template, graph, source, seed }: UrlOptions,
  registry: RemoteNodeRegistry
): Promise<number | undefined> {
  if (graph === undefined && source === undefined && template === undefined) return;
  const linked = graph !== undefined || source !== undefined;
  try {
    const { input, title } = graph !== undefined
      ? { input: await decodeGraph(graph), title: undefined }
      : source !== undefined
      ? { input: await readSource(source, registry), title: undefined }
      : await readTemplate(template!);
    const { id } = await pm.importGraph(input, {
      title,
      fallbackTitle: 'Linked graph',
      settings: seed === undefined ? undefined : { seed },
      reuse: true
    });
    if (!linked) track('template-open', { template: template!, source: 'url' });
    else track('share-link', { action: 'open', ok: true });
    return id;
  } catch (error) {
    if (!linked) track('template-open', { template: 'unknown', source: 'url' });
    else track('share-link', { action: 'open', ok: false });
    const message = error instanceof Error ? error.message : String(error);
    toast(`Opening the link failed: ${message}`, 'error', 8000);
  }
}
