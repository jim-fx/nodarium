<script lang="ts">
  import type { EditorView } from '@codemirror/view';
  import { type Compiled, PrintError, printGraph } from '@nodarium/lang';
  import type { Graph, NodeDefinition, NodeRegistry } from '@nodarium/runtime';
  import { untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import { createEditor, replaceText } from './editor';
  import { bindingNames, graphKey, indexOfText, mergeCompiled, type TextIndex } from './text-graph';

  const { graph, registry, onchange }: {
    graph: Graph;
    registry: NodeRegistry;
    /** a valid text changed the graph into this one */
    onchange?: (graph: Graph) => void;
  } = $props();

  function definitions(): NodeDefinition[] {
    return [...new Map(registry.getAllNodes().map((d) => [d.id, d])).values()];
  }

  function definitionMap() {
    return new Map(definitions().map((d) => [d.id, d]));
  }

  let clientWidth = $state(0);
  // Fira Code at 12px is 7.2px a character, the gutters and the padding take about 64px
  const width = $derived(
    clientWidth ? Math.max(40, Math.floor((clientWidth - 64) / 7.2)) : undefined
  );

  let printError = $state<string>();
  let view: EditorView | undefined;

  /** The text the graph stands for, printed or typed, and the key of that graph */
  let source = { text: '', key: '', width: undefined as number | undefined, printed: true };
  let index: TextIndex | undefined;

  /** Prints the graph again, unless the text has edits not applied or already says the same */
  function sync(graph: Graph, width: number | undefined) {
    if (view && view.state.doc.toString() !== source.text) return;
    const map = definitionMap();
    const key = graphKey(graph, map);
    if (key === source.key && (!source.printed || width === source.width)) return;
    let text: string;
    try {
      text = printGraph(graph, map, { width, names: index && bindingNames(index) });
    } catch (error) {
      if (!(error instanceof PrintError)) throw error;
      printError = error.message;
      source = { text: '', key: '', width, printed: true };
      return;
    }
    printError = undefined;
    index = indexOfText(graph, text, map);
    source = { text, key, width, printed: true };
    if (view) replaceText(view, text);
  }

  function oncompile(text: string, compiled: Compiled) {
    if (text === source.text || !compiled.ok || !index) return;
    const map = definitionMap();
    const current = untrack(() => graph);
    const merged = mergeCompiled(current, compiled, index, map);
    index = merged.index;
    const key = graphKey(merged.graph, map);
    if (key !== graphKey(current, map)) onchange?.(merged.graph);
    // the graph the editor made of it, which may differ in what the text doesn't hold
    source = { text, key: graphKey(untrack(() => graph), map), width, printed: false };
  }

  $effect(() => {
    const current = graph;
    const w = width;
    untrack(() => sync(current, w));
  });

  const editor: Attachment<HTMLElement> = (element) => {
    view = createEditor(element, source.text, definitions, oncompile);
    return () => {
      view?.destroy();
      view = undefined;
    };
  };
</script>

{#if printError !== undefined}
  <p class="m-0 p-4 font-mono text-xs text-text/70">{printError}</p>
{:else}
  <div bind:clientWidth {@attach editor}></div>
{/if}
