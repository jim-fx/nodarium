import { CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import type { NodeDefinition } from '@nodarium/runtime';
import { describe, expect, it } from 'vitest';
import { nodscriptCompletion } from './completion';
import { helpAt } from './source-context';

const definitions = [
  {
    id: 'max/plantarium/stem',
    inputs: {
      length: { type: 'float', description: 'How long the stem is' },
      thickness: { type: 'float' },
      origin: { type: 'vec3', internal: true }
    },
    outputs: ['path'],
    meta: { description: 'Grows stems from the ground. Each one a path.' }
  },
  {
    id: 'max/plantarium/gravity',
    inputs: { plant: { type: 'path' }, strength: { type: 'float' } },
    outputs: ['path']
  },
  { id: 'max/plantarium/join', inputs: {}, outputs: ['path'] },
  { id: 'max/myzel/join', inputs: {}, outputs: ['path'] },
  { id: '__internal/group/instance', inputs: {}, outputs: [] }
] as unknown as NodeDefinition[];

const complete = nodscriptCompletion(() => definitions);

/** The completion at the `¦` of the text */
function at(text: string, explicit = false) {
  const pos = text.indexOf('¦');
  const state = EditorState.create({ doc: text.slice(0, pos) + text.slice(pos + 1) });
  return complete(new CompletionContext(state, pos, explicit)) as CompletionResult | null;
}

function labels(result: CompletionResult | null) {
  return result?.options.map((option) => option.label) ?? [];
}

describe('nodscript completion', () => {
  it('offers the nodes, without the internal ones, and the collection where a name is twice', () => {
    const result = at('let a = st¦');
    expect(result?.from).toBe(8);
    expect(labels(result)).toEqual(
      expect.arrayContaining(['stem', 'gravity', 'plantarium.join', 'myzel.join'])
    );
    expect(labels(result)).not.toContain('join');
    expect(labels(result).some((label) => label.includes('internal'))).toBe(false);
    const stem = result?.options.find((option) => option.label === 'stem');
    expect(stem?.detail).toBe('path');
    expect(stem?.info).toBe('Grows stems from the ground.');
  });

  it('offers the inputs of the node an argument starts in', () => {
    for (const text of ['stem(le¦', 'stem(length: 1, th¦', 'stem(\n  le¦']) {
      const result = at(text);
      expect(labels(result)).toEqual(expect.arrayContaining(['length', 'thickness']));
      expect(labels(result)).not.toContain('origin');
      expect(result?.options.find((o) => o.label === 'length')?.apply).toBe('length: ');
    }
    expect(labels(at('stems |> gravity(str¦'))).toContain('strength');
  });

  it('offers no inputs where a value is written', () => {
    const result = at('stem(length: gr¦');
    expect(labels(result)).toContain('gravity');
    expect(labels(result)).not.toContain('length');
    expect(labels(at('stem(length: [0, 1], le¦'))).toContain('thickness');
    expect(labels(at('stem(length: curve([0,0, 1,1], al¦'))).not.toContain('length');
  });

  it('offers the bindings of the text and the statement keywords at the top', () => {
    const result = at('let stems = stem()\nst¦');
    expect(labels(result)).toEqual(expect.arrayContaining(['stems', 'let', 'frame']));
    expect(labels(at('stem(le¦'))).not.toContain('let');
  });

  it('offers let in the body of a frame or a group, not in meta or settings', () => {
    expect(labels(at('frame "Stems" green {\n  l¦'))).toContain('let');
    expect(labels(at('group G() -> (p: path) {\n  l¦'))).toContain('let');
    expect(labels(at('frame "Stems" {\n  l¦'))).not.toContain('frame');
    expect(labels(at('settings {\n  l¦'))).not.toContain('let');
  });

  it('stays quiet in a comment, a string, a unit and without a word', () => {
    expect(at('// st¦')).toBeNull();
    expect(at('frame "st¦')).toBeNull();
    expect(at('stem(length: 4c¦')).toBeNull();
    expect(at('stem(¦')).toBeNull();
    expect(labels(at('stem(¦', true))).toContain('length');
  });
});

describe('nodscript hover', () => {
  it('finds the node of a call and the input of an argument', () => {
    const text = 'let a = stem(length: 1) |> gravity(strength: 2)';
    expect(helpAt(text, text.indexOf('stem') + 2, definitions)?.node.id).toBe(
      'max/plantarium/stem'
    );
    const input = helpAt(text, text.indexOf('length') + 1, definitions);
    expect([input?.node.id, input?.input]).toEqual(['max/plantarium/stem', 'length']);
    expect(helpAt(text, text.indexOf('strength'), definitions)?.input).toBe('strength');
    expect(helpAt(text, 5, definitions)).toBeUndefined();
    expect(helpAt('// stem(', 4, definitions)).toBeUndefined();
  });
});
