use glam::{Vec2, Vec3};
use nodarium_macros::{nodarium_definition_file, nodarium_execute};
use nodarium_utils::{
    concat_arg_vecs,
    geometry::{
        append_colored_geometry_data, append_geometry_data, encode_instances, NO_CREATOR, has_instance_colors, is_geometry,
        is_path, max_path_depth, path_link, split_items, wrap_geometry_data, wrap_instance_data, DeepestPaths,
    },
    int, Ctx, PathInfo,
};
use std::collections::HashMap;

nodarium_definition_file!("src/definition.json");

/// How often bend and twist read the amount from the base to the tip
const ALONG: usize = 256;
/// How often curl reads the amount from the base to the tip, and from the middle to the edge
const CURL_ROWS: usize = 32;
const CURL_COLUMNS: usize = 65;

#[derive(Clone, Copy, PartialEq, Debug)]
enum Mode {
    Bend,
    Curl,
    Twist,
    Ripple,
}

impl Mode {
    fn from_index(index: i32) -> Self {
        match index {
            1 => Mode::Curl,
            2 => Mode::Twist,
            3 => Mode::Ripple,
            _ => Mode::Bend,
        }
    }
}

/// The angle a line has turned by at evenly spaced places from 0 to 1 of its length, where it
/// turns `rates[k]` turns per length
fn turned(rates: &[f32]) -> Vec<f32> {
    let step = 1.0 / (rates.len() - 1) as f32;
    let mut angle = vec![0.0f32; rates.len()];
    for k in 1..rates.len() {
        angle[k] = angle[k - 1] + 0.5 * (rates[k - 1] + rates[k]) * step;
    }
    angle
}

/// A line of length 1 that starts at the origin along +u and turns towards +v, sampled evenly.
/// Before its start and after its end it goes on straight.
struct Line {
    angle: Vec<f32>,
    point: Vec<Vec2>,
}

impl Line {
    fn new(rates: &[f32]) -> Self {
        let angle = turned(rates);
        let step = 1.0 / (rates.len() - 1) as f32;
        let mut point = vec![Vec2::ZERO; rates.len()];
        for k in 1..rates.len() {
            point[k] = point[k - 1] + Vec2::from_angle(0.5 * (angle[k - 1] + angle[k])) * step;
        }
        Line { angle, point }
    }

    fn at(&self, t: f32) -> (Vec2, f32) {
        let last = self.point.len() - 1;
        if t <= 0.0 {
            return (Vec2::new(t, 0.0), 0.0);
        }
        if t >= 1.0 {
            let a = self.angle[last];
            return (self.point[last] + Vec2::from_angle(a) * (t - 1.0), a);
        }
        let u = t * last as f32;
        let k = (u as usize).min(last - 1);
        let f = u - k as f32;
        (self.point[k].lerp(self.point[k + 1], f), self.angle[k] + (self.angle[k + 1] - self.angle[k]) * f)
    }
}

/// Where a point `offset` above `t` of a line goes, and how far it turned
fn place(line: &Line, t: f32, offset: f32) -> (Vec2, f32) {
    let (p, a) = line.at(t);
    (p + Vec2::from_angle(a).perp() * offset, a)
}

/// The widest vertex in evenly spaced bins from the base to the tip, read between the middles
/// of the bins, so the width does not jump from one bin to the next
struct Width {
    bins: Vec<f32>,
}

impl Width {
    fn new(positions: &[f32], length: f32) -> Self {
        let n = positions.len() / 3;
        let count = ((n as f32).sqrt().round() as usize).clamp(4, 64);
        let mut bins = vec![-1.0f32; count];
        for p in positions.chunks_exact(3) {
            let b = ((-p[2] / length).clamp(0.0, 1.0) * count as f32) as usize;
            let b = b.min(count - 1);
            bins[b] = bins[b].max(p[0].abs());
        }
        // a grid with fewer rows than bins leaves bins without a vertex, they take the width
        // between the bins next to them
        let filled: Vec<usize> = (0..count).filter(|&b| bins[b] >= 0.0).collect();
        for b in 0..count {
            if bins[b] >= 0.0 {
                continue;
            }
            let after = filled.partition_point(|&f| f < b);
            bins[b] = match (after.checked_sub(1).map(|i| filled[i]), filled.get(after)) {
                (Some(lo), Some(&hi)) => bins[lo] + (bins[hi] - bins[lo]) * (b - lo) as f32 / (hi - lo) as f32,
                (Some(lo), None) => bins[lo],
                (None, Some(&hi)) => bins[hi],
                (None, None) => 0.0,
            };
        }
        Width { bins }
    }

    fn at(&self, t: f32) -> f32 {
        let u = (t.clamp(0.0, 1.0) * self.bins.len() as f32 - 0.5).clamp(0.0, (self.bins.len() - 1) as f32);
        let k = (u as usize).min(self.bins.len() - 2);
        let f = u - k as f32;
        self.bins[k] + (self.bins[k + 1] - self.bins[k]) * f
    }
}

/// Moves every vertex and returns the rotation of the surface there, which the old normal
/// follows
fn move_vertices(ctx: &mut Ctx, positions: &mut [f32], mode: Mode, amount: &[i32], waves: &[i32]) -> Option<Vec<Rotation>> {
    let length = positions.chunks_exact(3).map(|p| -p[2]).fold(0.0f32, f32::max);
    if length <= 0.0 {
        return None;
    }
    let alpha = |z: f32| -z / length;
    let mut turns = Vec::with_capacity(positions.len() / 3);

    match mode {
        Mode::Bend => {
            let rates = ctx.floats_at(amount, (0..ALONG).map(|k| (k as f32 / (ALONG - 1) as f32, 0.0)));
            let line = Line::new(&rates);
            for p in positions.chunks_exact_mut(3) {
                let (q, a) = place(&line, alpha(p[2]), p[1] / length);
                p[1] = q.y * length;
                p[2] = -q.x * length;
                turns.push(Rotation::AroundX(a));
            }
        }
        Mode::Twist => {
            let rates = ctx.floats_at(amount, (0..ALONG).map(|k| (k as f32 / (ALONG - 1) as f32, 0.0)));
            let angle = turned(&rates);
            let last = (ALONG - 1) as f32;
            for p in positions.chunks_exact_mut(3) {
                let u = alpha(p[2]).clamp(0.0, 1.0) * last;
                let k = (u as usize).min(ALONG - 2);
                let a = angle[k] + (angle[k + 1] - angle[k]) * (u - k as f32);
                let q = Vec2::from_angle(a).rotate(Vec2::new(p[0], p[1]));
                p[0] = q.x;
                p[1] = q.y;
                turns.push(Rotation::AroundZ(a));
            }
        }
        Mode::Curl => {
            let at = (0..CURL_ROWS).flat_map(|r| {
                let along = r as f32 / (CURL_ROWS - 1) as f32;
                (0..CURL_COLUMNS).map(move |c| (along, c as f32 / (CURL_COLUMNS - 1) as f32))
            });
            let rates = ctx.floats_at(amount, at);
            let rows: Vec<Line> = rates.chunks_exact(CURL_COLUMNS).map(Line::new).collect();
            let width = Width::new(positions, length);
            let last = (CURL_ROWS - 1) as f32;
            for p in positions.chunks_exact_mut(3) {
                let t = alpha(p[2]);
                let w = width.at(t);
                if w <= 0.0 {
                    turns.push(Rotation::AroundZ(0.0));
                    continue;
                }
                let u = t.clamp(0.0, 1.0) * last;
                let k = (u as usize).min(CURL_ROWS - 2);
                let f = u - k as f32;
                let across = p[0].abs() / w;
                let (q0, a0) = rows[k].at(across);
                let (q1, a1) = rows[k + 1].at(across);
                let (q, a) = (q0.lerp(q1, f), a0 + (a1 - a0) * f);
                let side = if p[0] < 0.0 { -1.0 } else { 1.0 };
                // the height is added rather than turned with the roll: a margin rolls tighter
                // than a bent or cupped leaf is high, turned along it would fold over
                p[0] = side * q.x * w;
                p[1] += q.y * w;
                turns.push(Rotation::AroundZ(side * a));
            }
        }
        Mode::Ripple => {
            let at = || {
                (0..CURL_ROWS).flat_map(|r| {
                    let along = r as f32 / (CURL_ROWS - 1) as f32;
                    (0..CURL_COLUMNS).map(move |c| (along, c as f32 / (CURL_COLUMNS - 1) as f32))
                })
            };
            let lift = ctx.floats_at(amount, at());
            let rates = ctx.floats_at(waves, at());
            // the waves of a column add up from the base, so a margin with more waves than the
            // middle has crests that run along it in arcs, and a place that has no waves stays
            // where the ones before it left it
            let step = 1.0 / (CURL_ROWS - 1) as f32;
            let mut phase = vec![0.0f32; rates.len()];
            for r in 1..CURL_ROWS {
                for c in 0..CURL_COLUMNS {
                    let (a, b) = ((r - 1) * CURL_COLUMNS + c, r * CURL_COLUMNS + c);
                    phase[b] = phase[a] + 0.5 * (rates[a] + rates[b]) * step;
                }
            }
            let width = Width::new(positions, length);
            let grid = |values: &[f32], row: usize, f: f32, column: usize, g: f32| {
                let at = |r: usize, c: usize| values[r * CURL_COLUMNS + c];
                let (a, b) = (at(row, column) + (at(row, column + 1) - at(row, column)) * g, at(row + 1, column) + (at(row + 1, column + 1) - at(row + 1, column)) * g);
                a + (b - a) * f
            };
            for p in positions.chunks_exact_mut(3) {
                turns.push(Rotation::AroundZ(0.0));
                let t = alpha(p[2]);
                let w = width.at(t);
                if w <= 0.0 {
                    continue;
                }
                let u = t.clamp(0.0, 1.0) * (CURL_ROWS - 1) as f32;
                let row = (u as usize).min(CURL_ROWS - 2);
                let v = (p[0].abs() / w).clamp(0.0, 1.0) * (CURL_COLUMNS - 1) as f32;
                let column = (v as usize).min(CURL_COLUMNS - 2);
                let (f, g) = (u - row as f32, v - column as f32);
                let height = grid(&lift, row, f, column, g) * w;
                p[1] += height * (std::f32::consts::TAU * grid(&phase, row, f, column, g)).sin();
            }
        }
    }
    Some(turns)
}

#[derive(Clone, Copy)]
enum Rotation {
    /// Turns -z towards +y
    AroundX(f32),
    /// Turns +x towards +y
    AroundZ(f32),
}

impl Rotation {
    fn apply(self, n: Vec3) -> Vec3 {
        match self {
            Rotation::AroundX(a) => {
                let q = Vec2::from_angle(a).rotate(Vec2::new(-n.z, n.y));
                Vec3::new(n.x, q.y, -q.x)
            }
            Rotation::AroundZ(a) => {
                let q = Vec2::from_angle(a).rotate(Vec2::new(n.x, n.y));
                Vec3::new(q.x, q.y, n.z)
            }
        }
    }
}

/// Area weighted normals of the moved surface. They keep the side of the old normals, turned
/// along, so a geometry whose faces are wound against its normals keeps facing the same way.
fn set_normals(positions: &[f32], normals: &mut [f32], faces: &[i32], turns: &[Rotation]) {
    let position = |i: usize| Vec3::from_slice(&positions[i * 3..i * 3 + 3]);
    let mut sum = vec![Vec3::ZERO; turns.len()];
    for face in faces.chunks_exact(3) {
        let [a, b, c] = [face[0] as usize, face[1] as usize, face[2] as usize];
        let n = (position(b) - position(a)).cross(position(c) - position(a));
        sum[a] += n;
        sum[b] += n;
        sum[c] += n;
    }
    for (i, (s, turn)) in sum.iter().zip(turns).enumerate() {
        let old = turn.apply(Vec3::from_slice(&normals[i * 3..i * 3 + 3]));
        let n = match s.try_normalize() {
            Some(n) if n.dot(old) < 0.0 => -n,
            Some(n) => n,
            None => old,
        };
        normals[i * 3..i * 3 + 3].copy_from_slice(&n.to_array());
    }
}

fn deform(ctx: &mut Ctx, geometry: &[i32], mode: Mode, amount: &[i32], waves: &[i32]) -> Vec<i32> {
    let mut out = geometry.to_vec();
    let data = wrap_geometry_data(&mut out);
    if let Some(turns) = move_vertices(ctx, data.positions, mode, amount, waves) {
        set_normals(data.positions, data.normals, data.faces, &turns);
    }
    out
}

const INSTANCES: i32 = 2;

fn is_instances(item: &[i32]) -> bool {
    item.len() > 8 && item[2] == INSTANCES
}

/// The geometry the instances of `item` share, as an encoded geometry of its own
fn instanced_geometry(item: &[i32]) -> Vec<i32> {
    let mut item = item.to_vec();
    let colored = has_instance_colors(&item);
    let instances = wrap_instance_data(&mut item);
    let (vertices, faces) = (instances.positions.len() / 3, instances.faces.len() / 3);
    let mut geometry = Vec::new();
    if colored {
        append_colored_geometry_data(&mut geometry, vertices, faces);
    } else {
        append_geometry_data(&mut geometry, vertices, faces);
    }
    let data = wrap_geometry_data(&mut geometry);
    data.positions.copy_from_slice(instances.positions);
    data.normals.copy_from_slice(instances.normals);
    data.faces.copy_from_slice(instances.faces);
    if colored {
        data.colors.copy_from_slice(instances.colors);
    }
    geometry
}

/// Bends the geometry the instances share, once
fn deform_shared(ctx: &mut Ctx, item: &[i32], mode: Mode, amount: &[i32], waves: &[i32]) -> Vec<i32> {
    let mut bent = deform(ctx, &instanced_geometry(item), mode, amount, waves);
    let bent = wrap_geometry_data(&mut bent);
    let mut out = item.to_vec();
    let data = wrap_instance_data(&mut out);
    data.positions.copy_from_slice(bent.positions);
    data.normals.copy_from_slice(bent.normals);
    out
}

/// Bends every instance on its own, the amount read with the path it sits on and its number on
/// it, like `instance` reads its inputs. Instances that come out the same share a geometry.
fn deform_instances(
    ctx: &mut Ctx,
    item: &[i32],
    paths: &HashMap<i32, (&[i32], usize)>,
    path_count: usize,
    mode: Mode,
    amount: &[i32],
    waves: &[i32],
) -> Vec<Vec<i32>> {
    let geometry = instanced_geometry(item);
    let mut copy = item.to_vec();
    let instances = wrap_instance_data(&mut copy);

    let mut groups: Vec<(Vec<i32>, Vec<[f32; 16]>, Vec<i32>)> = Vec::new();
    let mut by_geometry: HashMap<Vec<i32>, usize> = HashMap::new();
    let (mut path, mut number) = (None, 0);
    for (k, &id) in instances.path_ids.iter().enumerate() {
        if path != Some(id) {
            match paths.get(&id) {
                Some(&(data, rank)) => ctx.set_path(data, rank, path_count),
                // an instance of no path, or of one `instance` did not rank, reads like a plain geometry
                None => ctx.set_path_info(PathInfo::default()),
            }
            path = Some(id);
            number = 0;
        }
        ctx.set_instance(number);
        number += 1;
        let deformed = deform(ctx, &geometry, mode, amount, waves);
        let transform: [f32; 16] = instances.instances[k * 16..k * 16 + 16].try_into().unwrap();
        let group = match by_geometry.get(&deformed) {
            Some(&group) => group,
            None => {
                groups.push((deformed.clone(), Vec::new(), Vec::new()));
                by_geometry.insert(deformed, groups.len() - 1);
                groups.len() - 1
            }
        };
        groups[group].1.push(transform);
        groups[group].2.push(id);
    }
    groups
        .iter()
        .map(|(geometry, transforms, ids)| encode_instances(geometry, transforms, ids, item[6]))
        .collect()
}

#[nodarium_execute]
pub fn execute(args: &[&[i32]]) -> Vec<i32> {
    let mut ctx = Ctx::default();
    let mode = Mode::from_index(int(args[1]));
    let amount = args[2];
    let waves = args[3];
    let unchanged = amount.len() == 1 && ctx.float(amount) == 0.0;
    let constant = amount.len() == 1 && (mode != Mode::Ripple || waves.len() == 1);

    let all = split_items(args[0]);
    // only what the last instance node placed is bent, the instances of the nodes before it stay
    let last = all.iter().rposition(|item| is_instances(item));
    let last_creator = last.map_or(NO_CREATOR, |i| all[i][6]);
    let placed_last = |i: usize, item: &[i32]| {
        is_instances(item) && if last_creator == NO_CREATOR { Some(i) == last } else { item[6] == last_creator }
    };

    // `instance` ranks the paths of its `depth` deepest levels, which is as deep as the
    // shallowest path that carries instances of that node
    let mut hosts: std::collections::HashSet<i32> = std::collections::HashSet::new();
    for item in all.iter().enumerate().filter(|(i, item)| placed_last(*i, item)).map(|(_, item)| item) {
        let mut copy = item.to_vec();
        hosts.extend(wrap_instance_data(&mut copy).path_ids.iter().copied());
    }
    let shallowest = all
        .iter()
        .filter(|item| is_path(item) && hosts.contains(&path_link(item).id))
        .map(|item| item[3])
        .min();
    let depth = shallowest.map_or(1, |d| (max_path_depth(&all) - d + 1).max(1));
    let deepest = DeepestPaths::new(&all, depth);
    let path_count = deepest.count(&all);
    let mut paths: HashMap<i32, (&[i32], usize)> = HashMap::new();
    for item in all.iter().filter(|item| deepest.contains(item)) {
        paths.insert(path_link(item).id, (*item, paths.len()));
    }

    let mut items: Vec<Vec<i32>> = Vec::new();
    for (i, item) in all.iter().enumerate() {
        if unchanged {
            items.push(item.to_vec());
        } else if is_geometry(item) {
            items.push(deform(&mut ctx, item, mode, amount, waves));
        } else if placed_last(i, item) && constant {
            items.push(deform_shared(&mut ctx, item, mode, amount, waves));
        } else if placed_last(i, item) {
            items.extend(deform_instances(&mut ctx, item, &paths, path_count, mode, amount, waves));
        } else {
            items.push(item.to_vec());
        }
    }

    // a single geometry stays one, it is no list
    if is_geometry(args[0]) {
        return items.into_iter().next().unwrap();
    }
    concat_arg_vecs(items)
}

#[cfg(test)]
mod tests;
