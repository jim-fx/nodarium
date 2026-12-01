# Nodscript (draft)

**Status: compiling and printing work, groups, helpers and older versions included.** Every template prints as text that builds the same. The plan and its issues are in milestone "Nodscript" (#553). `packages/lang/examples` holds the fern, the daisy and the Arnica as text. Each of them compiles, and the fern and the daisy build the same as their templates; the Arnica's template is on another branch.

Nodscript is a text form of a Nodarium graph, written to be easy for a person or an LLM to write and to read. A `.nds` file compiles to the same JSON graph that [GRAPHS.md](./GRAPHS.md) describes (with `compileGraph()` of `@nodarium/lang`, `packages/lang`), and a graph prints as a `.nds` file. Compiling is exact. Printing loses what the text doesn't hold (see "What the text doesn't hold" below).

Every command of `nodarium` takes a `.nds` file, or text that starts with `nodarium <version>` on stdin; so does every tool of `nodarium mcp` that takes a graph:

```bash
pnpm nodarium check plant.nds          # the mistakes, as plant:12:5: error unknown-input: …
pnpm nodarium render plant.nds         # screenshots/plant.png
pnpm -s nodarium run plant.nds --print-graph > plant.json   # the JSON it compiles to
```

Three commands turn one form into the other:

```bash
pnpm nodarium print fern                       # a template or a graph file as text
pnpm nodarium print fern --write fern.nds      # into a new file
pnpm nodarium fmt plant.nds                    # the text in the one style, --write rewrites the file
pnpm nodarium compile plant.nds --write plant.json   # the JSON graph of a text
```

`fmt --check` exits with 1 for a text that isn't formatted. In code they are `printGraph(graph, definitions)`, `formatSource(text)` and `compileGraph(text, definitions)` of `@nodarium/lang`.

`pnpm nodarium nodes` writes every node as a call, with the types and defaults of its inputs in the syntax of the text, and `nodes stem` every input like the parameters of a group:

```
stem(origin: vec3 = vec3(0, 0, 0), points: points, amount: integer = 1, length: float = 5m, thickness: float = 20cm, …) -> path
```

`--set` takes the name of a binding where it takes the id of a node: `pnpm nodarium render plant.nds --set stems.amount=8` sets the `amount` of the node of the chain `stems` that has it (`stems<` is the node before the last of the chain). `nodarium mcp` has the tools `print_graph` and `compile`, and tells the model to write its graphs as text.

In the app, the Code tab of the Graph Source panel (in the advanced mode) shows the open graph as text and prints it again when the graph changes (`app/src/lib/code`). It completes the names of nodes and inputs, shows the description of a node or input under the pointer and marks the mistakes of what is typed. A text without errors is applied to the graph 300 ms after the typing stopped, as one undo step (`app/src/lib/code/text-graph.ts`): a node keeps the node of the graph that had its name path and type, a node moved along a chain of pipes the one at its place in the chain, any other the one that is the same and goes the same way, and with it its id (so its random values), its position, its muted flag and its exposed inputs. The other nodes are new and placed next to the nodes they feed, the nodes the text lost are removed. Groups keep theirs by their name or by what they hold, and the labels and steps of their inputs. While the text has errors the graph stays as it is. When the graph changes in the editor and the text has no edits that aren't applied, the text is printed again with the names of its bindings.

## A plant

```
nodarium 19
settings { resolution.curve: 16 }

let stems = stem(length: 40cm, thickness: 1cm) |> gravity(strength: 0.3)
let leaves = stems |> instance(geometry: leaf(size: 10cm), amount: 8, size: 0.5)

output(to_geometry(leaves))
```

This is the plant of [GRAPHS.md](./GRAPHS.md), 6 nodes and 5 edges, without one id.

## The file

- `nodarium 19` on the first line: the version of the graph format the text is written for. Without it, the text is written for the current version. A text of an older version is migrated, see "Older versions" below.
- `meta { title: "Daisy", unit: cm }`: the `meta` of the graph.
- `settings { time.t: 1, resolution.curve: 40 }`: the `settings` of the graph.
- Then the statements, in any order. A binding can be used before the line that makes it, but a cycle is an error.
- `// comment` until the end of the line.

## Nodes and links

A call is a node. Its name is the last part of the node's id (`stem` for `max/plantarium/stem`). A name that more than one collection has is written with the collection (`plantarium.join`) or the full id (`max/plantarium/join`); the short name alone is an error that lists them, and `print` writes the collection where the short name is not unique. So is the node of a collection named like a helper: `core.lerp`. `nodarium nodes` lists the names and the inputs.

Arguments are named after the inputs of the node, or positional in the order of the node's inputs. Named arguments may follow positional ones. An input that is left out keeps its default. A node given positionally skips the inputs that take only a value written on the node, like the points of a `curve`: `curve(time, max: 2)` reads `time`, `curve([0,0, 1,1], time)` has both.

```
let crown = spiral(amount: random_int(17, 27), height: 5.44cm)
let fronds = branch_from_points(points: crown, length: 30cm, taper: 0.6)
```

`let name = …` gives a node a name. Every use of the name is a link from that node. A node used once can stay where it is used, without a name: `instance(geometry: leaf(size: 10cm))` is the link from the `leaf` to the `geometry` of the `instance`.

`a |> f(…)` passes `a` to the **main input** of `f`: the first input of `f` that takes the type of `a`. A chain of nodes that change paths reads from top to bottom:

```
let fronds = branch_from_points(points: crown)
  |> noise(scale: 10.47, strength: 0.0076)
  |> gravity(strength: 0.5)
  |> set_color(#58802E)
```

A node with several outputs gives them by label or by number: `let (stipe, strands) = Stipe(age: 0.5)`, `path_info(...).length`, `node(...).1`.

## Values

| write                           | means                                                                                         |
| ------------------------------- | --------------------------------------------------------------------------------------------- |
| `0.3`, `-2`, `17`               | a number                                                                                      |
| `12cm`, `4mm`, `0.4m`           | a length, stored in meters; only on an input with the unit `m`                                |
| `45deg`, `0.8rad`, `1turn`      | an angle, stored in radians; only on an input with the unit `rad`, or as a factor: `x * 1deg` |
| `#F9BF0F`                       | a color                                                                                       |
| `[0,0, 0.5,1, 1,0.4]`           | the points of a `curve` or a `shape`, x and y in turn                                         |
| `vec3(0, 2mm, 0)`               | a vector                                                                                      |
| `true`, `false`                 | a boolean                                                                                     |
| `multiply`, `"parent position"` | an option of a `select`, by name                                                              |
| `uniform`                       | a boolean input named alone is `true`: `random(0.8, 1.2, uniform, once)`                      |
| `pi`, `tau`, `golden`           | 3.1416, 6.2832 and the golden angle 2.3998                                                    |

A number without a unit on a length is meters, and on an angle radians, as in the JSON. A unit goes through the value nodes and the arithmetic to the input: `random(4cm, 7cm) * growth` is a length, `curve(min: 3deg, max: 80deg)` an angle. A length on an angle, or a length on an input without a unit like `strength`, is an error; so are a length times a length and a length plus an angle.

## Expressions

The value nodes of [CORE.md](./CORE.md) are written as expressions:

| write                                         | node                                                                                              |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `a + b`, `a - b`, `a * b`, `a / b`, `-a`      | `math`; arithmetic on plain numbers is done when compiling                                        |
| `random(0.8, 1.2)`, `random_int(3, 8)`        | `random`, `random_int`, with `uniform`, `per_path`, `once`, `per_instance`                        |
| `round(x)`                                    | `round`                                                                                           |
| `curve([0,0, 1,1], x, min: 0, max: 2)`        | `curve`, read at `x`; without `x` at alpha                                                        |
| `wave(shape: tooth, count: 8)`                | `wave`                                                                                            |
| `alpha`, `alpha.across`, `alpha.vein`         | `alpha` with its `direction`                                                                      |
| `path.position`, `path.length`, `path.age`, … | `path_info` with its `info`                                                                       |
| `time`                                        | `time`                                                                                            |
| `mix_color(#3E682A, #4C6E2E, factor: alpha)`  | `mix_color`                                                                                       |
| `lerp(a, b, t)`                               | `a + (b - a) * t`: from a at t = 0 to b at t = 1, three `math` nodes                              |
| `clamp(x, min, max)`                          | x held between min and max: a straight `curve` from min to max, read at `(x - min) / (max - min)` |

```
size: curve([0,0.6, 0.5,1, 1,0.2], max: 1.5) * random(0.34, 0.56)
angle: (curve([0,0, 1,1], min: 40, max: 80) + random(-8, 8)) * 1deg
```

`lerp` and `clamp` are helpers: they are no nodes of their own but the value nodes they stand for, and `print` writes the helper again where it finds that shape. Their arguments are named `a`, `b`, `t` and `x`, `min`, `max`, a pipe goes into the first one (`time |> clamp(0.2, 0.8)`), and of numbers alone they give a number. `a` is made once and read twice. a and b, or x, min and max, have one unit, t has none. The ids of their nodes come from the name path of the helper, a word for each part: `stems.length` is the result, `stems.length.range` and `stems.length.step` are `b - a` and `· t` of a lerp in the `length` of `stems`; `.offset`, `.range` and `.value` are `x - min`, `max - min` and the quotient of a clamp. A group named `lerp` or `clamp` takes the place of the helper.

`debug(x)` makes a debug node (`__internal/node/debug`), which shows x in the viewer like the debug node of the editor: `debug(stems |> gravity(), amount: 0.5)`. It is a statement of its own like `output`, and stands in a frame like any other.

## Frames

```
frame "Leaflets" green {
  let leaflet = leaf(shape([50,100, 45,94, 43,84, 50,0]), size: 12cm)
}
```

Every node a statement in the block makes belongs to the frame, also the nodes written inside its arguments. A frame holds no other frame. The colors are those of [GRAPHS.md](./GRAPHS.md): `gray`, `green`, `brown`, `blue`, `red`, `violet`.

## Groups

```
nodarium 19

group Stipe(
  // 0 = not come up yet, about 0.3 = a domed button, 1 = an old funnel
  age: float = 1 in 0..1,
  radius: float = 3cm in 0..10cm,
  color: color = #E8B04A,
  places: points,
) -> (stipe: path, strands: path) {
  let stipe = places
    |> stem(length: radius * 2 * age, thickness: radius * 0.3)
    |> set_color(color)
  return (stipe, stipe |> strands(amount: 64))
}

let (stipe, strands) = Stipe(age: random(0.3, 1, once), places: spiral(amount: 5).points)
output(to_geometry(join(stipe, strands)))
```

A group is a function. Its parameters are the inputs of the group node: `name: type`, then `= value` for the default and `in min..max` for the slider, both written as plain values. The `//` lines right above a parameter are its description, and its label comes from its name (`length_open` is "Length open"). A parameter has the unit of its values, `radius` above is a length; inside the group it is a plain value, which a group may scale into an input without a unit. The types are `float`, `integer`, `boolean`, `color`, `vec3`, `curve`, `shape`, `seed`, `geometry`, `path`, `points`, `force`, `pattern` and `any`.

`-> (name: type, …)` are the outputs, and `return (a, b)` (or `return a` for one) says what goes into them. Inside the group, the parameters are the outputs of its Group Input node, and the bindings are its own: a group sees no binding of the graph, and the graph none of a group.

A call is a group node: `Stipe(age: 0.5)`, its outputs are read like those of any node, `let (a, b) = Stipe()`, `Stipe().strands` or `Stipe().1`. A group can call another group, but not itself. Groups are defined outside every frame and in any order, a group may hold frames of its own. The name of the group in the graph comes from its name in the text: `BirchLeaf` is "Birch leaf".

The ids of the nodes of a group come from their name paths inside it, with the name of the group in front (`Stipe/stipe`), and the Group Input and Group Output node have `Stipe/(input)` and `Stipe/(output)`. No id is taken twice in the whole graph.

## Older versions

`nodarium 13` says the text is the graph of version 13: it is compiled with the nodes of today, its numbers stand as that version stored them, and the graph is migrated from 13 to today with `migrateGraph()`, like a saved graph of version 13. So the migrations whose effect lives in values work on old text: a plain `30` on the angle of a `branch` was degrees up to version 13 and comes out as 0.5236 rad, a `to_geometry` of a text before 17 bakes its instances. An input the node no longer has, or a node that is gone, is an error, as in a text of today: the catalog is that of today.

A unit says what a value is in every version: `30deg` is 30 degrees also in a text of version 13, the compiler writes it as the degrees the migration turns into radians. A value node that carries an angle unit into one of the angles the migration of version 14 converts is an error in a text before 14, the migration would scale it once more; such a text writes those angles as plain degrees. A version above the current one is an error. `print` always writes the current version.

## What the text doesn't hold

The text is the graph without the editor: it holds what the graph builds, not how the editor shows it. Printing a graph drops:

- **node ids.** A node's id comes from its place in the text, its binding and the argument it sits in. So reordering lines doesn't change the plant. Renaming a binding gives its nodes new ids, and with them new random values. Printing an existing graph and compiling it again gives the same nodes and links, but with new ids, and so other random values.
- **positions**: a compiled graph is laid out by frame when it is loaded.
- **muted nodes**: printed as if they were not muted.
- **hidden inputs**: the text doesn't know which inputs the editor hides. Every input is written the same way, and `exposed` is not printed.
- comments, names and the line breaks of the text, when a graph is printed that wasn't compiled from text.
- values that a link replaces, and values equal to the default.
- of a group: the labels of its inputs and outputs, which come back from the names, the `step` of a slider, and the positions of its nodes.
- an `alpha` linked into the `value` of a `curve` or `wave`, which reads alpha anyway, and the `value` written on one, which it never reads.

## Printing

`print` writes a graph in the style `fmt` gives a text: every line within 100 columns, a call on one line when it fits and one argument per line when not, a chain of pipes one `|>` per line.

- A node gets a `let` when more than one link leaves it, when it is read in another frame, or when it is a chain of pipes that would stand inside the arguments of another node. Every other node is written where it is read: value nodes as expressions, a node read through its main input as a pipe. `time`, `alpha` and `path.…` are always written in place, a copy of them builds the same.
- A binding keeps the name `names` gives for its node (the app passes the names of the last text), while no other binding has it. Every other binding is named after what it makes. The last binding of a frame takes the name of the frame (`fronds`), the others the frame and what the chain makes (`leaflet_leaves`, `rosette_stems`), a value the frame it ends in and what it is there (`frond_age` when it reads the time, `leaflet_color`, `scape_length`). A name taken twice gets a number.
- Defaults are left out, the `min` and `max` of `random` never.
- A length is written in the unit of the project, an angle in `deg` when that is exact and in `rad` otherwise; in a product the unit goes on one factor, a number when there is one. Colours are hex, options and flags are words.
- The groups come first, every group after the groups it uses, then the frames in reading order, by the position of their nodes, then the bindings without a frame, then `output`.
- A group is named after its name in the graph (`BirchLeaf` for "Birch leaf"), its parameters after the keys of its inputs and its results after the labels of its outputs. The description of an input becomes the comment above its parameter. The label of an input is not printed, it comes back from the name.

Compiling a printed graph builds the same (`fingerprint` doesn't change), with other ids and so other random values, and printing what it compiles to gives the same text again. A prop of an input the node no longer has, left by an old version, is not printed; it builds nothing. `packages/cli/src/round-trips-test-utils.ts` checks this for every template, migration fixture and test graph of the app, and builds both with the ids of the original, those inside the groups too, to compare the results.
