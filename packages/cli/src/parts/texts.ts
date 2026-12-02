import { readdirSync, readFileSync } from 'node:fs';

const DIR = new URL('../../parts/', import.meta.url);

/** The text of every part by its id, the build inlines them */
export const PART_TEXTS: Record<string, string> = Object.fromEntries(
  readdirSync(DIR)
    .filter((file) => file.endsWith('.nds'))
    .sort()
    .map((file) => [file.slice(0, -4), readFileSync(new URL(file, DIR), 'utf8')])
);
