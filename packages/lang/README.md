# @nodarium/lang

Nodscript, a text form of a [Nodarium](https://nodes.max-richter.dev) graph: nodes as calls, links as names, no ids and no edge list. A `.nds` text compiles to the same JSON graph [`@nodarium/runtime`](https://git.max-richter.dev/max/nodarium/src/branch/main/packages/runtime/README.md) runs. The language is described in [docs/LANGUAGE.md](https://git.max-richter.dev/max/nodarium/src/branch/main/docs/LANGUAGE.md), `examples/` holds the fern, the daisy and the Arnica as text.

The package has no Node imports, it compiles in the browser as well. Install it from the registry of git.max-richter.dev like the runtime (`npm install @nodarium/lang`); the command line [`@nodarium/cli`](https://git.max-richter.dev/max/nodarium/src/branch/main/packages/cli/README.md) takes `.nds` files with every command.

```ts
import { compileGraph, formatDiagnostic } from '@nodarium/lang';

// definitions: the nodes the text may use by their id, like validateGraph() of the runtime takes them
const compiled = compileGraph(text, definitions);
for (const diagnostic of compiled.diagnostics) {
  console.log(formatDiagnostic('fern.nds', text, diagnostic));
  // fern.nds:12:5: error unknown-input: stem has no input lenght, did you mean "length"?
}
if (compiled.ok) await runtime.execute(compiled.graph, compiled.graph.settings);
```

`compileGraph()` gives the graph also when the text has errors, what could be compiled of it, with `diagnostics`, a `sourceMap` from every node id to the range of the text it came from, `paths` with the name path of every node, `inputSpans` with the range of the value of every input written in a call or as an operand of `a * b` (by node id and input, positional arguments by the input they go to; not the value piped in with `|>`), which lets a tool change one value in the text in place and keep its comments and layout, and `ok`. Once the text has no errors of its own, the graph is checked with `validateGraph()` of the runtime; those issues come with the range of the node they are about and the codes of `GraphIssueCode`, the mistakes of the text with those of `DiagnosticCode`. `{ validate: false }` leaves the check out. A text whose header names an older version (`nodarium 13`) is compiled as the graph of that version and migrated with `migrateGraph()` of the runtime, the graph it gives is always of the current version. `isGraphText()` tells a text from JSON, `lineColumn()` turns an offset into a line and a column, and `fingerprint()` and `compareFingerprints()` compare two graphs by what they build, not by their ids. `nodeLines()` gives the line and hash of every node they compare, to match the nodes of two graphs.

```ts
import { formatSource, printGraph } from '@nodarium/lang';

const text = printGraph(graph, definitions); // a graph as text; compiling it builds the same
const named = printGraph(graph, definitions, { names: (id) => paths.get(id), keepBindings: true });
const { text: formatted, ok } = formatSource(text); // any text in the one style, comments kept
```

`printGraph()` writes a `let` only for a node that needs one (read more than once, from another frame, or cut out of a pipe), so a text compiled and printed back loses `let x = ...` of a node read once. `names` gives the name a node was bound to, `paths` of `compileGraph()` is such a map by node id, and a binding keeps that name while no other has it. With `keepBindings: true` every node `names` gives an identifier for is bound again, also one read once; without `names` it changes nothing, and the default output stays the same. Not kept are the nodes written as a word (`time`, `alpha`, `path_info`), the output, `debug` nodes, the inputs of a group and the names of a tuple (`let (a, b) = ...`), which no single node holds. The printed text compiles to the same graph, with other ids. `printGraph()` throws a `PrintError` for a graph the text can't hold, like one with a node the catalog doesn't have or a group node of a group the graph doesn't have. `formatSource()` gives a text with a syntax error back as it is, with its `diagnostics` and `ok: false`. `nodeSignature(definition, name)` writes a node like the parameters of a group, every input with its type, default, range and description, `nodeSignatureLine()` as a call on one line, and `callName()` gives the name a text calls a node by; `nodarium nodes` prints them.

## License

MIT, see [LICENSE](./LICENSE).
