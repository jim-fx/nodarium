use glam::{Vec2, Vec3};
use nodarium_macros::{nodarium_definition_file, nodarium_execute};
use nodarium_utils::{
    concat_arg_vecs, encode_points,
    geometry::{
        create_path, is_path, orthogonal_to, path_random, set_path_link, wrap_path, wrap_path_mut,
        DeepestPaths, PathLink,
    },
    int, split_args, Ctx, Point,
};
use std::f32::consts::PI;

nodarium_definition_file!("src/definition.json");

const GOLDEN_ANGLE: f32 = 2.399_963;
/// How far from its parent the joint of a group sits on the way to the middle of its heads.
const JOINT: f32 = 0.6;

/// A head on the table: where it sits in the plane of the table and in space.
struct Head {
    flat: Vec2,
    position: Vec3,
    normal: Vec3,
    out: Vec3,
    reach: f32,
}

/// The inputs of one corymb, read once at the tip of its path.
struct Corymb {
    rays: usize,
    thickness: f32,
    cap: f32,
    seed: i32,
    creator: i32,
    max_resolution: usize,
    reference_length: f32,
    spacing: f32,
}

/// Where the paths of one corymb go, one level deeper than the path they grow on.
struct Growth {
    paths: Vec<Vec<i32>>,
    points: Vec<Point>,
    next_index: i32,
}

/// The heads on a Vogel spiral, so that they fill the disc evenly and sit about one head apart,
/// a little closer where the spiral bends. The table is `height` above the tip at the rim and `dome * radius`
/// higher in the middle.
fn lay_out(amount: i32, radius: f32, height: f32, dome: f32, seed: i32, tip: Vec3, axis: Vec3) -> Vec<Head> {
    let side = orthogonal_to(axis);
    let around = axis.cross(side);
    (0..amount)
        .map(|i| {
            let reach = ((i as f32 + 0.5) / amount as f32).sqrt();
            let jitter = (path_random(seed, i, 7) - 0.5) * PI / amount as f32;
            let turn = i as f32 * GOLDEN_ANGLE + jitter;
            let out = side * turn.cos() + around * turn.sin();
            let lift = height + dome * radius * (1.0 - reach * reach);
            // the normal of the surface, which leans out where the dome slopes down
            let slope = 2.0 * dome * reach;
            Head {
                flat: Vec2::new(turn.cos(), turn.sin()) * reach * radius,
                position: tip + out * reach * radius + axis * lift,
                normal: (out * slope + axis).normalize(),
                out,
                reach,
            }
        })
        .collect()
}

/// Splits heads into `k` groups of about the same size: the first level into sectors around
/// the middle of the table, deeper ones into slices along the longer side of the group.
fn split(heads: &[Head], mut group: Vec<usize>, k: usize, sectors: bool) -> Vec<Vec<usize>> {
    if sectors {
        group.sort_by(|&a, &b| {
            let angle = |i: usize| heads[i].flat.y.atan2(heads[i].flat.x);
            angle(a).total_cmp(&angle(b))
        });
    } else {
        let (mut low, mut high) = (Vec2::splat(f32::MAX), Vec2::splat(f32::MIN));
        for &i in &group {
            low = low.min(heads[i].flat);
            high = high.max(heads[i].flat);
        }
        let wide_x = high.x - low.x >= high.y - low.y;
        group.sort_by(|&a, &b| {
            let key = |i: usize| if wide_x { heads[i].flat.x } else { heads[i].flat.y };
            key(a).total_cmp(&key(b))
        });
    }
    let k = k.min(group.len()).max(1);
    (0..k)
        .map(|c| group[c * group.len() / k..(c + 1) * group.len() / k].to_vec())
        .collect()
}

#[allow(clippy::too_many_arguments)]
fn ray(
    corymb: &Corymb,
    growth: &mut Growth,
    from: Vec3,
    to: Vec3,
    parent: &PathLink,
    depth: i32,
    thick: (f32, f32),
) -> PathLink {
    let index = growth.next_index;
    growth.next_index += 1;
    let link = PathLink::child(corymb.creator, parent.id, 1.0, index);
    let length = (to - from).length();
    let resolution = if corymb.reference_length > 0.0 {
        ((corymb.max_resolution as f32 * length / corymb.reference_length).round() as usize)
            .clamp(4, corymb.max_resolution)
    } else {
        corymb.max_resolution
    };
    let mut data = create_path(resolution, depth);
    set_path_link(&mut data, link);
    let path = wrap_path_mut(&mut data);
    for j in 0..resolution {
        let a = j as f32 / (resolution - 1) as f32;
        let p = from.lerp(to, a);
        path.points[j * 4..j * 4 + 4].copy_from_slice(&[p.x, p.y, p.z, thick.0 + (thick.1 - thick.0) * a]);
    }
    growth.paths.push(data);
    link
}

/// Grows the stalks of `group` from `from`, which `parent` ends in: a ray to the joint of every
/// subgroup, or, for a small group, one stalk to every head.
#[allow(clippy::too_many_arguments)]
fn grow(
    corymb: &Corymb,
    heads: &[Head],
    growth: &mut Growth,
    group: Vec<usize>,
    from: Vec3,
    parent: &PathLink,
    depth: i32,
    level: usize,
    thick: f32,
) {
    let size = |n: usize| (corymb.thickness * (n as f32).sqrt()).min(corymb.cap);
    if group.len() <= 2 * corymb.rays {
        for &i in &group {
            let link = ray(corymb, growth, from, heads[i].position, parent, depth, (thick, size(1)));
            growth.points.push(Point {
                position: heads[i].position,
                direction: (heads[i].out - heads[i].normal * heads[i].out.dot(heads[i].normal))
                    .try_normalize()
                    .unwrap_or_else(|| orthogonal_to(heads[i].normal)),
                tangent: heads[i].normal,
                scale: corymb.spacing,
                parent_id: link.id,
                alpha: heads[i].reach,
                depth,
                index: i as i32,
            });
        }
        return;
    }
    for sub in split(heads, group, corymb.rays, level == 0) {
        let middle = sub.iter().map(|&i| heads[i].position).sum::<Vec3>() / sub.len() as f32;
        let wobble = (path_random(corymb.seed, growth.next_index, 3) - 0.5) * 0.2;
        let joint = from.lerp(middle, JOINT + wobble);
        let link = ray(corymb, growth, from, joint, parent, depth, (thick, size(sub.len())));
        grow(corymb, heads, growth, sub.clone(), joint, &link, depth + 1, level + 1, size(sub.len()));
    }
}

#[nodarium_execute]
pub fn execute(args: &[&[i32]]) -> (Vec<i32>, Vec<i32>) {
    let mut ctx = Ctx::default();
    let plant = split_args(args[0]);
    let layers = ctx.int(args[8]);

    let deepest = DeepestPaths::new(&plant, layers);
    let selected = |p: &[i32]| deepest.contains(p) && wrap_path(p).length > 1;
    let count = plant.iter().filter(|p| selected(p)).count();
    let reference_length = plant
        .iter()
        .filter(|p| is_path(p))
        .map(|p| wrap_path(p).get_length())
        .fold(0.0_f32, f32::max);

    let mut output: Vec<Vec<i32>> = Vec::new();
    let mut points = Vec::new();
    let mut rank = 0;

    for item in plant.iter() {
        if selected(item) {
            ctx.set_path(item, rank, count);
            rank += 1;
            ctx.alpha = 1.0;

            let path = wrap_path(item);
            let n = path.length;
            let tip = Vec3::from_slice(&path.points[(n - 1) * 4..(n - 1) * 4 + 3]);
            // The table faces the sky whichever way the tip leans: the last segment of a side branch
            // is tilted by its angle and its noise, and the corymb of a plant doesn't tilt with it.
            let axis = Vec3::Y;

            let amount = ctx.int(args[1]).max(0);
            let radius = ctx.float(args[2]).max(0.0);
            let height = ctx.float(args[3]);
            let dome = ctx.float(args[4]);
            let corymb = Corymb {
                rays: ctx.int(args[5]).max(2) as usize,
                thickness: ctx.float(args[6]).max(0.0),
                cap: path.points[(n - 1) * 4 + 3],
                seed: int(args[7]),
                creator: int(args[10]),
                max_resolution: int(args[9]).max(4) as usize,
                reference_length,
                // the distance of neighbours on a Vogel spiral: a hexagonal packing of the
                // area one head has
                spacing: 1.075 * radius * (PI / amount.max(1) as f32).sqrt(),
            };
            let heads = lay_out(amount, radius, height, dome, corymb.seed, tip, axis);
            let mut growth = Growth { paths: Vec::new(), points: Vec::new(), next_index: 0 };
            let parent = path.link;
            if !heads.is_empty() {
                let thick = corymb.cap;
                grow(&corymb, &heads, &mut growth, (0..heads.len()).collect(), tip, &parent, path.depth + 1, 0, thick);
            }
            output.append(&mut growth.paths);
            points.append(&mut growth.points);
        }
        output.push(item.to_vec());
    }

    (concat_arg_vecs(output), encode_points(&points))
}

#[cfg(test)]
mod tests {
    use super::__nodarium_execute_inner;
    use glam::Vec3;
    use nodarium_utils::{
        decode_points, encode_float,
        geometry::{create_multiple_paths, path_link, wrap_multiple_paths, wrap_path},
        split_args, Point,
    };

    const NODE: i32 = 12;

    fn stem() -> Vec<i32> {
        let mut stems = create_multiple_paths(1, 3, 1, 3);
        for stem in wrap_multiple_paths(&mut stems).iter_mut() {
            for i in 0..3 {
                stem.points[i * 4..i * 4 + 4].copy_from_slice(&[0.0, i as f32 / 2.0, 0.0, 0.1]);
            }
        }
        stems
    }

    fn run(plant: &[i32], amount: i32, dome: f32, seed: i32) -> (Vec<i32>, Vec<Point>) {
        let (paths, points) = __nodarium_execute_inner(&[
            plant,
            &[amount],
            &[encode_float(0.1)],
            &[encode_float(0.2)],
            &[encode_float(dome)],
            &[5],
            &[encode_float(0.01)],
            &[seed],
            &[1],
            &[8],
            &[NODE],
        ]);
        (paths, decode_points(&points))
    }

    const TIP: Vec3 = Vec3::new(0.0, 1.0, 0.0);

    #[test]
    fn there_is_a_head_for_every_amount() {
        for amount in [1, 30, 100, 250] {
            let (_, points) = run(&stem(), amount, 0.2, 1);
            assert_eq!(points.len(), amount as usize);
        }
    }

    #[test]
    fn a_stalk_ends_in_every_head_and_the_chain_starts_at_the_tip() {
        let plant = stem();
        let stem_id = path_link(split_args(&plant)[0]).id;
        let (paths, points) = run(&plant, 100, 0.2, 1);
        let items = split_args(&paths);
        assert_eq!(path_link(items[items.len() - 1]).id, stem_id);

        for point in &points {
            let mut item = items.iter().find(|p| path_link(p).id == point.parent_id).unwrap();
            let end = |p: &[i32]| {
                let r = wrap_path(p);
                Vec3::from_slice(&r.points[(r.length - 1) * 4..(r.length - 1) * 4 + 3])
            };
            assert!((end(item) - point.position).length() < 1e-5);
            // up the chain of parents to the stem
            loop {
                let link = path_link(item);
                if link.parent_id == stem_id {
                    assert!((Vec3::from_slice(&wrap_path(item).points[..3]) - TIP).length() < 1e-5);
                    break;
                }
                let parent = items.iter().find(|p| path_link(p).id == link.parent_id).unwrap();
                assert!((Vec3::from_slice(&wrap_path(item).points[..3]) - end(parent)).length() < 1e-5);
                item = parent;
            }
        }
    }

    #[test]
    fn the_primary_rays_are_few() {
        let plant = stem();
        let stem_id = path_link(split_args(&plant)[0]).id;
        let (paths, _) = run(&plant, 250, 0.2, 1);
        let primary = split_args(&paths).iter().filter(|p| path_link(p).parent_id == stem_id).count();
        assert_eq!(primary, 5);
    }

    #[test]
    fn the_heads_lie_within_the_radius_and_on_the_dome() {
        let (_, points) = run(&stem(), 100, 0.3, 1);
        for p in &points {
            let r = Vec3::new(p.position.x, 0.0, p.position.z).length();
            assert!(r <= 0.1 + 1e-5);
            let reach = r / 0.1;
            let y = 1.0 + 0.2 + 0.3 * 0.1 * (1.0 - reach * reach);
            assert!((p.position.y - y).abs() < 1e-4, "{:?}", p.position);
            assert!((p.tangent.length() - 1.0).abs() < 1e-5 && p.direction.dot(p.tangent).abs() < 1e-5);
        }
    }

    #[test]
    fn the_heads_are_about_one_spacing_apart() {
        let (_, points) = run(&stem(), 100, 0.0, 1);
        let spacing = points[0].scale;
        let mut nearest = Vec::new();
        for (i, a) in points.iter().enumerate() {
            let d = points
                .iter()
                .enumerate()
                .filter(|(j, _)| *j != i)
                .map(|(_, b)| (a.position - b.position).length())
                .fold(f32::MAX, f32::min);
            nearest.push(d);
        }
        for d in &nearest {
            assert!(*d > 0.7 * spacing, "{d} {spacing}");
        }
        let mean = nearest.iter().sum::<f32>() / nearest.len() as f32;
        assert!((mean / spacing - 1.0).abs() < 0.2, "{mean} {spacing}");
    }

    #[test]
    fn the_table_is_level_on_a_leaning_path() {
        let mut stems = create_multiple_paths(1, 3, 1, 3);
        for stem in wrap_multiple_paths(&mut stems).iter_mut() {
            for i in 0..3 {
                let t = i as f32 / 2.0;
                stem.points[i * 4..i * 4 + 4].copy_from_slice(&[t * 0.8, t * 0.6, 0.0, 0.1]);
            }
        }
        let tip = Vec3::new(0.8, 0.6, 0.0);
        let (_, points) = run(&stems, 100, 0.0, 1);
        for p in &points {
            assert!((p.position.y - (tip.y + 0.2)).abs() < 1e-4, "{:?}", p.position);
            assert!((p.tangent - Vec3::Y).length() < 1e-5);
        }
    }

    #[test]
    fn the_rim_opens_first() {
        let (_, points) = run(&stem(), 50, 0.2, 1);
        let outer = points.iter().map(|p| p.alpha).fold(0.0, f32::max);
        assert!(outer > 0.95 && points.iter().all(|p| p.alpha > 0.0));
    }

    #[test]
    fn the_seed_changes_the_layout_and_only_it() {
        let (a, pa) = run(&stem(), 60, 0.2, 1);
        let (b, pb) = run(&stem(), 60, 0.2, 2);
        assert_eq!(pa.len(), pb.len());
        assert_ne!(a, b);
        assert_eq!(a, run(&stem(), 60, 0.2, 1).0);
    }

    #[test]
    fn an_unconnected_plant_gives_nothing() {
        let (paths, points) = run(&[0, 1, 1, 1], 100, 0.2, 1);
        assert!(split_args(&paths).is_empty() && points.is_empty());
    }
}
