import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  // utils is a workspace package that is not published, its code goes into the bundle. The
  // graph types and the helpers of the runtime come from @nodarium/runtime, a dependency
  deps: {
    alwaysBundle: ['@nodarium/utils'],
    neverBundle: [/^@nodarium\/runtime(\/|$)/]
  },
  // utils only has a main field, which the neutral platform ignores by default
  inputOptions: { resolve: { mainFields: ['module', 'main'] } },
  dts: { tsconfig: 'tsconfig.build.json', tsc: { eager: true } },
  clean: true
});
