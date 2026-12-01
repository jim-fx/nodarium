import type { Diagnostic, Span } from './diagnostics';

export const UNITS = ['mm', 'cm', 'm', 'deg', 'rad', 'turn'] as const;
export type Unit = (typeof UNITS)[number];

type TokenBody =
  | { kind: 'number'; value: number; unit?: Unit; text: string }
  | { kind: 'ident'; text: string }
  | { kind: 'string'; text: string }
  | { kind: 'color'; text: string }
  | { kind: 'punct'; text: string }
  | { kind: 'eof'; text: '' };

export type Token = TokenBody & {
  span: Span;
  newlineBefore: boolean;
  /** the text of the `//` comments on lines of their own right before the token */
  comments: string[];
};

const PUNCTUATION = [
  '|>',
  '->',
  '..',
  '(',
  ')',
  '{',
  '}',
  '[',
  ']',
  ',',
  ':',
  '.',
  '=',
  '+',
  '-',
  '*',
  '/'
];

/** The tokens of a text, a token that can't be read gives a diagnostic and is skipped */
export function lex(text: string, diagnostics: Diagnostic[]): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let newlineBefore = true;
  let comments: string[] = [];
  const push = (token: TokenBody & { span: Span }) => {
    tokens.push({ ...token, newlineBefore, comments });
    newlineBefore = false;
    comments = [];
  };
  while (i < text.length) {
    const c = text[i];
    if (c === '\n') {
      newlineBefore = true;
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (text.startsWith('//', i)) {
      const start = i;
      while (i < text.length && text[i] !== '\n') i++;
      // a comment at the end of a line of code belongs to that line
      if (newlineBefore) comments.push(text.slice(start + 2, i).trim());
      else comments = [];
      continue;
    }
    const start = i;
    if (/[0-9]/.test(c)) {
      const number = /^[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(i))![0];
      i += number.length;
      const suffix = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i))?.[0];
      let unit: Unit | undefined;
      if (suffix) {
        i += suffix.length;
        if ((UNITS as readonly string[]).includes(suffix)) unit = suffix as Unit;
        else {
          diagnostics.push({
            severity: 'error',
            code: 'syntax',
            message: `"${suffix}" is no unit, the units are ${UNITS.join(', ')}`,
            span: { start: start + number.length, end: i }
          });
        }
      }
      push({ kind: 'number', value: Number(number), unit, text: number, span: { start, end: i } });
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i))![0];
      i += word.length;
      push({ kind: 'ident', text: word, span: { start, end: i } });
      continue;
    }
    if (c === '#') {
      const hex = /^#([0-9a-fA-F]{6})(?![0-9A-Za-z_])/.exec(text.slice(i));
      if (hex) {
        i += 7;
        push({ kind: 'color', text: hex[1], span: { start, end: i } });
      } else {
        const end = i + (/^#[0-9A-Za-z_]*/.exec(text.slice(i))![0].length);
        diagnostics.push({
          severity: 'error',
          code: 'syntax',
          message: 'a color is # and six hex digits, like #58802E; comments start with //',
          span: { start, end }
        });
        i = end;
        // the parse goes on as if the color were there, so it reports nothing more
        push({ kind: 'color', text: '000000', span: { start, end } });
      }
      continue;
    }
    if (c === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"' && text[end] !== '\n') end++;
      if (text[end] !== '"') {
        diagnostics.push({
          severity: 'error',
          code: 'syntax',
          message: 'the string has no closing "',
          span: { start, end }
        });
        push({ kind: 'string', text: text.slice(i + 1, end), span: { start, end } });
        i = end;
        continue;
      }
      push({ kind: 'string', text: text.slice(i + 1, end), span: { start, end: end + 1 } });
      i = end + 1;
      continue;
    }
    const punct = PUNCTUATION.find((p) => text.startsWith(p, i));
    if (punct) {
      i += punct.length;
      push({ kind: 'punct', text: punct, span: { start, end: i } });
      continue;
    }
    diagnostics.push({
      severity: 'error',
      code: 'syntax',
      message: `unexpected character "${c}"`,
      span: { start, end: i + 1 }
    });
    i++;
  }
  tokens.push({
    kind: 'eof',
    text: '',
    span: { start: text.length, end: text.length },
    newlineBefore: true,
    comments
  });
  return tokens;
}
