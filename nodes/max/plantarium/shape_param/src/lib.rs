use nodarium_macros::{nodarium_definition_file, nodarium_execute};
use nodarium_utils::{concat_args, encode_float, wrap_arg, Ctx};

nodarium_definition_file!("src/definition.json");

/// The half width at `u` as a share of the widest, from the widest point (`u` 0) to the end of the
/// base or the tip (`u` 1), for the sides `(1 - u^a)^b`: `s` 0 is a straight wedge, up to 0.5 the
/// sides bulge out and still end in a point, at 0.75 they are an ellipse, up to 1 the end gets blunter. Below
/// 0 the sides are drawn in toward a narrow stalk, flat at the widest point.
fn profile(u: f32, s: f32) -> f32 {
    let (a, b) = if s >= 0.75 {
        (2.0 + 12.0 * (s - 0.75), 0.5 - (s - 0.75))
    } else if s >= 0.5 {
        (2.0, 1.0 - 2.0 * (s - 0.5))
    } else if s >= 0.0 {
        (1.0 + 2.0 * s, 1.0)
    } else {
        (1.0 - s, 1.0 - 3.0 * s)
    };
    (1.0 - u.clamp(0.0, 1.0).powf(a)).powf(b).clamp(0.0, 1.0)
}

/// A base drawn out (`s` below 0) ends in a stalk this share of the widest width, not in a point
fn stalk(s: f32) -> f32 {
    STALK * -s.min(0.0)
}

const STALK: f32 = 0.25;

/// The points of the half outline, from the base (y 100) to the tip (y 0)
fn outline(aspect: f32, widest: f32, base: f32, apex: f32, points: usize) -> Vec<[f32; 2]> {
    let half = 50.0 / aspect.clamp(1.0, 20.0);
    let widest = widest.clamp(0.1, 0.9);
    let widest_y = 100.0 * (1.0 - widest);
    let points = points.clamp(6, 100);
    let to_base = ((points - 1) as f32 * widest).round().clamp(2.0, (points - 3) as f32) as usize;
    let to_tip = points - 1 - to_base;

    // the points crowd where the sides turn fastest, at both ends
    let spread = |k: usize, n: usize| (std::f32::consts::FRAC_PI_2 * k as f32 / n as f32).cos();
    let mut out = Vec::with_capacity(points);
    for k in 0..to_base {
        let u = spread(k, to_base);
        out.push([50.0 - half * (profile(u, base) * (1.0 - stalk(base)) + stalk(base)), widest_y + (100.0 - widest_y) * u]);
    }
    for k in 0..=to_tip {
        let u = spread(to_tip - k, to_tip);
        out.push([50.0 - half * profile(u, apex), widest_y * (1.0 - u)]);
    }
    out
}

#[nodarium_execute]
pub fn execute(args: &[&[i32]]) -> Vec<i32> {
    let mut ctx = Ctx::default();
    let aspect = ctx.float(args[0]);
    let widest = ctx.float(args[1]);
    let base = ctx.float(args[2]).clamp(-1.0, 1.0);
    let apex = ctx.float(args[3]).clamp(-1.0, 1.0);
    let points = ctx.int(args[4]).max(6) as usize;
    let words: Vec<i32> = outline(aspect, widest, base, apex, points)
        .iter()
        .flat_map(|p| p.map(encode_float))
        .collect();
    concat_args(vec![&wrap_arg(&words)])
}

#[cfg(test)]
mod tests {
    use super::*;
    use nodarium_utils::{decode_float, split_args};

    fn run(aspect: f32, widest: f32, base: f32, apex: f32, points: i32) -> Vec<[f32; 2]> {
        let args = [aspect, widest, base, apex].map(|v| vec![encode_float(v)]);
        let points = vec![points];
        let refs: Vec<&[i32]> = args.iter().map(|a| a.as_slice()).chain([points.as_slice()]).collect();
        let out = __nodarium_execute_inner(&refs);
        let shape = split_args(&out)[0];
        (0..(shape.len() - 4) / 2)
            .map(|i| [decode_float(shape[2 + i * 2]), decode_float(shape[3 + i * 2])])
            .collect()
    }

    fn sweep() -> impl Iterator<Item = (f32, f32, f32, f32, i32)> {
        let values = [-1.0, -0.5, 0.0, 0.33, 1.0];
        values.into_iter().flat_map(move |base| {
            values.into_iter().flat_map(move |apex| {
                [(1.0, 0.1, 6), (2.5, 0.4, 24), (6.0, 0.9, 40), (20.0, 0.5, 100)]
                    .into_iter()
                    .map(move |(a, w, n)| (a, w, base, apex, n))
            })
        })
    }

    #[test]
    fn the_points_run_from_the_base_to_the_tip_without_turning_back() {
        for (a, w, b, t, n) in sweep() {
            let out = run(a, w, b, t, n);
            assert_eq!(out.len(), n as usize);
            assert_eq!(out[0][1], 100.0);
            assert_eq!(out.last().unwrap()[1], 0.0);
            assert!(out.windows(2).all(|p| p[1][1] < p[0][1]), "{a} {w} {b} {t} {n}");
        }
    }

    #[test]
    fn it_ends_in_the_midrib_unless_the_base_is_a_stalk_and_stays_in_the_box() {
        for (a, w, b, t, n) in sweep() {
            let out = run(a, w, b, t, n);
            assert!((out.last().unwrap()[0] - 50.0).abs() < 1e-3);
            let stalk = 50.0 / a * stalk(b);
            assert!((out[0][0] - (50.0 - stalk)).abs() < 1e-3, "{a} {b}");
            assert!(out.iter().all(|p| p[0] >= 50.0 - 50.0 / a - 1e-3 && p[0] <= 50.0 + 1e-3));
        }
    }

    #[test]
    fn the_widest_point_is_where_it_is_asked_and_aspect_sets_its_width() {
        for aspect in [1.0, 3.0, 12.0] {
            for widest in [0.2, 0.5, 0.75] {
                for (b, t) in [(-1.0, -1.0), (0.0, 0.0), (0.33, 1.0)] {
                    let out = run(aspect, widest, b, t, 40);
                    let (x, y) = out.iter().fold((50.0, 0.0), |m, p| if p[0] < m.0 { (p[0], p[1]) } else { m });
                    assert!((50.0 - x - 50.0 / aspect).abs() < 1e-3);
                    assert!((y - 100.0 * (1.0 - widest)).abs() < 1e-3);
                }
            }
        }
    }

    #[test]
    fn sharper_ends_are_narrower_than_rounder_ones() {
        let width_at = |s: f32, y: f32| {
            let out = run(2.0, 0.5, s, s, 80);
            let i = out.partition_point(|p| p[1] > y).clamp(1, out.len() - 1);
            let (a, b) = (out[i - 1], out[i]);
            50.0 - (a[0] + (b[0] - a[0]) * (a[1] - y) / (a[1] - b[1]))
        };
        for y in [95.0, 90.0, 80.0, 70.0, 30.0, 20.0, 10.0, 5.0] {
            let widths: Vec<f32> = [0.0, 0.25, 0.5, 0.75, 1.0].iter().map(|&s| width_at(s, y)).collect();
            assert!(widths.windows(2).all(|w| w[0] <= w[1] + 1e-4), "{y}: {widths:?}");
        }
    }

    #[test]
    fn the_outline_is_symmetric_about_the_widest_point_for_equal_ends() {
        let out = run(3.0, 0.5, 0.33, 0.33, 41);
        for (p, q) in out.iter().zip(out.iter().rev()) {
            assert!((p[0] - q[0]).abs() < 1e-3 && (p[1] + q[1] - 100.0).abs() < 1e-3);
        }
    }

    #[test]
    fn a_square_end_keeps_the_width_to_its_end() {
        let out = run(2.0, 0.5, 1.0, 1.0, 60);
        let near_base = out.iter().find(|p| p[1] < 90.0).unwrap();
        assert!(50.0 - near_base[0] > 0.8 * 25.0);
    }
}
