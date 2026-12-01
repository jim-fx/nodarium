import { HighlightStyle, type StreamParser, StringStream } from '@codemirror/language';
import { tags } from '@lezer/highlight';

const KEYWORDS = new Set(['nodarium', 'meta', 'settings', 'let', 'frame', 'group', 'return', 'in']);
const ATOMS = new Set(['true', 'false', 'pi', 'tau', 'golden']);
const BUILTINS = new Set(['time', 'alpha', 'path']);
const UNIT = /^(?:mm|cm|m|deg|rad|turn)(?![A-Za-z0-9_])/;

type State = {
  /** the number before was written with a unit, which comes next */
  unit: boolean;
  /** the names after `let` up to its `=` are bindings */
  binding: boolean;
  /** the token before was a `.` */
  member: boolean;
};

export const nodscript: StreamParser<State> = {
  name: 'nodscript',
  startState: () => ({ unit: false, binding: false, member: false }),
  copyState: (state) => ({ ...state }),
  token(stream, state) {
    if (state.unit) {
      state.unit = false;
      if (stream.match(UNIT)) return 'unit';
    }
    if (stream.eatSpace()) return null;
    const member = state.member;
    state.member = false;
    if (stream.match('//')) {
      stream.skipToEnd();
      return 'comment';
    }
    if (stream.match(/^[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/)) {
      state.unit = stream.match(UNIT, false) !== null;
      return 'number';
    }
    if (stream.match(/^#[0-9a-fA-F]{6}(?![0-9A-Za-z_])/)) return 'color';
    if (stream.peek() === '"') {
      stream.next();
      while (!stream.eol() && stream.next() !== '"');
      return 'string';
    }
    const word = stream.match(/^[A-Za-z_][A-Za-z0-9_]*/) as RegExpMatchArray | null;
    if (word) {
      const name = word[0];
      if (!member && KEYWORDS.has(name)) {
        if (name === 'let') state.binding = true;
        return 'keyword';
      }
      if (state.binding) return 'definition';
      if (stream.match(/^\s*(?:\.\s*[A-Za-z_][A-Za-z0-9_]*\s*)*\(/, false)) return 'node';
      if (member) return 'propertyName';
      if (stream.match(/^\s*:(?!:)/, false)) return 'propertyName';
      if (ATOMS.has(name)) return 'atom';
      if (BUILTINS.has(name)) return 'builtin';
      return 'variableName';
    }
    if (stream.match('|>') || stream.match('->') || stream.match('..')) return 'operator';
    const c = stream.next()!;
    if (c === '=') {
      state.binding = false;
      return 'operator';
    }
    if (c === '.') {
      state.member = true;
      return 'punctuation';
    }
    if ('+-*/'.includes(c)) return 'operator';
    if ('()[]{}'.includes(c)) return 'bracket';
    if (',:'.includes(c)) return 'punctuation';
    return 'invalid';
  },
  tokenTable: {
    unit: tags.unit,
    color: tags.color,
    node: tags.function(tags.variableName),
    definition: tags.definition(tags.variableName),
    builtin: tags.special(tags.variableName)
  },
  languageData: {
    commentTokens: { line: '//' }
  }
};

/** The styles of the tokens, as classes so they follow the theme of the app */
export const nodscriptHighlight = HighlightStyle.define([
  { tag: tags.comment, class: 'text-text/40!' },
  { tag: tags.keyword, class: 'text-selected!' },
  { tag: tags.function(tags.variableName), class: 'text-active!' },
  { tag: tags.definition(tags.variableName), class: 'text-sky-400!' },
  { tag: tags.propertyName, class: 'text-text/60!' },
  { tag: [tags.number, tags.unit], class: 'text-blue-500!' },
  { tag: tags.color, class: 'text-amber-300!' },
  { tag: tags.string, class: 'text-emerald-500!' },
  { tag: [tags.atom, tags.special(tags.variableName)], class: 'text-orange-400!' },
  { tag: [tags.operator, tags.punctuation, tags.bracket], class: 'text-text/50!' },
  { tag: tags.invalid, class: 'text-error!' }
]);

/** The tokens of a text with the style of each, line by line as the editor reads them */
export function tokenize(text: string) {
  const state = nodscript.startState!(2);
  const tokens: [string, string | null][] = [];
  for (const line of text.split('\n')) {
    const stream = new StringStream(line, 2, 2);
    while (!stream.eol()) {
      const style = nodscript.token(stream, state);
      if (style !== null || stream.current().trim()) tokens.push([stream.current(), style]);
      stream.start = stream.pos;
    }
  }
  return tokens;
}
