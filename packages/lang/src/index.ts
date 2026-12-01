import {
  CURRENT_GRAPH_VERSION,
  type Graph,
  migrateGraph,
  type NodeDefinition,
  validateGraph
} from '@nodarium/runtime';
import type { Program } from './ast';
import type { Diagnostic, Span } from './diagnostics';
import { lower } from './lower';
import { parse } from './parser';

export {
  type Diagnostic,
  type DiagnosticCode,
  formatDiagnostic,
  lineColumn,
  type Span
} from './diagnostics';
export {
  compareFingerprints,
  type Fingerprint,
  fingerprint,
  groupLines,
  nodeLines
} from './fingerprint';
export { formatNumber, formatProgram, formatSource, type Formatted } from './format';
export { parse };
export { PrintError, printGraph, type PrintOptions } from './print';
export { callName, nodeSignature, nodeSignatureLine } from './signature';

export type Compiled = {
  /** the graph, also when the text has errors: what could be compiled of it */
  graph: Graph;
  diagnostics: Diagnostic[];
  /** the text each node came from */
  sourceMap: Map<number, Span>;
  /** the name path of each node, which its id is made of */
  paths: Map<number, string>;
  /** no diagnostic is an error */
  ok: boolean;
};

/**
 * A message of validateGraph about a compiled graph with the names of the text: `gravity (t)`
 * for `gravity#45111267`, the ids are nowhere in the text
 */
export function withNames(message: string, paths: Map<number, string>) {
  return message.replace(/\b([a-z_0-9]+)#([0-9]+)/g, (whole, name: string, id: string) => {
    const path = paths.get(Number(id));
    return path === undefined ? whole : `${name} (${path})`;
  });
}

/** Whether a text is a graph written in the language rather than JSON: it starts with `nodarium` */
export function isGraphText(text: string) {
  return /^(?:\s|\/\/[^\n]*\n)*nodarium\s+[0-9]/.test(text);
}

/**
 * Compiles the text of a graph against the definitions of the nodes. Mistakes of the text come
 * with the range they are about, those `validateGraph` finds in the graph with the range of the
 * node they are about.
 */
export function compileGraph(
  text: string,
  definitions: Map<string, NodeDefinition>,
  { validate = true } = {}
): Compiled {
  const diagnostics: Diagnostic[] = [];
  const program: Program = parse(text, diagnostics);
  const lowered = lower(program, [...definitions.values()], diagnostics);
  const { sourceMap, paths } = lowered;
  let graph = lowered.graph;
  // a text of an older version is that graph, the migrations turn it into one of today
  if ((graph.version ?? CURRENT_GRAPH_VERSION) < CURRENT_GRAPH_VERSION) {
    try {
      graph = migrateGraph(graph);
    } catch (error) {
      diagnostics.push({
        severity: 'error',
        code: 'version',
        message: `the migration from version ${graph.version} failed: ${(error as Error).message}`,
        span: program.version?.span ?? { start: 0, end: 0 }
      });
    }
  }
  // the graph says more about the mistakes of the text only once the text has none of its own
  if (validate && !diagnostics.some((d) => d.severity === 'error')) {
    for (const issue of validateGraph(graph, definitions)) {
      const span = (issue.nodeId !== undefined && sourceMap.get(issue.nodeId))
        || (issue.edge && sourceMap.get(issue.edge[2]))
        || { start: 0, end: 0 };
      diagnostics.push({
        severity: issue.severity,
        code: issue.code,
        message: withNames(issue.message, paths),
        span,
        ...(issue.suggestion && { suggestion: issue.suggestion })
      });
    }
  }
  return {
    graph,
    diagnostics,
    sourceMap,
    paths,
    ok: !diagnostics.some((d) => d.severity === 'error')
  };
}
