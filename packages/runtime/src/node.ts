import { createRuntime as createRuntimeWith, type RuntimeOptions } from './create-runtime';
import { FileNodeRegistry } from './registry/file-node-registry';

export { applySets, type GraphSets, parseSets, writtenGraph } from './graph-sets';
export * from './index';
export { listNodeIds, listNodes } from './list-nodes';
export { nodesDir } from './nodes-dir';
export {
  DEFAULT_VIEWS,
  type PlacedCell,
  RENDER_VIEWS,
  type RenderedSheet,
  type RenderOptions,
  renderSheetToPng,
  type RenderStats,
  renderToPng,
  type RenderView,
  type SheetCell,
  type SheetOptions
} from './render';
export { bounds, collectTriangles, itemsOf, POINTS_TAG } from './render/triangles';
export { FileNodeRegistry };
// the listener lives in the bundled utils of the runtime, a probe has to set it there
export { type ProbeListener, setProbeListener } from '@nodarium/utils';

/** Like the `createRuntime` of the main entry, reads the nodes of the package by default */
export function createRuntime(options: Partial<RuntimeOptions> = {}) {
  return createRuntimeWith({ ...options, registry: options.registry ?? new FileNodeRegistry() });
}
