// Writes packages/runtime/templates/source/<id>.nds for every template and removes the files of
// templates that are gone: `pnpm -C packages/cli print-templates`
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { appNodes, SOURCE_DIR, templateSources } from './template-sources';

const sources = await templateSources(await appNodes());
await mkdir(SOURCE_DIR, { recursive: true });
for (const file of await readdir(SOURCE_DIR)) {
  if (!sources.has(file)) await rm(join(SOURCE_DIR, file));
}
for (const [file, text] of sources) await writeFile(join(SOURCE_DIR, file), text);
console.log(`wrote ${sources.size} files into ${SOURCE_DIR}`);
