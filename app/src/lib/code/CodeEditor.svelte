<script lang="ts">
  import type { EditorView } from '@codemirror/view';
  import { type Compiled, PrintError, printGraph } from '@nodarium/lang';
  import type { Graph, NodeDefinition, NodeRegistry } from '@nodarium/runtime';
  import { untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import { definitionMap as textDefinitions } from './compile-source';
  import { createEditor, replaceText, showNodeSpan } from './editor';
  import {
    bindingNames,
    graphKey,
    indexOfText,
    mergeCompiled,
    nodeAtOffset,
    type NodeRef,
    spanOfNode,
    type TextIndex
  } from './text-graph';

  const { graph, registry, onchange, selected, onselect }: {
    graph: Graph;
    registry: NodeRegistry;
    /** a valid text changed the graph into this one */
    onchange?: (graph: Graph) => void;
    /** the active node of the editor, its range of the text is marked */
    selected?: NodeRef;
    /** the cursor was moved onto the text of this node */
    onselect?: (node: NodeRef) => void;
  } = $props();

  function definitionMap() {
    return textDefinitions(registry.getAllNodes());
  }

  function definitions(): NodeDefinition[] {
    return [...definitionMap().values()];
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
  /** The node the cursor selected last, the editor selecting it doesn't move the cursor back */
  let picked: NodeRef | undefined;

  const same = (a?: NodeRef, b?: NodeRef) => a?.id === b?.id && a?.group === b?.group;

  /** The index, while it is of the text the panel shows */
  function currentIndex() {
    return view && index && view.state.doc.toString() === source.text ? index : undefined;
  }

  function markSelected(moveCursor: boolean) {
    if (!view) return;
    const node = untrack(() => selected);
    const at = currentIndex();
    const span = node && at && spanOfNode(at, node);
    const head = view.state.selection.main.head;
    const onIt = span && span.start <= head && head <= span.end;
    showNodeSpan(view, span, moveCursor && !onIt);
  }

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
    const first = !source.text;
    source = { text, key, width, printed: true };
    if (view) {
      replaceText(view, text);
      markSelected(first);
    }
  }

  function oncompile(text: string, compiled: Compiled) {
    if (text === source.text || !compiled.ok || !index) return;
    const map = definitionMap();
    const current = untrack(() => graph);
    const merged = mergeCompiled(current, compiled, index, map);
    index = merged.index;
    const key = graphKey(merged.graph, map);
    if (key !== graphKey(current, map)) onchange?.(merged.graph);
    // the key of the graph before the edit, on purpose: the graph of the edit comes with another
    // key, so the text is printed again and takes the form a print gives it
    source = { text, key: graphKey(untrack(() => graph), map), width, printed: false };
    markSelected(false);
  }

  function oncursor(offset: number) {
    const at = currentIndex();
    const node = at && nodeAtOffset(at, source.text, offset);
    if (!node || same(node, untrack(() => selected))) return;
    picked = node;
    onselect?.(node);
  }

  $effect(() => {
    const current = graph;
    const w = width;
    untrack(() => sync(current, w));
  });

  $effect(() => {
    const node = selected;
    untrack(() => {
      markSelected(!same(node, picked));
      picked = undefined;
    });
  });

  const editor: Attachment<HTMLElement> = (element) => {
    view = createEditor(element, source.text, definitions, oncompile, oncursor);
    markSelected(true);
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
