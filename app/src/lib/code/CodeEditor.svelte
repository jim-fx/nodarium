<script lang="ts">
  import type { EditorView } from '@codemirror/view';
  import { PrintError, printGraph } from '@nodarium/lang';
  import type { Graph, NodeDefinition, NodeRegistry } from '@nodarium/runtime';
  import { untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import { createEditor, replaceText } from './editor';

  const { graph, registry }: { graph: Graph; registry: NodeRegistry } = $props();

  function definitions(): NodeDefinition[] {
    return [...new Map(registry.getAllNodes().map((d) => [d.id, d])).values()];
  }

  let clientWidth = $state(0);
  // Fira Code at 12px is 7.2px a character, the gutters and the padding take about 64px
  const width = $derived(
    clientWidth ? Math.max(40, Math.floor((clientWidth - 64) / 7.2)) : undefined
  );

  const printed = $derived.by(() => {
    try {
      const nodes = new Map(definitions().map((d) => [d.id, d]));
      return { text: printGraph(graph, nodes, { width }) };
    } catch (error) {
      if (error instanceof PrintError) return { error: error.message };
      throw error;
    }
  });

  let view: EditorView | undefined;

  const editor: Attachment<HTMLElement> = (element) => {
    view = createEditor(element, untrack(() => printed.text ?? ''), definitions);
    return () => {
      view?.destroy();
      view = undefined;
    };
  };

  $effect(() => {
    const text = printed.text;
    if (view && text !== undefined) replaceText(view, text);
  });
</script>

{#if printed.error !== undefined}
  <p class="m-0 p-4 font-mono text-xs text-text/70">{printed.error}</p>
{:else}
  <div bind:clientWidth {@attach editor}></div>
{/if}
