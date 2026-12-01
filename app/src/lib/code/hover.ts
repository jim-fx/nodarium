import { hoverTooltip } from '@codemirror/view';
import { getOutputType, type NodeDefinition, type NodeOutput } from '@nodarium/runtime';
import { describeAngles } from '@nodarium/ui';
import { helpAt, shortName } from './source-context';

function formatOutput(output: NodeOutput) {
  const type = getOutputType(output);
  return typeof output !== 'string' && output.label ? `${output.label} (${type})` : type;
}

function element(tag: string, className: string, text: string) {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

/** The text of the help view of the editor, for the node or input under the pointer */
export function nodscriptHover(definitions: () => NodeDefinition[]) {
  return hoverTooltip((view, pos) => {
    const help = helpAt(view.state.doc.toString(), pos, definitions());
    if (!help) return null;
    const { node, input } = help;
    return {
      pos: help.from,
      end: help.to,
      above: true,
      create() {
        const dom = element('div', 'max-w-[250px] p-3 text-xs', '');
        dom.append(
          element(
            'p',
            'm-0 mb-2 opacity-40',
            input ? `${shortName(node.id)} > ${input}` : shortName(node.id)
          )
        );
        const description = input
          ? node.inputs?.[input]?.description || input
          : node.meta?.description;
        if (description) dom.append(element('div', 'mb-2', describeAngles(description)));
        if (!input) {
          dom.append(
            element(
              'div',
              'opacity-70',
              `-> ${node.outputs?.map(formatOutput).join(', ') || 'nothing'}`
            )
          );
        }
        return { dom };
      }
    };
  });
}
