use glam::{Quat, Vec3};
use nodarium_macros::nodarium_definition_file;
use nodarium_macros::nodarium_execute;
use nodarium_utils::{
    concat_args,
    geometry::{is_path, wrap_path, wrap_path_mut, DeepestPaths},
    split_args, Ctx, FloatExpr,
};
use std::f32::consts::FRAC_PI_2;

nodarium_definition_file!("src/definition.json");

/// How a segment is turned by what the path senses, per segment from the base outward
struct Shoot<'a> {
    rest: &'a [Vec3],
    lens: &'a [f32],
    strengths: &'a [f32],
    setpoints: &'a [f32],
    photos: &'a [f32],
    // unit length, or zero for no light
    light: Vec3,
    settle: f32,
    load: f32,
    // the length of one segment as a share of the full-grown path, and that path's length
    du: f32,
    full_length: f32,
    outward: Vec3,
}

impl Shoot<'_> {
    /// Builds the points from the base outward. `lever` is the horizontal reach of the tip from
    /// every segment of the last pass, for the weight at the tip.
    fn grow(&self, base: Vec3, lever: &[Vec3]) -> Vec<Vec3> {
        let mut points = vec![base];
        let mut turn = Quat::IDENTITY;
        // curvature added so far, in radians per full-grown length
        let mut omega = 0.0_f32;
        let blend = 1.0 - (-self.du / self.settle).exp();

        for i in 0..self.rest.len() {
            let dir = (turn * self.rest[i]).normalize_or_zero();
            // gravity and light each pull toward their own direction, the path aims at the sum
            // and turns as fast as the sum is long
            let (mut goal, mut pull) = (Vec3::Y, self.strengths[i]);
            if self.photos[i] != 0.0 && self.light != Vec3::ZERO {
                let sum = Vec3::Y * self.strengths[i] + self.light * self.photos[i];
                pull = sum.length();
                if pull > 1e-6 {
                    goal = sum / pull;
                } else {
                    pull = 0.0;
                }
            }
            let angle = dir.dot(goal).clamp(-1.0, 1.0).acos();
            let tilt = angle - self.setpoints[i];

            // dividing by settle makes strength 1 turn a path up by about its lean whatever the
            // length of the bend
            let target = pull * FRAC_PI_2 / self.settle * tilt.sin();
            omega += (target - omega) * blend;

            let mut axis = dir.cross(goal);
            if axis.length_squared() < 1e-8 {
                axis = self.outward.cross(goal);
                if axis.length_squared() < 1e-8 {
                    axis = goal.any_orthonormal_vector();
                }
            }
            if omega != 0.0 && axis.length_squared() > 1e-12 {
                turn = Quat::from_axis_angle(axis.normalize(), omega * self.du) * turn;
            }

            if self.load != 0.0 {
                let reach = lever[i];
                let horizontal = Vec3::new(reach.x, 0.0, reach.z);
                let length = horizontal.length();
                if length > 1e-6 {
                    // the moment of the weight on this segment grows with how far out the tip hangs
                    let bend = self.load * std::f32::consts::TAU * length / self.full_length * self.du;
                    turn = Quat::from_axis_angle(Vec3::Y.cross(horizontal / length), bend) * turn;
                }
            }

            let dir = turn * self.rest[i];
            points.push(points[i] + dir * self.lens[i]);
        }
        points
    }
}

#[nodarium_execute]
pub fn execute(args: &[&[i32]]) -> Vec<i32> {
    let mut ctx = Ctx::default();
    let strength = FloatExpr::new(args[1]);
    let setpoint = FloatExpr::new(args[3]);
    let photo = args.get(6).map(|arg| FloatExpr::new(arg));

    let plants = split_args(args[0]);
    let selected = DeepestPaths::new(&plants, 1);

    let path_count = plants.iter().filter(|p| is_path(p)).count();
    let mut path_index = 0;

    let output: Vec<Vec<i32>> = plants
        .iter()
        .map(|path_data| {
            if !selected.contains(path_data) {
                return path_data.to_vec();
            }

            ctx.set_path(path_data, path_index, path_count);
            path_index += 1;
            let settle = ctx.float(args[2]).clamp(0.02, 2.0);
            let load = ctx.float(args[4]).max(0.0);
            // graphs and tests from before the light have neither input
            let light = args
                .get(5)
                .map_or(Vec3::ZERO, |arg| Vec3::from_array(ctx.vec3(arg)).normalize_or_zero());

            let path = wrap_path(path_data);
            if path.length < 2 {
                return path_data.to_vec();
            }

            // a path that has not finished growing bends like the lower part of the full-grown one
            let share = path.link.share().max(1e-3);
            let alphas = |a: f32| (0..path.length).map(move |i| i as f32 / (path.length - 1) as f32 * share * a);
            let strengths = ctx.expr_along(&strength, alphas(1.0));
            let setpoints = ctx.expr_along(&setpoint, alphas(1.0));
            let photos = match &photo {
                Some(photo) if light != Vec3::ZERO => ctx.expr_along(photo, alphas(1.0)),
                _ => vec![0.0; path.length],
            };
            if load == 0.0 && strengths.iter().chain(&photos).all(|s| *s == 0.0) {
                return path_data.to_vec();
            }

            let original: Vec<Vec3> = (0..path.length)
                .map(|i| Vec3::from_slice(&path.points[i * 4..i * 4 + 3]))
                .collect();
            let lens: Vec<f32> = original.windows(2).map(|w| (w[1] - w[0]).length()).collect();
            let rest: Vec<Vec3> = original
                .windows(2)
                .map(|w| (w[1] - w[0]).try_normalize().unwrap_or(Vec3::Y))
                .collect();
            let chord = original[path.length - 1] - original[0];
            let outward = Vec3::new(chord.x, 0.0, chord.z).try_normalize().unwrap_or(Vec3::X);

            let segments = |values: &[f32]| -> Vec<f32> {
                values[..path.length - 1]
                    .iter()
                    .zip(&values[1..])
                    .map(|(a, b)| (a + b) * 0.5)
                    .collect()
            };
            let shoot = Shoot {
                rest: &rest,
                lens: &lens,
                strengths: &segments(&strengths),
                setpoints: &segments(&setpoints),
                photos: &segments(&photos),
                light,
                settle,
                load,
                du: share / (path.length - 1) as f32,
                full_length: lens.iter().sum::<f32>() / share,
                outward,
            };

            // the weight bends the tip out and down, which changes the lever, so the lever is
            // taken from the last pass and the passes settle on an equilibrium
            let mut lever = vec![Vec3::ZERO; lens.len()];
            let mut cur = shoot.grow(original[0], &lever);
            if load > 0.0 {
                for _ in 0..4 {
                    let tip = cur[cur.len() - 1];
                    let next: Vec<Vec3> = (0..lens.len()).map(|i| tip - (cur[i] + cur[i + 1]) * 0.5).collect();
                    lever = lever.iter().zip(&next).map(|(a, b)| (*a + *b) * 0.5).collect();
                    cur = shoot.grow(original[0], &lever);
                }
            }

            let mut output_data = path_data.to_vec();
            let output = wrap_path_mut(&mut output_data);
            for (i, p) in cur.iter().enumerate() {
                output.points[i * 4] = p.x;
                output.points[i * 4 + 1] = p.y;
                output.points[i * 4 + 2] = p.z;
            }
            output_data
        })
        .collect();

    concat_args(output.iter().map(|x| x.as_slice()).collect())
}

#[cfg(test)]
mod tests {
    use super::__nodarium_execute_inner;
    use glam::Vec3;
    use nodarium_utils::{
        concat_args, encode_float,
        geometry::{create_multiple_paths, wrap_multiple_paths, wrap_path},
        split_args,
    };

    const N: usize = 24;

    /// One path of `N` points that leans `lean` radians from upright, 1 m long
    fn leaning(lean: f32) -> Vec<i32> {
        let mut stems = create_multiple_paths(1, N, 1, 3);
        for stem in wrap_multiple_paths(&mut stems).iter_mut() {
            for i in 0..N {
                let a = i as f32 / (N - 1) as f32;
                stem.points[i * 4..i * 4 + 4].copy_from_slice(&[lean.sin() * a, lean.cos() * a, 0.0, 0.1]);
            }
        }
        stems
    }

    fn run(lean: f32, strength: f32, settle: f32, setpoint: f32, load: f32) -> Vec<Vec3> {
        let out = __nodarium_execute_inner(&[
            &leaning(lean),
            &[encode_float(strength)],
            &[encode_float(settle)],
            &[encode_float(setpoint)],
            &[encode_float(load)],
        ]);
        let path = split_args(&out)[0].to_vec();
        let p = wrap_path(&path).points;
        (0..N).map(|i| Vec3::from_slice(&p[i * 4..i * 4 + 3])).collect()
    }

    fn tilt(points: &[Vec3], from: usize, to: usize) -> f32 {
        (points[to] - points[from]).normalize().y.acos()
    }

    #[test]
    fn zero_strength_changes_nothing() {
        let before = run(0.0, 0.0, 0.3, 0.0, 0.0);
        let after = run(1.0, 0.0, 0.3, 0.0, 0.0);
        let reference = leaning(1.0);
        let reference = split_args(&reference)[0].to_vec();
        let p = wrap_path(&reference).points;
        for i in 0..N {
            assert!(after[i].distance(Vec3::from_slice(&p[i * 4..i * 4 + 3])) < 1e-6);
        }
        assert!(before[N - 1].distance(Vec3::Y) < 1e-6);
    }

    #[test]
    fn an_upright_path_stays_upright() {
        let points = run(0.0, 1.5, 0.3, 0.0, 0.0);
        for p in &points {
            assert!(p.x.abs() < 1e-5 && p.z.abs() < 1e-5, "{:?}", p);
        }
    }

    #[test]
    fn a_leaning_path_ends_closer_to_upright() {
        let before = tilt(&leaning_points(1.0), N - 6, N - 1);
        let after = run(1.0, 1.0, 0.3, 0.0, 0.0);
        assert!(tilt(&after, N - 6, N - 1) < before * 0.3, "{}", tilt(&after, N - 6, N - 1));
        // the base still leans out, the curve is above it
        assert!((tilt(&after, 0, 3) - 1.0).abs() < 0.2);
    }

    fn run_light(stem: &[i32], strength: f32, light: [f32; 3], photo: f32) -> Vec<Vec3> {
        let light = concat_args(light.iter().map(|v| vec![encode_float(*v)]).collect::<Vec<_>>().iter().map(Vec::as_slice).collect());
        let out = __nodarium_execute_inner(&[
            stem,
            &[encode_float(strength)],
            &[encode_float(0.15)],
            &[encode_float(0.0)],
            &[encode_float(0.0)],
            &light,
            &[encode_float(photo)],
        ]);
        let path = split_args(&out)[0].to_vec();
        let p = wrap_path(&path).points;
        (0..N).map(|i| Vec3::from_slice(&p[i * 4..i * 4 + 3])).collect()
    }

    fn tip(points: &[Vec3]) -> Vec3 {
        (points[N - 1] - points[N - 3]).normalize()
    }

    #[test]
    fn without_phototropism_the_light_changes_nothing() {
        for lean in [0.0, 0.3, 1.2, 3.1] {
            let before = run(lean, 0.8, 0.15, 0.0, 0.0);
            assert_eq!(run_light(&leaning(lean), 0.8, [1.0, 0.0, 1.0], 0.0), before);
            assert_eq!(run_light(&leaning(lean), 0.8, [0.0, 0.0, 0.0], 1.0), before);
        }
    }

    #[test]
    fn the_tip_settles_between_gravity_and_light() {
        // Bastien, Douady and Moulia 2015: A_R = A_P v / (v + b)
        for (angle, b, v, within) in
            [(45.0f32, 1.0, 0.5, 1.0), (45.0, 1.0, 1.0, 1.0), (90.0, 1.0, 1.0, 1.0), (90.0, 1.0, 0.5, 4.0), (90.0, 0.5, 1.0, 4.0)]
        {
            let a = angle.to_radians();
            let end = tip(&run_light(&leaning(0.01), b, [a.sin(), a.cos(), 0.0], v));
            let got = end.x.atan2(end.y).to_degrees();
            let paper = angle * v / (v + b);
            assert!((got - paper).abs() < within, "light {angle} b {b} v {v}: {got} for {paper}");
        }
    }

    #[test]
    fn light_from_another_side_bends_smoothly_out_of_the_plane() {
        let points = run_light(&leaning(0.6), 1.0, [0.0, 0.5, 0.866], 1.0);
        let goal = Vec3::new(0.0, 1.5, 0.866).normalize();
        assert!(tip(&points).dot(goal) > 0.99, "{:?}", tip(&points));
        for w in points.windows(3) {
            let turn = (w[1] - w[0]).angle_between(w[2] - w[1]);
            assert!(turn < 0.25, "{turn}");
        }
        for w in points.windows(2) {
            assert!(((w[1] - w[0]).length() - 1.0 / (N - 1) as f32).abs() < 1e-5);
        }
    }

    #[test]
    fn without_gravity_the_path_turns_to_the_light() {
        let end = tip(&run_light(&leaning(0.01), 0.0, [1.0, 0.0, 0.0], 1.0));
        assert!(end.x > 0.98, "{end:?}");
    }

    #[test]
    fn degenerate_light_stays_finite() {
        // parallel to the path, straight below, cancelling gravity
        for (lean, light, photo) in [
            (0.0, [0.0, 1.0, 0.0], 1.0),
            (0.0, [0.0, -1.0, 0.0], 1.0),
            (0.0, [0.0, -1.0, 0.0], 2.0),
            (std::f32::consts::FRAC_PI_2, [1.0, 0.0, 0.0], 1.0),
            (0.4, [0.0, -1.0, 0.0], 1.0),
        ] {
            let points = run_light(&leaning(lean), 1.0, light, photo);
            assert!(points.iter().all(|p| p.is_finite()), "{lean} {light:?} {photo}");
        }
        // light from below, stronger than gravity, bends a leaning path down
        assert!(tip(&run_light(&leaning(0.4), 0.5, [0.0, -1.0, 0.0], 1.5)).y < 0.3);
    }

    fn leaning_points(lean: f32) -> Vec<Vec3> {
        (0..N)
            .map(|i| {
                let a = i as f32 / (N - 1) as f32;
                Vec3::new(lean.sin() * a, lean.cos() * a, 0.0)
            })
            .collect()
    }

    #[test]
    fn a_weaker_strength_rights_it_less() {
        let weak = tilt(&run(1.0, 0.4, 0.3, 0.0, 0.0), N - 6, N - 1);
        let strong = tilt(&run(1.0, 1.0, 0.3, 0.0, 0.0), N - 6, N - 1);
        assert!(strong < weak);
    }

    #[test]
    fn the_setpoint_tilts_the_top() {
        let top = tilt(&run(1.0, 1.0, 0.15, 0.4, 0.0), N - 6, N - 1);
        assert!((top - 0.4).abs() < 0.1, "{}", top);
    }

    #[test]
    fn every_segment_keeps_its_length() {
        let before = leaning_points(1.0);
        for points in [run(1.0, 1.5, 0.2, 0.2, 0.0), run(0.8, 1.0, 0.4, 0.0, 1.0)] {
            for i in 0..N - 1 {
                let a = (points[i + 1] - points[i]).length();
                let b = (before[i + 1] - before[i]).length();
                assert!((a - b).abs() < 1e-5);
            }
        }
    }

    #[test]
    fn a_weight_bends_the_tip_down() {
        let light = run(0.5, 0.6, 0.3, 0.0, 0.0);
        let heavy = run(0.5, 0.6, 0.3, 0.0, 1.0);
        assert!(heavy[N - 1].y < light[N - 1].y);
        assert!(tilt(&heavy, 8, 12) > tilt(&light, 8, 12) + 0.2);
    }
}
