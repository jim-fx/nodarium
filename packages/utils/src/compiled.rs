//! Expressions read once and evaluated many times: [`FloatExpr`] and [`ColorExpr`] split the words
//! of an input into a tree when they are made, so reading the input at every point of a path
//! doesn't split them again. They give what `Ctx::float` and `Ctx::color` give, to the bit.
//!
//! A part of the tree that reads no place (alpha, across, the vein, a field of the path) gives the
//! same at every point of a path, so it is evaluated once for each path and then remembered. A
//! `random` in it draws the same too, since reading it again starts from the same `calls`, see
//! [`Memo`].

use crate::expr::PathField;
use crate::{decode_float, mix_colors, plain_color, split_args_inline, Ctx, MIX_COLOR};
use std::cell::Cell;

/// What a part that reads no place gave: valid while the path, instance and `calls` of the context
/// are those it was read with.
#[derive(Clone, Copy)]
struct Memo<T: Copy> {
    epoch: u32,
    calls: i32,
    end: i32,
    value: T,
}

struct RandomOp {
    min: FNode,
    max: FNode,
    seed: i32,
    uniform: bool,
    per_path: bool,
    once: bool,
    per_instance: bool,
    salt: i32,
}

struct CurveOp {
    value: FNode,
    min: FNode,
    max: FNode,
    points: Vec<f32>,
}

enum FOp {
    Const(f32),
    Bin(i32, Box<FNode>, Box<FNode>),
    Random(Box<RandomOp>),
    Alpha,
    Across,
    Vein,
    Thickness,
    Field(PathField),
    Curve(Box<CurveOp>),
    Round(Box<FNode>),
    /// The words of a `random_int`, which `Ctx::int` reads
    RandomInt(Vec<i32>),
    Probe(i32, Box<FNode>),
    Wave(Box<FNode>, Box<FNode>, i32),
}

struct FNode {
    op: FOp,
    /// Reads alpha, across or the vein, or the age, which is derived from alpha
    alpha: bool,
    /// Reads anything of the place, `alpha` included
    place: bool,
    probe: bool,
    memo: Cell<Option<Memo<f32>>>,
}

impl FNode {
    fn new(op: FOp, alpha: bool, place: bool, probe: bool) -> Self {
        Self { op, alpha, place, probe, memo: Cell::new(None) }
    }

    fn constant(v: f32) -> Self {
        Self::new(FOp::Const(v), false, false, false)
    }

    fn place(op: FOp, alpha: bool) -> Self {
        Self::new(op, alpha, true, false)
    }

    /// The tree of `arg`, with the arms of `Ctx::float` in the order of its match
    fn compile(arg: &[i32]) -> Self {
        if arg.len() == 1 {
            return Self::constant(decode_float(arg[0]));
        }
        let parts = split_args_inline(arg);
        match parts.as_slice() {
            [v] => {
                let node = Self::compile(v);
                match node.op {
                    // the result of a part in brackets is never NaN
                    FOp::Const(c) if c.is_nan() => Self::constant(0.0),
                    _ => node,
                }
            }
            [[0], [op], a, b] => {
                let (a, b) = (Self::compile(a), Self::compile(b));
                let (alpha, place, probe) = (a.alpha || b.alpha, a.place || b.place, a.probe || b.probe);
                Self::new(FOp::Bin(*op, Box::new(a), Box::new(b)), alpha, place, probe)
            }
            [[1], min, max, [seed], options @ ..] => {
                let (min, max) = (Self::compile(min), Self::compile(max));
                let flag = |i: usize| options.get(i).is_some_and(|o| o.first() == Some(&1));
                let salt = options.get(2).and_then(|o| o.first()).copied().unwrap_or(0);
                let op = RandomOp {
                    min,
                    max,
                    seed: *seed,
                    uniform: flag(0),
                    per_path: flag(1),
                    once: flag(3),
                    per_instance: flag(4),
                    salt,
                };
                let (alpha, place, probe) = (
                    op.min.alpha || op.max.alpha,
                    op.min.place || op.max.place,
                    op.min.probe || op.max.probe,
                );
                Self::new(FOp::Random(Box::new(op)), alpha, place, probe)
            }
            [[2], [1]] => Self::place(FOp::Across, true),
            [[2], [2]] => Self::place(FOp::Vein, true),
            [[2], ..] => Self::place(FOp::Alpha, true),
            [[5], [8]] => Self::place(FOp::Thickness, false),
            [[5], [field]] => match PathField::from_index(*field) {
                Some(f) => Self::place(FOp::Field(f), f == PathField::Age),
                None => Self::constant(0.0),
            },
            [[3], value, min, max, points @ ..] => {
                let op = CurveOp {
                    value: Self::compile(value),
                    min: Self::compile(min),
                    max: Self::compile(max),
                    points: points.iter().map(|p| decode_float(p[0])).collect(),
                };
                let (alpha, place, probe) = (
                    op.value.alpha || op.min.alpha || op.max.alpha,
                    op.value.place || op.min.place || op.max.place,
                    op.value.probe || op.min.probe || op.max.probe,
                );
                Self::new(FOp::Curve(Box::new(op)), alpha, place, probe)
            }
            [[6], value] => {
                let value = Self::compile(value);
                let (alpha, place, probe) = (value.alpha, value.place, value.probe);
                Self::new(FOp::Round(Box::new(value)), alpha, place, probe)
            }
            [[4], min, max, [_]] => {
                // the bounds are integer words, compiled only to know what they read
                let (min, max) = (Self::compile(min), Self::compile(max));
                let (alpha, place, probe) =
                    (min.alpha || max.alpha, min.place || max.place, min.probe || max.probe);
                Self::new(FOp::RandomInt(arg.to_vec()), alpha, place, probe)
            }
            [[crate::PROBE], [tag], value] => {
                let value = Self::compile(value);
                let (alpha, place) = (value.alpha, value.place);
                Self::new(FOp::Probe(*tag, Box::new(value)), alpha, place, true)
            }
            [[8], value, count, [shape]] => {
                let (value, count) = (Self::compile(value), Self::compile(count));
                let (alpha, place, probe) = (
                    value.alpha || count.alpha,
                    value.place || count.place,
                    value.probe || count.probe,
                );
                Self::new(FOp::Wave(Box::new(value), Box::new(count), *shape), alpha, place, probe)
            }
            _ => Self::constant(0.0),
        }
    }

    fn eval(&self, ctx: &mut Ctx) -> f32 {
        if let FOp::Const(v) = self.op {
            return v;
        }
        let memoize = !self.place && !self.probe;
        if memoize {
            if let Some(m) = self.memo.get() {
                if m.epoch == ctx.epoch && m.calls == ctx.calls {
                    ctx.calls = m.end;
                    return m.value;
                }
            }
        }
        let calls = ctx.calls;
        let v = self.compute(ctx);
        let v = if v.is_nan() { 0.0 } else { v };
        if memoize {
            self.memo.set(Some(Memo { epoch: ctx.epoch, calls, end: ctx.calls, value: v }));
        }
        v
    }

    fn compute(&self, ctx: &mut Ctx) -> f32 {
        match &self.op {
            FOp::Const(v) => *v,
            FOp::Bin(op, a, b) => {
                let (a, b) = (a.eval(ctx), b.eval(ctx));
                match op {
                    0 => a + b,
                    1 => a - b,
                    2 => a * b,
                    3 => a / b,
                    _ => 0.0,
                }
            }
            FOp::Random(r) => {
                let (min, max) = (r.min.eval(ctx), r.max.eval(ctx));
                if r.per_path || r.once || r.per_instance {
                    let id = if r.once {
                        0
                    } else if r.per_path {
                        ctx.path_id
                    } else {
                        ctx.instance_id.unwrap_or(ctx.path_id)
                    };
                    min + ctx.drawn_for(r.seed, id, r.salt, r.uniform) * (max - min)
                } else if r.uniform {
                    min + ctx.random_u32(r.seed) as f32 / u32::MAX as f32 * (max - min)
                } else {
                    ctx.random(min, max, r.seed)
                }
            }
            FOp::Alpha => ctx.alpha,
            FOp::Across => ctx.across,
            FOp::Vein => ctx.vein,
            FOp::Thickness => ctx.thickness,
            FOp::Field(f) => ctx.path.read(*f, ctx.spot.unwrap_or(ctx.alpha)),
            FOp::Curve(c) => {
                let x = c.value.eval(ctx).clamp(0.0, 1.0);
                let (min, max) = (c.min.eval(ctx), c.max.eval(ctx));
                min + crate::curve(&c.points, x) * (max - min)
            }
            FOp::Round(v) => v.eval(ctx).round(),
            FOp::RandomInt(words) => ctx.int(words) as f32,
            FOp::Probe(tag, v) => {
                let v = v.eval(ctx);
                crate::probe(*tag, v, ctx.path_id);
                v
            }
            FOp::Wave(value, count, shape) => {
                let x = value.eval(ctx) * count.eval(ctx);
                crate::expr::wave(x - x.floor(), *shape)
            }
        }
    }
}

/// A float input, read once into a tree, see the module. Evaluate it with the [`Ctx`] it is read
/// for; one expression serves one node run.
pub struct FloatExpr {
    root: FNode,
}

impl FloatExpr {
    pub fn new(arg: &[i32]) -> Self {
        Self { root: FNode::compile(arg) }
    }

    /// What `Ctx::float` gives for the words this was made of
    pub fn eval(&self, ctx: &mut Ctx) -> f32 {
        self.root.eval(ctx)
    }

    /// Whether every place gives the same, and reading it is no side effect: it reads no alpha,
    /// across or vein, and has no probe.
    fn is_constant_along(&self) -> bool {
        !self.root.alpha && !self.root.probe
    }

    /// The value of an expression that is one number, which no place or random changes
    pub fn as_constant(&self) -> Option<f32> {
        match self.root.op {
            FOp::Const(v) => Some(v),
            _ => None,
        }
    }

    /// Whether it reads alpha (or across, the vein, the age). One that doesn't has the same value
    /// at every point of a path, even when it reads its `path_info`.
    pub fn reads_alpha(&self) -> bool {
        self.root.alpha
    }
}

enum COp {
    Plain([u8; 3]),
    Mix(Box<CNode>, Box<CNode>, FNode),
}

struct CNode {
    op: COp,
    alpha: bool,
    place: bool,
    probe: bool,
    memo: Cell<Option<Memo<[u8; 3]>>>,
}

impl CNode {
    fn compile(arg: &[i32]) -> Self {
        let plain = |c: [u8; 3]| Self { op: COp::Plain(c), alpha: false, place: false, probe: false, memo: Cell::new(None) };
        if let Some(color) = plain_color(arg) {
            return plain(color);
        }
        match split_args_inline(arg).as_slice() {
            [[r], [g], [b]] => plain([*r, *g, *b].map(|v| v.clamp(0, 255) as u8)),
            [inner] if inner.len() > 1 => Self::compile(inner),
            [[MIX_COLOR], a, b, factor] => {
                let (a, b, factor) = (Self::compile(a), Self::compile(b), FNode::compile(factor));
                Self {
                    alpha: a.alpha || b.alpha || factor.alpha,
                    place: a.place || b.place || factor.place,
                    probe: a.probe || b.probe || factor.probe,
                    op: COp::Mix(Box::new(a), Box::new(b), factor),
                    memo: Cell::new(None),
                }
            }
            _ => panic!("expected a color [0, 4, r, g, b, 1, 1] or a mix of two, got {} words: {:?}", arg.len(), arg),
        }
    }

    fn eval(&self, ctx: &mut Ctx) -> [u8; 3] {
        let COp::Mix(a, b, factor) = &self.op else {
            let COp::Plain(c) = self.op else { unreachable!() };
            return c;
        };
        let memoize = !self.place && !self.probe;
        if memoize {
            if let Some(m) = self.memo.get() {
                if m.epoch == ctx.epoch && m.calls == ctx.calls {
                    ctx.calls = m.end;
                    return m.value;
                }
            }
        }
        let calls = ctx.calls;
        let (a, b) = (a.eval(ctx), b.eval(ctx));
        let color = mix_colors(a, b, factor.eval(ctx));
        if memoize {
            self.memo.set(Some(Memo { epoch: ctx.epoch, calls, end: ctx.calls, value: color }));
        }
        color
    }
}

/// A color input, read once into a tree, see the module
pub struct ColorExpr {
    root: CNode,
}

impl ColorExpr {
    /// Panics on words that are no color, as `Ctx::color` does when it reads them
    pub fn new(arg: &[i32]) -> Self {
        Self { root: CNode::compile(arg) }
    }

    /// What `Ctx::color` gives for the words this was made of
    pub fn eval(&self, ctx: &mut Ctx) -> [u8; 3] {
        self.root.eval(ctx)
    }

    /// The color of an input that is no expression
    pub fn as_plain(&self) -> Option<[u8; 3]> {
        match self.root.op {
            COp::Plain(c) => Some(c),
            COp::Mix(..) => None,
        }
    }

    /// Whether it reads alpha (or across, the vein, the age), see [`FloatExpr::reads_alpha`]
    pub fn reads_alpha(&self) -> bool {
        self.root.alpha
    }

    fn is_constant_along(&self) -> bool {
        !self.root.alpha && !self.root.probe
    }

    /// Whether it reads the place or the path, see [`crate::reads_place`]
    pub fn reads_place(&self) -> bool {
        self.root.place
    }
}

impl Ctx {
    /// Calls `each` with the context set to every `(alpha, across, vein)` of `at`. What is drawn
    /// at random is drawn once: every place starts from the same `calls`, and the context ends
    /// where one read leaves it.
    ///
    /// With `constant`, `each` doesn't read the place, so it is called for the first one only.
    fn scan<T: Copy>(
        &mut self,
        at: impl IntoIterator<Item = (f32, f32, f32)>,
        constant: bool,
        mut each: impl FnMut(&mut Ctx) -> T,
        mut give: impl FnMut(T),
    ) {
        let (alpha, across, vein, calls) = (self.alpha, self.across, self.vein, self.calls);
        let mut end = calls;
        let mut first = None;
        for (a, c, v) in at {
            if let Some(value) = first {
                give(value);
                continue;
            }
            self.alpha = a;
            self.across = c;
            self.vein = v;
            self.calls = calls;
            let value = each(self);
            give(value);
            end = self.calls;
            if constant {
                first = Some(value);
            }
        }
        self.alpha = alpha;
        self.across = across;
        self.vein = vein;
        self.calls = end;
    }

    /// Like `float_along`, for an expression that was read before
    pub fn expr_along(&mut self, expr: &FloatExpr, alphas: impl IntoIterator<Item = f32>) -> Vec<f32> {
        let (across, vein) = (self.across, self.vein);
        let mut values = Vec::new();
        self.scan(alphas.into_iter().map(|a| (a, across, vein)), expr.is_constant_along(), |ctx| expr.eval(ctx), |v| values.push(v));
        values
    }

    /// Like `floats_at`, for an expression that was read before
    pub fn expr_at(&mut self, expr: &FloatExpr, at: impl IntoIterator<Item = (f32, f32)>) -> Vec<f32> {
        let vein = self.vein;
        let mut values = Vec::new();
        self.scan(at.into_iter().map(|(a, c)| (a, c, vein)), expr.is_constant_along(), |ctx| expr.eval(ctx), |v| values.push(v));
        values
    }

    /// Hands `give` the color of `expr` at every `(alpha, across, vein)` of `at`
    pub fn colors_each(
        &mut self,
        expr: &ColorExpr,
        at: impl IntoIterator<Item = (f32, f32, f32)>,
        give: impl FnMut([u8; 3]),
    ) {
        match expr.as_plain() {
            // nothing changes with the place, and no draw is made
            Some(color) => at.into_iter().map(|_| color).for_each(give),
            None => self.scan(at, expr.is_constant_along(), |ctx| expr.eval(ctx), give),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::expr::PathInfo;
    use crate::{concat_args, encode_color, encode_float};

    struct Rng(u64);

    impl Rng {
        fn next(&mut self, n: u64) -> u64 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (self.0 >> 33) % n
        }

        fn float_word(&mut self) -> i32 {
            encode_float(self.next(2000) as f32 / 1000.0 - 0.5)
        }

        fn float(&mut self, depth: u32) -> Vec<i32> {
            let kind = if depth == 0 { self.next(5) } else { self.next(13) };
            match kind {
                0 | 1 => vec![self.float_word()],
                2 => concat_args(vec![&[2], &[0]]),
                3 => concat_args(vec![&[2], &[self.next(3) as i32]]),
                4 => concat_args(vec![&[5], &[self.next(9) as i32]]),
                5 | 6 => {
                    let (op, a, b) = (self.next(5) as i32, self.float(depth - 1), self.float(depth - 1));
                    concat_args(vec![&[0], &[op], &a, &b])
                }
                7 => {
                    let (min, max) = (self.float(depth - 1), self.float(depth - 1));
                    let options: Vec<[i32; 1]> = (0..5).map(|i| [if i == 2 { self.next(4) as i32 } else { self.next(2) as i32 }]).collect();
                    let seed = [self.next(50) as i32];
                    let mut parts: Vec<&[i32]> = vec![&[1], &min, &max, &seed];
                    let keep = self.next(6) as usize;
                    parts.extend(options.iter().take(keep).map(|o| &o[..]));
                    concat_args(parts)
                }
                8 => {
                    let a = self.float(depth - 1);
                    let (min, max) = (self.float(depth - 1), self.float(depth - 1));
                    let points: Vec<[i32; 1]> = [0.0, 0.1, 0.5, 0.9, 1.0, 0.2].map(|p| [encode_float(p)]).to_vec();
                    let mut parts: Vec<&[i32]> = vec![&[3], &a, &min, &max];
                    parts.extend(points.iter().map(|p| &p[..]));
                    concat_args(parts)
                }
                9 => {
                    let a = self.float(depth - 1);
                    concat_args(vec![&[6], &a])
                }
                10 => {
                    let (a, b) = (self.float(depth - 1), self.float(depth - 1));
                    concat_args(vec![&[8], &a, &b, &[self.next(4) as i32]])
                }
                11 => {
                    let (min, max) = (self.int_bound(depth - 1), self.int_bound(depth - 1));
                    concat_args(vec![&[4], &min, &max, &[self.next(50) as i32]])
                }
                _ => {
                    let a = self.float(depth - 1);
                    concat_args(vec![&[crate::PROBE], &[1], &a])
                }
            }
        }

        /// A bound of a random_int: an integer word, or a round of a float
        fn int_bound(&mut self, depth: u32) -> Vec<i32> {
            if self.next(2) == 0 {
                return vec![self.next(10) as i32 - 3];
            }
            concat_args(vec![&[6], &self.float(depth)])
        }

        fn color(&mut self, depth: u32) -> Vec<i32> {
            if depth == 0 || self.next(3) == 0 {
                return encode_color([self.next(256) as u8, self.next(256) as u8, self.next(256) as u8]);
            }
            let (a, b, f) = (self.color(depth - 1), self.color(depth - 1), self.float(3));
            concat_args(vec![&[MIX_COLOR], &a, &b, &f])
        }
    }

    fn path_info(k: usize) -> PathInfo {
        PathInfo { index: k, rank: k, count: 5, depth: 1 + k as i32, parent_position: 0.1 * k as f32, length: 2.0 + k as f32, grown: 0.5 + 0.1 * k as f32 }
    }

    #[test]
    fn a_float_expr_gives_what_the_interpreter_gives() {
        let at: Vec<(f32, f32, f32)> = (0..7).map(|i| (i as f32 / 6.0, (i % 2) as f32, (i % 3) as f32 * 0.5)).collect();
        for case in 0..600 {
            let mut rng = Rng(case + 1);
            let arg = rng.float(4);
            let expr = FloatExpr::new(&arg);
            let (mut a, mut b) = (Ctx::default(), Ctx::default());
            // the same expression is read for several paths, as a node does
            for k in 0..3 {
                for ctx in [&mut a, &mut b] {
                    ctx.seed_path(7 + k as i32);
                    ctx.set_path_info(path_info(k));
                }
                // a read before, that moves the draws on
                assert_eq!(a.float(&arg).to_bits(), b.float(&arg).to_bits());
                let calls = a.calls;
                let mut expected = Vec::new();
                let mut end = calls;
                for &(al, ac, av) in &at {
                    a.alpha = al;
                    a.across = ac;
                    a.vein = av;
                    a.calls = calls;
                    expected.push(a.float(&arg));
                    end = a.calls;
                }
                a.calls = end;
                let mut got = Vec::new();
                b.scan(at.iter().copied(), expr.is_constant_along(), |ctx| expr.eval(ctx), |v| got.push(v));
                let bits = |v: &[f32]| v.iter().map(|f| f.to_bits()).collect::<Vec<_>>();
                assert_eq!(bits(&got), bits(&expected), "case {case} path {k}: {arg:?}");
                assert_eq!(b.calls, end, "case {case}");
            }
        }
    }

    #[test]
    fn a_color_expr_gives_what_the_interpreter_gives() {
        let at: Vec<(f32, f32, f32)> = (0..7).map(|i| (i as f32 / 6.0, (i % 2) as f32, 0.0)).collect();
        for case in 0..400 {
            let mut rng = Rng(case + 9000);
            let arg = rng.color(3);
            let expr = ColorExpr::new(&arg);
            let mut a = Ctx::default();
            let mut b = Ctx::default();
            for k in 0..3 {
                for ctx in [&mut a, &mut b] {
                    ctx.seed_path(3 + k as i32);
                    ctx.set_path_info(path_info(k));
                }
                let calls = a.calls;
                let mut expected = Vec::new();
                let mut end = calls;
                for &(al, ac, av) in &at {
                    a.alpha = al;
                    a.across = ac;
                    a.vein = av;
                    a.calls = calls;
                    expected.push(a.color(&arg));
                    end = a.calls;
                }
                a.calls = end;
                let mut got = Vec::new();
                b.colors_each(&expr, at.iter().copied(), |c| got.push(c));
                assert_eq!(got, expected, "case {case} path {k}");
                assert_eq!(b.calls, end);
                assert_eq!(expr.reads_place(), crate::reads_place(&arg), "case {case}");
            }
        }
    }
}
