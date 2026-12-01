import type { Span } from './diagnostics';
import type { Unit } from './lexer';

export type Expr =
  | { kind: 'number'; value: number; unit?: Unit; span: Span }
  | { kind: 'color'; hex: string; span: Span }
  | { kind: 'string'; value: string; span: Span }
  | { kind: 'list'; items: Expr[]; span: Span }
  | { kind: 'name'; name: string; span: Span }
  /** `a.b`: an output of a node, a field of `path` or `alpha`, or a part of a qualified node name */
  | { kind: 'field'; target: Expr; field: string; span: Span }
  | { kind: 'call'; callee: Expr; args: Arg[]; span: Span }
  | { kind: 'binary'; op: '+' | '-' | '*' | '/'; left: Expr; right: Expr; span: Span }
  | { kind: 'negate'; value: Expr; span: Span }
  /** `value |> call`: value goes into the first input of the call that takes its type */
  | { kind: 'pipe'; value: Expr; call: Extract<Expr, { kind: 'call' }>; span: Span };

export type CallExpr = Extract<Expr, { kind: 'call' }>;

export type Arg = { name?: string; nameSpan?: Span; value: Expr; span: Span };

/** A parameter of a group: an input of the group node */
export type Param = {
  name: string;
  type: string;
  typeSpan: Span;
  value?: Expr;
  min?: Expr;
  max?: Expr;
  /** the `//` lines right above the parameter, joined by spaces */
  description?: string;
  span: Span;
};

/** An output of a group */
export type GroupResult = { name: string; type: string; typeSpan: Span; span: Span };

export type Statement =
  | { kind: 'let'; names: { name: string; span: Span }[]; tuple: boolean; value: Expr; span: Span }
  | { kind: 'expr'; value: Expr; span: Span }
  | {
    kind: 'group';
    name: string;
    nameSpan: Span;
    params: Param[];
    results: GroupResult[];
    body: Statement[];
    span: Span;
  }
  /** the outputs of the group it stands in, in the order of its results */
  | { kind: 'return'; values: Expr[]; span: Span }
  | {
    kind: 'frame';
    label: string;
    color?: string;
    colorSpan?: Span;
    body: Statement[];
    span: Span;
  };

export type Entry = { key: string; value: Expr; span: Span };

export type Program = {
  version?: { value: number; span: Span };
  meta: Entry[];
  settings: Entry[];
  statements: Statement[];
};
