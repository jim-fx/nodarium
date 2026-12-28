# AGENTS.md

Nodarium is a node editor for procedural 3D models that runs in the browser. Every node is a WebAssembly module, written in Rust; a TypeScript runtime runs the graph of nodes, and a SvelteKit app edits the graph and shows the result with Three.js. Two node systems are built on it: Plantarium (plants) and Myzel (fungi).

## Map

| path                                                           | what                                                                                                                      |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `app/`                                                         | the app: viewer in `app/src/lib/result-viewer`, tools in `app/scripts`, bench in `app/benchmark`, e2e test in `app/e2e`   |
| `packages/runtime/`                                            | runs graphs, migrates old ones, holds the templates and their text (`templates/source`); published as `@nodarium/runtime` |
| `packages/lang/`                                               | Nodscript, the text form of a graph (`.nds`) and its compiler; published as `@nodarium/lang`                              |
| `packages/cli/`                                                | the `nodarium` command, its MCP server (`nodarium mcp`) and the parts (`parts`); published as `@nodarium/cli`             |
| `packages/types/`, `packages/utils/`                           | shared TypeScript types and helpers, and the Rust crates `nodarium_types` and `nodarium_utils`                            |
| `packages/macros/`                                             | the Rust macros every node uses (`nodarium_definition_file!`, `#[nodarium_execute]`)                                      |
| `packages/myzel/`                                              | `myzel_core`, the mesh and path formats of the Myzel nodes                                                                |
| `packages/graph-interface/`                                    | the node editor, published as `@nodarium/graph-interface`                                                                 |
| `packages/ui/`, `packages/planty/`                             | the Svelte components of the app (published as `@nodarium/ui`), and the tutorial system                                   |
| `nodes/max/core/`, `nodes/max/plantarium/`, `nodes/max/myzel/` | one Rust crate per node: the value nodes every graph has, the plant nodes, the fungi nodes                                |

## Setup

```bash
pnpm bootstrap                 # pnpm install, builds ui and planty, builds the nodes
pnpm bootstrap --reuse-nodes   # in a worktree: copies app/static/nodes from the main checkout
```

`--reuse-nodes` only copies when nothing under `nodes/`, the Rust packages, `Cargo.toml` or `Cargo.lock` differs from the commit the main checkout is on; otherwise it builds. On a desktop with a warm pnpm store it takes about 10 s with `--reuse-nodes` and 20 s without. Without the ui and planty builds, `pnpm check` fails with "$app/tsconfig not found". After changing a node, run `pnpm build:nodes` again. Start the app with `pnpm -C app dev`.

## The loop

`pnpm qa` runs `pnpm lint`, `pnpm format:check`, `pnpm check` and `pnpm test:unit`, about 25 s in all. The unit tests alone take about 1 s for the runtime, 6 s for the app and 7 s for `packages/ui`, whose component tests run in a headless Firefox (once: `pnpm -C packages/ui exec playwright install firefox`). CI (`.gitea/workflows/release.yaml`, on every push and pull request) runs the same steps, then builds the app with `pnpm build` and runs the Playwright test (`pnpm test:e2e`). On every push, `.gitea/workflows/benchmark.yaml` also runs `pnpm -C app bench` (about 45 s on a desktop) and stores the numbers in the repository `max/nodarium-benchmarks`.

Write a graph as text, in Nodscript (`.nds`, [docs/LANGUAGE.md](docs/LANGUAGE.md)): nodes are calls, links are names, there are no ids and no edge list. JSON is what the text compiles to and what the app saves. `packages/runtime/templates/source` holds every template as text to start from. To look at a graph without a browser, use `pnpm nodarium` in the root (`packages/cli/src/cli.ts`, the `nodarium` command of `@nodarium/cli`). It takes a `.nds` text, a template id, the path of a JSON graph or project file, or `-` for stdin, prints JSON with `--json` and exits with 1 on an error:

```bash
pnpm nodarium nodes                  # every node as a call of Nodscript and the first sentence of its description
pnpm nodarium nodes stem noise       # the inputs of these nodes, with their descriptions
pnpm nodarium print fern --write plant.nds   # a template as text, to start from
pnpm nodarium parts organ-age        # a part: a group for one pattern of the templates (packages/cli/parts), `parts` lists them
pnpm nodarium check plant.nds        # every mistake of the text and of validateGraph, with its line and the fix
pnpm nodarium run plant.nds --timings   # size and bounds, the instances of every instance node, the ms and bytes of every node
pnpm nodarium render plant.nds       # front, side and top view in screenshots/plant.png
pnpm nodarium render plant.nds --set stems.amount=8   # one input changed for one run, by the name of its binding
pnpm nodarium compile plant.nds      # the JSON graph of the text
pnpm nodarium probe plant.nds stems  # the values the node of `let stems` gives where they are read, or its paths and instances
pnpm nodarium render plant.nds --node stems   # the same of what comes out of that node
pnpm nodarium link plant.nds         # a #source= link that opens the text in the app
pnpm nodarium fmt plant.nds --write  # the text in the one style
pnpm nodarium render fern --seeds 1,2,3 --times 0.5,1   # a sheet: a column per seed, a row per time
pnpm nodarium docs plant-templates   # the guides the package ships, `docs` lists them
```

`--set stems.amount=8` changes an input by the name of its binding, in JSON by the id of its node (`--set 4.length=0.3`), also one an edge goes into, and a list: `--set 7.curve=0,0,1,1`; `--set resolution.curve=8` changes a setting for one run. `pnpm -s nodarium run fern --print-graph` prints a template as JSON, `--write fern.json` writes it into a new file. After changing a template, `pnpm -C packages/cli print-templates` writes its text in `packages/runtime/templates/source` again; a test fails while one is out of date. `--root dir` keeps every path of the command inside one folder, for an agent that may only work there. [docs/GRAPHS.md](docs/GRAPHS.md) explains a graph, as text and as JSON. `pnpm nodarium mcp` serves the same commands as the tools of an MCP server, for an agent in a chat app without a shell (`packages/cli/README.md`). `pnpm -C app render-graph fern` is `render` that also knows the test graphs of the app (`templates` renders all of them), `pnpm -C app format-graph` lays out the nodes of a template like "Format nodes" of the editor. Each script explains its flags at the top of its file in `app/scripts`.

To measure: `pnpm -C app bench` runs whole graphs (the six of CI, or the templates and files you name, `bench/porcini` for the frozen copy CI runs, `--quick` for a tenth of the runs) and ends with the median, p95 and spread of each. `--save <name>` keeps the run in `app/benchmark/saved/<name>`, `--compare <name>` shows the change of every number and exits with 1 when something got slower by more than 10 %. Both run every benchmark in 3 fresh processes, one after the other (about 2.5 min for the six, 3 times the plain bench), because the median moves more between processes than between the runs of one: a change counts only when the medians lie further apart than twice the spreads between the processes of both sides added. With one process on a side (`--quick`, a folder of CI), or when other work used more than 60 % of the machine, it can't tell noise from a change of a few percent and only counts one beyond twice or half. `pnpm -C app run profile porcini` lists every node with its ms, the bytes it got and gave and its wasm memory (`run`, because `pnpm profile` is a command of pnpm), `--dump-args dir` writes the inputs of every node for `pnpm -C app profile:node strands <args file> --cpu-prof`. `pnpm -C app bench:paths` measures the path nodes. All of them print their flags with `--help`.

## Rules

- Run `pnpm dprint fmt` before every commit. Never run `cargo fmt`: the repository is formatted by dprint, and rustfmt rewrites about 25 files.
- Node wasm links with `--allow-undefined` (`.cargo/config.toml`): since rustc 1.96 the host functions a node imports would be link errors otherwise. Keep it when touching the Cargo config.
- Components in `packages/ui` use Tailwind classes, not `<style>` blocks.
- `packages/graph-interface` is a package of its own: it knows no app and no node system, what it needs comes in as a prop or an option. It imports the graph types from `@nodarium/runtime`, not from `@nodarium/types` or `@nodarium/utils`, which are not published; so does `packages/ui`.
- Comments only for reasons the code can't show. No comments that restate the code.
- Nodes have few inputs. Variation and curves come from shaping an input with the random, curve and alpha nodes, not from extra inputs on every node. A generic node comes before a custom one.
- Templates get no tests of their look, numbers or structure, only that each one loads and validates. A test that needs a plant uses its own graph or a frozen copy in its fixtures.
- A link carries exactly its type. No hidden values inside a list of another type (for example a hinge inside a path list).
- A browser window that is not visible gets no animation frames: the viewer draws once on its own, the graph stays black. To check the app in a browser, drive it with a Playwright script through `window.nodarium` ([docs/AGENT_API.md](docs/AGENT_API.md)): load a graph (a text with `graph.loadSource()`), wait for the build, read the result, take a picture with `viewer.screenshot()`. Open it with `?tutorial=0`, a template with `?template=fern` and a graph or a text with the link of `nodarium link`. `nodarium render` above needs no browser.

## Where the knowledge is

- `docs/GRAPHS.md`: how to write a graph by hand, as text and as JSON
- `docs/LANGUAGE.md`: Nodscript, the reference of the text (`.nds`) every command takes; the compiler is `packages/lang`
- `docs/ARCHITECTURE.md`: nodes and their systems (core, plantarium, myzel), the runtime, migrations, how the app is put together, the key types
- `docs/ABI.md`: how the runtime and a node's wasm talk to each other
- `docs/NODE_DEFINITION.md` and `docs/DEVELOPING_NODES.md`: writing a node
- `docs/CORE.md`: the value nodes (`float`, `math`, `random`, `curve`, `alpha`, `time`, ...) and the expressions they give
- `docs/PLANTARIUM.md` and `docs/PLANT_TEMPLATES.md`: the data of the plant nodes, and how the plant templates are modelled
- `docs/MYZEL.md`: the fungi nodes and their workflow
- `docs/UX.md`: general UX practices for web apps
- `docs/AGENT_API.md`: `window.nodarium`, the API of the app for a tool or an agent in a browser
- `packages/runtime/README.md`: using the runtime without the app
- `packages/cli/README.md` and `packages/lang/README.md`: the `nodarium` command and its MCP server, and the compiler of the language
- `packages/graph-interface/README.md` and `packages/ui/README.md`: the editor and the components in another app
- `app/README.md`: the template previews

`app/src/docs.test.ts` checks that every path and `pnpm` script named in this file and in `docs/` exists. Update it here when you move a file.
