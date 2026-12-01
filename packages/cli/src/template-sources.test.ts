import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appNodes, PRINT_TEMPLATES, SOURCE_DIR, templateSources } from './template-sources';

describe('packages/runtime/templates/source', () => {
  it('holds the printed text of every template', async () => {
    const sources = await templateSources(await appNodes());
    const files = readdirSync(SOURCE_DIR);
    const stale = [
      ...[...sources]
        .filter(([file, text]) =>
          !files.includes(file) || readFileSync(join(SOURCE_DIR, file), 'utf8') !== text
        )
        .map(([file]) => file),
      ...files.filter((file) => !sources.has(file))
    ];
    expect(stale, `out of date, \`${PRINT_TEMPLATES}\` writes them again`).toEqual([]);
  }, 60_000);
});
