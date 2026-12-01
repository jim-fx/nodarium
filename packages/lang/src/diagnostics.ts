import type { GraphIssueCode } from '@nodarium/runtime';

/** A range of the text, offsets of its first character and of the character after it */
export type Span = { start: number; end: number };

export type DiagnosticCode =
  | 'syntax'
  | 'unknown-name'
  | 'unknown-node'
  | 'ambiguous-node'
  | 'unknown-input'
  | 'argument-twice'
  | 'too-many-arguments'
  | 'missing-argument'
  | 'wrong-type'
  | 'wrong-unit'
  | 'not-linkable'
  | 'no-pipe-input'
  | 'duplicate-binding'
  | 'cycle'
  | 'unknown-output'
  | 'return'
  | 'version';

/** A mistake in the text, with the range it is about */
export type Diagnostic = {
  severity: 'error' | 'warning';
  /** a mistake of the text, or one validateGraph found in the graph it compiles to */
  code: DiagnosticCode | GraphIssueCode;
  message: string;
  span: Span;
  /** text to write instead */
  suggestion?: string;
};

/** Line and column of an offset, both counted from 1 */
export function lineColumn(text: string, offset: number) {
  let line = 1;
  let start = 0;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === '\n') {
      line++;
      start = i + 1;
    }
  }
  return { line, column: offset - start + 1 };
}

/** `fern.nds:12:5: error unknown-input: …`, one line per diagnostic */
export function formatDiagnostic(name: string, text: string, diagnostic: Diagnostic) {
  const { line, column } = lineColumn(text, diagnostic.span.start);
  return `${name}:${line}:${column}: ${diagnostic.severity} ${diagnostic.code}: ${diagnostic.message}`;
}

/** Edits from one name to the other, swapping two neighbouring letters counts as one */
export function editDistance(a: string, b: string) {
  const d = Array.from(
    { length: a.length + 1 },
    (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(
        d[i - 1][j] + 1,
        d[i][j - 1] + 1,
        d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

/** The candidate closest to `name`, none when all differ in more than a third */
export function closest(name: string, candidates: Iterable<string>) {
  let best: string | undefined;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    const distance = editDistance(name.toLowerCase(), candidate.toLowerCase());
    const limit = Math.max(2, Math.floor(Math.max(name.length, candidate.length) / 3));
    if (distance <= limit && distance < bestDistance) [best, bestDistance] = [candidate, distance];
  }
  return best;
}

/** `, did you mean "x"?` or nothing */
export function didYouMean(name: string, candidates: Iterable<string>) {
  const found = closest(name, candidates);
  return found === undefined ? '' : `, did you mean "${found}"?`;
}
