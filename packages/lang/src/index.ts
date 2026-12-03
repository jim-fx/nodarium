import {
  CURRENT_GRAPH_VERSION,
  type Graph,
  migrateGraph,
  type NodeDefinition,
  type NodeInput,
  validateGraph
} from '@nodarium/runtime';
import type { Program } from './ast';
import type { Diagnostic, Span } from './diagnostics';
import { inputLiteral, lower } from './lower';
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
export { groupName, PrintError, printGraph, type PrintOptions } from './print';
export { callName, nodeSignature, nodeSignatureLine } from './signature';

export type Compiled = {
  /** the graph, also when the text has errors: what could be compiled of it */
  graph: Graph;
  diagnostics: Diagnostic[];
  /** the text each node came from */
  sourceMap: Map<number, Span>;
  /** the name path of each node, which its id is made of */
  paths: Map<number, string>;
  /**
   * The text of the value of every input written in the call of a node, like `4cm` of
   * `stem(length: 4cm)` or `random_int(1, 8)` of `amount: random_int(1, 8)`, and of the operands
   * of `a * b`; not the value piped in with `|>`, nor the inputs left at their default
   */
  inputSpans: Map<number, Map<string, Span>>;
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

/**
 * The value of an input written as a literal of the text, `10cm` for a length or `45deg` for an
 * angle (docs/LANGUAGE.md). Gives the mistakes of the text for one that doesn't fit the input.
 */
export function literalValue(
  text: string,
  node: { type: string; key: string; input: NodeInput },
  definitions: Map<string, NodeDefinition>
): { value: unknown; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const prefix = 'let value = ';
  const program = parse(`${prefix}${text}\n`, diagnostics);
  const statement = program.statements[0];
  if (
    !diagnostics.length && program.statements.length === 1 && statement.kind === 'let'
  ) {
    const value = inputLiteral(statement.value, node, [...definitions.values()], diagnostics);
    if (!diagnostics.length) return { value, diagnostics };
  } else if (!diagnostics.length) {
    diagnostics.push({
      severity: 'error',
      code: 'syntax',
      message: `${text} is not one value`,
      span: { start: 0, end: text.length }
    });
  }
  const shift = (offset: number) => Math.max(0, offset - prefix.length);
  return {
    value: undefined,
    diagnostics: diagnostics.map((d) => ({
      ...d,
      span: { start: shift(d.span.start), end: shift(d.span.end) }
    }))
  };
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
  const { sourceMap, paths, inputSpans } = lowered;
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
    inputSpans,
    ok: !diagnostics.some((d) => d.severity === 'error')
  };
}
