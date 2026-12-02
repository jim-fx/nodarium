import { formatSource } from '@nodarium/lang';
import { FileNodeRegistry } from '@nodarium/runtime/node';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runGraph, runSettings } from '../graph-commands';
import { checkSource } from '../graph-input';
import { appNodes } from '../template-sources';
import { findPart, parsePart, partList, PARTS } from '.';

const NODES_DIR = fileURLToPath(new URL('../../../../app/static/nodes', import.meta.url));

describe('parts', () => {
  it('has a part for every text in packages/cli/parts', () => {
    const files = readdirSync(new URL('../../parts/', import.meta.url));
    expect(PARTS.map((part) => `${part.id}.nds`)).toEqual(files.sort());
    expect(partList()).toMatch(/^organ-age: \S/m);
    expect(findPart(' Rosette ')?.id).toBe('rosette');
  });

  it('reads the purpose, the source and what to change from the first lines', () => {
    const part = parsePart(
      'x',
      '// x: makes x\n// from: daisy\n// change: a,\n// b\nnodarium 19\n'
    );
    expect(part).toMatchObject({ purpose: 'makes x', from: 'daisy', change: 'a, b' });
    expect(() => parsePart('x', '// x: makes x\nnodarium 19\n')).toThrow('// from:');
  });

  it.each(PARTS.map((part) => [part.id, part] as const))(
    '%s is formatted, compiles and builds on its own',
    async (_, part) => {
      expect(formatSource(part.text).text).toBe(part.text);
      const checked = checkSource(
        { name: part.id, json: undefined, text: part.text },
        await appNodes()
      );
      expect(checked.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
      expect(checked.ok).toBe(true);
      const { summary } = await runGraph(
        new FileNodeRegistry(NODES_DIR),
        checked.graph!,
        runSettings(checked.graph!, {}, 1)
      );
      expect(summary.faces).toBeGreaterThan(0);
    },
    60_000
  );
});
