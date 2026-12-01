import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compileGraph } from './index';
import { allDefinitions } from './lang-test-utils';
import { lex } from './lexer';

const definitions = allDefinitions();
const sources = ['fern.nds', 'daisy.nds'].map((name) =>
  readFileSync(new URL(`../examples/${name}`, import.meta.url), 'utf8')
);
const PIECES = [
  '(',
  ')',
  '{',
  '}',
  '[',
  ']',
  ',',
  ':',
  '.',
  '|>',
  '-',
  '*',
  'let',
  'frame',
  '#12',
  '"',
  '//',
  '\n',
  'x',
  '1cm',
  'path',
  'alpha'
];

/** A small seeded generator, so a failing case can be found again */
function random(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

describe('compileGraph on broken text', () => {
  it('never throws, every mistake becomes a diagnostic', () => {
    for (let run = 0; run < 200; run++) {
      const next = random(run + 1);
      const text = sources[run % sources.length];
      const tokens = lex(text, []).filter((t) => t.kind !== 'eof');
      let mutated = text;
      for (let edit = 0; edit < 1 + Math.floor(next() * 4); edit++) {
        const token = tokens[Math.floor(next() * tokens.length)];
        const piece = PIECES[Math.floor(next() * PIECES.length)];
        const kind = Math.floor(next() * 3);
        const { start, end } = token.span;
        if (start > mutated.length) continue;
        mutated = kind === 0
          ? mutated.slice(0, start) + mutated.slice(end)
          : kind === 1
          ? mutated.slice(0, start) + piece + mutated.slice(end)
          : mutated.slice(0, start) + piece + mutated.slice(start);
      }
      let compiled;
      try {
        compiled = compileGraph(mutated, definitions);
      } catch (error) {
        throw new Error(`run ${run} threw ${error}\n${mutated}`);
      }
      for (const d of compiled.diagnostics) {
        expect(d.span.start).toBeLessThanOrEqual(mutated.length);
      }
    }
  });
});
