import { callName, nodeSignature, nodeSignatureLine } from '@nodarium/lang';
import {
  firstSentence,
  groupBySystem,
  type NodeDefinition,
  nodeSystem,
  SYSTEMS
} from '@nodarium/runtime/node';

/**
 * The nodes under a heading per system, each as a call of Nodscript on one line, below it its id
 * and the first sentence of its description. `all` are the nodes the names are made unique among.
 */
export function nodeListText(nodes: NodeDefinition[], all: Iterable<NodeDefinition>) {
  const every = [...all];
  return groupBySystem(nodes)
    .map(([system, group]) => {
      const heading = SYSTEMS[system] ? `# ${system}: ${SYSTEMS[system]}` : `# ${system}`;
      const lines = group.map((node) => {
        const description = node.meta?.description;
        const about = description ? `${node.id}: ${firstSentence(description)}` : node.id;
        return `${nodeSignatureLine(node, callName(node, every))}\n  ${about}`;
      });
      return [heading, ...lines].join('\n');
    })
    .join('\n\n');
}

/** Nodes with every input and its description, in the syntax of the parameters of a group */
export function nodesText(nodes: NodeDefinition[], all: Iterable<NodeDefinition>) {
  const every = [...all];
  return nodes.map((node) => nodeSignature(node, callName(node, every))).join('\n\n');
}

/** A node in `nodes --json`: its definition, its system and its signature in Nodscript */
export function nodeJson(node: NodeDefinition, all: Iterable<NodeDefinition>) {
  const name = callName(node, all);
  return { ...node, system: nodeSystem(node.id), name, signature: nodeSignatureLine(node, name) };
}
