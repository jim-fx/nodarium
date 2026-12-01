import { findNodes } from '@nodarium/runtime';
import { INTERNAL_PREFIX, type NodeDefinition } from '@nodarium/types';

export type SourceContext = {
  /** the offset lies in a comment or a string */
  inert: boolean;
  /** the node name of the innermost open call, `plantarium.join` as written */
  callee?: string;
  /** the innermost open bracket is the `(` of a call and the offset is where an argument starts */
  argumentStart: boolean;
  /** brackets open at the offset */
  depth: number;
  /** the innermost open bracket is the `{` of the body of a frame or a group */
  inBody: boolean;
};

const IDENT = /[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/y;

/** What surrounds an offset of a text: the call it is in and whether an argument starts there */
export function sourceContext(text: string, offset: number): SourceContext {
  const open: { bracket: string; callee?: string; body?: boolean }[] = [];
  let lastSignificant = '';
  let lastName: string | undefined;
  let i = 0;
  while (i < offset) {
    const c = text[i];
    if (text.startsWith('//', i)) {
      const end = text.indexOf('\n', i);
      if (end === -1 || end >= offset) {
        return { inert: true, argumentStart: false, depth: open.length, inBody: false };
      }
      i = end;
      continue;
    }
    if (c === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"' && text[end] !== '\n') end++;
      if (end >= offset) {
        return { inert: true, argumentStart: false, depth: open.length, inBody: false };
      }
      i = end + 1;
      lastSignificant = '"';
      lastName = undefined;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    IDENT.lastIndex = i;
    const ident = /[0-9]/.test(c) ? null : IDENT.exec(text);
    if (ident) {
      i += ident[0].length;
      lastSignificant = 'a';
      lastName = ident[0];
      continue;
    }
    if (c === '(') {
      open.push({ bracket: c, callee: lastSignificant === 'a' ? lastName : undefined });
    } else if (c === '{') {
      // `meta {` and `settings {` hold entries, not statements
      const entries = lastSignificant === 'a' && (lastName === 'meta' || lastName === 'settings');
      open.push({ bracket: c, body: !entries });
    } else if (c === '[') {
      open.push({ bracket: c });
    } else if (c === ')' || c === ']' || c === '}') {
      open.pop();
    }
    lastSignificant = c;
    lastName = undefined;
    i++;
  }
  const inner = open.at(-1);
  return {
    inert: false,
    callee: inner?.callee,
    argumentStart: inner?.bracket === '(' && inner.callee !== undefined
      && (lastSignificant === '(' || lastSignificant === ','),
    depth: open.length,
    inBody: !!inner?.body
  };
}

/** The node a name of the text stands for, when it stands for exactly one */
export function nodeOfName(definitions: NodeDefinition[], name: string) {
  const found = findNodes(definitions, name.replace(/\./g, '/'));
  return found.length === 1 ? found[0] : undefined;
}

/** The nodes a text can call, with the shortest name that is unique to each */
export function nodeNames(definitions: NodeDefinition[]) {
  const callable = definitions.filter((d) => !d.id.startsWith(INTERNAL_PREFIX));
  const counts = new Map<string, number>();
  for (const definition of callable) {
    const short = shortName(definition.id);
    counts.set(short, (counts.get(short) ?? 0) + 1);
  }
  return callable.map((definition) => {
    const short = shortName(definition.id);
    return {
      name: counts.get(short)! > 1 ? definition.id.split('/').slice(1).join('.') : short,
      definition
    };
  });
}

export function shortName(id: string) {
  return id.split('/').at(-1) ?? id;
}

/** The names `let` gives in a text */
export function bindingNames(text: string) {
  const names = new Set<string>();
  for (const match of text.matchAll(/\blet\s+(\([^)]*\)|[A-Za-z_][A-Za-z0-9_]*)\s*=/g)) {
    for (const name of match[1].matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) names.add(name[0]);
  }
  return [...names];
}

export type HoverHelp = { node: NodeDefinition; input?: string; from: number; to: number };

/** The node, or the input of a node, that the name at an offset of the text is */
export function helpAt(text: string, offset: number, definitions: NodeDefinition[]) {
  let from = offset;
  let to = offset;
  while (from > 0 && /[A-Za-z0-9_.]/.test(text[from - 1])) from--;
  while (to < text.length && /[A-Za-z0-9_.]/.test(text[to])) to++;
  const name = text.slice(from, to);
  if (!/^[A-Za-z_]/.test(name) || sourceContext(text, from).inert) return undefined;

  const after = text.slice(to);
  if (/^\s*:(?!:)/.test(after)) {
    const { callee } = sourceContext(text, from);
    const node = callee !== undefined ? nodeOfName(definitions, callee) : undefined;
    if (node?.inputs?.[name]) return { node, input: name, from, to } satisfies HoverHelp;
    return undefined;
  }
  if (!/^\s*\(/.test(after)) return undefined;
  const node = nodeOfName(definitions, name);
  return node && ({ node, from, to } satisfies HoverHelp);
}
