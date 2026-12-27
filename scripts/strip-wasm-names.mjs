// Removes the names of the functions from the nodes in a folder, 15 % of their size. Nothing reads
// them but a profiler (`pnpm -C app profile:node --cpu-prof`), so app/static/nodes keeps them and
// only what is served or published goes through here.
//
// Usage: node scripts/strip-wasm-names.mjs <folder>
import { globSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const HEADER_BYTES = 8;
const CUSTOM_SECTION = 0;

/** An unsigned LEB128 number and the offset after it */
function readNumber(bytes, offset) {
  let value = 0;
  for (let factor = 1;; factor *= 128) {
    const byte = bytes[offset++];
    value += (byte & 127) * factor;
    if (byte < 128) return [value, offset];
  }
}

function withoutNames(bytes) {
  const kept = [bytes.subarray(0, HEADER_BYTES)];
  for (let start = HEADER_BYTES; start < bytes.length;) {
    const [size, content] = readNumber(bytes, start + 1);
    const end = content + size;
    let isNames = false;
    if (bytes[start] === CUSTOM_SECTION) {
      const [length, name] = readNumber(bytes, content);
      isNames = bytes.toString('utf8', name, name + length) === 'name';
    }
    if (!isNames) kept.push(bytes.subarray(start, end));
    start = end;
  }
  return Buffer.concat(kept);
}

const folder = process.argv[2];
const files = folder ? globSync('**/*.wasm', { cwd: folder }) : [];
if (!files.length) {
  console.error(folder ? `no wasm files in ${folder}` : 'usage: strip-wasm-names.mjs <folder>');
  process.exit(1);
}

let before = 0;
let after = 0;
for (const file of files) {
  const path = join(folder, file);
  const bytes = readFileSync(path);
  const stripped = withoutNames(bytes);
  if (!WebAssembly.validate(stripped)) {
    throw new Error(`${path} is no valid module without its names`);
  }
  before += bytes.length;
  after += stripped.length;
  if (stripped.length < bytes.length) writeFileSync(path, stripped);
}
const mb = (bytes) => (bytes / 1e6).toFixed(2);
console.log(`${files.length} nodes without names: ${mb(before)} MB → ${mb(after)} MB`);
