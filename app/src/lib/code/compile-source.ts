import type { RemoteNodeRegistry } from '#lib/node-registry/index.ts';
import { type Compiled, compileGraph, type Diagnostic, lineColumn } from '@nodarium/lang';
import { INTERNAL_PREFIX, type NodeDefinition } from '@nodarium/runtime';

/** A mistake of a text, with the line and column it starts at, both counted from 1 */
export type SourceDiagnostic = Omit<Diagnostic, 'span'> & {
  line: number;
  column: number;
  /** the offsets of the range it is about */
  from: number;
  to: number;
};

export function sourceDiagnostics(text: string, compiled: Compiled): SourceDiagnostic[] {
  return compiled.diagnostics.map(({ span, ...diagnostic }) => ({
    ...diagnostic,
    ...lineColumn(text, span.start),
    from: span.start,
    to: span.end
  }));
}

/**
 * The nodes a text can name. The registry of the app also has the group instance, whose name
 * `instance` would make `plantarium.instance` the only way to write the instance node; a text
 * writes a group call with the name of the group.
 */
export function definitionMap(definitions: NodeDefinition[]) {
  return new Map(
    definitions.filter((d) => !d.id.startsWith(INTERNAL_PREFIX)).map((d) => [d.id as string, d])
  );
}

/** Compiles a text against every node of the registry, the text may name any of them */
export async function compileSource(text: string, registry: RemoteNodeRegistry) {
  await registry.loadAllDefinitions();
  const compiled = compileGraph(text, definitionMap(registry.getAllNodes()));
  return { compiled, diagnostics: sourceDiagnostics(text, compiled) };
}

/** `3:14 unknown-input: …`, the first error of a text that doesn't compile */
export function firstError(diagnostics: SourceDiagnostic[]) {
  const error = diagnostics.find((d) => d.severity === 'error');
  return error && `${error.line}:${error.column} ${error.code}: ${error.message}`;
}
