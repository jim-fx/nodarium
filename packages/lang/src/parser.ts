import type { Arg, CallExpr, Entry, Expr, Program, Statement } from './ast';
import type { Diagnostic, Span } from './diagnostics';
import { lex, type Token } from './lexer';

class ParseError extends Error {}

const STATEMENT_KEYWORDS = new Set(['let', 'frame', 'meta', 'settings']);

/** Parses a text into a program; every syntax error becomes a diagnostic, the parse goes on */
export function parse(text: string, diagnostics: Diagnostic[] = []): Program {
  return new Parser(lex(text, diagnostics), diagnostics).program();
}

class Parser {
  private i = 0;
  constructor(private tokens: Token[], private diagnostics: Diagnostic[]) {}

  private get token() {
    return this.tokens[this.i];
  }

  private peek(offset = 1) {
    return this.tokens[Math.min(this.i + offset, this.tokens.length - 1)];
  }

  private is(text: string, token = this.token) {
    return (token.kind === 'punct' || token.kind === 'ident') && token.text === text;
  }

  private atEnd() {
    return this.token.kind === 'eof';
  }

  private next() {
    const token = this.token;
    if (token.kind !== 'eof') this.i++;
    return token;
  }

  private fail(message: string, span: Span = this.token.span): never {
    this.diagnostics.push({ severity: 'error', code: 'syntax', message, span });
    throw new ParseError(message);
  }

  private describe(token: Token) {
    if (token.kind === 'eof') return 'the end of the file';
    if (token.kind === 'string') return `"${token.text}" in quotes`;
    if (token.kind === 'color') return `#${token.text}`;
    return `"${token.text}"`;
  }

  private expect(text: string, context: string) {
    if (!this.is(text)) {
      this.fail(`expected "${text}" ${context}, found ${this.describe(this.token)}`);
    }
    return this.next();
  }

  private ident(context: string) {
    const token = this.token;
    if (token.kind !== 'ident') {
      this.fail(`expected a name ${context}, found ${this.describe(token)}`);
    }
    this.next();
    return token;
  }

  private from(start: Span): Span {
    const last = this.tokens[Math.max(0, this.i - 1)];
    return { start: start.start, end: Math.max(start.end, last.span.end) };
  }

  /** Skips to where the next statement probably starts, after an error */
  private recover(endOfBlock: boolean) {
    let depth = 0;
    const start = this.i;
    while (this.token.kind !== 'eof') {
      const token = this.token;
      if (this.i > start && depth <= 0 && token.newlineBefore) {
        if (token.kind === 'ident' && STATEMENT_KEYWORDS.has(token.text)) return;
        if (token.kind === 'ident' && this.is('(', this.peek())) return;
      }
      if (this.is('(') || this.is('[') || this.is('{')) depth++;
      if (this.is(')') || this.is(']') || this.is('}')) {
        if (depth === 0 && this.is('}') && endOfBlock) return;
        depth--;
      }
      this.next();
    }
  }

  program(): Program {
    const program: Program = { meta: [], settings: [], statements: [] };
    if (this.is('nodarium') && this.peek().kind === 'number') {
      this.next();
      const token = this.next() as Extract<Token, { kind: 'number' }>;
      program.version = { value: token.value, span: token.span };
    }
    while (this.token.kind !== 'eof') {
      try {
        if (this.is('meta') && this.is('{', this.peek())) {
          program.meta.push(...this.entries('meta'));
        } else if (this.is('settings') && this.is('{', this.peek())) {
          program.settings.push(...this.entries('settings'));
        } else program.statements.push(this.statement());
      } catch (error) {
        if (!(error instanceof ParseError)) throw error;
        this.recover(false);
        // a stray } on the top level
        if (this.is('}')) {
          this.diagnostics.push({
            severity: 'error',
            code: 'syntax',
            message: 'a "}" without a "{"',
            span: this.token.span
          });
          this.next();
        }
      }
    }
    return program;
  }

  private entries(what: string): Entry[] {
    this.next();
    this.expect('{', `after ${what}`);
    const entries: Entry[] = [];
    while (!this.is('}')) {
      if (this.token.kind === 'eof') this.fail(`the ${what} block has no closing "}"`);
      const start = this.token.span;
      let key = this.ident(`as a key of ${what}`).text;
      while (this.is('.')) {
        this.next();
        key += `.${this.ident(`after "${key}."`).text}`;
      }
      this.expect(':', `after the key ${key}`);
      const value = this.expression();
      entries.push({ key, value, span: this.from(start) });
      if (this.is(',')) this.next();
    }
    this.next();
    return entries;
  }

  private statement(): Statement {
    const start = this.token.span;
    if (this.is('let')) {
      this.next();
      const names: { name: string; span: Span }[] = [];
      let tuple = false;
      if (this.is('(')) {
        tuple = true;
        this.next();
        while (!this.is(')')) {
          const token = this.ident('in the names of "let ( … )"');
          names.push({ name: token.text, span: token.span });
          if (!this.is(')')) this.expect(',', 'between the names');
        }
        this.next();
      } else {
        const token = this.ident('after "let"');
        names.push({ name: token.text, span: token.span });
      }
      this.expect('=', `after "let ${names.map((n) => n.name).join(', ')}"`);
      const value = this.expression();
      return { kind: 'let', names, tuple, value, span: this.from(start) };
    }
    if (this.is('frame')) {
      this.next();
      const label = this.token;
      if (label.kind !== 'string') {
        this.fail('expected the label of the frame in quotes, like frame "Leaves" green { … }');
      }
      this.next();
      let color: string | undefined;
      let colorSpan: Span | undefined;
      if (this.token.kind === 'ident') {
        color = this.token.text;
        colorSpan = this.token.span;
        this.next();
      }
      this.expect('{', 'after the label of the frame');
      const body: Statement[] = [];
      while (!this.is('}')) {
        if (this.token.kind === 'eof') {
          this.fail(`frame "${label.text}" has no closing "}"`, label.span);
        }
        if (this.is('frame')) this.fail('a frame holds no other frame');
        try {
          body.push(this.statement());
        } catch (error) {
          if (!(error instanceof ParseError)) throw error;
          this.recover(true);
        }
      }
      this.next();
      return { kind: 'frame', label: label.text, color, colorSpan, body, span: this.from(start) };
    }
    const value = this.expression();
    return { kind: 'expr', value, span: value.span };
  }

  expression(): Expr {
    let value = this.additive();
    while (this.is('|>')) {
      this.next();
      const call = this.postfix();
      const target: CallExpr = call.kind === 'call'
        ? call
        : call.kind === 'name' || call.kind === 'field'
        ? { kind: 'call', callee: call, args: [], span: call.span }
        : this.fail('"|>" is followed by a node, like |> gravity(strength: 0.3)', call.span);
      value = {
        kind: 'pipe',
        value,
        call: target,
        span: { start: value.span.start, end: target.span.end }
      };
    }
    return value;
  }

  private additive(): Expr {
    let left = this.multiplicative();
    while (this.is('+') || this.is('-')) {
      const op = this.next().text as '+' | '-';
      const right = this.multiplicative();
      left = {
        kind: 'binary',
        op,
        left,
        right,
        span: { start: left.span.start, end: right.span.end }
      };
    }
    return left;
  }

  private multiplicative(): Expr {
    let left = this.unary();
    while (this.is('*') || this.is('/')) {
      const op = this.next().text as '*' | '/';
      const right = this.unary();
      left = {
        kind: 'binary',
        op,
        left,
        right,
        span: { start: left.span.start, end: right.span.end }
      };
    }
    return left;
  }

  private unary(): Expr {
    if (this.is('-')) {
      const start = this.next().span;
      const value = this.unary();
      return { kind: 'negate', value, span: { start: start.start, end: value.span.end } };
    }
    return this.postfix();
  }

  private postfix(): Expr {
    let expr = this.primary();
    for (;;) {
      // a call or a list on the next line starts a new statement
      if (this.is('(') && !this.token.newlineBefore) {
        this.next();
        const args = this.args(expr.span);
        expr = { kind: 'call', callee: expr, args, span: this.from(expr.span) };
      } else if (this.is('.')) {
        this.next();
        const token = this.token;
        if (token.kind !== 'ident' && token.kind !== 'number') {
          this.fail(`expected a name or a number after "."`);
        }
        this.next();
        expr = { kind: 'field', target: expr, field: token.text, span: this.from(expr.span) };
      } else return expr;
    }
  }

  private args(callee: Span): Arg[] {
    const args: Arg[] = [];
    while (!this.is(')')) {
      if (this.token.kind === 'eof') this.fail('the call has no closing ")"', callee);
      const start = this.token.span;
      if (this.token.kind === 'ident' && this.is(':', this.peek())) {
        const name = this.next();
        this.next();
        const value = this.expression();
        args.push({ name: name.text, nameSpan: name.span, value, span: this.from(start) });
      } else {
        const value = this.expression();
        args.push({ value, span: value.span });
      }
      if (this.atEnd()) this.fail('the call has no closing ")"', callee);
      if (!this.is(')')) this.expect(',', 'between the arguments');
    }
    this.next();
    return args;
  }

  private primary(): Expr {
    const token = this.token;
    switch (token.kind) {
      case 'number':
        this.next();
        return { kind: 'number', value: token.value, unit: token.unit, span: token.span };
      case 'color':
        this.next();
        return { kind: 'color', hex: token.text, span: token.span };
      case 'string':
        this.next();
        return { kind: 'string', value: token.text, span: token.span };
      case 'ident':
        if (
          STATEMENT_KEYWORDS.has(token.text) && token.text !== 'meta' && token.text !== 'settings'
        ) {
          this.fail(`"${token.text}" starts a statement, it can't stand in an expression`);
        }
        this.next();
        return { kind: 'name', name: token.text, span: token.span };
      case 'punct':
        if (token.text === '(') {
          this.next();
          const value = this.expression();
          this.expect(')', 'to close "("');
          return { ...value, span: this.from(token.span) };
        }
        if (token.text === '[') {
          this.next();
          const items: Expr[] = [];
          while (!this.is(']')) {
            if (this.token.kind === 'eof') this.fail('the list has no closing "]"', token.span);
            items.push(this.expression());
            if (!this.is(']')) this.expect(',', 'between the items of the list');
          }
          this.next();
          return { kind: 'list', items, span: this.from(token.span) };
        }
    }
    return this.fail(`expected a value, found ${this.describe(token)}`);
  }
}
