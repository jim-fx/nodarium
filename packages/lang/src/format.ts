import type { Arg, CallExpr, Entry, Expr, Param, Program, Statement } from './ast';
import type { Diagnostic } from './diagnostics';
import { parse } from './parser';

const WIDTH = 100;
const INDENT = '  ';

type Comment = { start: number; end: number; text: string; trailing: boolean };

export type Formatted = {
  /** the formatted text, the text as it was when it has a syntax error */
  text: string;
  diagnostics: Diagnostic[];
  ok: boolean;
};

/**
 * Formats the text of a graph in the one style of `nodarium fmt` and `nodarium print`. Comments
 * stay where they are, a comment inside an expression moves to the line before the next argument
 * or statement. A text with a syntax error is returned as it is.
 */
export function formatSource(text: string, { width = WIDTH } = {}): Formatted {
  const diagnostics: Diagnostic[] = [];
  const program = parse(text, diagnostics);
  if (diagnostics.some((d) => d.severity === 'error')) return { text, diagnostics, ok: false };
  return { text: formatProgram(program, { width, source: text }), diagnostics, ok: true };
}

/**
 * The text of a program. With the `source` it was parsed from, its comments and blank lines are
 * kept; without, a blank line goes around every statement of more than one line.
 */
export function formatProgram(
  program: Program,
  { width = WIDTH, source }: { width?: number; source?: string } = {}
) {
  return new Formatter(width, source).program(program);
}

/** An expression on one line */
export function formatExpr(expr: Expr) {
  return new Formatter(WIDTH).flat(expr);
}

function scanComments(text: string): Comment[] {
  const comments: Comment[] = [];
  let lineHasCode = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\n') {
      lineHasCode = false;
    } else if (c === '"') {
      lineHasCode = true;
      i++;
      while (i < text.length && text[i] !== '"' && text[i] !== '\n') i++;
      if (text[i] === '\n') i--;
    } else if (text.startsWith('//', i)) {
      let end = i;
      while (end < text.length && text[end] !== '\n') end++;
      comments.push({ start: i, end, text: text.slice(i, end).trimEnd(), trailing: lineHasCode });
      i = end - 1;
    } else if (!/\s/.test(c)) {
      lineHasCode = true;
    }
  }
  return comments;
}

const PRECEDENCE = { '+': 1, '-': 1, '*': 2, '/': 2 } as const;

class Formatter {
  private comments: Comment[];

  constructor(private width: number, private source?: string) {
    this.comments = source ? scanComments(source) : [];
  }

  // ---- comments

  /** The comments that start before `offset`, written on lines of their own */
  private leading(offset: number, indent: string): string {
    const lines: string[] = [];
    while (this.comments.length && this.comments[0].start < offset) {
      lines.push(`${indent}${this.comments.shift()!.text}\n`);
    }
    return lines.join('');
  }

  /** A comment on the line an element ends on, kept at the end of that line */
  private trailing(end: number): string {
    const next = this.comments[0];
    if (!this.source || !next?.trailing || next.start < end) return '';
    if (this.source.slice(end, next.start).includes('\n')) return '';
    this.comments.shift();
    return ` ${next.text}`;
  }

  /** Whether a comment lies inside a range of the source, so the range can't be one line */
  private hasComment(start: number, end: number) {
    return this.comments.some((c) => c.start >= start && c.start < end);
  }

  private blankBetween(end: number, start: number) {
    if (!this.source) return false;
    const firstComment = this.comments.find((c) => c.start >= end && c.start < start);
    return /\n[ \t]*\n/.test(this.source.slice(end, firstComment?.start ?? start));
  }

  // ---- program

  program(program: Program): string {
    let out = '';
    const header: string[] = [];
    if (program.version) {
      out += this.leading(program.version.span.start, '');
      header.push(`nodarium ${program.version.value}`);
    }
    for (
      const [key, entries] of [['meta', program.meta], ['settings', program.settings]] as const
    ) {
      if (!entries.length) continue;
      const lead = this.leading(entries[0].span.start, '');
      if (lead) {
        out += header.map((line) => `${line}\n`).join('');
        header.length = 0;
        out += lead;
      }
      header.push(this.block(key, entries, ''));
    }
    out += header.map((line) => `${line}\n`).join('');
    const hasHeader = !!(program.version || program.meta.length || program.settings.length);
    const body = this.statements(program.statements, '', true);
    if (hasHeader && body) out += '\n';
    out += body;
    out += this.leading(Infinity, '');
    return out.replace(/\n*$/, '\n');
  }

  private block(keyword: string, entries: Entry[], indent: string) {
    const flat = `${keyword} { ${
      entries.map((e) => `${e.key}: ${this.flat(e.value)}`).join(', ')
    } }`;
    const end = entries.at(-1)!.span.end;
    if (
      indent.length + flat.length <= this.width
      && !this.hasComment(entries[0].span.start, end)
    ) {
      return flat;
    }
    const inner = indent + INDENT;
    const lines = entries.map((entry) => {
      const lead = this.leading(entry.span.start, inner);
      const prefix = `${inner}${entry.key}: `;
      return `${lead}${prefix}${this.expr(entry.value, inner, prefix.length, 1)},${
        this.trailing(entry.span.end)
      }\n`;
    });
    return `${keyword} {\n${lines.join('')}${this.leading(end + 1, inner)}${indent}}`;
  }

  private statements(statements: Statement[], indent: string, top: boolean): string {
    let out = '';
    let previous: { statement: Statement; text: string } | undefined;
    for (const statement of statements) {
      const lead = this.leading(statement.span.start, indent);
      const text = this.statement(statement, indent);
      const trailing = this.trailing(statement.span.end);
      if (previous) {
        const block = top && (isBlock(previous.statement) || isBlock(statement));
        const blank = this.source
          ? this.blankBetween(previous.statement.span.end, statement.span.start) || block
          : block || previous.text.includes('\n') || text.includes('\n');
        if (blank) out += '\n';
      }
      out += `${lead}${text}${trailing}\n`;
      previous = { statement, text };
    }
    return out;
  }

  private statement(statement: Statement, indent: string): string {
    switch (statement.kind) {
      case 'frame': {
        const color = statement.color ? ` ${statement.color}` : '';
        const body = this.statements(statement.body, indent + INDENT, false);
        const rest = this.leading(statement.span.end, indent + INDENT);
        return `${indent}frame "${statement.label}"${color} {\n${body}${rest}${indent}}`;
      }
      case 'let': {
        const names = statement.names.map((n) => n.name).join(', ');
        const prefix = `${indent}let ${statement.tuple ? `(${names})` : names} = `;
        return prefix + this.expr(statement.value, indent, prefix.length);
      }
      case 'expr':
        return indent + this.expr(statement.value, indent, indent.length);
      case 'return':
        return this.return(statement, indent);
      case 'group':
        return this.group(statement, indent);
    }
  }

  private return(statement: Extract<Statement, { kind: 'return' }>, indent: string) {
    const { values } = statement;
    if (values.length === 1) {
      const prefix = `${indent}return `;
      return prefix + this.expr(values[0], indent, prefix.length);
    }
    const flat = `${indent}return (${values.map((v) => this.flat(v)).join(', ')})`;
    if (flat.length <= this.width && !this.hasComment(statement.span.start, statement.span.end)) {
      return flat;
    }
    const inner = indent + INDENT;
    const lines = values.map((value) => {
      const lead = this.leading(value.span.start, inner);
      return `${lead}${inner}${this.expr(value, inner, inner.length, 1)},${
        this.trailing(value.span.end)
      }\n`;
    });
    return `${indent}return (\n${lines.join('')}${
      this.leading(statement.span.end, inner)
    }${indent})`;
  }

  private group(statement: Extract<Statement, { kind: 'group' }>, indent: string) {
    const inner = indent + INDENT;
    const results = statement.results.length
      ? ` -> (${statement.results.map((r) => `${r.name}: ${r.type}`).join(', ')})`
      : '';
    const params = statement.params.map((p) => this.param(p));
    const head = `${indent}group ${statement.name}(`;
    const flat = `${head}${params.join(', ')})${results} {`;
    const end = statement.params.at(-1)?.span.end ?? statement.nameSpan.end;
    const described = statement.params.some((p) => p.description);
    const fits = flat.length <= this.width
      && !this.hasComment(statement.nameSpan.start, end)
      && (this.source ? true : !described);
    let out: string;
    if (fits) out = flat;
    else {
      const lines = statement.params.map((param, i) => {
        // printed text has no source, its descriptions become the comments
        const lead = this.source
          ? this.leading(param.span.start, inner)
          : param.description
          ? commentLines(param.description, inner, this.width)
          : '';
        return `${lead}${inner}${params[i]},${this.trailing(param.span.end)}\n`;
      });
      out = `${head}\n${lines.join('')}${indent})${results} {`;
    }
    const body = this.statements(statement.body, inner, false);
    const rest = this.leading(statement.span.end, inner);
    return `${out}\n${body}${rest}${indent}}`;
  }

  private param(param: Param) {
    let text = `${param.name}: ${param.type}`;
    if (param.value) text += ` = ${this.flat(param.value)}`;
    if (param.min && param.max) text += ` in ${this.flat(param.min)}..${this.flat(param.max)}`;
    return text;
  }

  // ---- expressions

  /** An expression on one line, without the comments inside it */
  flat(expr: Expr): string {
    switch (expr.kind) {
      case 'number':
        return `${formatNumber(expr.value)}${expr.unit ?? ''}`;
      case 'color':
        return `#${expr.hex.toUpperCase()}`;
      case 'string':
        return `"${expr.value}"`;
      case 'name':
        return expr.name;
      case 'list':
        return `[${this.pairs(expr.items).join(', ')}]`;
      case 'field':
        return `${this.operand(expr.target, 4)}.${expr.field}`;
      case 'call':
        return `${this.flat(expr.callee)}(${expr.args.map((a) => this.flatArg(a)).join(', ')})`;
      case 'negate':
        return `-${this.operand(expr.value, 3)}`;
      case 'binary': {
        const precedence = PRECEDENCE[expr.op];
        return `${this.operand(expr.left, precedence)} ${expr.op} ${
          this.operand(expr.right, precedence + 1)
        }`;
      }
      case 'pipe':
        return `${this.flat(expr.value)} |> ${this.flat(expr.call)}`;
    }
  }

  private flatArg(a: Arg) {
    return a.name === undefined ? this.flat(a.value) : `${a.name}: ${this.flat(a.value)}`;
  }

  /** An operand in parentheses when it binds weaker than its place needs */
  private operand(expr: Expr, precedence: number) {
    const own = expr.kind === 'binary'
      ? PRECEDENCE[expr.op]
      : expr.kind === 'pipe'
      ? 0
      : expr.kind === 'negate'
      ? 3
      : 4;
    return own < precedence ? `(${this.flat(expr)})` : this.flat(expr);
  }

  /** The items of a list as pairs: x,y of a point */
  private pairs(items: Expr[]) {
    const pairs: string[] = [];
    for (let i = 0; i < items.length; i += 2) {
      pairs.push(items.slice(i, i + 2).map((item) => this.flat(item)).join(','));
    }
    return pairs;
  }

  /**
   * An expression that starts at `column` on a line indented by `indent`; on one line when it
   * fits and holds no comment, otherwise broken.
   */
  private expr(expr: Expr, indent: string, column: number, reserve = 0): string {
    const flat = this.flat(expr);
    const breakable = expr.kind === 'call' || expr.kind === 'pipe' || expr.kind === 'binary'
      || expr.kind === 'list';
    const commented = breakable && this.hasComment(expr.span.start, expr.span.end);
    if ((column + flat.length + reserve <= this.width && !commented) || !breakable) return flat;
    switch (expr.kind) {
      case 'call':
        return this.call(expr, indent, column);
      case 'pipe':
        return this.pipe(expr, indent, column, reserve);
      case 'binary':
        return this.binary(expr, indent, column, reserve);
      case 'list':
        return this.list(expr, indent, column, reserve);
    }
    return flat;
  }

  private call(expr: CallExpr, indent: string, column: number): string {
    const inner = indent + INDENT;
    const callee = this.flat(expr.callee);
    if (!expr.args.length) return `${callee}()`;
    const [only] = expr.args;
    // a lone list stays in the parentheses: shape([50,100, …
    if (
      expr.args.length === 1 && only.name === undefined && only.value.kind === 'list'
      && !this.hasComment(expr.span.start, expr.span.end)
    ) {
      return `${callee}(${this.list(only.value, indent, column + callee.length + 1, 1)})`;
    }
    const lines = expr.args.map((a) => {
      const lead = this.leading(a.span.start, inner);
      const prefix = a.name === undefined ? '' : `${a.name}: `;
      const value = this.expr(a.value, inner, inner.length + prefix.length, 1);
      return `${lead}${inner}${prefix}${value},${this.trailing(a.span.end)}\n`;
    });
    const rest = this.leading(expr.span.end, inner);
    return `${callee}(\n${lines.join('')}${rest}${indent})`;
  }

  private pipe(
    expr: Extract<Expr, { kind: 'pipe' }>,
    indent: string,
    column: number,
    reserve: number
  ): string {
    const steps: CallExpr[] = [];
    let head: Expr = expr;
    while (head.kind === 'pipe') {
      steps.unshift(head.call);
      head = head.value;
    }
    const headText = this.expr(head, indent, column);
    // a name piped into one node keeps the node on its line: stems |> instance(
    if (steps.length === 1 && head.kind === 'name') {
      const prefix = `${headText} |> `;
      return prefix + this.expr(steps[0], indent, column + prefix.length, reserve);
    }
    const inner = indent + INDENT;
    let out = headText;
    for (const [i, step] of steps.entries()) {
      const lead = this.leading(step.span.start, inner);
      const last = i === steps.length - 1 ? reserve : 0;
      out += `\n${lead}${inner}|> ${this.expr(step, inner, inner.length + 3, last)}`;
    }
    return out;
  }

  private binary(
    expr: Extract<Expr, { kind: 'binary' }>,
    indent: string,
    column: number,
    reserve: number
  ): string {
    const precedence = PRECEDENCE[expr.op];
    // a chain of the same strength, a * b * c, gets one line per operand
    const operands: { op?: string; expr: Expr }[] = [];
    let left: Expr = expr;
    while (left.kind === 'binary' && PRECEDENCE[left.op] === precedence) {
      operands.unshift({ op: left.op, expr: left.right });
      left = left.left;
    }
    operands.unshift({ expr: left });
    const inner = indent + INDENT;
    return operands.map(({ op, expr: operand }, i) => {
      const needs = i === 0 ? precedence : precedence + 1;
      const wrap = operandStrength(operand) < needs;
      if (i === 0) {
        return wrap
          ? `(${this.expr(operand, indent, column + 1)})`
          : this.expr(operand, indent, column);
      }
      const start = inner.length + op!.length + 1;
      const last = i === operands.length - 1 ? reserve : 0;
      const text = wrap
        ? `(${this.expr(operand, inner, start + 1, last + 1)})`
        : this.expr(operand, inner, start, last);
      return `\n${inner}${op} ${text}`;
    }).join('');
  }

  private list(
    expr: Extract<Expr, { kind: 'list' }>,
    indent: string,
    column: number,
    reserve = 0
  ): string {
    const pairs = this.pairs(expr.items);
    // the points go on as many lines as they need, lined up after the [
    const align = column + 1 + 24 <= this.width ? ' '.repeat(column + 1) : indent + INDENT;
    const lines: string[] = [];
    let line = '';
    let start = column + 1;
    for (const [i, pair] of pairs.entries()) {
      const last = i === pairs.length - 1;
      const piece = last ? pair : `${pair},`;
      const after = last ? 1 + reserve : 0;
      if (line && start + line.length + 1 + piece.length + after > this.width) {
        lines.push(line);
        line = '';
        start = align.length;
      }
      line += line ? ` ${piece}` : piece;
    }
    lines.push(line);
    return `[${lines.join(`\n${align}`)}]`;
  }
}

function isBlock(statement: Statement) {
  return statement.kind === 'frame' || statement.kind === 'group';
}

/** A text as `//` lines within the width, the words split at single spaces */
function commentLines(text: string, indent: string, width: number) {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && indent.length + 3 + line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.map((l) => `${indent}// ${l}\n`).join('');
}

function operandStrength(expr: Expr) {
  if (expr.kind === 'binary') return PRECEDENCE[expr.op];
  if (expr.kind === 'pipe') return 0;
  return 4;
}

/** The shortest text that reads back as the number, without an exponent where one isn't needed */
export function formatNumber(value: number) {
  const text = String(value);
  if (!/e/.test(text)) return text;
  const exponent = Number(text.split('e')[1]);
  if (exponent < 0 && exponent >= -9) {
    const fixed = value.toFixed(-exponent + (text.split('e')[0].split('.')[1]?.length ?? 0));
    if (Number(fixed) === value) return fixed;
  }
  return text;
}
