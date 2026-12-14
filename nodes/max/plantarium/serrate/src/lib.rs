use std::f32::consts::FRAC_PI_2;

use nodarium_macros::{nodarium_definition_file, nodarium_execute};
use nodarium_utils::{concat_args, decode_float, encode_float, split_args, wrap_arg, Ctx};

nodarium_definition_file!("src/definition.json");

/// Where the midrib is
const MIDRIB: f32 = 50.0;
/// How far a valley goes in at most, as a share of the half width of the blade there
const MAX_CUT: f32 = 0.5;
/// Where the peak of a tooth lies at most from either valley, as a share of the tooth
const LEAN: f32 = 0.4;
/// Points on a flank of a rounded tooth, a straight flank needs none between its ends
const ROUND_STEPS: usize = 4;
/// Two points closer than this along the leaf are one point
const SAME: f32 = 1e-4;

/// The points of a shape input, connected (wrapped by the shape node) or not
fn points(arg: &[i32]) -> Vec<[f32; 2]> {
    let shape = match split_args(arg).first() {
        Some(inner) if inner.len() > 1 => *inner,
        _ => arg,
    };
    let count = shape.len().saturating_sub(4) / 2;
    (0..count)
        .map(|i| [decode_float(shape[2 + i * 2]), decode_float(shape[3 + i * 2])])
        .collect()
}

/// A leaf outline as a function of alpha: 0 at the base (the larger y), 1 at the tip
struct Outline {
    /// (alpha, x, y), alpha rising
    rows: Vec<(f32, f32, f32)>,
}

impl Outline {
    fn new(points: &[[f32; 2]]) -> Self {
        let (top, bottom) = points.iter().fold((f32::MIN, f32::MAX), |(hi, lo), p| (hi.max(p[1]), lo.min(p[1])));
        let span = (top - bottom).max(1e-6);
        let mut rows: Vec<_> = points.iter().map(|p| ((top - p[1]) / span, p[0], p[1])).collect();
        // a shape that goes from the tip to the base reads the same, and the order of points at one y stays
        if points[0][1] < points[points.len() - 1][1] {
            rows.reverse();
        }
        rows.sort_by(|a, b| a.0.total_cmp(&b.0));
        Outline { rows }
    }

    fn at(&self, alpha: f32) -> (f32, f32) {
        let i = self.rows.partition_point(|r| r.0 < alpha).clamp(1, self.rows.len() - 1);
        let (a, b) = (self.rows[i - 1], self.rows[i]);
        let t = if b.0 > a.0 { ((alpha - a.0) / (b.0 - a.0)).clamp(0.0, 1.0) } else { 0.0 };
        (a.1 + (b.1 - a.1) * t, a.2 + (b.2 - a.2) * t)
    }
}

/// A rounded flank is the arc of a circle that starts this far up from the valley (radians from
/// the vertical flank), so the margin never runs parallel to the midrib and `leaf` has no wall
const FLANK_START: f32 = 0.45;

/// The share of the way from the valley and the share of the height at angle `phi` of the arc
fn arc(phi: f32) -> (f32, f32) {
    let (c0, s0) = (FLANK_START.cos(), FLANK_START.sin());
    ((c0 - phi.cos()) / c0, (phi.sin() - s0) / (1.0 - s0))
}

/// How far up a tooth is at `u` (0 at the valley before it, 1 at the next) from 0 to 1: it rises to
/// the peak at `peak` and falls again. A straight flank is a ramp, a rounded one is `arc`, which
/// stands steep at the valley and flat at the peak.
fn profile(u: f32, peak: f32, round: f32) -> f32 {
    let t = if u < peak { u / peak } else { (1.0 - u) / (1.0 - peak) };
    let t = t.clamp(0.0, 1.0);
    let phi = (FLANK_START.cos() * (1.0 - t)).acos();
    t * (1.0 - round) + arc(phi).1 * round
}

/// The valleys and flank points of a tooth as shares of its width, from the valley before it
/// to just before the next. A straight flank needs only its ends, a rounded one points along its arc.
fn flank_points(peak: f32, round: f32) -> Vec<f32> {
    let steps = if round > 0.0 { ROUND_STEPS } else { 1 };
    let along = |k: usize| match k {
        0 => 0.0,
        k if k == steps => 1.0,
        k => arc(FLANK_START + (FRAC_PI_2 - FLANK_START) * k as f32 / steps as f32).0,
    };
    let rise = (0..=steps).map(|k| peak * along(k));
    let fall = (0..steps).rev().map(|k| 1.0 - (1.0 - peak) * along(k));
    rise.chain(fall).collect()
}

fn peak_of(skew: f32) -> f32 {
    0.5 + LEAN * skew.clamp(-1.0, 1.0)
}

#[nodarium_execute]
pub fn execute(args: &[&[i32]]) -> Vec<i32> {
    let mut ctx = Ctx::default();
    let shape = points(args[0]);
    let teeth = ctx.int(args[1]).clamp(1, 40) as usize;

    let encode = |points: &[[f32; 2]]| {
        let words: Vec<i32> = points.iter().flat_map(|p| p.map(encode_float)).collect();
        concat_args(vec![&wrap_arg(&words)])
    };
    if shape.len() < 2 {
        return encode(&shape);
    }

    let outline = Outline::new(&shape);
    let centres = (0..teeth).map(|i| (i as f32 + 0.5) / teeth as f32);
    let skews = ctx.float_along(args[3], centres.clone());
    let rounds: Vec<f32> = ctx.float_along(args[4], centres).iter().map(|r| r.clamp(0.0, 1.0)).collect();

    // every point of the outline, then the points of the teeth: (alpha, is a point of the shape)
    let mut candidates: Vec<(f32, bool)> = outline.rows.iter().map(|r| (r.0, true)).collect();
    for i in 0..teeth {
        for u in flank_points(peak_of(skews[i]), rounds[i]) {
            candidates.push(((i as f32 + u) / teeth as f32, false));
        }
    }
    candidates.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut merged: Vec<(f32, bool)> = Vec::with_capacity(candidates.len());
    for c in candidates {
        match merged.last() {
            Some(last) if c.0 - last.0 < SAME && !c.1 => {}
            Some(last) if c.0 - last.0 < SAME && !last.1 => *merged.last_mut().unwrap() = c,
            _ => merged.push(c),
        }
    }

    let depths = ctx.float_along(args[2], merged.iter().map(|c| c.0));
    let mut out: Vec<[f32; 2]> = Vec::with_capacity(merged.len());
    for (&(alpha, original), &depth) in merged.iter().zip(&depths) {
        let depth = depth.max(0.0);
        // where the teeth have no depth the outline stays as it is
        if depth == 0.0 && !original {
            continue;
        }
        let (x, y) = outline.at(alpha);
        let i = ((alpha * teeth as f32) as usize).min(teeth - 1);
        let u = alpha * teeth as f32 - i as f32;
        let up = profile(u, peak_of(skews[i]), rounds[i]);
        // a valley stays out of the middle half of the blade, so a narrow base or tip gets small teeth
        let cut = depth.min(MAX_CUT * (MIDRIB - x).max(0.0));
        out.push([x + cut * (1.0 - up), y]);
    }
    if shape[0][1] < shape[shape.len() - 1][1] {
        out.reverse();
    }
    encode(&out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LEAF: [[f32; 2]; 5] = [[50.0, 100.0], [30.0, 80.0], [20.0, 50.0], [30.0, 20.0], [50.0, 0.0]];

    fn shape(points: &[[f32; 2]]) -> Vec<i32> {
        let words: Vec<i32> = points.iter().flat_map(|p| p.map(encode_float)).collect();
        concat_args(vec![&wrap_arg(&words)])
    }

    fn number(v: f32) -> Vec<i32> {
        vec![encode_float(v)]
    }

    fn serrate(points: &[[f32; 2]], teeth: i32, depth: Vec<i32>, skew: f32, round: f32) -> Vec<[f32; 2]> {
        let args = [shape(points), vec![teeth], depth, number(skew), number(round)];
        let refs: Vec<&[i32]> = args.iter().map(|a| a.as_slice()).collect();
        points_of(&__nodarium_execute_inner(&refs))
    }

    fn points_of(arg: &[i32]) -> Vec<[f32; 2]> {
        points(arg)
    }

    fn run(points: &[[f32; 2]], teeth: i32, depth: f32, skew: f32, round: f32) -> Vec<[f32; 2]> {
        serrate(points, teeth, number(depth), skew, round)
    }

    /// `depth` of 0 up to alpha 0.4 and `max` from alpha 0.7: a curve of alpha
    fn from_alpha(max: f32) -> Vec<i32> {
        let alpha = concat_args(vec![&[2], &[0]]);
        let curve: Vec<[i32; 1]> = [0.0, 0.0, 0.4, 0.0, 0.7, 1.0, 1.0, 1.0].map(|v| [encode_float(v)]).into();
        let (low, high) = ([encode_float(0.0)], [encode_float(max)]);
        let mut parts: Vec<&[i32]> = vec![&[3], &alpha, &low, &high];
        parts.extend(curve.iter().map(|p| &p[..]));
        concat_args(parts)
    }

    fn width_at(points: &[[f32; 2]], y: f32) -> f32 {
        Outline::new(points).at((100.0 - y) / 100.0).0
    }

    #[test]
    fn depth_zero_is_the_identity() {
        assert_eq!(run(&LEAF, 8, 0.0, 0.5, 1.0), LEAF.to_vec());
        let flipped: Vec<[f32; 2]> = LEAF.iter().rev().copied().collect();
        assert_eq!(run(&flipped, 8, 0.0, 0.0, 0.0), flipped);
    }

    #[test]
    fn the_points_stay_sorted_by_y() {
        for (skew, round) in [(0.0, 0.0), (1.0, 0.0), (-1.0, 1.0), (1.0, 1.0), (0.3, 0.5)] {
            for teeth in [1, 7, 40] {
                let out = run(&LEAF, teeth, 12.0, skew, round);
                assert!(out.windows(2).all(|w| w[1][1] <= w[0][1]), "{teeth} {skew} {round}");
                assert!(out.iter().all(|p| (0.0..=50.0).contains(&p[0])));
                assert_eq!(out.first(), Some(&LEAF[0]));
                assert_eq!(out.last(), Some(&LEAF[4]));
            }
        }
        let flipped: Vec<[f32; 2]> = LEAF.iter().rev().copied().collect();
        let out = run(&flipped, 6, 5.0, 0.0, 0.0);
        assert!(out.windows(2).all(|w| w[1][1] >= w[0][1]));
    }

    #[test]
    fn the_count_of_teeth_is_the_count_of_peaks() {
        // a straight margin, so a point is a peak when it sits on the margin and a valley when it is cut in
        let straight = [[10.0, 100.0], [10.0, 0.0]];
        for teeth in [1, 5, 12] {
            let out = run(&straight, teeth, 6.0, 0.0, 0.0);
            let peaks = out.iter().filter(|p| p[0] == 10.0).count();
            let valleys = out.iter().filter(|p| (p[0] - 16.0).abs() < 1e-4).count();
            assert_eq!(peaks, teeth as usize, "{teeth}");
            assert_eq!(valleys, teeth as usize + 1, "{teeth}");
        }
    }

    #[test]
    fn teeth_lean_to_the_tip_by_skew() {
        let straight = [[10.0, 100.0], [10.0, 0.0]];
        let peak_y = |skew| {
            let out = run(&straight, 1, 6.0, skew, 0.0);
            out.iter().find(|p| p[0] == 10.0 && p[1] < 100.0 && p[1] > 0.0).unwrap()[1]
        };
        // from the base the tooth rises over the first part, so y of the peak is high for a lean to the base
        assert!(peak_y(1.0) < peak_y(0.0) && peak_y(0.0) < peak_y(-1.0));
        assert!((peak_y(0.0) - 50.0).abs() < 1e-3);
    }

    #[test]
    fn round_teeth_have_more_points_and_stay_inside_the_outline() {
        let straight = [[10.0, 100.0], [10.0, 0.0]];
        let sharp = run(&straight, 4, 6.0, 0.0, 0.0);
        let round = run(&straight, 4, 6.0, 0.0, 1.0);
        assert!(round.len() > 3 * sharp.len());
        assert!(round.iter().all(|p| p[0] >= 10.0 && p[0] <= 16.0 + 1e-4));
        // a scallop is full a quarter into its tooth, a sharp tooth is a triangle
        let at = |out: &[[f32; 2]], y: f32| width_at(out, y);
        assert!(at(&round, 93.75) < at(&sharp, 93.75));
    }

    #[test]
    fn teeth_only_where_depth_is_above_zero() {
        let straight = [[10.0, 100.0], [10.0, 0.0]];
        let out = serrate(&straight, 10, from_alpha(8.0), 0.0, 1.0);
        // alpha 0.4 is y 60: below the base part, the margin is where it was
        assert!(out.iter().filter(|p| p[1] > 60.0).all(|p| p[0] == 10.0));
        assert!(out.iter().any(|p| p[1] < 30.0 && p[0] > 10.5));
        assert!(out.windows(2).all(|w| w[1][1] <= w[0][1]));
        // the points the base had are not more than the two ends and the first of the teeth
        assert!(out.iter().filter(|p| p[1] > 60.0).count() <= 2);
    }

    #[test]
    fn a_valley_stays_out_of_the_middle_half_of_the_blade() {
        let out = run(&LEAF, 10, 30.0, 0.0, 1.0);
        assert!(out.iter().all(|p| p[0] <= 50.0));
        for p in out {
            let margin = width_at(&LEAF, p[1]);
            assert!(p[0] <= margin + 0.5 * (50.0 - margin) + 1e-3);
        }
    }
}
