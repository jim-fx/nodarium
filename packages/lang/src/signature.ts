import {
  getOutputLabel,
  getOutputType,
  type NodeDefinition,
  type NodeInput
} from '@nodarium/runtime';
import { formatExpr } from './format';
import type { Unit } from './lexer';
import { valueExpr } from './print';

const WIDTH = 100;

const VALUE_TYPES = ['float', 'integer', 'boolean', 'color', 'vec3', 'curve', 'shape', 'select'];

/**
 * The name a node is called by in the text: `stem` for `max/plantarium/stem`, with its collection
 * (`plantarium.join`, `vj.fx.bloom`) when another collection has a node of that name too
 */
export function callName(definition: NodeDefinition, definitions: Iterable<NodeDefinition>) {
  const parts = definition.id.split('/');
  const name = parts.at(-1)!;
  for (const other of definitions) {
    if (other.id !== definition.id && other.id.split('/').pop() === name) {
      return parts.slice(1).join('.');
    }
  }
  return name;
}

/** The unit a length reads best in: `5m`, `20cm`, `4mm` */
function lengthUnit(value: unknown): Unit {
  const magnitude = Math.max(...[value].flat().map((v) => Math.abs(Number(v))));
  return magnitude >= 1 ? 'm' : magnitude >= 0.01 || magnitude === 0 ? 'cm' : 'mm';
}

function value(v: unknown, input: NodeInput, zeroUnit = true) {
  if ('unit' in input && input.unit === 'rad' && typeof v === 'number') {
    // the definitions round their angles, 3.1416 for pi
    const degrees = v * 180 / Math.PI;
    if (Math.abs(degrees - Math.round(degrees)) < 0.01) return `${Math.round(degrees)}deg`;
  }
  const text = formatExpr(valueExpr(v, input, lengthUnit(v)));
  // the text leaves the unit off a zero, the signature shows what the input takes
  if (text !== '0' || !zeroUnit || !('unit' in input)) return text;
  return input.unit === 'm' ? '0cm' : input.unit === 'rad' ? '0deg' : text;
}

function typeText(input: NodeInput) {
  if (input.type === 'select') {
    return (input.options ?? [])
      .map((o, i) => value(typeof o === 'string' ? i : o.value, input))
      .join(' | ');
  }
  return [...new Set([input.type, ...(input.accepts ?? [])])]
    .map((t) => (t === '*' ? 'any' : t))
    .join(' | ');
}

/** `length: float = 5m in 0..10m`, the range only with `range` */
function paramText(key: string, input: NodeInput, range: boolean) {
  let text = `${key}: ${typeText(input)}`;
  // a select without a value has its first option
  const initial = input.value ?? (input.type === 'select' ? 0 : undefined);
  if (initial !== undefined && initial !== null && VALUE_TYPES.includes(input.type)) {
    text += ` = ${value(initial, input)}`;
  }
  if (range && ('min' in input || 'max' in input)) {
    const limit = { ...input, type: 'float' } as NodeInput;
    const end = (v: unknown) => (v === undefined ? '' : value(v, limit, false));
    text += ` in ${end(input.min)}..${end(input.max)}`;
  }
  return text;
}

function resultsText(definition: NodeDefinition) {
  const outputs = definition.outputs ?? [];
  const type = (o: (typeof outputs)[number]) => {
    const t = getOutputType(o)!;
    return t === '*' ? 'any' : t;
  };
  if (outputs.length === 0) return '';
  if (outputs.length === 1) return ` -> ${type(outputs[0])}`;
  const results = outputs.map((o, i) => {
    const label = getOutputLabel(o)?.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    return `${label || i}: ${type(o)}`;
  });
  return ` -> (${results.join(', ')})`;
}

function inputsOf(definition: NodeDefinition) {
  return Object.entries(definition.inputs ?? {}).filter(([, input]) => input.type !== 'creator');
}

/**
 * A node on one line in the syntax of a call: its inputs with their types and defaults, what it
 * gives after the arrow. The inputs the editor hides and those that read a setting are left out
 * for a `…`, `nodeSignature` lists them all.
 */
export function nodeSignatureLine(definition: NodeDefinition, name: string = definition.id) {
  const inputs = inputsOf(definition);
  const shown = inputs.filter(([, input]) => !input.hidden && !input.setting);
  const params = shown.map(([key, input]) => paramText(key, input, false));
  if (shown.length < inputs.length) params.push('…');
  return `${name}(${params.join(', ')})${resultsText(definition)}`;
}

/** A text as `//` lines within the width */
function commentLines(text: string, indent: string) {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && indent.length + 3 + line.length + 1 + word.length > WIDTH) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.map((l) => `${indent}// ${l}`);
}

/**
 * A node as the parameters of a group are written: an input per line with its type, default and
 * range, its description in `//` lines above it, and whether the editor hides it, it can't be
 * linked or it reads a setting at the end of the line. The id and the description of the node
 * come first.
 */
export function nodeSignature(definition: NodeDefinition, name: string = definition.id) {
  const about = definition.meta?.description;
  const lines = commentLines(about ? `${definition.id}: ${about}` : definition.id, '');
  const inputs = inputsOf(definition);
  if (inputs.length === 0) {
    lines.push(`${name}()${resultsText(definition)}`);
    return lines.join('\n');
  }
  lines.push(`${name}(`);
  for (const [key, input] of inputs) {
    if (input.description) lines.push(...commentLines(input.description, '  '));
    const notes = [
      input.hidden && 'hidden',
      input.internal && 'not linkable',
      input.setting && `setting ${input.setting}`
    ].filter(Boolean);
    const note = notes.length ? ` // ${notes.join(', ')}` : '';
    lines.push(`  ${paramText(key, input, true)},${note}`);
  }
  lines.push(`)${resultsText(definition)}`);
  return lines.join('\n');
}
