import { describe, expect, it } from 'vitest';
import { tokenize } from './nodscript-language';

function styles(text: string) {
  return tokenize(text).map(([token, style]) => `${token}:${style}`);
}

describe('nodscript tokenizer', () => {
  it('tells nodes, inputs, bindings and values apart', () => {
    expect(styles('let stems = stem(length: 40cm, thickness: 1cm) |> gravity(strength: 0.3)'))
      .toEqual([
        'let:keyword',
        'stems:definition',
        '=:operator',
        'stem:node',
        '(:bracket',
        'length:propertyName',
        '::punctuation',
        '40:number',
        'cm:unit',
        ',:punctuation',
        'thickness:propertyName',
        '::punctuation',
        '1:number',
        'cm:unit',
        '):bracket',
        '|>:operator',
        'gravity:node',
        '(:bracket',
        'strength:propertyName',
        '::punctuation',
        '0.3:number',
        '):bracket'
      ]);
  });

  it('reads comments, colors, strings and constants', () => {
    expect(styles('frame "Head" violet { // the head')).toEqual([
      'frame:keyword',
      '"Head":string',
      'violet:variableName',
      '{:bracket',
      '// the head:comment'
    ]);
    expect(styles('set_color(#58802E) |> instance(rotation: golden, uniform)')).toContain(
      '#58802E:color'
    );
    expect(styles('size: alpha.across * pi')).toEqual([
      'size:propertyName',
      '::punctuation',
      'alpha:builtin',
      '.:punctuation',
      'across:propertyName',
      '*:operator',
      'pi:atom'
    ]);
  });

  it('marks the names of a tuple binding and a node written with its collection', () => {
    expect(styles('let (stipe, strands) = plantarium.join(a, b)')).toEqual([
      'let:keyword',
      '(:bracket',
      'stipe:definition',
      ',:punctuation',
      'strands:definition',
      '):bracket',
      '=:operator',
      'plantarium:node',
      '.:punctuation',
      'join:node',
      '(:bracket',
      'a:variableName',
      ',:punctuation',
      'b:variableName',
      '):bracket'
    ]);
  });

  it('reads the version line and settings', () => {
    expect(styles('nodarium 19\nsettings { resolution.curve: 16 }')).toEqual([
      'nodarium:keyword',
      '19:number',
      'settings:keyword',
      '{:bracket',
      'resolution:variableName',
      '.:punctuation',
      'curve:propertyName',
      '::punctuation',
      '16:number',
      '}:bracket'
    ]);
  });

  it('marks a character the language has no use for', () => {
    expect(styles('a ; b')).toContain(';:invalid');
  });
});
