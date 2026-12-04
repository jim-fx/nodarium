# @nodarium/cli

`nodarium`, a command line to write [Nodarium](https://nodes.max-richter.dev) graphs as text and look at them without writing code: list the nodes, print a graph as text and compile text to JSON, check, run, probe and render a graph, and link to it in the app. `nodarium mcp` gives the same commands to an agent without a shell as the tools of an MCP server. It runs the graphs with [`@nodarium/runtime`](https://git.max-richter.dev/max/nodarium/src/branch/main/packages/runtime/README.md), its nodes and its templates, and reads graphs written as text with [`@nodarium/lang`](https://git.max-richter.dev/max/nodarium/src/branch/main/packages/lang/README.md). It needs Node 20 or later.

## Install

The package is in the npm registry of git.max-richter.dev. Add the scope to the `.npmrc` of your project, or to `~/.npmrc` for `npx`:

```
@nodarium:registry=https://git.max-richter.dev/api/packages/max/npm/
```

```sh
npx @nodarium/cli nodes stem
npx @nodarium/cli print fern --write my-plant.nds
npx @nodarium/cli render my-plant.nds --out .
```

Up to 3.1 the command came with `@nodarium/runtime`; it is the same command under the same name. `latest` and `@dev` are published like those of the runtime.

## Commands

In this repository it is `pnpm nodarium` in the root, with the nodes of `app/static/nodes`. Every command takes a graph written as text (`.nds`, see [Nodscript](https://git.max-richter.dev/max/nodarium/src/branch/main/docs/LANGUAGE.md)), a template id (`fern`, `porcini`, ...), the path of a JSON graph or of a `.nodarium.json` project, a link of the app, or `-` for stdin (text that starts with `nodarium <version>`, or JSON), prints JSON with `--json` and exits with 1 on an error.

A graph is quickest written as text: nodes are calls, links are names, lengths and angles carry their units, and a mistake comes back with its line and column. Start from a template, change it, and look at it:

```sh
$ nodarium print daisy --write daisy.nds
$ nodarium check daisy.nds
daisy: no issues
$ nodarium render daisy.nds --set scapes.amount=8
```

`nodarium compile daisy.nds --write daisy.json` writes the JSON graph the app saves and the runtime runs; every command takes the JSON as well.

| command                        | does                                                                                                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nodes [name...] [--type t]`   | every node with its signature and the first sentence of its description, or the inputs of named nodes                                                   |
| `check <graph...>`             | the issues of `validateGraph()`, see [Check a graph](https://git.max-richter.dev/max/nodarium/src/branch/main/packages/runtime/README.md#check-a-graph) |
| `run <graph...>`               | builds the graph, prints vertices, faces, instances and its bounds, in meters or the unit of the `meta` of a text                                       |
| `probe <graph> <node>`         | what comes out of one node: the values the nodes read from it, or its paths, instances and geometry                                                     |
| `render <graph...>`            | front, side and top view in one PNG, `<out>/<name>.png`, and a line with its size                                                                       |
| `format <graph...> [--check]`  | places the nodes without a position in columns, like loading the graph does, and writes them into the file                                              |
| `link <graph...> [--base url]` | prints a link that opens the graph in the app as a new project, `https://nodes.max-richter.dev` by default                                              |
| `print <graph>`                | the graph as Nodscript text, its groups included, `--write file.nds` into a new file                                                                    |
| `fmt <file.nds...>`            | formats a text, `--write` rewrites the file, `--check` exits with 1 when it isn't formatted                                                             |
| `compile <file.nds>`           | the JSON graph of a text, `--write file.json` into a new file                                                                                           |
| `docs [topic]`                 | the guides that come with the package, see [Docs](#docs); a list of them without a topic                                                                |
| `parts [part...]`              | small texts of the patterns of the templates, see [Parts](#parts); a list of them without a name                                                        |
| `mcp`                          | starts an MCP server on stdio with these commands as tools, see [MCP server](#mcp-server)                                                               |

`run`, `probe` and `render` check the graph first: its warnings go to stderr, a graph with an error doesn't run. They take `--seed n` (1 by default), `--time t` for the setting `time.t` and `--set key=value`, any number of times: a key with a dot after a node id sets an input of that node (`--set 4.length=0.3`), any other key a setting (`--set resolution.curve=8`). In a text a node can be named by its binding instead, `--set stems.amount=8` on `let stems = stem(…) |> gravity(…)`: of the nodes of a pipe the one that has the input, and a step of the pipe by its name when two of them have it, `--set "stems: noise.strength=0.5"` (docs/LANGUAGE.md, "Node names"). A name inside the arguments of a node is its binding and the input it sits in, `leaves.geometry.size` the `size` of the node in the `geometry` of `leaves`. Either name of `let (stipe, strands) = Stipe(…)` means its node, and the inputs of a group node are the parameters of its group. A key whose name the text doesn't have stays a setting, and a name that has no such input is an error. The value of an input is written as in the text: a length with its unit (`--set stems.length=10cm`), an angle (`45deg`, `0.8rad`, `golden`), a colour (`#C8D2C2`), a list with or without brackets (`--set 77.curve=0,0,1,1`), the name of an option (`--set 6.face=path`) or `true`; a value that doesn't fit the input is the error the text would give, like `wrong-unit: --set stems.length=45deg: stem length is a length, it got an angle`. The value of a setting is read as JSON, a word stays a word. Setting an input that an edge goes into takes the edge out for that run, a line on stderr says which (`--set stems.amount replaces the edge from random_int (stems: stem, amount)`); the nodes that led only into that edge are cut off without a warning that they don't lead to the output. The options of a select input can be given by their name or their number in a graph, `nodes` prints both. `run` prints a line for every `instance` and `instance_from_points` node, named by its binding (`leaves (instance of leaf)`) or as a step of a pipe (`heads: instance of bract 2`): how many instances it placed, on how many paths, how long and wide they are and how far the instances on one path span, the largest distance between two of their points, like the diameter of a star of bracts (`instancers` with `--json`, with `name`, `geometry`, `paths` and `across`), so a size doesn't have to be worked out from the thickness of a path. An instance node inside a group is listed too, named by the binding of the group call and its own binding in the group (`star.bracts` for `let star = scapes |> BractStar(…)`, `star.inner.bracts` when the group calls another one), so two calls of one group stay apart, `name` and `path` alike, with no frame, group title or `<` in them; when several instance nodes get one name, a chain in one binding, one in the arguments of a step of its pipe or the same group called twice in one pipe, the last one has that name and each earlier one `star.rings#1`, `star.rings#2`, counted from the start of the pipe (the steps of a chain outside a group stay `heads: instance of bract 1` with the path `heads<<`); its `--json` entry also has `group`, the name of the group (`BractStar`), and `call`, the id of the group node in the graph, and in a graph without names `name` is the ids, `87.12`. On a text with `meta { unit: cm }` (or `mm`) the lengths `run`, `probe` and `render` print are in that unit, `--json` gives meters. `run --timings` adds the ms and the output bytes of every node, `run --print-graph` prints the graph with a `version` and a position for every node instead of running it, `--write file` writes it into a file instead (`run fern --print-graph --write fern.json`). `--write` makes a new file, for one graph; it refuses a file that exists unless `--overwrite` is given. `render` takes `--out dir` (`./screenshots`), `--name name` for the name of the PNG (`<name>.png`, the name of the graph by default, only with one graph), `--size px` (512 per view), `--views` for the views and their order (`--views front` or `--views side,top`, out of `front`, `side`, `top` and `below`), `--focus x,z,r` for a close-up, `--below` for a view from below after the others, and `--node node[:output]` to draw what comes out of one node: a debug node behind it in a copy of the graph shows its geometry, its paths as tubes of their thickness in the colors `set_color` gave them (brown without) and its points as dots. `--nodes dir` reads the nodes from another folder, those of `@nodarium/runtime` by default.

`probe <graph> <node>` runs the graph with the outputs of one node tapped. The node is its id, or in a text its binding or its name: `stems` the last node of the pipe `stems`, `stems: gravity` a step of it, `heads: instance of bract 2` the second step of `heads` that places `bract` (also `heads: bract 2`, whitespace doesn't count), `stems.length` the node in the `length` of `stems`, `stems.amount` the node in the `amount` of the one step that has one; the name paths of docs/LANGUAGE.md (`stems<`) work too, and a name that fits more than one node is an error that names them. `render --node` takes the same. On a text `run`, `probe` and the lines of `--set` name every node that way, `instance (leaves)` or `heads: instance of bract` for `instance#45`, and their JSON gives `name` and the name path as `path`. For a float or integer output, like the one of `random`, `curve`, `math` or `path_info`, it prints every value a node read from it, by the edge it came through (`into instance#45 size`) and the node that read it when that is another one (`read in instance#46` for a `math` in between): how many, on how many paths, the smallest, the largest and the mean. A value set on a node is printed as it is. For a path, geometry or points output it prints the paths by depth with their lengths in meters, points and growth, every block of instances with the node that placed it, the length and width of its instances and how far those on one path span, and the extents of the geometry. It works on the nodes of the graph itself, not those inside a group.

```
$ nodarium probe daisy 37
daisy: random_int#37
  output 0 (integer): read 4 times
    into instance#30 amount: 4 values on 4 paths, 20 to 26 (mean 23)

$ nodarium probe daisy.nds scapes.amount
daisy: random_int (scapes<<<<<<.amount)
  output 0 (integer): read 1 times
    into stem (scapes<<<<<<) amount: 1 values on 1 paths, 4
```

`render --seeds` and `--times` draw a contact sheet instead, `<name>-sheet.png`: the graph built once per seed and time, a column per seed and a row per time, all at the same scale and with 256 pixels per view unless `--size` says otherwise. Every cell is labelled `s<seed> t<time>` in its top left corner. A line of JSON after the line of the PNG (or the line of `--json`) says which cell is which, with its place in pixels and its numbers; a cell that built nothing is `"empty": true`.

```sh
$ nodarium render fern --seeds 1,2,3 --times 0.3,1 --views front,top
fern: /home/me/screenshots/fern-sheet.png, a sheet of 3 × 2 cells
{"cells":[{"seed":1,"time":0.3,"column":0,"row":0,"x":0,"y":0,"triangles":94116,...},...]}
```

### A root folder

`--root dir` keeps the command inside one folder, for an agent that may only work there. Every path the command is given is resolved against `dir`: the graphs it reads, `--out`, `--write` and the PNG `--name` makes. A path that leads outside, with `..`, as an absolute path elsewhere or through a symbolic link inside the folder that points out, ends the command with one line on stderr and exit code 1, as does a link that points to nothing (a write would follow it). Template ids, links of the app and `-` for stdin work as without it. `--nodes` and `mcp` are refused under `--root`: the nodes are code the command runs, they are those of the package, and the MCP server takes no paths. `--root` is given once, a second one is refused, so a wrapper that puts it in front of the arguments of an agent can't be widened by them.

```sh
$ nodarium --root work run fern --print-graph --write fern.json
fern: wrote /home/me/work/fern.json
$ nodarium --root work render ../secret.json
../secret.json: error ../secret.json is outside the root /home/me/work
```

### Docs

`nodarium docs` lists the guides that come with the package, `nodarium docs <topic>` prints one as markdown: `graphs` (how to write a graph by hand, [docs/GRAPHS.md](https://git.max-richter.dev/max/nodarium/src/branch/main/docs/GRAPHS.md)), `language` (a graph as text, Nodscript), `plant-templates` (what the plant nodes can express and how every plant template is built), `core` (the value nodes every graph has), `plantarium` (the data of the plant nodes), `myzel` (the mushroom nodes and their workflow) and `templates`, the list of templates with their species and how each is built. A topic can also be named by its file, `PLANTARIUM.md`. A link from one guide to another points into the repository, followed by the `nodarium docs` command of the guide where the package has it. The guides name the commands of the repository, `pnpm nodarium ...`, which are `nodarium ...` here.

### Parts

`nodarium parts` lists the parts as `id: what it makes`, `nodarium parts organ-age rosette` prints their texts, `--json` gives the id, purpose, source, what to change and the text of each. A part is a small Nodscript text taken from the templates: a group (or a few bindings, `habit` and `leaf-outlines`) for one pattern of a plant, and below it a small plant that uses it, so `nodarium parts spike > spike.nds && nodarium render spike.nds` shows it. Its first lines say what it makes, which templates it comes from and what to change. Copy the group into a graph and call it. The texts are in `packages/cli/parts` of the repository, [Parts in PLANT_TEMPLATES.md](https://git.max-richter.dev/max/nodarium/src/branch/main/docs/PLANT_TEMPLATES.md#parts) says which to use for what.

`link` checks the graph like `run` and prints a link like `https://nodes.max-richter.dev/#graph=<data>`. `<data>` is the JSON of the graph, deflated and base64url; it is in the fragment, so the server never sees it. The app opens it as a new project, or the project that already has the same graph. A text (`.nds`) gives a `#source=<data>` link instead, the text deflated and base64url, under half as long (the fern: 1.3 KB against 2.8 KB); with `--set` it is the `#graph=` link of the changed graph. `--base` points it at another deployment, a preview or `http://localhost:5173`. A link given to `check`, `run` or `render` is read like a file.

`nodarium nodes` lists the nodes under a heading per system, `# core`, `# plantarium` and `# myzel`, each as a call of [Nodscript](https://git.max-richter.dev/max/nodarium/src/branch/main/docs/LANGUAGE.md): the name it is called by in a text, its inputs with their types and defaults, and after the arrow what it gives. Below it are its id and the first sentence of its description:

```
noise(plant: path, scale: float = 1, strength: float = 0.5, seed: seed, …) -> path
  max/plantarium/noise: Bends paths with smooth noise, more toward the tip.
```

A length is written with its unit (`20cm`, `5m`), an angle in degrees (`45deg`), the options of a select as `up | path`, and the types an input also takes after its own (`geometry | path`). `…` stands for the inputs the editor hides and those that read a setting. `nodes <name>` writes a node like the parameters of a group, with every input, its range after `in`, and its description in `//` lines above it:

```
// max/plantarium/noise: Bends paths with smooth noise, more toward the tip. Every segment keeps its
// length, the same seed gives the same bend.
noise(
  // The paths to bend. Only the deepest level bends, the others are passed on.
  plant: path,
  // How fine the noise is: …
  scale: float = 1 in 0.1..10,
  // How far the noise bends a path. …
  strength: float = 0.5 in 0..1,
  seed: seed,
  directional_strength: vec3 = vec3(1, 1, 1), // hidden
  octaves: integer = 1 in 1..5, // hidden
) -> path
```

At the end of the line, `hidden` are the inputs the editor hides, which the templates set, `not linkable` those that take only a value written on the node, and `setting` those that read a setting of the graph. The names of the inputs are the names of the arguments in a text and the keys of `props` in JSON. `nodes --json` gives the definitions with their `system`, the `name` a text calls them by and the `signature` of the list.

## MCP server

An agent in a chat app like Claude Desktop has no shell to run `nodarium` in. `nodarium mcp` gives it the same commands as the tools of an [MCP](https://modelcontextprotocol.io) server on stdio, so it can be asked for "a fern with wider fronds" and answer with a picture and a link. It needs the MCP SDK, `@modelcontextprotocol/sdk` 1.32 or later, an optional peer dependency that only this command loads. Without it, `nodarium mcp` stops with a line that says what to install.

Add the scope of the registry to `~/.npmrc` as in [Install](#install), then the server to the config of the client, for Claude Desktop `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "nodarium": {
      "command": "npx",
      "args": [
        "-y",
        "-p",
        "@nodarium/cli",
        "-p",
        "@modelcontextprotocol/sdk",
        "nodarium",
        "mcp"
      ]
    }
  }
}
```

`npx` installs both packages once and starts the command of the first. With the packages installed in a project, the command is the path of `node_modules/.bin/nodarium` and the arguments are `["mcp"]`. In this repository, `pnpm nodarium mcp` serves the nodes of `app/static/nodes`.

The instructions of the server tell the agent the order of the tools and how the three systems fit together: Core has the value nodes, Plantarium the paths of plants, Myzel grows mushrooms on those paths, every graph ends in the one output `max/core/output`, which takes only geometry, paths reach it through `to_geometry`, and there is one `set_color`.

| tool                                                                                           | answers with                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_nodes(query?, type?)`                                                                    | the list of `nodarium nodes`, by system; `type` as `--type`, `query` keeps the nodes whose id or description contains it                                                                                                                                        |
| `get_node(id)`                                                                                 | `nodarium nodes <id>`: the node with every input and its description; several ids separated by spaces                                                                                                                                                           |
| `list_templates()`                                                                             | the templates as `id: name (category, unit)`, below each its species and how it is built (`nodarium docs templates`)                                                                                                                                            |
| `get_template(id)`                                                                             | the graph of a template as `nodarium run <id> --print-graph` prints it                                                                                                                                                                                          |
| `list_parts()`                                                                                 | `nodarium parts`: the parts as `id: what it makes`                                                                                                                                                                                                              |
| `get_part(id)`                                                                                 | `nodarium parts <id>`: the text of a part                                                                                                                                                                                                                       |
| `print_graph(graph)`                                                                           | `nodarium print`: a template or a graph as Nodscript text                                                                                                                                                                                                       |
| `compile(text)`                                                                                | `nodarium compile`: the JSON graph of a text, then its issues with their line and column; a text with errors is an error with all of them                                                                                                                       |
| `check_graph(graph)`                                                                           | `nodarium check`: the issues of `validateGraph()`, one per line                                                                                                                                                                                                 |
| `run_graph(graph, seed?, settings?)`                                                           | `nodarium run --timings --json`: vertices, faces, bounds, the instances of every instance node, those in groups too, and the ms and bytes of every node                                                                                                         |
| `probe_node(graph, node, seed?, settings?)`                                                    | `nodarium probe`: the values the nodes read from one node, or its paths, instances and geometry with their sizes; `node` (also that of `render_graph`) is an id, or in a text a binding or the name of a node                                                   |
| `render_graph(graph, seed?, settings?, node?, output?, views?, size?, focus?, seeds?, times?)` | the PNG of `nodarium render` as an image, front, side and top view (`views: "front-side-top-below"` adds one from below, a list like `["front"]` picks them), and its numbers; `seeds` and `times` draw a sheet of at most 16 cells, as `--seeds` and `--times` |
| `graph_link(graph)`                                                                            | the link of `nodarium link`                                                                                                                                                                                                                                     |
| `get_docs(topic?)`                                                                             | `nodarium docs`: the list of the guides, or one of them                                                                                                                                                                                                         |

`graph` is the text of a graph in Nodscript, the JSON of a graph or a project file, its JSON as text, a template id or a link of the app. The instructions and the descriptions of the tools tell the model to prefer the text: it is a fraction of the size of the JSON, has names instead of ids and units on lengths and angles, and its mistakes come back with a line and column. `settings` are put on top of those of the graph like `--set resolution.curve=8`, `seed` is 1 by default. A tool and its command give the same answer for the same graph. A graph with an error doesn't run: `run_graph`, `render_graph` and `graph_link` answer with an error that lists all its issues, so the model can fix its graph. Warnings come after the answer. The prompt `write_graph` tells a model in which order to use the tools and to write the graph as text, followed by [docs/LANGUAGE.md](https://git.max-richter.dev/max/nodarium/src/branch/main/docs/LANGUAGE.md); its argument `request` is what to make. The guides are a tool, `get_docs`, not resources of MCP: a client attaches resources when its user picks them, a tool the model calls itself when it needs a guide.

What the server may reach: it reads the nodes and the templates of `@nodarium/runtime`, and nothing else; `--nodes dir` in the config points it at other nodes. `nodarium --root dir mcp` is refused, the server reads and writes no files a root could keep. The tools take a graph, never the path of a file, and write no files, `render_graph` answers with the PNG itself. A link of the app is decoded where it is, nothing is fetched. A graph may have 1 MB of JSON (`MAX_GRAPH_LINK_BYTES`, what a link may unpack to), a view of `render_graph` at most 1024 pixels. Stdout carries only the protocol: the logs of the runtime and of the nodes go to stderr. A mushroom takes a few seconds, during which the server answers nothing else.

## In code

`main(args)` runs the command with the arguments after `nodarium` and returns its exit code. `readGraphSource(target)` reads a graph as the commands do, from a template id, a file (JSON or `.nds`), a link of the app or `-`; `checkSource()` compiles a text and checks the graph like `nodarium check`, the issues of the text with their line and column.

## License

MIT, see [LICENSE](./LICENSE).
