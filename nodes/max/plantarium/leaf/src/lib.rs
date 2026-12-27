use std::convert::TryInto;
use std::f32::consts::PI;

use glam::Vec3;
use nodarium_macros::nodarium_definition_file;
use nodarium_macros::nodarium_execute;
use nodarium_utils::encode_float;
use nodarium_utils::geometry::{geometry_flags, NO_PATH};
use nodarium_utils::Ctx;
use nodarium_utils::log;
use nodarium_utils::wrap_arg;
use nodarium_utils::{split_args, decode_float};

nodarium_definition_file!("src/definition.json");

/// The outline is 100 long, the leaf `size` long
const OUTLINE_LENGTH: f32 = 100.0;
/// The bulge of a slice follows the width of the outline this far (of 100) to either side
const BULGE_WINDOW: f32 = 8.0;
const BULGE_SAMPLES: usize = 8;
/// A leaf with a half width below this (of 100) bulges in proportion to it, or a grass blade
/// would stand as a ridge many times as tall as it is wide
const BULGE_FULL_WIDTH: f32 = 16.0;

fn calculate_y(x: f32) -> f32 {
    let term1 = (x * PI * 2.0).sin().abs();
    let term2 = (x * 2.0 * PI + (PI / 2.0)).sin() / 2.0;
    term1 + term2
}

/// Area weighted vertex normals for a `slice_count x width_resolution` grid
fn grid_normals(positions: &[[f32; 3]], slice_count: usize, width_resolution: usize) -> Vec<[f32; 3]> {
    let points: Vec<Vec3> = positions.iter().copied().map(Vec3::from).collect();
    let mut normals = vec![Vec3::ZERO; points.len()];

    for i in 0..(slice_count - 1) {
        for j in 0..(width_resolution - 1) {
            let a = i * width_resolution + j;
            let b = a + 1;
            let c = (i + 1) * width_resolution + j;
            let d = c + 1;

            let n1 = (points[b] - points[a]).cross(points[c] - points[a]);
            let n2 = (points[d] - points[b]).cross(points[c] - points[b]);

            for (idxs, n) in [([a, b, c], n1), ([b, d, c], n2)] {
                for idx in idxs {
                    normals[idx] += n;
                }
            }
        }
    }

    normals.into_iter().map(|n| n.normalize_or_zero().to_array()).collect()
}

/// The points of a shape as (x, y) from the base to the tip, none for an unconnected input
fn points(arg: &[i32]) -> Vec<(f32, f32)> {
    // A connected shape node wraps the path in another bracket, the default value does not
    let path = match split_args(arg).first() {
        Some(path) if path.len() > 1 => *path,
        _ => arg,
    };
    let count = path.len().saturating_sub(4) / 2;
    (0..count)
        .map(|i| (decode_float(path[2 + i * 2]), decode_float(path[3 + i * 2])))
        .collect()
}

/// A slice of the leaf: where it is along the outline's y, the x of the outline on the left and
/// on the right of the midrib, and how far along the leaf it is from the base (0) to the tip (1)
struct Slice {
    y: f32,
    x: [f32; 2],
    alpha: f32,
}

/// One slice for every point of an outline that is mirrored
fn mirrored(shape: &[(f32, f32)]) -> Vec<Slice> {
    let segs = (shape.len() - 1) as f32;
    shape
        .iter()
        .enumerate()
        .map(|(i, &(x, y))| Slice { y, x: [x, x], alpha: i as f32 / segs })
        .collect()
}

/// (y, value) with y rising, from the points of an outline from the base to the tip. A point
/// that turns back toward the base counts where the outline was before.
fn by_y(shape: &[(f32, f32)], value: impl Fn(usize) -> f32) -> Vec<(f32, f32)> {
    let mut lowest = f32::MAX;
    let mut rows: Vec<(f32, f32)> = shape
        .iter()
        .enumerate()
        .map(|(i, &(_, y))| {
            lowest = lowest.min(y);
            (lowest, value(i))
        })
        .collect();
    rows.reverse();
    rows
}

/// A slice wherever either of two outlines has a point. The leaf goes along as far as `left`
/// does, so settings read along it don't move with the points of the other half.
fn two_sided(left: &[(f32, f32)], right: &[(f32, f32)]) -> Vec<Slice> {
    let segs = (left.len() - 1) as f32;
    let (l, r) = (by_y(left, |i| left[i].0), by_y(right, |i| right[i].0));
    let alpha = by_y(left, |i| i as f32 / segs);
    let mut ys: Vec<f32> = l.iter().chain(&r).map(|p| p.0).collect();
    ys.sort_by(|a, b| b.total_cmp(a));
    ys.dedup_by(|a, b| (*a - *b).abs() < 1e-2);
    ys.into_iter()
        .map(|y| Slice {
            y,
            x: [half_width_at(&l, y), half_width_at(&r, y)],
            alpha: half_width_at(&alpha, y),
        })
        .collect()
}

/// How far the outline reaches around a y: the half width, linear between the points
fn half_width_at(rows: &[(f32, f32)], y: f32) -> f32 {
    let i = rows.partition_point(|r| r.0 < y).clamp(1, rows.len() - 1);
    let (a, b) = (rows[i - 1], rows[i]);
    let t = if b.0 > a.0 { ((y - a.0) / (b.0 - a.0)).clamp(0.0, 1.0) } else { 0.0 };
    a.1 + (b.1 - a.1) * t
}

/// Where the bulge of each slice is read across: the half width of the slice over the half width
/// around it. The bulge is a function of where a point lies across the blade, so a slice that is
/// narrow because of a tooth would show the bulge squeezed into it and the surface would ripple
/// with the teeth. Read across the width around it, the bulge keeps its place and the tooth only
/// cuts into it. A smooth outline gets 1 everywhere.
fn reach_of(half_widths: &[f32], ys: &[f32]) -> Vec<f32> {
    let mut rows: Vec<(f32, f32)> = ys.iter().copied().zip(half_widths.iter().copied()).collect();
    rows.sort_by(|a, b| a.0.total_cmp(&b.0));
    half_widths
        .iter()
        .zip(ys)
        .map(|(&hw, &y)| {
            let n = BULGE_SAMPLES as i32;
            let mean = (-n..=n)
                .map(|k| half_width_at(&rows, y + BULGE_WINDOW * k as f32 / n as f32))
                .sum::<f32>()
                / (2 * n + 1) as f32;
            if mean > 1e-3 { (hw / mean).clamp(0.2, 1.0) } else { 1.0 }
        })
        .collect()
}

#[nodarium_execute]
pub fn execute(args: &[&[i32]]) -> Vec<i32> {
    let mut ctx = Ctx::default();
    let shape = points(args[0]);
    assert!(shape.len() >= 2, "leaf shape needs at least two points, got {}", shape.len());
    let other = args.get(7).map(|a| points(a)).filter(|o| o.len() >= 2);
    let mut width_resolution = ctx.int(args[3]).max(3) as usize;
    let slices = match &other {
        Some(other) => {
            // the midrib needs a column of vertices, or it would lie off the middle
            width_resolution |= 1;
            two_sided(&shape, other)
        }
        None => mirrored(&shape),
    };

    let slice_count = slices.len();
    let segs = (slice_count - 1).max(1) as f32;
    // how much of the whole a step from a slice to the next is, as one over it
    let steps: Vec<f32> = match &other {
        Some(_) => slices.windows(2).map(|w| 1.0 / (w[1].alpha - w[0].alpha).max(0.0)).collect(),
        None => vec![segs; slice_count - 1],
    };

    // alpha goes along the leaf, so every setting can change from base to tip
    let slice_alphas = || slices.iter().map(|s| s.alpha);
    let size = ctx.float_along(args[1], slice_alphas());
    let thickness = ctx.float_along(args[2], slice_alphas());
    let y_curve = ctx.float_along(args[4], slice_alphas());
    let y_twist = ctx.float_along(args[5], slice_alphas());
    let x_curve = ctx.float_along(args[6], slice_alphas());

    // Without thickness the leaf stays a single sheet, otherwise a second sheet
    // is added on the back side and both meet along the rim.
    let solid = thickness.iter().any(|&t| t > 0.0);
    let layers = if solid { 2 } else { 1 };

    let sheet_faces = (slice_count - 1) * (width_resolution - 1) * 2;
    let position_amount = slice_count * width_resolution;
    let face_amount = sheet_faces * layers;
    let vertex_amount = position_amount * layers;

    let out_length = 
        5  // metadata
        + face_amount * 3 // indices
        + vertex_amount * 3  // positions
        + vertex_amount * 3; // normals

    let mut out = vec![0 as i32; out_length];

    log!("face_amount={:?} position_amount={:?}", face_amount, position_amount);

    out[0] = 1;
    out[1] = vertex_amount.try_into().unwrap();
    out[2] = face_amount.try_into().unwrap();
    // not made from a path
    out[3] = NO_PATH;
    // no colors, no groups
    out[4] = if other.is_some() { geometry_flags::SIDES } else { 0 };
    let mut offset = 5;

    let mut idx = 0;
    for layer in 0..layers {
        let layer_base = (layer * position_amount) as i32;
        for i in 0..(slice_count - 1) {
            let base0 = layer_base + (i * width_resolution) as i32;
            let base1 = layer_base + ((i + 1) * width_resolution) as i32;

            for j in 0..(width_resolution - 1) {
                let a = base0 + j as i32;
                let b = base0 + j as i32 + 1;
                let c = base1 + j as i32;
                let d = base1 + j as i32 + 1;

                // the back sheet is wound the other way so it faces outward
                let (t1, t2) = if layer == 0 {
                    ([a, b, c], [b, d, c])
                } else {
                    ([a, c, b], [b, c, d])
                };

                out[offset + idx..offset + idx + 3].copy_from_slice(&t1);
                out[offset + idx + 3..offset + idx + 6].copy_from_slice(&t2);

                idx += 6;
            }
        }
    }

    offset += face_amount * 3;

    let width = 50.0;
    let leaf_length: f32 = 100.0;
    let mut positions = vec![[0.0f32; 3]; position_amount];
    let mut sections = vec![0.0f32; position_amount];

    // Pre-compute a local frame (center, normal=local-Y, binormal=local-X) for
    // each slice by walking the FK chain. At each step we bend around the
    // current binormal (curls the leaf) and twist around the current tangent
    // (rotates the bend plane → spiral).
    let mut centers: Vec<Vec3> = Vec::with_capacity(slice_count);
    let mut frame_n: Vec<Vec3> = Vec::with_capacity(slice_count);
    let mut frame_b: Vec<Vec3> = Vec::with_capacity(slice_count);

    let mut tangent = Vec3::new(0.0, 0.0, 1.0);
    let mut normal = Vec3::new(0.0, 1.0, 0.0);
    let mut binormal = Vec3::new(1.0, 0.0, 0.0);

    let pz_first = slices[0].y;
    let mut center = Vec3::new(0.0, 0.0, pz_first - leaf_length);

    for i in 0..slice_count {
        centers.push(center);
        frame_n.push(normal);
        frame_b.push(binormal);

        if i + 1 < slice_count {
            let bend_per_step = y_curve[i] / steps[i];
            let twist_per_step = y_twist[i] / steps[i];
            let seg_len = slices[i + 1].y - slices[i].y;

            center = center + tangent * seg_len;

            // Bend around binormal — tilts tangent toward normal
            let (sin_b, cos_b) = bend_per_step.sin_cos();
            let new_t = tangent * cos_b + normal * sin_b;
            let new_n = -tangent * sin_b + normal * cos_b;
            tangent = new_t;
            normal = new_n;

            // Twist around tangent — rotates normal/binormal so the next bend
            // happens in a rotated plane
            let (sin_tw, cos_tw) = twist_per_step.sin_cos();
            let new_n2 = normal * cos_tw + binormal * sin_tw;
            let new_b = -normal * sin_tw + binormal * cos_tw;
            normal = new_n2;
            binormal = new_b;
        }
    }

    let ys: Vec<f32> = slices.iter().map(|s| s.y).collect();
    let half_widths = [0, 1].map(|side| slices.iter().map(|s| width - s.x[side]).collect::<Vec<f32>>());
    let reach = [reach_of(&half_widths[0], &ys), reach_of(&half_widths[1], &ys)];
    let widest = half_widths.iter().flatten().fold(0.0_f32, |m, &w| m.max(w));
    let bulge = 5.0 * (widest / BULGE_FULL_WIDTH).min(1.0);

    for i in 0..slice_count {
        let ax = slices[i].alpha;

        let c = centers[i];
        let n = frame_n[i];
        let b = frame_b[i];

        for j in 0..width_resolution {
            let alpha = j as f32 / (width_resolution - 1) as f32;
            // Signed cross-section parameter, -1 (left edge) → +1 (right edge)
            let t = 2.0 * alpha - 1.0;
            let side = usize::from(t > 0.0);
            let hw = half_widths[side][i];
            let py_local = calculate_y((0.5 + (alpha - 0.5) * reach[side][i]).clamp(0.0, 1.0) - 0.5) * bulge * (ax * PI).sin();

            // X-curl: each cross-section traces a circular arc with curvature
            // x_curve / hw. Because theta = x_curve * t is signed around the
            // midrib, sin/cos give a mirrored arc (left and right edges curl
            // the same direction).
            let theta = x_curve[i] * t;
            let (sin_t, cos_t) = theta.sin_cos();
            let (b_arc, n_arc) = if x_curve[i].abs() < 0.0001 {
                (t * hw, 0.0)
            } else {
                let r = hw / x_curve[i];
                (r * sin_t, r * (1.0 - cos_t))
            };
            // Cross-section bulge follows the rotated local frame
            let b_total = b_arc - py_local * sin_t;
            let n_total = n_arc + py_local * cos_t;

            let world = c + b * b_total + n * n_total;

            let pos_idx = i * width_resolution + j;
            positions[pos_idx] = [world.x, world.y, world.z];
            // keep the cross-section parameter for the thickness profile below
            sections[pos_idx] = t;

        }
    }

    let write_vec = |out: &mut Vec<i32>, at: usize, v: [f32; 3]| {
        out[at + 0] = encode_float(v[0]);
        out[at + 1] = encode_float(v[1]);
        out[at + 2] = encode_float(v[2]);
    };

    let mid_normals = grid_normals(&positions, slice_count, width_resolution);

    let mut sheets: Vec<(Vec<[f32; 3]>, Vec<[f32; 3]>)> = Vec::with_capacity(layers);
    if solid {
        // Offset the midsurface along its normal. The offset follows a lens
        // profile across the leaf and fades out at both ends, so the front and
        // back sheet meet along the whole rim.
        let offset_sheet = |side: f32| -> Vec<[f32; 3]> {
            (0..position_amount)
                .map(|k| {
                    let i = k / width_resolution;
                    let ax = slices[i].alpha;
                    let t = sections[k];
                    let profile = (1.0 - t * t).max(0.0).sqrt() * (ax * PI).sin().max(0.0).sqrt();
                    let h = thickness[i].max(0.0) * 0.5 * profile * side;
                    let n = mid_normals[k];
                    [
                        positions[k][0] + n[0] * h,
                        positions[k][1] + n[1] * h,
                        positions[k][2] + n[2] * h,
                    ]
                })
                .collect()
        };
        let front = offset_sheet(1.0);
        let back = offset_sheet(-1.0);
        let front_normals = grid_normals(&front, slice_count, width_resolution);
        let back_normals = grid_normals(&back, slice_count, width_resolution)
            .into_iter()
            .map(|n| [-n[0], -n[1], -n[2]])
            .collect();
        sheets.push((front, front_normals));
        sheets.push((back, back_normals));
    } else {
        sheets.push((positions, mid_normals));
    }

    let normals_offset = offset + vertex_amount * 3;
    for (layer, (sheet_positions, sheet_normals)) in sheets.iter().enumerate() {
        for k in 0..position_amount {
            let v = layer * position_amount + k;
            let s = size[k / width_resolution] / OUTLINE_LENGTH;
            let p = sheet_positions[k];
            write_vec(&mut out, offset + v * 3, [p[0] * s, p[1] * s, p[2] * s]);
            write_vec(&mut out, normals_offset + v * 3, sheet_normals[k]);
        }
    }

    wrap_arg(&out)
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_smooth_outline_reads_the_bulge_across_its_own_width() {
        let ys: Vec<f32> = (0..=20).map(|i| 100.0 - i as f32 * 5.0).collect();
        let widths: Vec<f32> = ys.iter().map(|y| 10.0 + 0.1 * y).collect();
        let reach = reach_of(&widths, &ys);
        // a straight taper is its own average everywhere but at the ends
        assert!(reach[5..16].iter().all(|r| (r - 1.0).abs() < 0.01), "{reach:?}");
    }

    #[test]
    fn a_tooth_valley_reads_the_bulge_across_the_width_around_it() {
        let ys: Vec<f32> = (0..=100).map(|i| 100.0 - i as f32).collect();
        // teeth every 10 units: valleys 4 narrower than tips
        let widths: Vec<f32> = ys.iter().map(|y| if (y % 10.0).abs() < 0.5 { 14.0 } else { 18.0 }).collect();
        let reach = reach_of(&widths, &ys);
        let valley = reach[50];
        let tip = reach[55];
        assert!(valley < 0.9, "{valley}");
        assert!(tip > valley);
        // the bulge height at a fixed x does not jump from slice to slice by more than a few percent
        // of what it would without the correction
        assert!(reach.iter().all(|r| *r > 0.7 && *r <= 1.0));
    }
}

#[cfg(test)]
mod shapes {
    use super::*;
    use nodarium_utils::geometry::{has_geometry_sides, vertex_places, wrap_geometry_data};

    fn shape(points: &[(f32, f32)]) -> Vec<i32> {
        let words: Vec<i32> = points.iter().flat_map(|&(x, y)| [encode_float(x), encode_float(y)]).collect();
        nodarium_utils::concat_args(vec![&wrap_arg(&words)])
    }

    const HALF: [(f32, f32); 5] = [(48.0, 100.0), (35.0, 80.0), (30.0, 50.0), (38.0, 20.0), (50.0, 0.0)];
    /// narrower, its base higher up, with an ear above it
    const EAR: [(f32, f32); 7] =
        [(50.0, 92.0), (20.0, 88.0), (42.0, 84.0), (40.0, 70.0), (38.0, 50.0), (43.0, 20.0), (50.0, 0.0)];

    fn run(other: Option<&[i32]>, x_resolution: i32) -> Vec<i32> {
        let float = |v: f32| [encode_float(v)];
        let (half, resolution) = (shape(&HALF), [x_resolution]);
        let (size, zero, bend) = (float(1.0), float(0.0), float(0.6));
        let mut args: Vec<&[i32]> = vec![&half, &size, &zero, &resolution, &bend, &zero, &zero];
        args.extend(other);
        __nodarium_execute_inner(&args)
    }

    fn positions(geometry: &[i32]) -> Vec<Vec3> {
        let mut geometry = geometry.to_vec();
        wrap_geometry_data(&mut geometry).positions.chunks(3).map(Vec3::from_slice).collect()
    }

    /// How high the midrib stands over the edges, against the width of a flat leaf
    fn bulge_over_width(half_width: f32) -> f32 {
        let outline = shape(&[(50.0, 100.0), (50.0 - half_width, 50.0), (50.0, 0.0)]);
        let (size, zero, resolution) = ([encode_float(1.0)], [encode_float(0.0)], [3]);
        let p = positions(&__nodarium_execute_inner(&[&outline, &size, &zero, &resolution, &zero, &zero, &zero]));
        (p[4].y - p[3].y) / (p[5].x - p[3].x)
    }

    #[test]
    fn a_narrow_leaf_bulges_in_proportion_to_its_width() {
        let limit = bulge_over_width(BULGE_FULL_WIDTH);
        assert!(limit > 0.0);
        assert!((bulge_over_width(0.5) - limit).abs() < 1e-3);
        // a broad one keeps its height, so it gets flatter against its width
        assert!((bulge_over_width(2.0 * BULGE_FULL_WIDTH) - limit / 2.0).abs() < 1e-3);
    }

    #[test]
    fn an_unconnected_other_shape_changes_nothing() {
        let without = run(None, 4);
        assert_eq!(run(Some(&[0, 1, 1, 1]), 4), without);
        assert!(!has_geometry_sides(&without));
    }

    #[test]
    fn the_same_shape_on_both_sides_is_the_mirrored_leaf() {
        let (mirrored, both) = (positions(&run(None, 5)), positions(&run(Some(&shape(&HALF)), 5)));
        assert_eq!(mirrored.len(), both.len());
        assert!(mirrored.iter().zip(&both).all(|(a, b)| a.distance(*b) < 1e-5));
    }

    #[test]
    fn uneven_halves_keep_the_midrib_and_the_length() {
        let symmetric = run(None, 5);
        let uneven = run(Some(&shape(&EAR)), 4);
        assert!(has_geometry_sides(&uneven));
        let (s, u) = (positions(&symmetric), positions(&uneven));
        let midrib = |p: &[Vec3], columns: usize| p.chunks(columns).map(|row| row[columns / 2]).collect::<Vec<_>>();
        // an even x_resolution gets a column on the midrib
        let (a, b) = (midrib(&s, 5), midrib(&u, 5));
        assert!(b.iter().all(|p| p.x == 0.0));
        let length = |p: &[Vec3]| p.windows(2).map(|w| w[0].distance(w[1])).sum::<f32>();
        assert!((length(&a) - length(&b)).abs() < 5e-3 && a[0] == b[0], "{} {}", length(&a), length(&b));
        let widest = |p: &[Vec3], side: f32| p.iter().fold(0.0_f32, |m, p| m.max(p.x * side));
        assert!((widest(&u, -1.0) - widest(&s, -1.0)).abs() < 1e-5, "shape is the left half");
        assert!((widest(&u, 1.0) - 0.30).abs() < 1e-5, "the ear is on the right: {}", widest(&u, 1.0));
    }

    #[test]
    fn across_reaches_1_at_the_edge_of_both_halves() {
        let flat: Vec<f32> = positions(&run(Some(&shape(&EAR)), 3)).iter().flat_map(|p| p.to_array()).collect();
        let places = vertex_places(&flat, true);
        let widest = |side: f32| {
            flat.chunks(3).zip(&places).filter(|(p, _)| p[0] * side > 0.0).map(|(_, a)| a.1).fold(0.0, f32::max)
        };
        assert_eq!((widest(-1.0), widest(1.0)), (1.0, 1.0));
    }
}
