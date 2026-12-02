# Nodscript

Nodscript is a text form of a Nodarium graph, written to be easy for a person or an LLM to write and to read: nodes are calls, links are names, and there are no ids and no edge list. A `.nds` file compiles to the JSON graph that [GRAPHS.md](./GRAPHS.md) describes, which the runtime, the app and the migrations work on. A graph prints as a `.nds` file. Compiling is exact: the same text always gives the same graph, with the same node ids. Printing keeps what the graph builds and drops what only the editor shows (see "What a round trip loses").

The compiler and the printer are `@nodarium/lang` (`packages/lang`): `compileGraph(text, definitions)`, `printGraph(graph, definitions)` and `formatSource(text)`. The text of every template is in `packages/runtime/templates/source`, one `<id>.nds` per template.

## Commands

Every command of `nodarium` takes a `.nds` file, or text that starts with `nodarium <version>` on stdin; so does every tool of `nodarium mcp` that takes a graph:

```bash
pnpm nodarium check plant.nds          # the mistakes, as plant:12:5: error unknown-input: …
pnpm nodarium render plant.nds         # screenshots/plant.png
pnpm nodarium run plant.nds --timings  # size, instances, the ms of every node
```

Three commands turn one form into the other:

```bash
pnpm nodarium print fern                       # a template or a graph file as text
pnpm nodarium print fern --write fern.nds      # into a new file
pnpm nodarium fmt plant.nds                    # the text in the one style, --write rewrites the file
pnpm nodarium compile plant.nds --write plant.json   # the JSON graph of a text
pnpm nodarium link plant.nds                   # a #source= link that opens the text in the app
```

`pnpm nodarium parts` lists the parts, small texts of the patterns of the templates with a group to copy into a plant, and `pnpm nodarium parts rosette` prints one (Parts in [PLANT_TEMPLATES.md](./PLANT_TEMPLATES.md#parts)). `fmt --check` exits with 1 for a text that isn't formatted. `pnpm nodarium nodes` writes every node as a call, with the types and defaults of its inputs in the syntax of the text, and `nodes stem` every input like the parameters of a group:

```
stem(origin: vec3 = vec3(0, 0, 0), points: points, amount: integer = 1, length: float = 5m, thickness: float = 20cm, …) -> path
```

`--set` takes the name of a binding where it takes the id of a node: `pnpm nodarium render plant.nds --set stems.amount=8` sets the `amount` of the node of the pipe `stems` that has it. Its value is written as in the text, `--set stems.length=10cm` or `--set leaves.color=#C8D2C2`, and a unit that doesn't fit the input is the same `wrong-unit` error. `probe` and `render --node` take a binding or the name of a node ([Node names](#node-names)) for the node to look at, `pnpm nodarium probe plant.nds "heads: bract 2"`, and `run`, `probe` and the lines of `--set` name the nodes the same way, `instance (leaves)` or `heads: instance of bract` where a graph in JSON gives `instance#45`. Their lengths are in the unit of `meta`, `run` of a text with `meta { unit: cm }` prints centimeters; `--json` gives meters. `nodarium mcp` has the tools `print_graph` and `compile`, and tells the model to write its graphs as text.

## A plant

```nds
nodarium 20
settings { resolution.curve: 16 }

let stems = stem(length: 40cm, thickness: 1cm) |> gravity(strength: 0.3)
let leaves = stems |> instance(geometry: leaf(size: 5cm), amount: 8)

output(to_geometry(leaves))
```

This is the plant of [GRAPHS.md](./GRAPHS.md), 6 nodes and 5 edges, without one id. A plant with frames and value nodes:

```nds
nodarium 20
meta { title: "Small plant", unit: cm }
settings { time.t: 1, resolution.curve: 24 }

frame "Stems" brown {
  let stems = stem(
    origin: vec3(random(-8cm, 8cm), 0, random(-8cm, 8cm)),
    amount: random_int(4, 8),
    length: random(40cm, 60cm) * curve(time, min: 0.5),
    thickness: 0.5cm,
  )
    |> noise(scale: 8, strength: 0.05)
    |> gravity(strength: random(0.2, 0.5, uniform, once))
    |> set_color(#587836)
}

frame "Leaves" green {
  let leaves = stems |> instance(
    geometry: leaf(size: 6cm, y_curve: 40deg)
      |> set_color(mix_color(#324E26, #64863C, factor: alpha)),
    amount: random_int(8, 14),
    scale: curve([0,0.4, 1,1]),
    angle: curve(min: 20deg, max: 60deg),
  )
}

output(to_geometry(leaves))
```

## The file

- `nodarium 20` on the first line: the version of the graph format the text is written for. A text of an older version is migrated, see "Older versions". Without the line, the text is written for the current version; the commands then know it as text only by its `.nds` extension, not on stdin. `//` comment lines may stand before it.
- `meta { title: "Daisy", unit: cm }`: the `meta` of the graph. A value is a word or a text in quotes.
- `settings { time.t: 1, resolution.curve: 40 }`: the `settings` of the graph. A value is a number, `true`, `false` or a text in quotes. A value written with a unit is stored in meters or radians like any other.
- Then the statements, in any order: `let` bindings, `frame` blocks, `group` definitions and statements without a name, like `output(…)`. A binding can be used before the line that makes it, but a cycle is an error.
- `// comment` until the end of the line. `#` only starts a color.

A statement ends where the expression ends; there is no `;`. A line that starts with `(` or `[` starts a new statement, a line that starts with `|>`, an operator or `.` continues the one before.

## Words and numbers

- A name is a letter or `_`, then letters, digits and `_`: `stems`, `leaf_age`, `BirchLeaf`. Case matters.
- `let`, `frame`, `group`, `return`, `meta` and `settings` start statements and can't name a binding. `in` stands in the parameters of a group. `time`, `alpha`, `path`, `true`, `false`, `pi`, `tau` and `golden` are words of the language, a binding of the same name hides them.
- A number is digits with an optional fraction and exponent: `17`, `0.3`, `1.5e-3`. It starts with a digit, `.5` is a mistake, `0.5` is right. A minus in front is the operator `-`.
- A unit follows the number without a space: `12cm`, `45deg`. Another word right after a number is an error that lists the units.
- A color is `#` and six hex digits, `#58802E`.
- A text in quotes runs to the next `"` on the same line and has no escapes. It is the label of a frame, a value of `meta` or an option of a select: `"parent position"`.

## Nodes and links

A call is a node. Its name is the last part of the node's id (`stem` for `max/plantarium/stem`). A name that more than one collection has is written with the collection (`plantarium.join`) or the full id with dots (`max.plantarium.join`); the short name alone is an error that lists them, and `print` writes the collection where the short name is not unique. So is the node of a collection named like a helper: `core.lerp`. `nodarium nodes` lists the names and the inputs.

Arguments are named after the inputs of the node, or positional in the order of the node's inputs. Named arguments may follow positional ones. An input that is left out keeps its default. A node given positionally skips the inputs that take only a value written on the node, like the points of a `curve`: `curve(time, max: 2)` reads `time`, `curve([0,0, 1,1], time)` has both. An input that the editor hides is written like any other.

```nds
nodarium 20

let crown = spiral(amount: random_int(17, 27), height: 5.44cm)
let fronds = branch_from_points(points: crown, length: 30cm, taper: 0.6)

output(to_geometry(fronds))
```

`let name = …` gives a node a name. Every use of the name is a link from that node, so a node used twice is written once, with a `let`. A node used once can stay where it is used, without a name: `instance(geometry: leaf(size: 10cm))` is the link from the `leaf` to the `geometry` of the `instance`. A binding of a plain value, like `let reach = 40cm`, makes no node: every use writes the value. A binding that nothing uses still makes its nodes.

A node with several outputs gives them by label or by number: `let (stipe, strands) = Stipe(age: 0.5)`, `path_info(…).length`, `node(…).1`. Without either, a node gives its first output. The names of `let (a, b)` take the outputs in order, the node is made once.

A statement without a name is a node too, usually the one `output` at the end: `output(to_geometry(leaves))`. `debug(x)` makes a debug node (`__internal/node/debug`), which shows x in the viewer like the debug node of the editor: `debug(stems |> gravity(), amount: 0.5)`. It is a statement of its own like `output`, and stands in a frame like any other.

## Pipes

`a |> f(…)` passes `a` to the **main input** of `f`: the first input of `f` that takes the type of `a`, leaving out the inputs that take only a value written on the node. `spiral(…) |> branch_from_points()` goes into `points`, because the first input, `plant`, takes a path. A chain of nodes that change paths reads from top to bottom:

```nds
nodarium 20

let fronds = spiral(amount: 22)
  |> branch_from_points(length: 40cm)
  |> noise(scale: 10.47, strength: 0.0076)
  |> gravity(strength: 0.5)
  |> set_color(#58802E)

output(to_geometry(fronds))
```

Positional arguments after a pipe skip the piped input: `stems |> set_color(#60783E)`. A node without arguments may leave out the brackets: `stems |> gravity`. A plain value has no main input to go to: `0.5 |> f()` is an error, a node like `time |> clamp(0.2, 0.8)` is not.

`|>` binds weakest: `a * b |> f()` pipes the product, `stems |> f() |> g()` is `g(f(stems))`. Inside an argument a pipe ends at the next `,` or `)`.

## Values

| write                           | means                                                                                         |
| ------------------------------- | --------------------------------------------------------------------------------------------- |
| `0.3`, `-2`, `17`, `1e-3`       | a number                                                                                      |
| `12cm`, `4mm`, `0.4m`           | a length, stored in meters; only on an input with the unit `m`                                |
| `45deg`, `0.8rad`, `1turn`      | an angle, stored in radians; only on an input with the unit `rad`, or as a factor: `x * 1deg` |
| `#F9BF0F`                       | a color                                                                                       |
| `[0,0, 0.5,1, 1,0.4]`           | the points of a `curve` or a `shape`, x and y in turn                                         |
| `vec3(0, 2mm, 0)`               | a vector                                                                                      |
| `true`, `false`                 | a boolean; `1` and `0` work as well                                                           |
| `multiply`, `"parent position"` | an option of a `select`, by name; a space in the name may be written as `_`                   |
| `uniform`                       | a boolean input named alone is `true`: `random(0.8, 1.2, uniform, once)`                      |
| `pi`, `tau`, `golden`           | 3.1416, 6.2832 and the golden angle 2.3998                                                    |

`vec3(…)` of three plain numbers is a value written on the node. With a node among its arguments it is the `vec3` node: `vec3(0, random(1cm, 2cm), 0)`. A list holds plain numbers, also with units, but no nodes, and a curve or shape needs an even number of them. An integer input takes only a whole number.

## Units

A number without a unit on a length is meters, and on an angle radians, as in the JSON. `12` on the `length` of a `stem` is twelve meters.

A unit goes through the value nodes and the arithmetic to the input:

- `random` passes on the unit of its `min` and `max`, `curve` of its `min` and `max`, `float` of its `value`, `vec3` of `x`, `y` and `z`, `math` of `a` and `b`. So `random(4cm, 7cm) * growth` is a length, `curve(min: 3deg, max: 80deg)` an angle.
- `+` and `-` keep the unit of the side that has one; a length plus an angle is an error.
- `*` keeps the unit of the one factor that has one; a length times a length is an error, there is no input for an area.
- `/` keeps the unit of the left side when the right has none, a length divided by a length has no unit; dividing by a length or an angle anything else is an error.

A value with a unit on an input of another unit is an error, and so is one on an input without a unit, like `strength`: write the plain number there. A node or a list that mixes lengths and angles is an error. Inside a group a parameter has no unit, see "Groups".

An organ has its real size: the `size` of `leaf` and `revolve` is their length, `leaf(size: 3cm)` is a leaf 3 cm long. `instance` and `instance_from_points` only scale what they place, by their `scale` (and `leaf_surface` its veins by its `scale`), which has the unit `scale`: a plain factor, 1 the geometry as it is. A length on a scale is an error, and a plain number on the size of a leaf or revolve a warning, as it is read as meters: `leaf(size: 0.035)` is a leaf of 3.5 cm. A curve of `alpha` on the scale makes the instances smaller toward the tip of the path, and `path.thickness + 0.01` scales them by the thickness of the path where they sit, as instances did before version 20:

```nds
nodarium 20

let stems = stem(length: 20cm, thickness: 3mm)
let leaves = stems |> instance(geometry: leaf(size: 3.5cm), amount: 6, scale: curve([0,1, 1,0.4]))

output(to_geometry(leaves))
```

`run` prints how long the instances came out: from 2.5 cm halfway up the stem, where the instances start, to 1.4 cm at the tip.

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

`*` and `/` bind stronger than `+` and `-`, an operator binds to the left (`a - b - c` is `(a - b) - c`), brackets group. `-a` of a node is `0 - a`. The fields of `path` are those of `path_info`: `position`, `index`, `count`, `depth`, `parent_position`, `length`, `grown` and `age`. Every `time`, `alpha` and `path.…` is a node of its own; a copy builds the same.

```nds
nodarium 20

let stems = stem(amount: 5, length: 30cm)
  |> rotate(angle: (curve([0,0, 1,1], min: 40, max: 80) + random(-8, 8)) * 1deg)
let leaves = stems |> instance(
  geometry: leaf(size: 6cm),
  scale: curve([0,0.6, 0.5,1, 1,0.2], max: 1.5) * random(0.34, 0.56),
)

output(to_geometry(leaves))
```

### Helpers

`lerp` and `clamp` are helpers: they are no nodes of their own but the value nodes they stand for, and `print` writes the helper again where it finds that shape. Their arguments are named `a`, `b`, `t` and `x`, `min`, `max`, a pipe goes into the first one (`time |> clamp(0.2, 0.8)`), and of numbers alone they give a number. `a` is made once and read twice. a and b, or x, min and max, have one unit, t has none. A binding or a group named `lerp` or `clamp` takes the place of the helper.

## Frames

```nds
nodarium 20

frame "Leaflets" green {
  let leaflet = leaf(shape([50,100, 45,94, 43,84, 50,0]), size: 12cm)
}

output(to_geometry(stem() |> instance(geometry: leaflet)))
```

Every node a statement in the block makes belongs to the frame, also the nodes written inside its arguments. A frame holds no other frame and no group. The color after the label is one of `gray`, `green`, `brown`, `blue`, `red` and `violet`, those of [GRAPHS.md](./GRAPHS.md); without one the frame is gray. A binding made in a frame is seen everywhere.

## Groups

```nds
nodarium 20

group Stipe(
  // 0 = not come up yet, about 0.3 = a domed button, 1 = an old funnel
  age: float = 1 in 0..1,
  radius: float = 3cm in 0..10cm,
  color: color = #E8B04A,
  places: points,
) -> (stipe: path, strands: path) {
  let stipe = places |> stem(length: radius * 2 * age, thickness: radius * 0.3) |> set_color(color)
  return (stipe, stipe |> strands(amount: 64))
}

let (stipe, strands) = Stipe(age: random(0.3, 1, once), places: spiral(amount: 5).points)
output(to_geometry(join(stipe, strands)))
```

A group is a function. Its parameters are the inputs of the group node: `name: type`, then `= value` for the default and `in min..max` for the slider, both written as plain values. The `//` lines right above a parameter are its description, and its label comes from its name (`length_open` is "Length open"). A parameter has the unit of its values, `radius` above is a length; inside the group it is a plain value, which a group may scale into an input without a unit. The types are `float`, `integer`, `boolean`, `color`, `vec3`, `curve`, `shape`, `seed`, `geometry`, `path`, `points`, `force`, `pattern` and `any`.

`-> (name: type, …)` are the outputs, and `return (a, b)` (or `return a` for one) says what goes into them. A group returns once, and what it returns is the output of a node. Inside the group, the parameters are the outputs of its Group Input node, and the bindings are its own: a group sees no binding of the graph, and the graph none of a group.

A call is a group node: `Stipe(age: 0.5)`, its outputs are read like those of any node, `let (a, b) = Stipe()`, `Stipe().strands` or `Stipe().1`. A group can call another group, but not itself. Groups are defined outside every frame and in any order, a group may hold frames of its own. The name of the group in the graph comes from its name in the text: `BirchLeaf` is "Birch leaf". A group with the name of a node takes its place in calls.

## Node ids

The text has no ids. A node's id is a hash (FNV-1a) of its **name path**, between 1 000 000 and 2 000 999 999, clear of the small ids of graphs written by hand. When two paths give the same id, the second takes the next free one. The name path says where the node stands in the text:

| path                  | node                                                                           |
| --------------------- | ------------------------------------------------------------------------------ |
| `fronds`              | the node `let fronds` names, the last of its chain                             |
| `fronds<`, `fronds<<` | the node piped into it, and the one before that                                |
| `fronds.length`       | the node in the `length` of `fronds`                                           |
| `fronds.length.a`     | the left side of a `math` there, `.b` the right side                           |
| `stipe,strands`       | the node of `let (stipe, strands)`                                             |
| `_output`, `_debug#2` | a statement without a name, by the node it calls; the second of them gets `#2` |
| `Stipe/stipe`         | a node inside the group `Stipe`                                                |
| `Stipe/(input)`       | the Group Input node of `Stipe`, `Stipe/(output)` its Group Output             |
| `stems.length.range`  | `b - a` of a `lerp`; `.step` is `· t`, the result is `stems.length`            |
| `x.offset`, `x.value` | `x - min` and the quotient of a `clamp`, `.range` is `max - min`               |

So reordering lines or frames doesn't change the plant. Renaming a binding gives its nodes new ids, and with them new random values: `random` and the other nodes with a seed take theirs from the id of their node. `compileGraph()` gives the paths in `paths`, the span of the text of every node in `sourceMap` and of every input written in its call in `inputSpans`, the messages of `validateGraph` name a node by its path, `gravity (fronds)` instead of `gravity#606376753`.

## Node names

A name path says where a node stands, not what it is: in a pipe of four `instance` nodes `heads<<<` and `heads<<` are told apart only by counting. The `nodarium` command names a node by what it does instead, in `run`, `probe`, `render --node` and the messages of `--set`:

| name                                  | node                                                                       |
| ------------------------------------- | -------------------------------------------------------------------------- |
| `heads`                               | the node `let heads` names, the last of its pipe                           |
| `heads: instance of bract`            | a step of the pipe `heads`, by its type and the binding of its `geometry`  |
| `heads: instance of bract 2`          | the second of two such steps, counted from the start of the pipe           |
| `stems: rotate`                       | a step without a `geometry`, by its type                                   |
| `heads: instance of leaf`             | a `geometry` written inline, by the type of the node that gives it         |
| `stems.length`, `stems: stem, length` | the node in the `length` of `stems`, and in that of the step `stems: stem` |
| `Stipe/stipe`                         | a node inside the group `Stipe`                                            |

`probe`, `render --node` and `--set` take these names, whitespace doesn't count, and a step with a `geometry` also by the binding of it alone: `"heads: bract 2"`, `heads:bract2`, and `--set "heads: bract 2.amount=5"`. They still take the name paths, `heads<<`. A name that fits no node lists the steps of the pipe. To give a step a name of its own, bind it and pipe on from there, it is the same graph:

```
let bracts = head_base |> instance(geometry: bract, amount: 8)
let heads = bracts |> instance(geometry: under_leaf, amount: 3)
```

`run` prints for every `instance` and `instance_from_points` node the instances it placed, on how many paths, how long and wide one is and how far those on one path span: the largest distance between two of their points, the diameter of a star of bracts on the tip of a stem (`across` in `--json`, by path). Instances on no path, like those on the points of a `spiral`, count as one path. `probe` of a node that gives paths prints every block of instances in them with the node that placed it.

## Older versions

`nodarium 13` says the text is the graph of version 13: it is compiled with the nodes of today, its numbers stand as that version stored them, and the graph is migrated from 13 to today with `migrateGraph()`, like a saved graph of version 13. So the migrations whose effect lives in values work on old text: a plain `30` on the angle of a `branch` was degrees up to version 13 and comes out as 0.5236 rad, a `to_geometry` of a text before 17 bakes its instances. An input the node no longer has, or a node that is gone, is an error, as in a text of today: the catalog is that of today.

A unit says what a value is in every version: `30deg` is 30 degrees also in a text of version 13, the compiler writes it as the degrees the migration turns into radians. A value node that carries an angle unit into one of the angles the migration of version 14 converts is an error in a text before 14, the migration would scale it once more; such a text writes those angles as plain degrees. A version above the current one is an error. `print` always writes the current version.

## Mistakes

`compileGraph()` reads the whole text and reports every mistake, not only the first; a syntax error skips to the next statement and the rest is still read. `formatDiagnostic()` writes one as `file:line:col: severity code: message`, and many come with a fix: `stem has no input lenght, did you mean "length"?`. The graph comes back also when the text has errors, what could be compiled of it.

| code                                     | mistake                                                                                   |
| ---------------------------------------- | ----------------------------------------------------------------------------------------- |
| `syntax`                                 | the text can't be read: a missing bracket, an unknown unit, a color that isn't six digits |
| `unknown-name`                           | a name no `let` binds, or a node written without a call                                   |
| `unknown-node`, `ambiguous-node`         | a call of a node the catalog doesn't have, or a short name of more than one collection    |
| `unknown-input`, `argument-twice`        | an argument the node doesn't have, or an input given twice                                |
| `too-many-arguments`, `missing-argument` | more positional arguments than inputs, a helper without one of its arguments              |
| `wrong-type`                             | a value or a node of the wrong type for the input, an option that isn't one               |
| `wrong-unit`                             | a unit on the wrong input, or units that don't go together                                |
| `not-linkable`                           | a node on an input that takes only a value: a select, a boolean, a seed, a setting        |
| `no-pipe-input`                          | the node after a pipe has no input for the type piped into it                             |
| `duplicate-binding`, `cycle`             | a name bound twice, a binding or group that uses itself                                   |
| `unknown-output`, `return`, `version`    | an output the node doesn't have, a wrong `return`, a version the runtime doesn't know     |

Once the text has no errors of its own, the graph is checked with `validateGraph()` of the runtime, as `nodarium check` checks JSON, and its issues come with the line of the node they are about.

## Printing

`print` writes a graph in the style `fmt` gives a text: every line within 100 columns, a call on one line when it fits and one argument per line when not, a chain of pipes one `|>` per line.

- The graph is migrated to the current version first.
- A node gets a `let` when more than one link leaves it, when it is read in another frame, or when it is a chain of pipes that would stand inside the arguments of another node. Every other node is written where it is read: value nodes as expressions, a node read through its main input as a pipe. `time`, `alpha` and `path.…` are always written in place.
- A binding keeps the name `names` gives for its node (the app passes the names of the last text), while no other binding has it. Every other binding is named after what it makes. The last binding of a frame takes the name of the frame (`fronds`), the others the frame and what the chain makes (`leaflet_leaves`, `rosette_stems`), a value the frame it ends in and what it is there (`frond_age` when it reads the time, `leaflet_color`, `scape_length`). A name taken twice gets a number.
- Defaults are left out, the `min` and `max` of `random` never. The shortest number that is exact is written.
- A length is written in the unit of the project, an angle in `deg` when that is exact and in `rad` otherwise; in a product the unit goes on one factor, a number when there is one. Colours are hex, options and flags are words.
- A node of a name that more than one collection has is written with its collection.
- The groups come first, every group after the groups it uses, then the frames in reading order, by the position of their nodes, then the bindings without a frame, then `output`.
- A group is named after its name in the graph (`BirchLeaf` for "Birch leaf"), its parameters after the keys of its inputs and its results after the labels of its outputs. The description of an input becomes the comment above its parameter. The label of an input is not printed, it comes back from the name.

`printGraph()` throws a `PrintError` for a graph the text can't hold, like one with a node the catalog doesn't have.

## What a round trip loses

The text is the graph without the editor: it holds what the graph builds, not how the editor shows it. Printing a graph drops:

- **node ids.** Printing an existing graph and compiling it again gives the same nodes and links, but with new ids, and so other random values: like another seed of the same plant. The app keeps the ids of the nodes it can match, see "In the app".
- **positions**: a compiled graph is laid out by frame when it is loaded.
- **muted nodes**: printed as if they were not muted.
- **hidden inputs**: the text doesn't know which inputs the editor hides. Every input is written the same way, and `exposed` is not printed.
- comments, names and the line breaks of the text, when a graph is printed that wasn't compiled from text.
- values that a link replaces, and values equal to the default.
- a prop of an input the node no longer has, left by an old version; it builds nothing.
- of a group: the labels of its inputs and outputs, which come back from the names, the `step` of a slider, and the positions of its nodes.
- an `alpha` linked into the `value` of a `curve` or `wave`, which reads alpha anyway, and the `value` written on one, which it never reads.

Compiling a printed graph builds the same: `fingerprint()` of `@nodarium/lang` hashes every node by its type, its values with the defaults filled in and the hashes of the nodes that go into it, and doesn't change. Printing what it compiles to gives the same text again, and `fmt` of a formatted text gives the same text. `packages/cli/src/round-trips-test-utils.ts` checks this for every template, migration fixture and test graph of the app, and builds both with the ids of the original, those inside the groups too, to compare the results.

## Risks

- **Defaults.** A text leaves defaults out, and `print` writes none. When a node changes the default of an input, every text that left it out builds something else. A JSON graph that leaves the prop out has the same problem.
- **Short names.** A node is called by the last part of its id. A new node of another collection with the same name makes an older text ambiguous: it stops compiling with `ambiguous-node` and the names to write instead, `plantarium.join` or `myzel.join`.
- **Bare numbers are meters.** `length: 12` is twelve meters and `angle: 45` is 45 radians, not degrees. The compiler can't tell a forgotten unit, `validateGraph` warns only about a value far outside the range of the input. Write the unit on every length and angle: `12cm`, `45deg`.
- **Organs have their real size.** Before version 20 the `size` of a `leaf` was a scale, 1 for 100 long, and an `instance` scaled it again by the thickness of the path plus 1 cm; a text of an older version is read that way and migrated, its `instance(size: …)` becomes a `scale` of `(path.thickness + 0.01) × size`. In a text of today `instance(size: …)` is an error that names `scale`.
- **Renaming changes the seed.** Random values follow the ids, and the ids follow the names. Renaming a binding or moving a node into the arguments of another gives other random values.

## Text or JSON for a model

`pnpm -C app eval-language` gives language models the same tasks once as JSON and once as text, with the command line as their tool, and counts how often the first file passes `check`, how many rounds it takes until the plant builds, the tokens and whether the plant does what was asked (#560). With three cheap models (glm-5.3-flash, qwen3.8-flash, deepseek-v4.1-flash), six tasks and five runs of each, 180 runs in all:

- The first file passed `check` in 76 % of the text runs and 57 % of the JSON runs. For a plant from nothing it was 51 % against 13 %; changing a template both did right away.
- A plant from nothing built after a median of 4 rounds in text and 7 in JSON, and the models wrote about half the output tokens.
- What goes wrong in a text is mostly a unit on an input without one (`revolve size has no unit, it got a length`). In JSON it is a colour written as `"#4A7A3A"`, props the node never reads (`seed`, `resolution_curve`), edges to nodes that don't exist and integer against float links. 26 of the 42 JSON plants made from nothing had colours from 0 to 1 instead of 0 to 255 and rendered black, which `check` doesn't see.

## The templates as text

`packages/runtime/templates/source/<id>.nds` is the printed text of every template, as `pnpm nodarium print <id>` prints it. The JSON stays what the app and the runtime load; the text is generated from it. `pnpm -C packages/cli print-templates` writes the files again after a template changed, and a test (`packages/cli/src/template-sources.test.ts`) fails while one is out of date. They are good examples to start from, and a change of a template shows in them as a short diff. The package `@nodarium/runtime` doesn't ship them: `nodarium print <id>` and the MCP tool `print_graph` give the same text from the JSON it ships.

## In the app

The Code tab of the Graph Source panel (in the advanced mode) shows the open graph as text and prints it again when the graph changes (`app/src/lib/code`). It completes the names of nodes and inputs, shows the description of a node or input under the pointer and marks the mistakes of what is typed. A text without errors is applied to the graph 300 ms after the typing stopped, as one undo step (`app/src/lib/code/text-graph.ts`): a node keeps the node of the graph that had its name path and type, a node moved along a chain of pipes the one at its place in the chain, any other the one that is the same and goes the same way, and with it its id (so its random values), its position, its muted flag and its exposed inputs. The other nodes are new and placed next to the nodes they feed, the nodes the text lost are removed. Groups keep theirs by their name or by what they hold, and the labels and steps of their inputs. While the text has errors the graph stays as it is. When the graph changes in the editor and the text has no edits that aren't applied, the text is printed again with the names of its bindings.

The text and the editor follow each other: selecting a node in the editor, or clicking its part in the viewer, marks its call in the text and moves the cursor there, and the cursor on a call or a binding name selects its node. `/#source=<data>` opens a text as a new project, `<data>` being the text deflated and base64url; `pnpm nodarium link plant.nds` prints such a link, and a text with an error opens nothing but a toast with its line and column. In the browser, `nodarium.graph.loadSource(text)` and `nodarium.graph.source()` of the Agent API compile a text into a new project and print the open graph ([AGENT_API.md](./AGENT_API.md)).
