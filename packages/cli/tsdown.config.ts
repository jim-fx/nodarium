import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig } from 'tsdown';
import { DOC_FILES } from './src/docs/files.ts';

export default defineConfig({
  entry: { index: 'src/index.ts', cli: 'src/cli.ts' },
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  // utils is a workspace package that is not published, its code goes into the bundle. The
  // runtime, with its nodes and templates, and the language stay dependencies. The MCP SDK is
  // an optional peer dependency only `nodarium mcp` loads
  deps: {
    alwaysBundle: ['@nodarium/utils'],
    neverBundle: [/^node:/, /^@nodarium\/(runtime|lang)(\/|$)/, /^@modelcontextprotocol\/sdk\//]
  },
  // utils only has a main field, which the neutral platform ignores by default
  inputOptions: { resolve: { mainFields: ['module', 'main'] } },
  plugins: [
    {
      // `nodarium docs` and the MCP server give docs of the repository, which lie outside the
      // package
      name: 'nodarium-docs',
      load: {
        filter: { id: /[\\/]src[\\/]docs[\\/]texts\.ts$/ },
        handler() {
          const texts = Object.fromEntries(
            DOC_FILES.map((file) => [file, readFileSync(`../../docs/${file}`, 'utf8')])
          );
          return {
            code: `export const DOC_FILES = ${JSON.stringify(DOC_FILES)};\n`
              + `export const DOC_TEXTS = ${JSON.stringify(texts)};`,
            moduleType: 'js'
          };
        }
      }
    },
    {
      // the parts are texts beside src, `nodarium parts` and the MCP server give them
      name: 'nodarium-parts',
      load: {
        filter: { id: /[\\/]src[\\/]parts[\\/]texts\.ts$/ },
        handler() {
          const texts = Object.fromEntries(
            readdirSync('parts')
              .filter((file) => file.endsWith('.nds'))
              .sort()
              .map((file) => [file.slice(0, -4), readFileSync(`parts/${file}`, 'utf8')])
          );
          return { code: `export const PART_TEXTS = ${JSON.stringify(texts)};`, moduleType: 'js' };
        }
      }
    }
  ],
  dts: { tsconfig: 'tsconfig.build.json', tsc: { eager: true } },
  clean: true
});
