# Writing a graph by hand

Write a graph as text, in Nodscript (a `.nds` file, [LANGUAGE.md](./LANGUAGE.md)). The text compiles to the JSON graph the app and the runtime load, described below; nodes are calls and links are names, so there are no ids and no edge list to keep in order. The quickest start is a template: `packages/runtime/templates/source` holds every template as text, and `pnpm nodarium print fern --write fern.nds` writes one into a new file. `pnpm nodarium nodes` lists the nodes as calls and `pnpm nodarium nodes stem noise` shows their inputs. Outside the repository, `npx @nodarium/cli` is the same command (see `packages/cli/README.md`), and `nodarium mcp` gives its commands to an agent without a shell as MCP tools.

A small plant, a stem bent by gravity with eight leaves:

```nds
nodarium 20
settings { resolution.curve: 16 }

let stems = stem(length: 40cm, thickness: 1cm) |> gravity(strength: 0.3)
let leaves = stems |> instance(geometry: leaf(size: 5cm), amount: 8)

output(to_geometry(leaves))
```

`nodarium 20` is the version of the graph format. `|>` passes the stem into the main input of `gravity`, `stems` names the result, and `leaf(…)` written inside `instance` is the link into its `geometry`. Inputs left out take the default of the node. Lengths take a unit, `40cm`; a bare number on a length is meters and on an angle radians.

Every graph ends in the one output, `max/core/output` (`output(…)` in a text), which shows geometry and instances and takes nothing else. Paths become geometry in a `to_geometry` before it: every path a tube of its thickness, geometry and instances passed on. `check` says so when a path goes into the output. Every template is one of three shapes:

- **A plant**: `stem` → `noise`, `gravity`, `branch` and the other nodes that change paths → `to_geometry`, which makes a tube of every path, → `output`.
- **A plant with leaves**: a `shape` into `leaf` (or the veins into `leaf_surface`) is the geometry of an `instance`, which places it along the paths, and the `instance` goes into the `to_geometry` before the `output`.
- **A mushroom**: Stipe, Cap and Gills groups, their strands joined into `hyphae_to_mesh`, its geometry and the one of the gills joined by `join`, through a `to_geometry` (which passes the geometry on as it is) into the `output`. [MYZEL.md](./MYZEL.md) describes the groups, [PLANTARIUM.md](./PLANTARIUM.md) the data of paths, points and instances.

Then the loop: `pnpm nodarium check plant.nds` names every mistake with its line and a fix, `pnpm nodarium render plant.nds --out screenshots` draws it, `--node stems` draws what comes out of one node alone, `--seeds 1,2,3,4` draws four seeds side by side in one sheet (`--times 0.25,0.5,1` the growth, `--views front` one view), and `pnpm nodarium run plant.nds --set stems.strength=0.6 --timings` tries another value and shows what every node costs. `run` prints how many instances every `instance` node placed, how long and wide they are and how far those on one path span, the diameter of a ring of petals, in the unit of `meta`. `--set` takes the name of a binding and an input (`stems.strength` is the `strength` of the node of the chain `stems` that has it), also an input that a link goes into (the link is left out for that run) and the points of a curve as a list of numbers, `--set 7.curve=0,0,0.5,1,1,1`. When a part comes out too large, missing or the same everywhere, `pnpm nodarium probe plant.nds stems` shows what comes out of one node: for a `random`, `curve`, `math` or `path_info` every value the nodes read from it, where and on how many paths, smallest, largest and mean, for a path or geometry output the paths by depth and the instances with their sizes in meters. `probe` and `render --node` take the name of a binding or of a node ([LANGUAGE.md](./LANGUAGE.md), "Node names"): `stems` is the last node of the pipe `stems`, `stems: gravity` a step of it, `heads: instance of bract 2` (or `heads: bract 2`) the second `instance` of a `bract` in the pipe `heads`, `stems.length` the node in the `length` of `stems`, and `stems.amount` is the node in the `amount` of the one step of the pipe that has one. A name that fits several nodes is an error that names them. `run`, `probe` and the lines of `--set` name the nodes of a text the same way, `instance (leaves)`, `heads: instance of bract`.

To look at the graph in the editor, `pnpm nodarium link plant.nds` prints a link that opens it in the app as a new project, `--base` points the link at another deployment, like `--base http://localhost:5173` for the dev server. The text travels in the fragment of the link (`#source=`), deflated and base64url, it is not sent to the server; the app compiles it when it opens. With `--set` the link holds the changed graph as JSON (`#graph=`), like the link of a JSON graph, which is about twice as long. A template opens with `/?template=fern`. [AGENT_API.md](./AGENT_API.md) lists the parameters of the address. In the app, the Code tab of the Graph Source panel shows the open graph as text and applies what is typed.

## The JSON

The text compiles to a JSON graph, the format the app saves, the runtime runs and the migrations work on. `pnpm nodarium compile plant.nds --write plant.json` writes it, `pnpm -s nodarium run fern --print-graph > fern.json` prints a template with every field filled in (`-s` keeps the lines of pnpm out of the file), `--write fern.json` instead of the `>` writes it into a new file. Every command takes the JSON as well as the text. The plant above as JSON:

```json
{
  "version": 20,
  "settings": { "resolution.curve": 16 },
  "nodes": [
    { "id": 1, "type": "max/plantarium/stem", "props": { "length": 0.4, "thickness": 0.01 } },
    { "id": 2, "type": "max/plantarium/gravity", "props": { "strength": 0.3 } },
    { "id": 3, "type": "max/plantarium/leaf", "props": { "size": 0.05 } },
    { "id": 4, "type": "max/plantarium/instance", "props": { "amount": 8 } },
    { "id": 5, "type": "max/plantarium/to_geometry" },
    { "id": 6, "type": "max/core/output" }
  ],
  "edges": [
    [1, 0, 2, "plant"],
    [2, 0, 4, "plant"],
    [3, 0, 4, "geometry"],
    [4, 0, 5, "input"],
    [5, 0, 6, "input"]
  ]
}
```

- `version` is the version of the graph format, `CURRENT_GRAPH_VERSION` of the runtime (`--print-graph` writes it). A graph without one is migrated from version 0, which renames inputs of today, `check` warns about it.
- Every angle is in radians: the `rotation` of `branch`, `instance`, `points_on_path` and `trunk_kink`, every `angle`, the `opening` of `umbel`, the `amount` of `deform` and the curls of `leaf`. 2.3998 is the golden angle (137.5°), 3.1416 half a turn (two ranks, opposite), 1.5708 a right angle. Up to version 13 most of them took degrees and `deform` turns. A graph with an older `version` is converted when it loads: a value set on a node is multiplied by π/180 (2π for `deform`), a `random`, `curve` or `float` that only feeds angles has its range or value scaled, and any other node that feeds an angle keeps its value and gets a `math` node that multiplies it on the way. So an old graph builds the same plant, `run --print-graph` writes it in radians. `roll` and `twist` count whole turns and the `strength` of `gravity` is a share of a right angle, they stay as they were.
- A node has an `id`, unique in its graph, its `type` and the values of its inputs in `props`. Inputs left out take the default of the node. A `select` takes the name of an option or its number (`"op_type": "multiply"` or `2`), `nodes` prints both (`0 add, 1 subtract, 2 multiply, 3 divide`), a boolean `true`, `false`, 1 or 0, a `curve` or `shape` a flat list of numbers. Lengths, thicknesses and heights are meters, also in a graph whose `meta` says `"unit": "cm"`: the unit only changes what the editor shows. The range `nodes` prints after an input, like `[0..1]`, is the range of its slider in the editor, values outside it work, `check` warns only about one far outside. `position` is where the node sits in the editor, a node without one is placed in columns when the graph is loaded, `pnpm nodarium format` writes those positions into the file.
- An edge is `[from node, output index, to node, input name]`: output 0 of the stem goes into the input `plant` of gravity. An input takes the type of its socket or one it `accepts`, `nodes` shows both; a float input also takes an integer, like the output of `round`. A number input takes a link too, from `random`, `math`, `curve` or `alpha`, which is how values change along a path or from one stem to the next.
- `settings` are the values of the graph that inputs with a `setting` read, like `resolution.curve` (points along a path), `resolution.circle`, `resolution.field` and the `time.t` of the mushrooms.
- `groups` hold the nodes of a group of the editor, each with its own `nodes` and `edges`. A node of type `__internal/group/instance` with `props.groupId` runs one, the templates of the mushrooms use them. A graph without groups can leave the list out.
- `frames` name parts of a graph in the editor: `{ "id": 1, "label": "Leaves", "color": "green", "nodes": [3, 4] }` draws a box labelled "Leaves" around the nodes 3 and 4. The graph and every group have their own list, a frame holds nodes of its own level, each node is in one frame at most, and the box is always the one around its nodes. `color` is one of `gray` (when left out), `green`, `brown`, `blue`, `red` and `violet`, every theme has its own shade of each. Frames change nothing the graph builds, `check` warns about one that names a node that doesn't exist. A graph without frames leaves the list out.

With JSON, `--set 2.strength=0.6`, `probe plant.json 7` and `render --node 2` name a node by its id. `pnpm nodarium print plant.json` turns a JSON graph into text.
