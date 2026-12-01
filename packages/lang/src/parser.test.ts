import { describe, expect, it } from 'vitest';
import type { Diagnostic } from './diagnostics';
import { parse } from './parser';

/** The tree without the spans, the shape the snapshots hold */
function shape(text: string) {
  const diagnostics: Diagnostic[] = [];
  const program = parse(text, diagnostics);
  return {
    program: JSON.parse(
      JSON.stringify(program, (key, value) => (key.endsWith('pan') ? undefined : value))
    ),
    diagnostics: diagnostics.map((d) => d.message)
  };
}

describe('parse', () => {
  it('reads the header, meta, settings, frames and bindings', () => {
    expect(shape(`// a plant
nodarium 19
meta { title: "Daisy", unit: cm }
settings { time.t: 1, resolution.curve: 24 }
frame "Stems" brown {
  let (stems, points) = trunk_kink(stem(length: 40cm))
}
output(to_geometry(stems))
`)).toMatchSnapshot();
  });

  it('binds * tighter than +, and |> looser than both', () => {
    expect(shape('let x = a + b * -c |> f(1, k: 2) |> g')).toMatchSnapshot();
  });

  it('reads units, colors, lists, fields and qualified names', () => {
    expect(
      shape(
        'let x = plantarium.join(path.length * 2.5mm, #58802E, [0,0, 1,1], node(1).points, 1e-3turn)'
      )
    )
      .toMatchSnapshot();
  });

  it('starts a new statement at a call on the next line', () => {
    const { program } = shape('let a = b\noutput(a)');
    expect(program.statements.map((s: { kind: string }) => s.kind)).toEqual(['let', 'expr']);
  });

  it('goes on after a syntax error and reports each one once', () => {
    expect(shape('let a = stem(length: )\nlet b = 3 +\nlet c = stem()\noutput(c)').diagnostics)
      .toEqual([
        'expected a value, found ")"',
        '"let" starts a statement, it can\'t stand in an expression'
      ]);
  });

  it('names what is wrong with a token', () => {
    expect(shape('let a = 3px + #12 + "x').diagnostics).toEqual([
      '"px" is no unit, the units are mm, cm, m, deg, rad, turn',
      'a color is # and six hex digits, like #58802E; comments start with //',
      'the string has no closing "'
    ]);
  });
});
