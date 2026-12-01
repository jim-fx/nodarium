import { readFileSync } from 'node:fs';
import { DOC_FILES, type DocFile } from './files';

export { DOC_FILES, type DocFile };

export const DOC_TEXTS = Object.fromEntries(
  DOC_FILES.map((file) => [
    file,
    readFileSync(new URL(`../../../../docs/${file}`, import.meta.url), 'utf8')
  ])
) as Record<DocFile, string>;
