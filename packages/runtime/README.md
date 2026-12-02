# @nodarium/runtime

Runs a [Nodarium](https://nodes.max-richter.dev) graph without the app and turns its result into vertices and faces. The package brings the compiled nodes (Core, Plantarium and Myzel) with it, so it generates the same plants and mushrooms as the app of the same version. It needs no three.js, the result is plain typed arrays.

The templates of the app come with it as `@nodarium/runtime/templates`. Other graphs are written as text and compiled with [`@nodarium/lang`](https://git.max-richter.dev/max/nodarium/src/branch/main/packages/lang/README.md), see [Write a graph](#write-a-graph), or exported from the app as JSON.

## Install

The package is in the npm registry of git.max-richter.dev. Add the scope to the `.npmrc` of your project:

```
@nodarium:registry=https://git.max-richter.dev/api/packages/max/npm/
```

```sh
npm install @nodarium/runtime
```

`latest` is the last release (a tag `vX.Y.Z`). Every push to `main` publishes a prerelease under the dist-tag `dev`, as `<next patch>-dev.<UTC time>.<commit>`, like `0.0.11-dev.202611131200.ac7774d`:

```sh
npm install @nodarium/runtime@dev
```

The dev version in `package.json` stays where it is, `npm update` doesn't move it to a newer dev version or to a release, install `@dev` (or `@latest`) again for that. Right after a release, `dev` is a little older than `latest` until the next push to `main`.

## Templates

`@nodarium/runtime/templates` lists the templates of the project browser of the app, without their graphs. Every template is also a module of its own, `@nodarium/runtime/templates/<id>`, whose default export is the graph. Import one directly when you know which one you need, or `load()` it from the list. Bundlers like Vite put every template into a chunk of its own, the graphs you don't load are not part of your bundle.

```ts
import { createRuntime, decodeResult } from '@nodarium/runtime/node';
import porcini from '@nodarium/runtime/templates/porcini';

const runtime = createRuntime();
const result = await runtime.execute(porcini, { ...porcini.settings, seed: 7 });
const { geometries } = decodeResult(result);
```

```ts
import { loadTemplate, templates } from '@nodarium/runtime/templates';

const mushrooms = templates.filter((t) => t.category === 'Mushrooms');
const graph = await mushrooms[0].load(); // or await loadTemplate('porcini')
```

Every template is a `Graph` of the current graph version, `parseProjectFile()` isn't needed. Its `settings` are the settings of the template in the app: resolutions like `resolution.curve` or `resolution.field`, the `time.t` of most mushrooms and, in a few, a seed. Pass them to `execute()` and put your own seed or settings on top, as above. Settings that are missing take the default of their node. The graphs are shared by everyone who imports them, `structuredClone()` one before you change it.

`unit` is the unit the app shows lengths in. The graph stores meters either way, a unit of `cm` only means that the template is small. Every template but the default plant also says what it is: `species` is the species a plant models (`Nephrolepis exaltata (Boston fern)`), `notes` is one line on how the graph builds it, and `doc` names the guide that describes it in full, `plant-templates` or `myzel` (`nodarium docs <doc>`). The mushrooms have no `species` but the clouded agaric (_Clitocybe nebularis_), their names are their common names.

| id                   | name              | category  | unit |
| -------------------- | ----------------- | --------- | ---- |
| `default-plant`      | Default Plant     | Plants    | m    |
| `fern`               | Fern              | Plants    | cm   |
| `agave`              | Agave             | Plants    | m    |
| `grass`              | Ornamental Grass  | Plants    | cm   |
| `palm`               | Palm              | Plants    | m    |
| `sapling`            | Sapling           | Plants    | m    |
| `lavender`           | Lavender          | Plants    | cm   |
| `sage`               | Sage              | Plants    | cm   |
| `bamboo`             | Bamboo            | Plants    | m    |
| `lady-fern`          | Lady Fern         | Plants    | cm   |
| `maidenhair`         | Maidenhair Fern   | Plants    | cm   |
| `daisy`              | Daisy             | Plants    | cm   |
| `horsetail`          | Field Horsetail   | Plants    | cm   |
| `devils-backbone`    | Devil's Backbone  | Plants    | cm   |
| `knotweed`           | Japanese Knotweed | Plants    | m    |
| `wild-carrot`        | Wild Carrot       | Plants    | cm   |
| `dandelion`          | Dandelion         | Plants    | cm   |
| `yarrow`             | Yarrow            | Plants    | cm   |
| `champignon-groomed` | Champignon        | Mushrooms | cm   |
| `fly-agaric`         | Fly agaric        | Mushrooms | cm   |
| `porcini`            | Porcini           | Mushrooms | cm   |
| `shiitake`           | Shiitake          | Mushrooms | cm   |
| `shaggy-inkcap`      | Shaggy inkcap     | Mushrooms | cm   |
| `chanterelle`        | Chanterelle       | Mushrooms | cm   |
| `oyster`             | Oyster mushroom   | Mushrooms | cm   |
| `honey-fungus`       | Honey fungus      | Mushrooms | cm   |
| `clouded-agaric`     | Clouded agaric    | Mushrooms | cm   |
| `simple-mushroom`    | Simple mushroom   | Mushrooms | cm   |

`sulphur-tuft`, `false-chanterelle` and `bitter-bolete` (Mushrooms, cm) are no longer in that list and the app doesn't show them. They are still part of the package as `unlistedTemplates`, and `loadTemplate()` loads them by their id.

The ids stay, a template that is improved keeps its id. To add a template in this repository, put its graph into `packages/runtime/templates/<id>.json`, add a line `plant(...)` or `mushroom(...)` to the list in `templates/index.ts` and a row to the table above, and run `pnpm -C packages/cli print-templates`, which writes the text of every template into `packages/runtime/templates/source/<id>.nds`; a test fails while one of them is out of date. The text is for reading and to start from, the package doesn't ship it: `nodarium print <id>` gives the same text. The app lists it in its project browser from there. Its preview there is a pre-rendered image, see [Template previews](https://git.max-richter.dev/max/nodarium/src/branch/main/app/README.md#template-previews).

### Substrates

The mushroom templates come without a substrate. `withSubstrate(graph, substrate)` returns a copy of a mushroom graph that grows on one: a Substrate group with the `max/myzel/mesh` node joins its scan into the last input of the `join` before the `to_geometry` and the `output`, so it is the highest material group of the geometry, and gives the places of `sample_mesh` on it to the `points` of the Stipe group. Its instance is the one node with a `substrate` prop. `substrates` keeps the substrate `porcini`, `chanterelle`, `honey-fungus`, `sulphur-tuft`, `false-chanterelle` and `bitter-bolete` grew on before, `loadTemplate(id, { substrate: true })` loads a template with it.

```ts
import { loadTemplate, substrates, withSubstrate } from '@nodarium/runtime/templates';

const honeyFungus = await loadTemplate('honey-fungus', { substrate: true });
const porcini = withSubstrate(await loadTemplate('porcini'), {
  ...substrates.porcini!,
  kind: 'stump'
});
```

## Write a graph

A graph written by hand is best written as text, in Nodscript ([docs/LANGUAGE.md](https://git.max-richter.dev/max/nodarium/src/branch/main/docs/LANGUAGE.md)): nodes are calls, links are names, lengths and angles carry their units, and there are no ids and no edge list. `compileGraph()` of `@nodarium/lang` turns it into the `Graph` this package runs, with every mistake at its line and column:

```ts
import { compileGraph, formatDiagnostic } from '@nodarium/lang';
import { createRuntime, listNodes } from '@nodarium/runtime/node';

const text = `nodarium 19
let stems = stem(length: 40cm, thickness: 1cm) |> gravity(strength: 0.3)
output(to_geometry(stems |> instance(geometry: leaf(size: 10cm), amount: 8, size: 0.5)))
`;

const definitions = new Map((await listNodes()).map((node) => [node.id, node]));
const compiled = compileGraph(text, definitions);
for (const d of compiled.diagnostics) console.log(formatDiagnostic('plant.nds', text, d));
if (compiled.ok) await createRuntime().execute(compiled.graph, compiled.graph.settings ?? {});
```

`printGraph()` of `@nodarium/lang` writes a graph as text, `nodarium print fern` a template. A graph can also be written as JSON, the format the text compiles to and the app saves: [docs/GRAPHS.md](https://git.max-richter.dev/max/nodarium/src/branch/main/docs/GRAPHS.md) describes both, and `validateGraph()` below checks one.

## Export a project from the app

Open the plant or mushroom in the app and choose **File → Export .json**. The app saves it as `<title>.nodarium.json`. `parseProjectFile()` reads these files, and the bare graphs older versions of the app saved. It checks them and migrates them to the format of the runtime. A graph made with a newer version of the app than the package throws a `GraphVersionError`.

`graphFileJsonSchema()` gives the JSON Schema of what `parseProjectFile()` reads, a project file or a bare graph; the site serves it as [/graph.schema.json](https://nodes.max-richter.dev/graph.schema.json), and the templates point to it with `"$schema"`, so an editor checks a graph while it is written. The schema says what the file looks like, `validateGraph()` below whether its nodes and edges make sense.

## Check a graph

A graph written by hand or by a program can have mistakes the runtime doesn't name: an edge into an input the node doesn't have is left out, a prop with a typo is never read. `validateGraph()` finds all of them at once, in the graph and in its groups, without running anything. It takes the graph and the definitions of the nodes it may use by their id, the internal nodes (groups and the debug node) are known without them. It returns a list of `GraphIssue`, empty for a graph without mistakes.

```ts
import { FileNodeRegistry, validateGraph } from '@nodarium/runtime/node';

// the nodes the graph may use, a type that doesn't load is reported by the validation
const registry = new FileNodeRegistry();
await Promise.allSettled(graph.nodes.map((node) => registry.load([node.type])));
const definitions = new Map(registry.getAllNodes().map((d) => [d.id, d]));
for (const issue of validateGraph(graph, definitions)) {
  console.log(issue.severity, issue.code, issue.message);
  // error unknown-input noise#2 has no input "strenght", did you mean "strength"?
}
```

```ts
type GraphIssue = {
  severity: 'error' | 'warning';
  code: GraphIssueCode;
  message: string; // names the node as type#id, the input and the fix where there is one
  nodeId?: number; // the node, inside the group groupId if that is set
  groupId?: number;
  edge?: SerializedEdge; // [from node, output, to node, input]
  suggestion?: string; // what to write instead: a name, a node type or a value
};
```

| code                    | severity | what is wrong                                                                        |
| ----------------------- | -------- | ------------------------------------------------------------------------------------ |
| `unknown-node-type`     | error    | no definition for the type of a node, or a group instance of a group that is missing |
| `unknown-input`         | error    | an edge goes into an input the node doesn't have, or a shown input doesn't exist     |
| `unknown-prop`          | error    | a prop the node has no input for, or one it never reads (a seed or a setting)        |
| `incompatible-edge`     | error    | the type of the output doesn't fit the input, or the input can't be connected        |
| `missing-node`          | error    | an edge from or to a node the graph doesn't have                                     |
| `output-out-of-range`   | error    | an edge reads an output the node doesn't have                                        |
| `duplicate-id`          | error    | two nodes or two groups with the same id                                             |
| `input-connected-twice` | error    | two edges into one input, only the last counts                                       |
| `no-output`             | error    | the graph has no output node                                                         |
| `several-outputs`       | error    | the graph has more than one output node, only the first is used                      |
| `cycle`                 | error    | nodes that depend on each other in a circle, or a group that contains itself         |
| `wrong-value-type`      | error    | a prop of the wrong type, like a list for a float                                    |
| `value-out-of-range`    | warning  | a number far outside the range of its input, or a select option that doesn't exist   |
| `unknown-setting`       | warning  | a setting of the graph no node reads                                                 |
| `no-version`            | warning  | the graph has no `version` and is migrated from version 0                            |
| `unreachable-node`      | warning  | a node that leads neither to the output nor to a debug node, it never runs           |

Names are compared by their edit distance, a typo gets a "did you mean", an unknown node type the nearest ids of the definitions. An edge fits when the type of the output is the type of the input or one it `accepts`, the same rule the editor connects by (`inputAccepts()`). The editor lets a number be typed past the min and max of its input, so only a value further outside than 100 times the width of the range is a warning. A prop under an edge is left alone, the edge wins.

A graph of an older version is checked as it is after its migration. A graph without a `version` is checked as it is written, with the warning `no-version`: without the field it would be migrated from version 0, which renames inputs of today.

`createRuntime({ validate: true })` checks every graph before it runs: a graph with an error throws a `GraphValidationError`, its `issues` list them all, warnings included. Graphs with only warnings run. It costs a fraction of a millisecond per run (0.2 ms for the largest template, 140 nodes), `execute()` and `run()` without the option check nothing.

```ts
import { createRuntime, GraphValidationError } from '@nodarium/runtime/node';

const runtime = createRuntime({ validate: true });
try {
  await runtime.execute(graph, graph.settings);
} catch (error) {
  if (error instanceof GraphValidationError) console.log(error.issues);
}
```

## The nodarium command and Nodscript

The command line `nodarium` and its MCP server are the package [`@nodarium/cli`](https://git.max-richter.dev/max/nodarium/src/branch/main/packages/cli/README.md) (`npx @nodarium/cli nodes stem`). Nodscript, the text form of a graph (`.nds`), is [`@nodarium/lang`](https://git.max-richter.dev/max/nodarium/src/branch/main/packages/lang/README.md). Both build on this package.

## Links, nodes and pictures

`graphLink(graph, base)` makes a link that opens a graph in the app as a new project, like `nodarium link`: `https://nodes.max-richter.dev/#graph=<data>`, where `<data>` is the JSON of the graph, deflated and base64url, in the fragment, so the server never sees it. `graphLinkData(link)` takes the data out of one and `decodeGraph(data)` gives the JSON back, `encodeGraph(graph)` is the data alone. They are in the main entry and run in the browser and in Node; `decodeGraph` stops at `MAX_GRAPH_LINK_BYTES` (1 MB) of JSON. `sourceLink(text, base)` makes a `#source=` link of a Nodscript text, `sourceLinkData(link)` and `decodeSource(data)` read it back.

`listNodes()` gives the definitions of all nodes of the package (or of a folder), `formatNode()` and `formatNodeList()` write them with their ids and data types (`nodarium nodes` prints them in the syntax of Nodscript, with `nodeSignature()` of `@nodarium/lang`), `nodeSummary()` gives the id, the system, the data types and the first sentence of a node as an object, `nodeSystem(id)` the system of a node and `groupBySystem()` the nodes by system, in the order of `SYSTEMS`, and `renderToPng(result, options)` rasterizes a result into a PNG with the size of what it shows, without any dependency but `node:zlib`; `options.views` picks the views (`['front']`), the default draws front, side and top as before. `renderSheetToPng(cells, options)` draws several results into one sheet at the same scale, `columns` cells in a row, each with an optional `label`. `parseSets()` and `applySets()` read and apply the `--set` of the command line to a graph as it is written; `parseSets()` reads a value as JSON and keeps the text it was written as, which the command line reads again with the units of Nodscript. All of them are in `@nodarium/runtime/node`.

```ts
import { createRuntime, listNodes, renderToPng } from '@nodarium/runtime/node';
import fern from '@nodarium/runtime/templates/fern';
import { writeFile } from 'node:fs/promises';

const nodes = await listNodes();
const result = await createRuntime().execute(fern, { ...fern.settings, seed: 1 });
const rendered = renderToPng(result, { size: 256 }); // null when there is nothing to draw
if (rendered) await writeFile('fern.png', rendered.png);
console.log(nodes.length, rendered?.stats.height);
```

## Graphs without positions

`position` of a node is optional. A graph written by hand or by a program can leave it out, and a compiled text has none; `placeNodes()` places such nodes in columns by their depth, the editor does that when it loads the graph. [docs/GRAPHS.md](https://git.max-richter.dev/max/nodarium/src/branch/main/docs/GRAPHS.md) explains how to write a graph.

## Node

`@nodarium/runtime/node` reads the nodes from the package, `createRuntime()` needs no arguments:

```ts
import { createRuntime, decodeResult, parseProjectFile } from '@nodarium/runtime/node';
import { readFile } from 'node:fs/promises';

const { graph } = parseProjectFile(JSON.parse(await readFile('fern.nodarium.json', 'utf8')));

const runtime = createRuntime();
const result = await runtime.execute(graph, { ...graph.settings, seed: 7 });
const { geometries, instances, vertexCount, faceCount } = decodeResult(result);
```

`graph.settings` are the settings of the project as the app shows them, with the seed. Settings that are missing take the default of their node.

To read the nodes from somewhere else, pass a registry: `createRuntime({ registry: new FileNodeRegistry('/path/to/nodes') })`. `nodesDir` is the folder of the nodes in the package.

## Browser

The main entry `@nodarium/runtime` has no Node imports. The browser fetches the nodes, so serve the `nodes` folder of the package and point a `FetchNodeRegistry` at it:

```ts
import {
  createRuntime,
  decodeResult,
  FetchNodeRegistry,
  parseProjectFile
} from '@nodarium/runtime';

const runtime = createRuntime({ registry: new FetchNodeRegistry('/nodes') });

const file = await fetch('/models/champignon.nodarium.json').then(r => r.json());
const { graph } = parseProjectFile(file);
const { geometries } = decodeResult(await runtime.execute(graph, graph.settings));
```

The registry fetches `<baseUrl>/<user>/<collection>/<node>.wasm`, like `/nodes/max/core/output.wasm`. In a SvelteKit or Vite project, copy the folder into `static` (or `public`) once it is installed, for example with a `postinstall` script:

```json
{
  "scripts": {
    "postinstall": "rm -rf static/nodes && cp -R node_modules/@nodarium/runtime/nodes static/nodes"
  }
}
```

Copy them again after every update of the package, the nodes have to match the runtime.

Since 2.0 the value nodes (`float`, `math`, `random`, `random_int`, `round`, `curve`, `alpha`, `wave`, `vec3`, `time` and `mix_color`) are a collection of their own, `max/core` (`CORE_COLLECTION` of the package), in `nodes/max/core`. Graphs of version 15 and before name them `max/plantarium/...` and `max/myzel/...` and are migrated when they load, a graph written with version 16 or later uses `max/core/...`.

A mushroom takes seconds to build, plants are much faster. To keep the page responsive, run the runtime in a Web Worker and transfer `result.buffer` back to the page. The nodes are compiled synchronously when they are registered, the largest is below 200 KB, the app compiles them on the main thread as well.

On the server (SvelteKit `+page.server.ts`, an API route), use `@nodarium/runtime/node`. It finds the nodes through `import.meta.url`, so leave the package external in the SSR build (the Vite default) or pass the folder to `FileNodeRegistry` yourself.

## The result

`execute()` returns one `Int32Array`. `decodeResult()` splits it into typed arrays. They are views into the result, copy them before you change or transfer it.

```ts
type DecodedResult = {
  geometries: GeometryData[]; // the tubes of a plant, the surface of a mushroom, both with groups
  instances: InstancesData[]; // Plantarium instances like leaves
  vertexCount: number; // of everything, every instance counted
  faceCount: number;
};

type MeshData = {
  vertexCount: number;
  faceCount: number;
  faces: Int32Array; // three vertex indices per face
  positions: Float32Array; // x, y, z per vertex
  normals: Float32Array; // x, y, z per vertex
  colors?: Uint8Array; // RGBA8 per vertex in sRGB, alpha how much of it shows over the material
  groups?: Int32Array; // the material group (tissue) of every vertex, none: one group
  creators?: Int32Array; // by group, the creator id of the node that made it, NO_CREATOR for none
};

type GeometryData = MeshData & {
  pathId: number; // the path the geometry was made from, NO_PATH for none
  paths?: Int32Array; // the links of the paths of a to_geometry, readPathLinkTable() reads them
};

type InstancesData = MeshData & {
  instanceCount: number;
  creator: number; // the creator id of the node that placed the instances, NO_CREATOR for none
  matrices: Float32Array; // a column-major 4x4 matrix per instance
  pathIds: Int32Array; // the path every instance sits on
};
```

Every graph ends in the one output, `max/core/output`, which takes only geometry: a plant comes out of its `to_geometry` as one geometry of tubes with a group for every node that made them, and `instances`, a mushroom as one geometry with `groups`. The tubes carry the links of their paths in `paths` (id, parent, creator, …, see `readPathLinkTable()` of `@nodarium/utils`), an instance names the path it sits on in `pathIds` and the node that placed it in `creator`. Its colors come from nodes like `set_color`, and its group for every vertex lets a viewer give every tissue its own material. Alpha is how much of a color shows over the material: vertices without a color of their own have alpha 0 and take the color of the material.

Up to version 1.2 mushrooms came out as `meshes`, read by `readMesh()`, and the graphs of version 14 and before had nodes and links of the type `mesh`. Since 2.0 they are `geometries` with `groups`: read a mushroom with `decodeResult(result).geometries` or `readGeometry()`, the flags of the header are `GEOMETRY_FLAGS`. Old graphs are migrated when they load.

Up to graph version 17 Plantarium and Myzel had an output node each, `max/plantarium/output` and `max/myzel/output`, and the result held the paths, a geometry for every path and Myzel lines. Since graph version 18 there is one, `max/core/output`, and a `to_geometry` before it turns the paths into tubes: the result holds no paths and no lines, the tubes of a plant are one geometry with groups, and code that read the path links from the paths of the result reads them from `paths` of that geometry. A graph written by hand ends `… → max/plantarium/to_geometry → max/core/output`, `validateGraph` suggests the `to_geometry` when paths go into the output. Saved graphs are migrated when they load.

Up to graph version 18 Myzel had a `set_color` of its own, `max/myzel/set_color`, that put the color of the strands next to them in the list of paths. Since graph version 19 `max/plantarium/set_color` colors strands like any other path, a color at every point, and `hyphae_to_mesh` colors the surface around them with it, so a curve of `alpha` makes a gradient along a mushroom too. The migration makes every Myzel `set_color` a Plantarium one with `depth` 10, so it colors every level as before. A graph written by hand with version 19 uses `max/plantarium/set_color` with the input `plant`.

Up to 1.2, `set_fibres` and `set_fill` put their value next to the strands in the list of paths, as a hidden item for every path of the nodes that made them. Since then they write it into every point of the paths that pass through them, like `set_color` its color, and `hyphae_to_mesh` reads it there, so a curve of `alpha` into `fibres` or `fill` changes them along a strand. The graphs stay as they are. A path carries what it has at its points in its type, a sum of `POINT_VALUES` of `@nodarium/utils` (`colors` 16, `fibres` 32, `fill` 64): `isPath()`, `pathPointCount()` and `readPathColors()` take every one of them. `sortResultItems()` gives `geometries` and `instances` only, the Myzel lines are gone. The geometry of the substrate (`max/myzel/mesh`) names its node as the creator of its group, so a viewer leads from it to that node.

With three.js, a geometry becomes a `BufferGeometry`:

```ts
import { BufferAttribute, BufferGeometry } from 'three';

function toGeometry({ faces, positions, normals, colors }: MeshData) {
  const geometry = new BufferGeometry();
  geometry.setIndex(new BufferAttribute(new Uint32Array(faces), 1));
  geometry.setAttribute('position', new BufferAttribute(positions.slice(), 3));
  geometry.setAttribute('normal', new BufferAttribute(normals.slice(), 3));
  if (colors) geometry.setAttribute('color', new BufferAttribute(colors.slice(), 4, true));
  return geometry;
}
```

The matrices of `instances` fit `InstancedMesh.instanceMatrix` as they are. Three.js treats colors as linear, convert them from sRGB if the shades matter.

## More

- `cache: true` in `createRuntime()` keeps the results of the nodes, so a run with a changed setting or seed only runs the nodes the change reaches. It keeps the results by the time they save per byte: a result over 1 MB that took less than 1 ms per MB to make, like a mesh a node only passes on, is made again instead. One time can be twice too slow, so a result between 1 and 2 ms per MB is kept once it was made a second time and the faster of its times still reaches 1 ms per MB. Which results the same graph keeps then doesn't depend on one slow run.
- A wasm memory never shrinks, so after every run the executor releases the instances of the nodes that left the graph. A process only has room for about 125 wasm memories, so once it holds more than `keepInstances` (40) it releases the biggest ones, those outside the latest graph first. `releaseInstancesOver` releases every instance with more bytes after every run (`Infinity` by default). When runs overlap, the last one to finish releases. A released node instantiates its compiled module again when it runs next. `releaseInstances()` releases all of them, for a graph that is built only once.
- `run()` takes what `execute()` takes and returns a `RunResult`: the `result`, the `debugData` of the nodes a debug node is connected to and the time every node took in ms, `nodeTimings` for all nodes and `runTimings` for those that ran and were not read from the cache. `outputBytes` are the bytes of the outputs of the nodes that ran, the nodes inside a group under the ids `expandGroups()` gives them.
- When a node fails, `execute()` throws a `NodeExecutionError`, its `info` names the node, the inputs it was missing and where a Rust panic happened. A runtime with `validate: true` throws a `GraphValidationError` before anything runs, see [Check a graph](#check-a-graph).
- `MemoryRuntimeExecutor`, `MemoryRuntimeCache` and `WasmNodeRegistry` are the building blocks of `createRuntime()`. Subclass `WasmNodeRegistry` to load the nodes from somewhere else.
- `migrateGraph()` and `CURRENT_GRAPH_VERSION` migrate graphs that don't come from a project file.

## Publishing

`.gitea/workflows/release.yaml` publishes the package with `@nodarium/lang`, `@nodarium/cli`, `@nodarium/ui` and `@nodarium/graph-interface`, all of the same version: a tag `vX.Y.Z` publishes `X.Y.Z` as `latest`, a push to `main` runs `.gitea/scripts/publish-dev.sh` once the tests pass and publishes a dev version. `DRY_RUN=1 .gitea/scripts/publish-dev.sh` packs the dev version without publishing it.

The registry keeps every version it was given, also the dev versions. A cleanup rule of the owner removes the old ones (Settings → Packages → Cleanup rules on git.max-richter.dev): type npm, keep the versions matching `^\d+\.\d+\.\d+$`, remove the versions matching `-dev\.` that are older than 30 days. A single version is removed with `DELETE /api/v1/packages/max/npm/@nodarium%2Fruntime/<version>`.

## License

MIT, see [LICENSE](./LICENSE). This covers the runtime, the compiled nodes and the templates. The substrates of the `max/myzel/mesh` node are baked from CC0 scans of [Poly Haven](https://polyhaven.com).
