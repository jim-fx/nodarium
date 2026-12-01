import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { type Diagnostic, linter, lintGutter } from '@codemirror/lint';
import { EditorState, StateEffect, StateField } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  drawSelection,
  EditorView,
  highlightActiveLine,
  keymap,
  lineNumbers,
  tooltips
} from '@codemirror/view';
import { type Compiled, compileGraph, type DiagnosticCode, type Span } from '@nodarium/lang';
import type { NodeDefinition } from '@nodarium/runtime';
import { nodscriptCompletion } from './completion';
import { nodscriptHover } from './hover';
import { nodscript, nodscriptHighlight } from './nodscript-language';

// a suggestion of these replaces the range; those of validateGraph name a node or input of the JSON
const TEXT_CODES = new Set<string>(
  [
    'unknown-node',
    'ambiguous-node',
    'unknown-input',
    'unknown-output',
    'unknown-name',
    'version'
  ] satisfies DiagnosticCode[]
);

/** The mistakes `compileGraph` finds in the text */
export function diagnosticsOf(text: string, definitions: NodeDefinition[]): Diagnostic[] {
  return diagnosticsOfCompiled(
    text,
    compileGraph(text, new Map(definitions.map((d) => [d.id, d])))
  );
}

function diagnosticsOfCompiled(text: string, compiled: Compiled): Diagnostic[] {
  return compiled.diagnostics.map((d) => {
    const from = Math.min(d.span.start, text.length);
    return {
      from,
      to: Math.max(from, Math.min(d.span.end, text.length)),
      severity: d.severity,
      source: d.code,
      message: d.message,
      actions: d.suggestion === undefined || !TEXT_CODES.has(d.code) ? [] : [{
        name: d.suggestion,
        apply: (view: EditorView, from: number, to: number) => {
          view.dispatch({ changes: { from, to, insert: d.suggestion } });
        }
      }]
    };
  });
}

const theme = EditorView.theme({
  '&': {
    fontSize: '12px',
    backgroundColor: 'var(--color-layer-1)',
    color: 'var(--color-text)'
  },
  '.cm-scroller': { fontFamily: 'var(--font-family)', lineHeight: '1.6' },
  '.cm-content': { caretColor: 'var(--color-text)' },
  '&.cm-focused': { outline: 'none' },
  '&.cm-focused .cm-cursor': { borderLeftColor: 'var(--color-text)' },
  '.cm-gutters': {
    backgroundColor: 'var(--color-layer-1)',
    color: 'color-mix(in srgb, var(--color-text) 30%, transparent)',
    borderRight: '1px solid var(--color-outline)'
  },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--color-layer-2)' },
  '.cm-node-span': {
    backgroundColor: 'color-mix(in srgb, var(--color-selected) 25%, transparent)',
    borderRadius: '2px'
  },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--color-layer-3)'
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--color-layer-1)',
    color: 'var(--color-text)',
    border: '1px solid var(--color-outline)',
    borderRadius: '5px'
  },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--color-layer-2)',
    color: 'var(--color-active)'
  },
  '.cm-completionDetail': { opacity: '0.5', marginLeft: '1em', fontStyle: 'normal' },
  '.cm-diagnostic': { padding: '4px 8px' },
  '.cm-diagnostic-error': { borderLeftColor: 'var(--color-error)' },
  '.cm-diagnosticAction': {
    backgroundColor: 'var(--color-layer-2)',
    color: 'var(--color-text)',
    borderRadius: '2px'
  }
}, { dark: true });

/**
 * `oncompile` gets every compile of the text, 300 ms after the typing stopped, also those of a
 * text set with `replaceText`
 */
export function createEditor(
  parent: HTMLElement,
  text: string,
  definitions: () => NodeDefinition[],
  oncompile?: (text: string, compiled: Compiled) => void,
  oncursor?: (offset: number) => void
) {
  return new EditorView({
    parent,
    state: EditorState.create({
      doc: text,
      extensions: [
        lineNumbers(),
        // the sidebar scrolls and would cut off a tooltip at its edge
        tooltips({ parent: document.body }),
        history(),
        drawSelection(),
        highlightActiveLine(),
        bracketMatching(),
        closeBrackets(),
        StreamLanguage.define(nodscript),
        syntaxHighlighting(nodscriptHighlight),
        autocompletion({ override: [nodscriptCompletion(definitions)], icons: false }),
        nodscriptHover(definitions),
        linter((view) => {
          const text = view.state.doc.toString();
          const compiled = compileGraph(text, new Map(definitions().map((d) => [d.id, d])));
          oncompile?.(text, compiled);
          return diagnosticsOfCompiled(text, compiled);
        }, { delay: 300 }),
        lintGutter(),
        keymap.of([
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...historyKeymap,
          ...completionKeymap,
          indentWithTab
        ]),
        nodeSpan,
        EditorView.updateListener.of((update) => {
          // only a cursor the user moved, one moved to the node of the editor would select it
          if (!update.transactions.some((tr) => tr.isUserEvent('select'))) return;
          oncursor?.(update.state.selection.main.head);
        }),
        theme
      ]
    })
  });
}

const setNodeSpan = StateEffect.define<Span | undefined>();

const nodeSpanMark = Decoration.mark({ class: 'cm-node-span' });

/** The range of the node selected in the editor, marked in the text */
const nodeSpan = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    marks = marks.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setNodeSpan)) continue;
      const span = effect.value;
      marks = span && span.end > span.start
        ? Decoration.set([nodeSpanMark.range(span.start, span.end)])
        : Decoration.none;
    }
    return marks;
  },
  provide: (field) => EditorView.decorations.from(field)
});

/**
 * Marks the range of a node, and with `moveCursor` puts the cursor at its start and scrolls it
 * into view. Neither is a user event, `oncursor` doesn't hear of it.
 */
export function showNodeSpan(view: EditorView, span: Span | undefined, moveCursor: boolean) {
  const length = view.state.doc.length;
  const inside = span && span.end <= length ? span : undefined;
  view.dispatch({
    effects: [
      setNodeSpan.of(inside),
      ...(inside && moveCursor ? [EditorView.scrollIntoView(inside.start, { y: 'center' })] : [])
    ],
    ...(inside && moveCursor && { selection: { anchor: inside.start } })
  });
}

/** Replaces the whole text, as one change the history of the editor keeps */
export function replaceText(view: EditorView, text: string) {
  if (view.state.doc.toString() === text) return;
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
}
