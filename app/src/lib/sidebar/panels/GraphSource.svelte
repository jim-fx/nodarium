<script lang="ts">
  import type { NodeRef } from '#lib/code/text-graph.ts';
  import type { Graph } from '#lib/types.ts';
  import type { NodeRegistry } from '@nodarium/runtime';
  import { JsonViewer, Spinner, Tabs } from '@nodarium/ui';

  const { graph, registry, onchange, selected, onselect }: {
    graph?: Graph;
    registry: NodeRegistry;
    /** the Code tab changed the graph into this one */
    onchange?: (graph: Graph) => void;
    /** the active node of the editor */
    selected?: NodeRef;
    /** the cursor of the Code tab was moved onto the text of this node */
    onselect?: (node: NodeRef) => void;
  } = $props();

  let tab = $state<'Code' | 'JSON'>('Code');

  const data = $derived(
    graph
      ? {
        ...graph,
        nodes: graph.nodes.map((n: object) => ({ ...n, state: undefined }))
      }
      : null
  );
</script>

<div class="flex flex-col p-2 gap-2">
  <Tabs tabs={['Code', 'JSON']} bind:value={tab} label="Graph source" />
  {#if !graph}
    <span class="font-mono text-xs text-neutral-500">No graph loaded</span>
  {:else if tab === 'Code'}
    <div class="rounded-[2px] outline-1 outline-outline overflow-hidden">
      {#await import('#lib/code/CodeEditor.svelte')}
        <div class="p-4"><Spinner /></div>
      {:then { default: CodeEditor }}
        <CodeEditor {graph} {registry} {onchange} {selected} {onselect} />
      {/await}
    </div>
  {:else}
    <div class="overflow-auto">
      <JsonViewer value={data} path="graph" />
    </div>
  {/if}
</div>
