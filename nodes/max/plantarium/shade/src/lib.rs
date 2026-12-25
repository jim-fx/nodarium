//! The light estimate of Palubicki et al. 2009, "Self-organizing tree models for image
//! synthesis", section 4.1: a shadow grid in which every leaf darkens a pyramid of voxels below
//! it, by `SHADOW * FALLOFF^-q` at `q` layers down. Unlike in the paper a layer of the pyramid is
//! shared among its voxels, so under a closed roof of leaves the shade is that number whatever
//! the depth of the pyramid. The light falls off exponentially with the shade, as through real
//! foliage, so deep inside a dense plant it gets small but keeps telling places apart.

use glam::{IVec3, Vec3};
use nodarium_macros::{nodarium_definition_file, nodarium_execute};
use nodarium_utils::{
    concat_args,
    geometry::{
        encode_instances, face_toward, instanced_geometry, is_instances, split_items,
        wrap_instance_data, InstanceHosts,
    },
    Ctx,
};

nodarium_definition_file!("src/definition.json");

const DEPTH: i32 = 5;
/// The shadow of a leaf as large as one cell in its own voxel
const SHADOW: f32 = 0.5;
const FALLOFF: f32 = 1.3;
/// The most voxels along one side of the grid, the cells grow for a larger plant
const MAX_CELLS: f32 = 96.0;
/// How much of the direction is up where the shade is the same all around
const SKY: f32 = 0.1;

struct Leaf {
    center: Vec3,
    area: f32,
}

struct Grid {
    origin: Vec3,
    cell: f32,
    size: IVec3,
    shadow: Vec<f32>,
}

/// The eight voxels around a place and the share each has in it
fn corners(at: Vec3) -> [(IVec3, f32); 8] {
    let low = at.floor();
    let t = at - low;
    std::array::from_fn(|k| {
        let corner = IVec3::new(k as i32 & 1, k as i32 >> 1 & 1, k as i32 >> 2 & 1);
        let along = |t: f32, up: i32| if up == 1 { t } else { 1.0 - t };
        (low.as_ivec3() + corner, along(t.x, corner.x) * along(t.y, corner.y) * along(t.z, corner.z))
    })
}

impl Grid {
    fn new(leaves: &[Leaf], cell: f32) -> Self {
        let (min, max) = leaves.iter().fold((Vec3::MAX, Vec3::MIN), |(min, max), leaf| {
            (min.min(leaf.center), max.max(leaf.center))
        });
        let cell = cell.max((max - min).max_element() / MAX_CELLS).max(1e-4);
        // room for the pyramids below and beside the outermost leaves
        let margin = Vec3::splat(DEPTH as f32 + 2.0) * cell;
        // whole cells from the ground, so a plant that grows on one side doesn't move the grid
        let origin = ((min - margin) / cell).floor() * cell;
        let size = ((max + margin - origin) / cell).as_ivec3() + IVec3::ONE;
        let mut grid = Self { origin, cell, size, shadow: Vec::new() };
        grid.shadow = grid.cast(leaves);
        grid
    }

    fn weight(&self, leaf: &Leaf) -> f32 {
        SHADOW * leaf.area / (self.cell * self.cell)
    }

    fn place(&self, at: Vec3) -> Vec3 {
        (at - self.origin) / self.cell
    }

    fn index(&self, v: IVec3) -> usize {
        ((v.y * self.size.z + v.z) * self.size.x + v.x) as usize
    }

    /// The leaves are shared among the voxels around them first and the pyramids cast from the
    /// voxels, through sums over each layer, so the cost hardly grows with the leaves.
    fn cast(&self, leaves: &[Leaf]) -> Vec<f32> {
        let (nx, nz) = (self.size.x as usize, self.size.z as usize);
        let mut dense = vec![0.0f32; nx * nz * self.size.y as usize];
        for leaf in leaves {
            for (voxel, share) in corners(self.place(leaf.center)) {
                dense[self.index(voxel)] += share * self.weight(leaf);
            }
        }
        let mut shadow = vec![0.0f32; dense.len()];
        let mut sums = vec![0.0f64; (nx + 1) * (nz + 1)];
        for (y, layer) in dense.chunks_exact(nx * nz).enumerate() {
            if layer.iter().all(|d| *d == 0.0) {
                continue;
            }
            for z in 0..nz {
                let mut row = 0.0f64;
                for x in 0..nx {
                    row += layer[z * nx + x] as f64;
                    sums[(z + 1) * (nx + 1) + x + 1] = sums[z * (nx + 1) + x + 1] + row;
                }
            }
            for q in 0..=(DEPTH as usize).min(y) {
                let share = FALLOFF.powi(-(q as i32)) / ((2 * q + 1) * (2 * q + 1)) as f32;
                let below = &mut shadow[(y - q) * nx * nz..(y - q + 1) * nx * nz];
                for z in 0..nz {
                    let (z0, z1) = (z.saturating_sub(q) * (nx + 1), (z + q + 1).min(nz) * (nx + 1));
                    for x in 0..nx {
                        let (x0, x1) = (x.saturating_sub(q), (x + q + 1).min(nx));
                        let sum = sums[z1 + x1] - sums[z0 + x1] - sums[z1 + x0] + sums[z0 + x0];
                        below[z * nx + x] += sum as f32 * share;
                    }
                }
            }
        }
        shadow
    }

    fn shadow(&self, at: Vec3) -> f32 {
        corners(at).iter().map(|(voxel, share)| self.shadow[self.index(*voxel)] * share).sum()
    }

    /// The part of the shadow at a leaf that it casts itself
    fn own(&self, leaf: &Leaf) -> f32 {
        let around = corners(self.place(leaf.center));
        let mut sum = 0.0;
        for (from, share) in around {
            for (to, part) in around {
                let down = from - to;
                if down == IVec3::ZERO {
                    sum += share * part;
                } else if down.y == 1 {
                    sum += share * part / (9.0 * FALLOFF);
                }
            }
        }
        sum * self.weight(leaf)
    }

    /// The light a leaf gets, 1 in the open, without its own shadow
    fn light(&self, leaf: &Leaf) -> f32 {
        (-(self.shadow(self.place(leaf.center)) - self.own(leaf)).max(0.0)).exp()
    }

    /// Where the light comes from at a leaf, against the gradient of the shadow. Never from
    /// below: right under other leaves the gradient points down, and no leaf turns its face to
    /// the ground for that.
    fn toward(&self, leaf: &Leaf) -> Vec3 {
        let at = self.place(leaf.center);
        let along = |axis: Vec3| self.shadow(at - axis) - self.shadow(at + axis);
        let gradient = Vec3::new(along(Vec3::X), along(Vec3::Y), along(Vec3::Z));
        Vec3::new(gradient.x, gradient.y.max(0.0) + SKY, gradient.z).normalize()
    }
}

/// The side of a cell for these leaves: the side of a square as large as a leaf, where the large
/// leaves count for more, so the buds of a growing plant don't make the grid finer.
fn leaf_side(leaves: &[Leaf]) -> f32 {
    let (squares, sum) = leaves.iter().fold((0.0, 0.0), |(s, a), l| (s + l.area * l.area, a + l.area));
    if sum > 0.0 { (squares / sum).sqrt() } else { 0.0 }
}

/// The leaves of one item of instances: where the middle of every one is and how large it is
fn leaves_of(item: &[i32]) -> Vec<Leaf> {
    let mut item = item.to_vec();
    let data = wrap_instance_data(&mut item);
    let point = |i: i32| Vec3::from_slice(&data.positions[i as usize * 3..]);
    let center = data.positions.chunks_exact(3).map(Vec3::from_slice).sum::<Vec3>()
        / (data.positions.len() / 3).max(1) as f32;
    let area: f32 = data
        .faces
        .chunks_exact(3)
        .map(|f| (point(f[1]) - point(f[0])).cross(point(f[2]) - point(f[0])).length() * 0.5)
        .sum();
    data.instances
        .chunks_exact(16)
        .map(|m| {
            let matrix = glam::Mat4::from_cols_slice(m);
            let scale = matrix.x_axis.truncate().length();
            Leaf { center: matrix.transform_point3(center), area: area * scale * scale }
        })
        .collect()
}

fn smoothstep(t: f32) -> f32 {
    let t = t.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[nodarium_execute]
pub fn execute(args: &[&[i32]]) -> Vec<i32> {
    let mut ctx = Ctx::default();
    let (turn, drop) = (args[2], args[3]);
    let items = split_items(args[0]);
    let unchanged = [turn, drop].iter().all(|arg| arg.len() == 1 && ctx.float(arg) <= 0.0);
    if unchanged || !items.iter().any(|item| is_instances(item)) {
        return args[0].to_vec();
    }
    let leaves: Vec<Vec<Leaf>> = items
        .iter()
        .map(|item| if is_instances(item) { leaves_of(item) } else { Vec::new() })
        .collect();
    let all: Vec<Leaf> = leaves
        .iter()
        .flatten()
        .map(|leaf| Leaf { center: leaf.center, area: leaf.area })
        .collect();
    let cell = ctx.float(args[1]);
    let grid = Grid::new(&all, if cell > 0.0 { cell } else { leaf_side(&all) });
    let hosts = InstanceHosts::new(&items);

    let mut out: Vec<Vec<i32>> = Vec::with_capacity(items.len());
    for (i, item) in items.iter().enumerate() {
        if !hosts.places(i, item) {
            out.push(item.to_vec());
            continue;
        }
        let mut copy = item.to_vec();
        let data = wrap_instance_data(&mut copy);
        let (mut transforms, mut ids) = (Vec::new(), Vec::new());
        let mut path = None;
        for (k, (&id, leaf)) in data.path_ids.iter().zip(&leaves[i]).enumerate() {
            let transform: [f32; 16] = data.instances[k * 16..k * 16 + 16].try_into().unwrap();
            if path != Some(id) {
                hosts.set_path(&mut ctx, id);
                path = Some(id);
            }
            ctx.alpha = hosts.alpha(id, &transform);
            ctx.set_instance(hosts.number(i, k));
            hosts.set_spot(&mut ctx, id, &transform);
            let (turn, drop) = (ctx.float(turn), ctx.float(drop));
            // it shrinks on the way to the border, so it doesn't blink out while the plant grows
            let size = if drop > 0.0 { smoothstep((grid.light(leaf) / drop - 1.0) * 2.0) } else { 1.0 };
            if size < 0.05 {
                continue;
            }
            let mut turned = face_toward(&transform, grid.toward(leaf), turn);
            turned[..12].iter_mut().for_each(|v| *v *= size);
            transforms.push(turned);
            ids.push(id);
        }
        if !transforms.is_empty() {
            out.push(encode_instances(&instanced_geometry(item), &transforms, &ids, item[6]));
        }
    }
    concat_args(out.iter().map(Vec::as_slice).collect())
}

#[cfg(test)]
mod tests {
    use super::__nodarium_execute_inner;
    use glam::{Mat4, Vec3};
    use nodarium_utils::{
        concat_args, encode_float,
        geometry::{encode_instances, wrap_instance_data, NO_PATH},
        split_args, wrap_arg,
    };

    /// A flat square of 10 cm, its face up
    fn square() -> Vec<i32> {
        let mut data = vec![1, 4, 2, NO_PATH, 0, 0, 1, 2, 0, 2, 3];
        let corners = [[-0.05, -0.05], [-0.05, 0.05], [0.05, 0.05], [0.05, -0.05f32]];
        data.extend(corners.iter().flat_map(|[x, z]| [*x, 0.0, *z]).map(encode_float));
        data.extend([0.0, 1.0, 0.0f32].repeat(4).iter().map(|&n| encode_float(n)));
        wrap_arg(&data)
    }

    /// A roof of 7 × 7 squares at 1 m, one leaf under its middle and one under its +x rim
    fn plant() -> Vec<i32> {
        let mut places: Vec<Vec3> = (0..49)
            .map(|i| Vec3::new((i % 7 - 3) as f32 * 0.1, 1.0, (i / 7 - 3) as f32 * 0.1))
            .collect();
        places.extend([Vec3::new(0.0, 0.85, 0.0), Vec3::new(0.35, 0.85, 0.0)]);
        let transforms: Vec<[f32; 16]> =
            places.iter().map(|p| Mat4::from_translation(*p).to_cols_array()).collect();
        let instances = encode_instances(&square(), &transforms, &vec![NO_PATH; 51], 7);
        concat_args(vec![&instances])
    }

    fn run(turn: f32, drop: f32) -> Vec<i32> {
        __nodarium_execute_inner(&[
            &plant(),
            &[encode_float(0.1)],
            &[encode_float(turn)],
            &[encode_float(drop)],
        ])
    }

    fn matrices(result: &[i32]) -> Vec<Mat4> {
        let mut item = split_args(result)[0].to_vec();
        wrap_instance_data(&mut item).instances.chunks_exact(16).map(Mat4::from_cols_slice).collect()
    }

    #[test]
    fn nothing_to_turn_or_drop_changes_nothing() {
        assert_eq!(run(0.0, 0.0), plant());
    }

    #[test]
    fn a_leaf_turns_toward_the_open_side() {
        let faces: Vec<Vec3> =
            matrices(&run(1.0, 0.0)).iter().map(|m| m.y_axis.truncate().normalize()).collect();
        assert!(faces[50].x > 0.4 && faces[50].y > 0.0, "{}", faces[50]);
        assert!(faces[49].x.abs() < 1e-3 && faces[49].y > 0.99, "{}", faces[49]);
        // the middle of the roof is in the open
        assert!(faces[24].y > 0.99, "{}", faces[24]);
        for (turned, before) in matrices(&run(1.0, 0.0)).iter().zip(matrices(&plant())) {
            assert_eq!(turned.w_axis, before.w_axis);
        }
    }

    #[test]
    fn the_leaf_in_the_shade_is_dropped_first() {
        let places = |drop: f32| -> Vec<Vec3> {
            matrices(&run(0.0, drop)).iter().map(|m| m.w_axis.truncate()).collect()
        };
        let kept = places(0.75);
        assert_eq!(kept.len(), 50);
        assert!(!kept.contains(&Vec3::new(0.0, 0.85, 0.0)));
        assert!(kept.contains(&Vec3::new(0.35, 0.85, 0.0)));
    }

    /// The largest turn of any leaf, in degrees, between steps of a plant that grows by a tenth
    fn flicker() -> f32 {
        let faces = |scale: f32| -> Vec<Vec3> {
            let places: Vec<[f32; 16]> = (0..60)
                .map(|i| {
                    let (a, r) = (i as f32 * 2.4, (i as f32 / 60.0).sqrt() * 0.4);
                    Mat4::from_translation(Vec3::new(a.cos() * r, 0.3 + (i % 7) as f32 * 0.06, a.sin() * r) * scale)
                        .to_cols_array()
                })
                .collect();
            let instances = encode_instances(&square(), &places, &[NO_PATH; 60], 7);
            let plant = concat_args(vec![&instances]);
            let out = __nodarium_execute_inner(&[&plant, &[encode_float(0.1)], &[encode_float(1.0)], &[encode_float(0.0)]]);
            matrices(&out).iter().map(|m| m.y_axis.truncate().normalize()).collect()
        };
        let mut worst = 0.0f32;
        let mut last = faces(1.0);
        for step in 1..50 {
            let next = faces(1.0 + step as f32 * 0.002);
            worst = last.iter().zip(&next).map(|(a, b)| a.angle_between(*b).to_degrees()).fold(worst, f32::max);
            last = next;
        }
        worst
    }

    #[test]
    fn leaves_do_not_flicker_while_the_plant_grows() {
        let worst = flicker();
        assert!(worst < 4.0, "a leaf turned by {worst} degrees in one step");
    }
}
