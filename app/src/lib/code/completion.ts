import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import { getOutputType, type NodeDefinition } from '@nodarium/runtime';
import { bindingNames, nodeNames, nodeOfName, sourceContext } from './source-context';

const STATEMENT_KEYWORDS = ['let', 'frame', 'meta', 'settings'];
const VALUES = ['true', 'false', 'pi', 'tau', 'golden', 'time', 'alpha', 'path'];

function firstSentence(text: string | undefined) {
  return text?.match(/^.*?[.!?](?=\s|$)/s)?.[0] ?? text;
}

function nodeCompletion(name: string, definition: NodeDefinition): Completion {
  return {
    label: name,
    type: 'function',
    detail: definition.outputs?.map(getOutputType).join(', '),
    info: firstSentence(definition.meta?.description)
  };
}

/**
 * Completes the names of nodes, and the inputs of the node whose call an argument starts in.
 * `definitions` is read on every completion, so nodes the registry loads later are offered too.
 */
export function nodscriptCompletion(definitions: () => NodeDefinition[]) {
  return (context: CompletionContext): CompletionResult | null => {
    const word = context.matchBefore(/[A-Za-z_][A-Za-z0-9_.]*/);
    if (!word && !context.explicit) return null;
    const from = word?.from ?? context.pos;
    const text = context.state.doc.toString();
    const where = sourceContext(text, from);
    if (where.inert) return null;
    if (text[from - 1] === '.' || /[0-9]/.test(text[from - 1] ?? '')) return null;

    const nodes = definitions();
    const options: Completion[] = [];
    if (where.argumentStart && where.callee) {
      const callee = nodeOfName(nodes, where.callee);
      for (const [name, input] of Object.entries(callee?.inputs ?? {})) {
        if (input.internal) continue;
        options.push({
          label: name,
          apply: `${name}: `,
          type: 'property',
          detail: input.type,
          info: input.description,
          boost: 1
        });
      }
    }
    for (const { name, definition } of nodeNames(nodes)) {
      options.push(nodeCompletion(name, definition));
    }
    for (const name of bindingNames(text)) options.push({ label: name, type: 'variable' });
    for (const name of VALUES) options.push({ label: name, type: 'constant' });
    if (where.depth === 0) {
      for (const name of STATEMENT_KEYWORDS) options.push({ label: name, type: 'keyword' });
    } else if (where.inBody) {
      options.push({ label: 'let', type: 'keyword' });
    }
    return { from, options, validFor: /^[A-Za-z0-9_.]*$/ };
  };
}
