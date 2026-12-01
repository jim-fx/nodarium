import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { formatNumber, formatSource } from './format';
import { compileGraph, fingerprint } from './index';
import { allDefinitions } from './lang-test-utils';

const definitions = allDefinitions();

function fmt(text: string, width?: number) {
  const formatted = formatSource(text, { width });
  expect(formatted.ok).toBe(true);
  return formatted.text;
}

const examples = readdirSync(new URL('../examples/', import.meta.url)).filter((f) =>
  f.endsWith('.nds')
);

describe('formatSource', () => {
  it.each(examples)('formats %s once for all, keeping every comment and what it builds', (file) => {
    const text = readFileSync(new URL(`../examples/${file}`, import.meta.url), 'utf8');
    const formatted = fmt(text);
    expect(fmt(formatted)).toBe(formatted);
    const comments = (t: string) => t.split('\n').filter((l) => l.includes('//')).length;
    expect(comments(formatted)).toBe(comments(text));
    expect(fingerprint(compileGraph(formatted, definitions).graph, definitions)).toEqual(
      fingerprint(compileGraph(text, definitions).graph, definitions)
    );
  });

  it('writes a statement on one line when it fits, and breaks it when not', () => {
    expect(fmt('let s=stem( length:40cm,thickness :1cm )|>gravity( )\noutput( to_geometry(s) )'))
      .toBe('let s = stem(length: 40cm, thickness: 1cm) |> gravity()\noutput(to_geometry(s))\n');
    expect(fmt('let s = stem(length: 40cm, thickness: 1cm) |> gravity(strength: 0.3)', 45)).toBe(
      'let s = stem(length: 40cm, thickness: 1cm)\n'
        + '  |> gravity(strength: 0.3)\n'
    );
    expect(fmt('let s = stem(length: random(40cm, 50cm) * time, thickness: 1cm)', 40)).toBe(
      'let s = stem(\n'
        + '  length: random(40cm, 50cm) * time,\n'
        + '  thickness: 1cm,\n'
        + ')\n'
    );
    expect(fmt('let a = random(0.5, 1) * curve([0,0, 1,1]) * time', 30)).toBe(
      'let a = random(0.5, 1)\n'
        + '  * curve([0,0, 1,1])\n'
        + '  * time\n'
    );
  });

  it('keeps the parentheses an expression needs and only those', () => {
    expect(fmt('let a = ((x + y)) * (z * w) - (u - v) - -(t) + (p |> q())')).toBe(
      'let a = (x + y) * (z * w) - (u - v) - -t + (p |> q())\n'
    );
  });

  it('keeps comments on their lines, and breaks a call that holds one', () => {
    const text = [
      '// a fern',
      'nodarium 19',
      '',
      '',
      'let s = stem(',
      '  // the length',
      '  length: 40cm, // in cm',
      '  thickness: random(1cm, // a comment inside',
      '    2cm),',
      ')',
      '  // the bend',
      '  |> gravity()',
      'output(to_geometry(s)) // the end'
    ].join('\n');
    expect(fmt(text)).toBe([
      '// a fern',
      'nodarium 19',
      '',
      'let s = stem(',
      '  // the length',
      '  length: 40cm, // in cm',
      '  thickness: random(',
      '    1cm, // a comment inside',
      '    2cm,',
      '  ),',
      ')',
      '  // the bend',
      '  |> gravity()',
      'output(to_geometry(s)) // the end',
      ''
    ].join('\n'));
  });

  it('keeps one blank line where the text has some, and one around a frame', () => {
    expect(fmt('let a = 1\n\n\n\nlet b = 2\nlet c = 3\nframe "F" {\nlet d = 4\n\n}\nlet e = 5'))
      .toBe('let a = 1\n\nlet b = 2\nlet c = 3\n\nframe "F" {\n  let d = 4\n}\n\nlet e = 5\n');
  });

  it('writes a group on one line when it fits, one parameter per line with its comment when not', () => {
    expect(fmt('group G( a:float=1 in 0..1 , p :path)->( out:path ){\nreturn p|>gravity( )\n}'))
      .toBe(
        'group G(a: float = 1 in 0..1, p: path) -> (out: path) {\n'
          + '  return p |> gravity()\n'
          + '}\n'
      );
    const text = 'group G(\n'
      + '  // how old\n'
      + '  a: float = 1 in 0..1, // the age\n'
      + '  p: path,\n'
      + ') -> (out: path, rest: path) {\n'
      + '  return (p |> gravity(), p)\n'
      + '}\n';
    expect(fmt(text)).toBe(text);
    expect(
      fmt(
        'group G(a: float = 1, b: float = 2) -> (x: path, y: path) {\n  return (stem(), stem())\n}',
        22
      )
    )
      .toBe(
        'group G(\n'
          + '  a: float = 1,\n'
          + '  b: float = 2,\n'
          + ') -> (x: path, y: path) {\n'
          + '  return (\n'
          + '    stem(),\n'
          + '    stem(),\n'
          + '  )\n'
          + '}\n'
      );
  });

  it('wraps a long list of points after its bracket', () => {
    expect(fmt('let l = shape([50,100, 45.04,94, 42.56,84, 45.66,74, 41.32,64, 50,0])', 50)).toBe(
      'let l = shape([50,100, 45.04,94, 42.56,84,\n'
        + '               45.66,74, 41.32,64, 50,0])\n'
    );
  });

  it('gives back a text with a syntax error as it is', () => {
    const formatted = formatSource('let s = stem(\n');
    expect(formatted).toMatchObject({ ok: false, text: 'let s = stem(\n' });
    expect(formatted.diagnostics[0].code).toBe('syntax');
  });

  it('writes numbers in their shortest form without an exponent where it can', () => {
    expect([0.0001, 1e-7, 2.5e-10, 1e21, 0.1 + 0.2].map(formatNumber)).toEqual([
      '0.0001',
      '0.0000001',
      '2.5e-10',
      '1e+21',
      '0.30000000000000004'
    ]);
  });
});
