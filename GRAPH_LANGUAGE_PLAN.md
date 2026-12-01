# Plan: a text language for Nodarium graphs

Working name **Nodscript**, files `*.nds`. The name, the extension and every bit of syntax below are proposals.

## 1. Goal

An LLM should write a plant the way it writes code: short, readable text that it can check, run and render with one command, without hand-editing node ids and edge tuples in JSON. Two conversions connect the language to the graphs that exist:

- **compile** (text → graph): exact and deterministic. The same text always gives the same graph, with the same node ids.
- **print** (graph → text): lossy, but it keeps what a graph _builds_. It drops node ids, positions, muted flags and which inputs are exposed, and it has to invent names. Printing and compiling again gives the same nodes, links, values, groups, frames and settings, with new ids (§3.3, §7).

What the JSON does badly for an LLM today, and what the language fixes:

| JSON graph                                                          | Nodscript                                                               |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| numeric ids, edges as `[1, 0, 2, "plant"]`, kept consistent by hand | names and nesting: `gravity(stem(...), strength: 0.3)`                  |
| a `math` node and two edges for `a * b`                             | `a * b`                                                                 |
| meters and radians only                                             | `12cm`, `45deg`, `#F9BF0F`                                              |
| a 260-node template is ~2000 lines of JSON                          | about 150–250 lines (estimate, to be measured in phase 1)               |
| errors name node ids                                                | errors name `file:line:col`, the binding and the input, with a fix      |
| generators like the Arnica's `gen_arnica.py` live outside the repo  | the language is the generator, a template can be written and kept in it |

Non-goals: Turing-complete scripting, running user code, and replacing JSON as the saved format. JSON stays what the runtime, the app and migrations work on; the language is a front end to it.

## 2. What the language must cover

Everything the graph schema (`packages/types/src/types.ts`) can say:

- nodes with `type` and `props` (not `muted`, `exposed`, `position` or the id: the editor's state, decided in phase 0)
- edges, including from outputs other than 0 (`outputs` with labels, e.g. `{ type: float, label: height }`)
- groups (`GroupSchema`: their own nodes, edges, inputs, outputs and frames) and group instances (`__internal/group/instance` with `props.groupId`)
- frames (label, colour, nodes) at every level
- `settings` (`resolution.curve`, `time.t`, …), `meta` (`title`, `unit`), `version`
- every input type of `packages/types/src/inputs.ts`: `float`, `integer`, `boolean`, `select`, `seed`, `vec3`, `color`, `shape`, `curve`, `geometry`, `path`, `force`, `points`, `pattern`, `*`, with `accepts`, `setting`, `unit` (`hidden` only matters to the editor: every input is written the same way)
- the `__internal` nodes: the debug node and the group input and output

Two facts from this repository shape the design:

1. **Node ids change the plant.** Random values, per-path seeds, stem ids and `PathLink.child(creator, …)` all depend on node ids (`docs/CORE.md`, and the Arnica refactor had to keep every id to keep the plant). So the compiler must give stable ids, and printing an existing graph must keep its ids.
2. **Value nodes are expressions.** `math`, `random`, `random_int`, `round`, `curve`, `wave`, `alpha`, `path_info`, `mix_color`, `float`, `vec3` and `time` give an expression that the reading node evaluates. They read naturally as inline expressions, and that is where most of the size of a JSON graph goes.

## 3. The language

### 3.1 A first example

The small plant of `docs/GRAPHS.md`:

```
nodarium 19
settings { resolution.curve: 16 }

let stems = stem(length: 40cm, thickness: 1cm) |> gravity(strength: 0.3)
let leaves = instance(stems, geometry: leaf(size: 10cm), amount: 8, size: 0.5)

output(to_geometry(leaves))
```

And a piece in the style of the templates:

```
nodarium 19
meta { title: "Arnica", unit: cm }

let habit = random(0, 1, once)                        // one value per plant

frame "Rosette" green {
  let rosette = spiral(amount: 6 + round(habit * 2), rotation: 105deg)
  let blade = leaf(shape(curve: [0,0.2, 0.6,1, 1,0.4]), size: lerp(7cm, 14cm, habit))
  let rosette_leaves = instance_from_points(rosette, geometry: blade,
                                           angle: curve(alpha, [0,0.02, 1,0.6]))
}

frame "Stems" {
  let stems = stem(amount: 1, length: lerp(20cm, 55cm, habit), thickness: 4mm)
    |> noise(strength: 0.05)
    |> set_color(#6E8F45)
}

output(join(to_geometry(stems), rosette_leaves))
```

### 3.2 Syntax

- **Header** `nodarium <graph version>`. It names the version of the graph format the text targets, so an old file compiles to that version and goes through `migrateGraph()`. If it's left out, the current version (`CURRENT_GRAPH_VERSION`) is used.
- **`settings { key: value, … }`** and **`meta { title: "…", unit: cm }`**.
- **`let name = expr`** makes a binding. A call is one node. A binding can be used any number of times, and each use is an edge.
- **Calls**: `stem(...)` looks the node up by its short name, through `findNodes` of `catalog.ts`. A name that is ambiguous takes the collection (`myzel.mesh`) or the full id (`max/myzel/mesh`). Arguments can be positional, in the definition's input order, or named, and named arguments can follow positional ones. The input names are those of the definition, so `nodarium nodes stem` documents the language as well.
- **`|>` pipe**: `a |> f(args)` is `f(a, args)`. The value goes into the **main input**, the first input of a link type (`path`, `geometry`, `points`, …) that the value's type fits. A chain of path nodes then reads top to bottom, the way the templates are built.
- **Several outputs**: `let (geo, height) = node(...)`, or `node(...).height` by output label, or `node(...).1` by index.
- **Literals**:
  - numbers
  - units for inputs with `unit: m` or `rad`: `mm`, `cm`, `m`, `deg`, `rad`, `turn`
  - colours `#RRGGBB`, compiled to `[0, 4, r, g, b, 1, 1]`
  - lists `[0, 0.2, 1, 0.5]` for `curve` and `shape`
  - `true`/`false`
  - select options by name, either as a bare word or as a string: `op: multiply`
  - `vec3(0, 1, 0)` or `[0, 1, 0]`
  - constants `pi`, `tau`, `golden` (2.3998)

  A number with a unit on an input of another unit, or a number without a unit on an angle input when the file sets `units: strict`, is an error.
- **Operators**: `+ - * /` compile to `math` nodes (op 0–3). Parentheses group, and `-x` is `0 - x`. Arithmetic on literals only is folded at compile time, so `2 * pi / 12` is one number, not a node. The printer writes a `math` node with two literal operands as `math(2, 3, op: multiply)`, so nothing gets folded away on a round trip.
- **Value nodes as expressions**: `random(min, max, per: path|instance|graph)`, `random_int(...)`, `round(x)`, `curve(value, [points], min:, max:)`, `wave(...)`, `alpha`, `alpha.across` and `alpha.vein` (the selects of `alpha`), `path.length`, `path.depth`, … (the fields of `path_info`), `time`, `mix(a, b, f)` (`mix_color`), `float(x)`. Helpers like `lerp(a, b, t)` are **sugar**: the compiler expands them into `math` nodes, and the printer recognises the pattern and writes the helper again when it can.
- **Frames**: `frame "Label" color { … }`. Each node a statement inside it makes, inline nodes included, belongs to that frame. Frames can't nest, the same as in the graph.
- **Groups**:

  ```
  group Cap(stipe: path, size: float = 6cm) -> (geometry, gills: geometry) { … return (cap, gills) }
  ```

  This is a `GroupDefinition`. A call `Cap(...)` makes an `__internal/group/instance`. The group's inputs and outputs come from the signature.
- **`debug(x)`** makes an `__internal/node/debug`, and **`output(x)`** makes `max/core/output`. A graph has exactly one `output`.
- **Comments** run from `//` to the end of the line. `#` only starts a colour.
- **No loops and no user functions in v1** (see phase 6). Groups cover the reuse the graph format itself has.

### 3.3 Node ids

The text has no ids (phase 0). A node's id is a stable hash of its **name path**: the binding it sits in plus the argument it fills, e.g. `rosette_leaves`, `rosette_leaves.geometry`, `rosette_leaves.angle.value`, mapped into a range clear of the group nodes, with a deterministic resolution of collisions. Inserting, removing or reordering statements leaves the ids of the other nodes alone, and with them their random values. Renaming a binding re-rolls the randomness of the nodes under it.

Consequence: random values, per-path seeds and stem ids depend on node ids, so **printing an existing graph and compiling it again gives the same nodes and links but other random values**. A template converted to text once looks like another seed of itself. Where that matters:

- the round-trip tests compare graphs up to ids (§4), and only compare result buffers for graphs without random nodes;
- the app keeps the ids of the open graph: its diff matches the nodes of a new compile to the old ones by name path and type, and gives a matched node its old id (§6.2), so editing the text in the app doesn't re-roll the plant;
- templates stay JSON until their look may change once (§6.3).

### 3.4 Types and checks

Compiling runs in passes. Each one gives diagnostics with spans, `file:line:col`, a code, a message, and a fix where there is one:

1. **Parse.** A hand-written recursive-descent parser with error recovery, so one run reports every syntax error and not just the first.
2. **Resolve** names against the node catalog. An unknown node or input gets a did-you-mean suggestion from edit distance over the catalog.
3. **Type** every expression by the output type of its node, and check each argument with `areSocketsCompatible()`. A value expression must reach a `float`/`integer`/`color` input that can take an expression: not a `select`, `seed`, `boolean`, or an integer that a setting drives (`docs/CORE.md`).
4. **Lower** to a `Graph`, with a **source map** from node id to span.
5. **Validate** the graph with the existing `validateGraph()`, and map each issue back to the span of its node through the source map. The checks then live in one place, and `check` tells the same story for JSON and for text.

Diagnostics are written for an LLM: one line each, the fix stated as text it can paste in, and no cascades. An unresolved binding is reported once, not at every use.

## 4. Print: graph → text

1. **Migrate** the graph to the current version.
2. **Decide on bindings.** Take the nodes in topological order from the output. A node gets a `let` when at least one of these holds:
   - more than one edge comes out of it
   - it is the target of a frame boundary
   - it has more than N inline levels under it
   - it is a path or geometry node in a chain longer than one

   Value nodes with one consumer are written inline. A chain of nodes where each feeds the main input of the next becomes a `|>` pipe.
3. **Name the bindings.** Use the frame label and the node type (`rosette_leaf`, `stems_gravity`), and `meta.title` when the node has one. Make names unique per scope, and prefer the names of the last compile when the graph came from text (§6.2).
4. **Write the arguments.**
   - Leave out inputs that equal the definition's default.
   - Write values with units in the project's `meta.unit` (`12cm`), and angles in `deg` when a value is close to a round number of degrees, in `rad` otherwise.
   - Write colours as `#hex`, and selects by name.
   - When a prop is set but an edge drives the same input, drop the prop. The runtime ignores it, so this loses nothing that matters, but list it among the losses.
5. **Group the output.** Put `settings` and `meta` first, then the groups, then the frames in the editor's reading order (left to right by position), then the nodes in no frame, then `output`.
6. **Format** with one canonical style. `print` and `fmt` share the formatter, so their output never differs.

**Properties that must hold**, as tests over every template, every migration fixture and every test graph of the app:

- `compile(print(g))` has the same nodes and links as `g` up to ids. Compare a **semantic fingerprint** that is blind to ids: canonical labels from the structure (type, props after dropping defaults and shadowed values, and the labels of the inputs), the same idea as `app/src/lib/thumbnails/graph-hash.ts` without ids, moved into the runtime. For graphs without random nodes, also build both and compare the result buffers.
- `print(compile(print(g))) === print(g)`: printing is idempotent.
- `compile(t)` is deterministic, and `fmt(t)` is idempotent.

## 5. Where it lives

A new module in the runtime, so the CLI, the MCP server, the app and outside users all have it:

```
packages/runtime/src/lang/
  lexer.ts         tokens with spans, units and colours as their own tokens
  parser.ts        recursive descent → AST, with error recovery
  ast.ts           node types, each carrying its span
  resolve.ts       names → catalog entries, scopes, did-you-mean
  typecheck.ts     output types, areSocketsCompatible, value-expression rules
  lower.ts         AST → Graph, ids (§3.3), source map
  print.ts         Graph → AST (§4)
  format.ts        AST → canonical text
  sugar.ts         lerp/clamp/… expansion and recognition
  diagnostics.ts   the diagnostic type, the text form, mapping validateGraph issues back to spans
  fingerprint.ts   the semantic fingerprint of §4
  index.ts         compileGraph(text, catalog) → { graph, diagnostics, sourceMap },
                   printGraph(graph, catalog, opts) → text,
                   formatSource(text) → text
```

It has no dependencies beyond what the runtime already has. It is exported from `@nodarium/runtime`. `packages/graph-interface` stays unaware of the language (an AGENTS.md rule), and the app wires the two together.

## 6. Integration

### 6.1 CLI and MCP (for LLMs, the most important part)

- `cli/graph-input.ts` loads `.nds` files and `-` on stdin when the text starts with `nodarium`. That way **every existing command takes text**: `check`, `run`, `probe`, `render`, `link`, `format`. So `pnpm nodarium render arnica.nds --seeds 1,2,3` is the whole loop an LLM needs. Diagnostics from `check` point into the text.
- New commands:
  - `nodarium print fern` prints the text of a template or a JSON file, and takes `--write fern.nds`.
  - `nodarium compile plant.nds --write plant.json` writes the JSON.
  - `nodarium fmt plant.nds` formats the file.
- `nodarium nodes` prints signatures **in the syntax of the language**, so the catalog and the language read the same:
  `instance(plant: path, geometry: geometry, amount: integer = 10, size: float = 1, …) -> path`
- `--set 4.length=0.3` also accepts binding names: `--set rosette_leaves.amount=8`.
- **MCP**: every tool that takes a graph also takes `source` (text). New tools `print_graph` and `compile`. The tool descriptions tell the agent to prefer text.
- **Docs**: write `docs/LANGUAGE.md` (the language reference) and serve it with `nodarium docs language`. Link it from AGENTS.md and `docs/GRAPHS.md`, and add its paths to the check in `app/src/docs.test.ts`. Rewrite `docs/GRAPHS.md` and `packages/runtime/README.md` to start from text.

### 6.2 The app

- **Code panel.** Next to the JSON viewer of `app/src/lib/sidebar/panels/GraphSource.svelte`, add a Code tab: an editor built on CodeMirror 6, with a small Lezer grammar or a StreamLanguage (a new dependency, decided in phase 4). It has:
  - syntax highlighting
  - diagnostics as squiggles
  - completion of node and input names from the registry
  - hover showing a node's description, the text `HelpView` uses
- **Text → graph.** On a valid compile, debounced, apply the new graph to `GraphManager` inside **one `transaction()`**, so it is one undo step. Do it as a diff: match the new nodes to the old ones by name path and type, keep a matched node's id, position, muted flag and exposed inputs, which the text doesn't hold. Place new nodes with `place-nodes.ts`, inside their frame. Remove the nodes that are gone. On errors, leave the graph alone and show the diagnostics.
- **Graph → text.** When the graph changes and the code panel has no unapplied edits, print it again. Keep the **binding names of the last compile** in a map from node id to name, held in the editor's state and not saved, so a round trip through the editor doesn't rename everything.
- **Viewport link.** Clicking a part in the viewer selects its node, and so moves the cursor to the node's span through the source map. Selecting a binding in the text outlines the node in the editor.
- **Agent API** (`docs/AGENT_API.md`):
  - `nodarium.graph.loadSource(text)` and `nodarium.graph.source()`
  - links `/#source=<deflated text>`, much shorter than the JSON
  - `nodarium link plant.nds` writes such a link

### 6.3 Templates

JSON stays the shipped format. `pnpm -C app print-templates` writes the text of every template into `packages/runtime/templates/source/*.nds` for reading and as examples for an LLM, and a test fails when one is out of date. A later decision can turn this around and make the `.nds` file the source, with the JSON generated from it. That would have replaced the Arnica's Python generator, and the frame layout script it needed.

## 7. What is lost

Graph → text → graph loses:

| Lost                                             | Kept by                                                                                                                  |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| positions                                        | the app's diff keeps them per id; the CLI places nodes per frame (move the Arnica's `layout-frames.ts` into the runtime) |
| `meta.lastModified` of nodes and the graph       | not kept                                                                                                                 |
| props an edge shadows                            | not kept (the runtime doesn't read them)                                                                                 |
| props equal to the default                       | not kept; a later change of the default changes the plant (and does so today too)                                        |
| node ids, and with them the random values        | the app's diff (§6.2); nothing in the CLI                                                                                |
| muted flags, exposed (hidden) inputs             | the app's diff; a muted node prints as if it weren't muted                                                               |
| the order of nodes, edges and frames in the JSON | not kept                                                                                                                 |
| frame ids                                        | renumbered                                                                                                               |

Text → graph → text loses comments, blank lines, formatting, binding names (except in the app, §6.2), and the choice between inline and `let` and between pipe and nesting. The printer decides those by its own rules. Comments could later be kept in node `meta` (e.g. `meta.note`), but not in v1.

## 8. Phases

Each phase ends with something usable, and `pnpm qa` passes after each one.

**Phase 0: decisions (½ day).** Settle the name, the extension, the comment character (`#` collides with colours unless it's lexed as described), and whether `|>` fills the main input or the first input. Write `docs/LANGUAGE.md` as a draft with 5 examples, and translate the fern, the daisy and the Arnica by hand to see the size and readability. Look at the hand translations, adjust the syntax, and only then write code.

**Phase 0 results (done).** Files: `docs/LANGUAGE.md` (draft reference), `packages/runtime/src/lang/examples/` (`fern.nds` and `daisy.nds` by hand, `arnica.printed.nds` from a throwaway prototype printer, `arnica-head.nds` its Head frame by hand). Decided:

- `//` comments; `#` only starts a colour.
- No ids, muted flags, exposed/hidden inputs or positions in the text (§3.3, §7).
- Booleans as bare flags, generic for every node: `random(0.8, 1.2, uniform, once)`. No node-specific sugar like `per: graph`.
- `|>` fills the first input whose type fits (needed: `branch_from_points` gets `points` from a `spiral`, not its first input `plant`). Positional arguments after a pipe skip the piped input: `stems |> set_color(#60783E)`.
- `join` and other nodes whose inputs are all links of one type are printed positionally: `join(heads, roots, rosette)`.

Found:

- **Units must flow through expressions.** In the JSON, `length: random(0.055, 0.115) * growth` is meters, but `random` has no unit, so a printer that only puts units on direct values writes bare numbers. Phase 1 gets a small dimension check (length, angle, none) through `+ - * /`, so `random(5.5cm, 11.5cm)` and `curve(..., min: 3deg, max: 80deg)` are valid. The printer puts the unit on the one factor of a product that carries it. The radians migration (version 14) already scales values through value nodes the same way, so its rules are a starting point.
- **Degrees aren't exact.** Templates hold rounded radians (1.3963), printing them as `80deg` changes them by 4e-5. The printer writes `deg` only when the value is within 1e-9 of a whole or tenth of a degree, `rad` otherwise. Hand-written text can use degrees freely.
- **Numbers must print exactly** (the shortest representation that reads back to the same float). The prototype first rounded to 4 places and changed values.
- **An `alpha` linked into a curve's `value` is redundant** (an unlinked curve reads alpha). The printer drops such links, which removes nodes; the round-trip tests normalise this on both sides.
- **Defaults hide meaning.** `random(max: 1.7)` is `random(1, 1.7)` because `min` defaults to 1. The printer always writes the leading positional arguments of value nodes (`min` and `max` of `random`).
- **Names are the weak part of printing.** Frame plus node type (`head_set_color5`) says little. Better: name a chain after the node that makes the thing (`leaf` → the frame's singular, `stem` → `stems`), and in the app keep the names of the last compile. An LLM renames as it reads.
- **Repeated variants** (3 rays and 2 bracts of the Arnica that differ in one number) stay repeated: the text has the same nodes as the graph. Compile-time functions (phase 6) are the fix, and the Arnica's Python generator shows they are wanted.
- **Size**, measured against minified JSON without positions: the fern 2.2×, the daisy 2.5×, the Arnica 2.4× fewer characters; 1145 → 69, 2527 → 145 and 5061 → 317 lines. The bigger gain for an LLM is that there are no ids and edge lists to keep consistent.
- **Groups carry input specs** (label, default, min, max, step, description). The signature gets `name: type = default in min..max` with the comment above as the description. The label comes from the name, `step` is not written.

**Phase 1: compile, without groups (3–4 days).** Lexer, parser, AST, resolve, typecheck and lower for nodes, edges, operators, units, colours, frames, settings and meta. Diagnostics with spans. `check`, `run` and `render` take `.nds`. Tests:

- golden tests of the parser
- a snapshot of each diagnostic
- `compile` of the hand-written fern equals the fern's fingerprint
- a fuzz test: mutated tokens never throw, they always give diagnostics

**Phase 1 results (done).** `packages/runtime/src/lang/`: `lexer.ts`, `parser.ts` (recursive descent, goes on after an error), `ast.ts`, `lower.ts` (resolve, units, types and lowering in one pass over the tree; bindings are lowered when first used, so their order doesn't matter), `diagnostics.ts`, `fingerprint.ts` and `index.ts` (`compileGraph`, `isGraphText`). Every command of the CLI and every MCP tool that takes a graph takes text (`checkSource` in `cli/graph-input.ts`), issues carry `line` and `column`, and `nodarium docs language` serves `docs/LANGUAGE.md`. The fern and the daisy compile to the fingerprints of their templates (test), the Arnica too (checked by hand, its template is on another branch). Decided and found on the way:

- **A node given positionally skips internal inputs.** Both the hand translation and the prototype printer wrote `curve(time, …)`, whose first input is the internal `curve`. Now `curve(time)` and `curve([0,0, 1,1], time)` both work.
- **No sharing of identical nodes.** Every `time` or `path.position` written is a node, a binding is one node. The fingerprint counts identical nodes once, so a template with one shared `time` and a text with three equal the same.
- **Ids** are FNV-1a hashes of the name path (`fronds`, `fronds.length`, `fronds.length.a`, `fronds<` for what is piped in, `_output` for a statement without a name) in 1 000 000 … 2 000 999 999, a collision takes the next free id. Messages of `validateGraph` name a node by its path: `gravity (t)`, not `gravity#45111267`.
- **The header** sets nothing yet: a text is compiled for the current version, another version gives a warning (migration is phase 3).
- **Two inexact numbers** in the hand translations, found by the fingerprint: degrees the templates hold rounded, and a 0.7236 that is 0.7236135 in the daisy. The examples now hold the radians of the templates.
- Not done: the warning for a bare number far outside an input's range (validateGraph already warns outside min and max), `debug(x)`, binding names in `--set`.

**Phase 2: print and round trips (3–4 days).** Binding rules, naming, the formatter, `nodarium print` and `fmt`, the fingerprint moved into the runtime, and the round-trip and idempotence tests over every template and fixture. This phase finds the gaps in phase 1.

**Phase 3: groups and the rest (2–3 days).** `group` definitions and calls, the `__internal` nodes, several outputs, the version header with migration, and sugar recognition. The mushroom templates, which have groups, pass the round trip.

**Phase 4: LLM loop (2 days).**

- The MCP tools, and `nodes` signatures in the language's syntax.
- `docs/LANGUAGE.md` finished; `docs/GRAPHS.md`, the runtime README and AGENTS.md rewritten to start from text.
- `.nds` files for every template.
- An **evaluation**: tasks like "a fern with 12 fronds", "this plant but with alternate leaves", each written by a model once in JSON and once in text. Measure the rate of `check` passing on the first try, the tokens, and the number of rounds until a render works. Keep the script in `app/scripts`, like the benchmarks.

**Phase 5: the app (4–5 days).** The code panel, diff-apply in one transaction, name preservation, the viewport link through the source map, `#source=` links, the Agent API methods, and an e2e test that types text and sees the build.

**Phase 6: optional, decided after the evaluation.**

- Compile-time functions (`fn ray(width) { … }`) and `repeat n { … }` for structures like the three ray shapes. Both are expanded at compile time, so printing gives the expanded form. That is an accepted loss: the text that was written stays the source.
- Comments kept in `meta.note`.
- An LSP server for editors outside the app.
- Making `.nds` the source of the templates.

Estimate: about 3 weeks for phases 0–5, of which phases 1–2 are the core.

## 9. Risks and open questions

- **Default changes.** Leaving out defaults keeps the text short. But a node whose default changes would change printed text that the printer left the value out of. That holds for JSON too, so it's no new risk. Write it in `docs/LANGUAGE.md`.
- **Name collisions between collections.** Short names make the text readable. A new node in Myzel with the name of a Plantarium node would make old text ambiguous. Fix it in the language: the `nodarium` header pins the version, and the resolver prefers Core, then Plantarium, then Myzel when the version's catalog had only one. Or make an ambiguity an error with a fix, and have the printer always write the qualified name in that case.
- **The ids of hashed name paths.** These must not collide with ids of the group nodes or with explicit ids, and must stay small enough for the ABI's i32 words. Check that a collision is resolved deterministically, and test it with a fuzz test.
- **Main input of `|>`.** Some nodes have two path inputs, `join` for example. There the pipe is an error, and the printer nests instead.
- **Expression rules.** Where the runtime would quietly read an expression as a plain value, the compiler must refuse it. Mirror the rules of `docs/CORE.md` in `typecheck.ts`, and test every input type.
- **LLMs and units.** `12cm` is natural, but a bare `12` on a length is meters. Warn like `check` already does when a value is far outside the slider range. That catches "12" meant as centimeters.
- **The size of the Lezer/CodeMirror dependency in the app.** Measure it in phase 5. A StreamLanguage tokenizer is enough for highlighting, and diagnostics come from the compiler anyway.

## 10. Definition of done for v1

- Every template, every migration fixture and every test graph of the app prints, compiles back to the same fingerprint, and builds the same result buffers.
- `pnpm nodarium render plant.nds` works, and its diagnostics point into the text.
- The MCP server works on text.
- The app edits text and graph in both directions with one undo step per apply.
- `docs/LANGUAGE.md` exists, and AGENTS.md points to it.
- The evaluation shows the text beating JSON on first-try `check` passes, or the plan is revised.
