//! Puts a pattern on the top of every cap of a mesh, as a relief and a color.
//!
//! A vertex is on the top of a cap when it lies over the rays of the cap: in the plane through
//! the axis at its angle, the place of the rays on either side nearest to it is where it is on
//! the cap, and it is on the top when it lies on the side of the flesh that faces away from the
//! gills. Where the surface turns over the margin the pattern fades out. Of the vertices there
//! only those in the material group that covers most of the top count, so the stipe, the gills, the
//! veil and the underside of the cap stay as they are. The faces on the top are split until they
//! are about as fine as the pattern, and their neighbours so the surface stays closed.
//!
//! The pattern is read at the angle of the vertex around the axis and at its distance along the
//! rays from the axis, stretched to the length of every ray like the gills of `lamellae`. So a
//! spot of the pattern stays on the same spot of the tissue while the cap opens, the rays bend
//! but keep their length.
//!
//! A path of the list that bears no cap and grows on no other path of it, like a stipe on its
//! own, gets the pattern around it, like a cloth laid over a post: the middle of the pattern is
//! on the tip, its radius the distance over the surface from there, across the end and down the
//! side, its angle the angle around the path. The side of a path only takes the outer part of
//! the disc, so the pattern there is stretched along the path, the more the further down.
//! Only the vertices around its side count, not past its ends.
//!
//! The relief moves a vertex along its normal by `relief` times the value of the pattern, the
//! slide along the surface away from the middle of the pattern by `slide` times the value, the
//! color goes over the color of the vertex by `opacity` times the value. On a cap they are read
//! along the rays, alpha 0 at the axis to 1 at the margin, and for every stipe, around a path
//! along it, alpha 0 at its base to 1 at its tip.
//!
//! A relief alone can't lift anything off the surface, it only moves every place of it in or
//! out. Where the pattern rises steeply, a slide back towards the middle of the pattern carries
//! the raised or pressed place past the one before it, so the surface folds over: a pattern
//! pressed in and slid towards the axis tucks in under the surface above it, and the edge there
//! stands free, like the upturned scales of a shaggy inkcap.

use glam::{Vec2, Vec3};
use std::borrow::Cow;
use myzel_core::{
    geometry_flags, geometry_input, linear_rgba, opaque, pack_linear, read_color, AlongRay, Cap, CapFrame, Mesh, MeshWords, NO_COLOR,
};
use nodarium_macros::{nodarium_definition_file, nodarium_execute};
use nodarium_utils::{
    abi::{self, Output},
    encode_float,
    geometry::{is_path, orthogonal_to, path_link, wrap_path},
    split_args, Ctx, Pattern,
};
use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasherDefault, Hasher};
use std::f32::consts::TAU;

nodarium_definition_file!("src/definition.json");

/// A vertex further than this share of the cap length from the flesh around the rays is not on
/// the cap. The strands of the cap spread around the rays, the surface follows them.
const SHELL: f32 = 0.25;
/// A vertex further than this share of the radius of a path from its surface is not around it
const SLEEVE_SHELL: f32 = 0.5;
/// Where the surface faces away from the top, the cosine of how far, the pattern fades out
const SIDE_FROM: f32 = 0.1;
const SIDE_TO: f32 = 0.5;
/// The faces on a top are split until no edge is longer than this many rings of the pattern
const DETAIL: f32 = 2.0;
/// Faces are split at most this often, and never into more than this many times the vertices
const MAX_SPLITS: usize = 2;
const MAX_GROWTH: usize = 4;
/// The cells of a top by angle and by alpha that [`top_groups`] counts, together at most 128
const COVER_ANGLES: usize = 16;
const COVER_ALPHAS: usize = 8;

fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn even(_: f32) -> f32 {
    1.0
}

/// The place of a ray nearest to a point, in the plane of the ray
struct Nearest {
    /// Distance along the ray from the axis
    s: f32,
    point: Vec2,
    /// Along the ray towards the margin
    tangent: Vec2,
    /// The side of the flesh that faces away from the gills
    normal: Vec2,
    radius: f32,
}

/// A ray in the plane through the axis, from where it crosses the axis on
struct Line {
    angle: f32,
    plane: Vec<Vec2>,
    /// Distance along the ray from the axis, negative before it crosses the axis
    s: Vec<f32>,
    /// Half the flesh thickness
    radius: Vec<f32>,
    /// From the axis to the margin
    length: f32,
    /// The pattern is stretched to the length of every ray: the length of the cap over this one
    stretch: f32,
}

impl Line {
    /// The place nearest to `p`, `None` when that is where a ray that starts out on the cap
    /// starts: `p` lies further in than it reaches
    fn nearest(&self, p: Vec2) -> Option<Nearest> {
        // the segment and the place on it, the rest is worked out for the nearest one only
        let mut best: Option<(f32, usize, f32)> = None;
        for i in 0..self.plane.len().saturating_sub(1) {
            if self.s[i + 1] <= 0.0 {
                continue;
            }
            let (a, b) = (self.plane[i], self.plane[i + 1]);
            let ab = b - a;
            let length_sq = ab.length_squared();
            let t = if length_sq > 0.0 { ((p - a).dot(ab) / length_sq).clamp(0.0, 1.0) } else { 0.0 };
            let d = p.distance_squared(a + ab * t);
            if best.is_some_and(|(e, _, _)| e <= d) {
                continue;
            }
            best = Some((d, i, t));
        }
        let (_, i, t) = best?;
        if i == 0 && t == 0.0 && self.s[0] > 0.0 {
            return None;
        }
        let ab = self.plane[i + 1] - self.plane[i];
        let lerp = |x: &[f32]| x[i] + (x[i + 1] - x[i]) * t;
        let tangent = ab.try_normalize().unwrap_or(Vec2::X);
        Some(Nearest { s: lerp(&self.s).max(0.0), point: self.plane[i] + ab * t, tangent, normal: tangent.perp(), radius: lerp(&self.radius).abs() })
    }

}

/// Where a vertex is on the top of a cap
struct OnTop {
    angle: f32,
    /// Distance from the axis on the pattern
    s: f32,
    /// 0 at the axis to 1 at the margin
    alpha: f32,
    /// How much the vertex faces up, 1 on the top, 0 past the margin
    weight: f32,
    /// Along the surface away from the middle of the pattern
    along: Vec3,
    /// How far it is from the middle of the flesh
    distance: f32,
}

/// The top of one cap, its rays and the relief and opacity read for its stipe
struct Top {
    frame: CapFrame,
    /// Sorted by angle
    lines: Vec<Line>,
    /// The corners of the rays in the plane through the axis, and how far around them a vertex
    /// may be
    low: Vec2,
    high: Vec2,
    shell: f32,
    reads: Reads,
}

/// The relief, the slide and the opacity read for one top or path
struct Reads {
    relief: AlongRay,
    slide: AlongRay,
    opacity: AlongRay,
}

impl Reads {
    fn read(ctx: &mut Ctx, args: &[&[i32]]) -> Reads {
        Reads {
            relief: AlongRay::read(ctx, args[3], even),
            slide: AlongRay::read(ctx, args[4], even),
            opacity: AlongRay::read(ctx, args[6], even),
        }
    }

    fn is_zero(&self) -> bool {
        self.relief.is_zero() && self.slide.is_zero() && self.opacity.is_zero()
    }
}

impl Top {
    fn new(cap: &Cap, items: &[&[i32]], reads: Reads) -> Option<Top> {
        let lines: Vec<Line> = cap
            .rays
            .iter()
            .filter(|ray| ray.length > 0.0)
            .map(|ray| {
                let path = wrap_path(items[ray.path]);
                let s: Vec<f32> = ray.to_end.iter().map(|d| ray.length - d).collect();
                Line {
                    angle: ray.angle,
                    plane: ray.plane.clone(),
                    s,
                    radius: (0..ray.plane.len()).map(|i| path.points[i * 4 + 3]).collect(),
                    length: ray.length,
                    stretch: cap.length / ray.length,
                }
            })
            .collect();
        if lines.is_empty() || cap.length <= 0.0 {
            return None;
        }
        let (mut low, mut high) = (Vec2::splat(f32::INFINITY), Vec2::splat(f32::NEG_INFINITY));
        let mut thickest = 0.0f32;
        for line in &lines {
            for (p, r) in line.plane.iter().zip(&line.radius) {
                low = low.min(*p);
                high = high.max(*p);
                thickest = thickest.max(r.abs());
            }
        }
        let shell = 2.0 * thickest + SHELL * cap.length;
        Some(Top { frame: cap.frame, lines, low: low.max(Vec2::new(0.0, f32::NEG_INFINITY)), high, shell, reads })
    }

    fn locate(&self, p: Vec3) -> Option<OnTop> {
        let f = &self.frame;
        let q = p - f.hinge;
        let up = q.dot(f.axis);
        let place = Vec2::new((q - f.axis * up).length(), up);
        if place.cmplt(self.low - self.shell).any() || place.cmpgt(self.high + self.shell).any() {
            return None;
        }
        let angle = f.angle(p);
        let n = self.lines.len();
        let k = self.lines.partition_point(|l| l.angle <= angle);
        // how far out the vertex is on the cap, measured on the nearest ray that leaves the
        // stipe. Measured across the plane, a ray that starts near the margin of a closed cap can
        // pass close to its top.
        let out = (1..=n)
            .map(|j| &self.lines[(k + n - j) % n])
            .find(|l| l.s[0] <= 0.0)
            .and_then(|l| l.nearest(place))
            .map_or(f32::INFINITY, |near| near.s);
        // the nearest rays on either side that reach this far in
        let reaching = |i: usize| {
            let line = &self.lines[i];
            if line.s[0] > out {
                return None;
            }
            line.nearest(place).map(|near| (line, near))
        };
        let (a, na) = (1..=n).find_map(|j| reaching((k + n - j) % n))?;
        let (b, nb) = (0..n).find_map(|j| reaching((k + j) % n))?;
        let span = (b.angle - a.angle).rem_euclid(TAU);
        let t = if span > 0.0 { (angle - a.angle).rem_euclid(TAU) / span } else { 0.0 };
        let point = na.point.lerp(nb.point, t);
        let normal = na.normal.lerp(nb.normal, t).try_normalize().unwrap_or(na.normal);
        let tangent = na.tangent.lerp(nb.tangent, t).try_normalize().unwrap_or(na.tangent);
        let radius = na.radius + (nb.radius - na.radius) * t;
        let offset = place - point;
        let distance = offset.length();
        if distance > radius + self.shell {
            return None;
        }
        let mut facing = if distance > 0.0 { offset.dot(normal) / distance } else { 1.0 };
        // over the centre the top faces along the axis: the rays of a pointed cap tie a loop
        // there, whose side would be taken for the nearest place and leave the apex bare
        if distance > 0.0 && place.x < radius {
            facing = facing.max(offset.y / distance);
        }
        let weight = smoothstep(SIDE_FROM, SIDE_TO, facing);
        if weight <= 0.0 {
            return None;
        }
        let lerp = |x: f32, y: f32| x + (y - x) * t;
        Some(OnTop {
            angle,
            s: lerp(na.s * a.stretch, nb.s * b.stretch),
            alpha: lerp(na.s / a.length, nb.s / b.length).clamp(0.0, 1.0),
            weight,
            along: f.out(angle) * tangent.x + f.axis * tangent.y,
            distance,
        })
    }
}

/// The side of a path that bears no cap, and the relief and opacity read along it
struct Sleeve {
    points: Vec<Vec3>,
    radius: Vec<f32>,
    /// Distance along the path from its base
    along: Vec<f32>,
    /// The direction angles around the path count from at every point, carried down from the
    /// tip so they don't turn with the path
    sides: Vec<Vec3>,
    low: Vec3,
    high: Vec3,
    shell: f32,
    reads: Reads,
}

impl Sleeve {
    fn new(path: &[i32], reads: Reads) -> Option<Sleeve> {
        let path = wrap_path(path);
        let n = path.length;
        if n < 2 {
            return None;
        }
        let points: Vec<Vec3> = path.points.chunks_exact(4).map(|p| Vec3::new(p[0], p[1], p[2])).collect();
        let radius: Vec<f32> = path.points.chunks_exact(4).map(|p| p[3].abs()).collect();
        let mut along = vec![0.0f32; n];
        for i in 1..n {
            along[i] = along[i - 1] + points[i].distance(points[i - 1]);
        }
        if along[n - 1] <= 0.0 {
            return None;
        }
        let tangent = |i: usize| (points[(i + 1).min(n - 1)] - points[i.saturating_sub(1)]).try_normalize().unwrap_or(Vec3::Y);
        let mut sides = vec![orthogonal_to(tangent(n - 1)); n];
        for i in (0..n - 1).rev() {
            let t = tangent(i);
            sides[i] = (sides[i + 1] - t * sides[i + 1].dot(t)).try_normalize().unwrap_or_else(|| orthogonal_to(t));
        }
        let thickest = radius.iter().fold(0.0f32, |a, &b| a.max(b));
        let shell = SLEEVE_SHELL * thickest;
        let reach = Vec3::splat(thickest + shell);
        let low = points.iter().fold(Vec3::INFINITY, |a, &b| a.min(b)) - reach;
        let high = points.iter().fold(Vec3::NEG_INFINITY, |a, &b| a.max(b)) + reach;
        Some(Sleeve { points, radius, along, sides, low, high, shell, reads })
    }

    fn locate(&self, p: Vec3, normal: Vec3) -> Option<OnTop> {
        if p.cmplt(self.low).any() || p.cmpgt(self.high).any() {
            return None;
        }
        let last = self.points.len() - 2;
        let mut best: Option<(f32, usize, f32)> = None;
        for i in 0..=last {
            let (a, b) = (self.points[i], self.points[i + 1]);
            let ab = b - a;
            let raw = if ab.length_squared() > 0.0 { (p - a).dot(ab) / ab.length_squared() } else { 0.0 };
            if (i == 0 && raw < 0.0) || (i == last && raw > 1.0) {
                continue;
            }
            let t = raw.clamp(0.0, 1.0);
            let d = p.distance_squared(a + ab * t);
            if best.is_none_or(|b| d < b.0) {
                best = Some((d, i, t));
            }
        }
        let (_, i, t) = best?;
        let (a, b) = (self.points[i], self.points[i + 1]);
        let middle = a.lerp(b, t);
        let radius = self.radius[i] + (self.radius[i + 1] - self.radius[i]) * t;
        let out = p - middle;
        let distance = out.length();
        if distance > radius + self.shell || distance <= 0.0 {
            return None;
        }
        let facing = normal.dot(out / distance);
        let weight = smoothstep(SIDE_FROM, SIDE_TO, facing);
        if weight <= 0.0 {
            return None;
        }
        let tangent = (b - a).try_normalize()?;
        let side = self.sides[i].lerp(self.sides[i + 1], t);
        let side = (side - tangent * side.dot(tangent)).try_normalize()?;
        let around = tangent.cross(side);
        let length = *self.along.last().unwrap();
        let along = self.along[i] + (self.along[i + 1] - self.along[i]) * t;
        Some(OnTop {
            angle: out.dot(around).atan2(out.dot(side)).rem_euclid(TAU),
            s: length - along + *self.radius.last().unwrap(),
            alpha: along / length,
            weight,
            along: -tangent,
            distance: (distance - radius).abs(),
        })
    }
}

/// Where a pattern goes: the top of a cap or around a path that bears none
enum Surface {
    Top(Top),
    Sleeve(Sleeve),
}

impl Surface {
    fn locate(&self, p: Vec3, normal: Vec3) -> Option<OnTop> {
        match self {
            Surface::Top(top) => top.locate(p),
            Surface::Sleeve(sleeve) => sleeve.locate(p, normal),
        }
    }

    fn reads(&self) -> &Reads {
        match self {
            Surface::Top(top) => &top.reads,
            Surface::Sleeve(sleeve) => &sleeve.reads,
        }
    }
}

/// `color` over the color `under` of a vertex, covering `cover` of it, in linear light
fn over(under: u32, color: [f32; 4], cover: f32) -> u32 {
    let [r, g, b, a] = linear_rgba(under);
    let alpha = cover + a * (1.0 - cover);
    if alpha <= 0.0 {
        return under;
    }
    let mix = |c: f32, u: f32| (c * cover + u * a * (1.0 - cover)) / alpha;
    pack_linear([mix(color[0], r), mix(color[1], g), mix(color[2], b), alpha])
}

/// New normals for the vertices of the faces that have a moved vertex
fn renormal(mesh: &mut Mesh, moved: &[bool]) {
    let n = mesh.vertex_count();
    let position = |positions: &[f32], i: u32| Vec3::from_slice(&positions[i as usize * 3..i as usize * 3 + 3]);
    let mut touched = vec![false; n];
    for f in mesh.faces.chunks_exact(3) {
        if f.iter().any(|&i| moved[i as usize]) {
            f.iter().for_each(|&i| touched[i as usize] = true);
        }
    }
    let mut normals = vec![Vec3::ZERO; n];
    for f in mesh.faces.chunks_exact(3) {
        if !f.iter().any(|&i| touched[i as usize]) {
            continue;
        }
        let [a, b, c] = [f[0], f[1], f[2]].map(|i| position(&mesh.positions, i));
        let area = (b - a).cross(c - a);
        f.iter().for_each(|&i| normals[i as usize] += area);
    }
    for v in (0..n).filter(|&v| touched[v]) {
        if let Some(normal) = normals[v].try_normalize() {
            mesh.normals[v * 3..v * 3 + 3].copy_from_slice(&normal.to_array());
        }
    }
}

/// Where every vertex from `from` on is on a top, and on which
fn locate_from(mesh: &Mesh, tops: &[Surface], located: &mut Vec<Option<(usize, OnTop)>>) {
    // larger than a vertex of the mesh, it would hold up to twice that when it grows by doubling
    located.reserve_exact(mesh.vertex_count() - located.len());
    for v in located.len()..mesh.vertex_count() {
        let p = Vec3::from_slice(&mesh.positions[v * 3..v * 3 + 3]);
        let normal = Vec3::from_slice(&mesh.normals[v * 3..v * 3 + 3]);
        located.push(
            tops.iter()
                .enumerate()
                .filter_map(|(k, t)| t.locate(p, normal).map(|on| (k, on)))
                .min_by(|a, b| a.1.distance.total_cmp(&b.1.distance)),
        );
    }
}

/// The group of every top: the one that covers most of the top, so gills or a stipe that come
/// close to the top don't get the pattern. Coverage counts the cells of the top, by angle and by
/// alpha, that a group has a vertex in, not its vertices: the stipe of another mushroom that
/// passes by a small cap brings many vertices but covers only a strip of it. Of groups that
/// cover as much the one with the larger weight.
fn top_groups(mesh: &Mesh, located: &[Option<(usize, OnTop)>]) -> HashMap<usize, u32> {
    let mut votes: HashMap<(usize, u32), (u128, f32)> = HashMap::new();
    for (v, on) in located.iter().enumerate() {
        if let Some((k, on)) = on {
            let angle = ((on.angle / TAU * COVER_ANGLES as f32) as usize).min(COVER_ANGLES - 1);
            let alpha = ((on.alpha * COVER_ALPHAS as f32) as usize).min(COVER_ALPHAS - 1);
            let vote = votes.entry((*k, mesh.groups[v])).or_default();
            vote.0 |= 1 << (angle * COVER_ALPHAS + alpha);
            vote.1 += on.weight;
        }
    }
    let mut groups: HashMap<usize, (u32, u32, f32)> = HashMap::new();
    for (&(k, group), &(cells, weight)) in &votes {
        let cover = cells.count_ones();
        let best = groups.entry(k).or_insert((group, cover, weight));
        if (cover, weight) > (best.1, best.2) || (cover == best.1 && weight == best.2 && group < best.0) {
            *best = (group, cover, weight);
        }
    }
    groups.into_iter().map(|(k, (group, _, _))| (k, group)).collect()
}

/// Adds a vertex in the middle of the edge from `a` to `b`
fn add_middle(mesh: &mut Mesh, a: u32, b: u32) -> u32 {
    let (a, b) = (a as usize, b as usize);
    let at = |x: &[f32], i: usize| Vec3::from_slice(&x[i * 3..i * 3 + 3]);
    let position = at(&mesh.positions, a).lerp(at(&mesh.positions, b), 0.5);
    let normal = (at(&mesh.normals, a) + at(&mesh.normals, b)).try_normalize().unwrap_or(at(&mesh.normals, a));
    mesh.positions.extend(position.to_array());
    mesh.normals.extend(normal.to_array());
    if !mesh.colors.is_empty() {
        let (ca, cb) = (linear_rgba(mesh.colors[a]), linear_rgba(mesh.colors[b]));
        mesh.colors.push(pack_linear([0, 1, 2, 3].map(|i| 0.5 * (ca[i] + cb[i]))));
    }
    mesh.groups.push(mesh.groups[a]);
    (mesh.vertex_count() - 1) as u32
}

/// Hashes an edge with a multiplication per vertex. `refine` looks up every edge of the mesh twice,
/// with the default hasher that is most of its time.
#[derive(Default)]
struct EdgeHasher(u64);

impl Hasher for EdgeHasher {
    fn write(&mut self, bytes: &[u8]) {
        bytes.iter().for_each(|&b| self.write_u32(b.into()));
    }

    fn write_u32(&mut self, n: u32) {
        self.0 = (self.0.rotate_left(5) ^ u64::from(n)).wrapping_mul(0x517c_c1b7_2722_0a95);
    }

    fn finish(&self) -> u64 {
        self.0
    }
}

/// Splits the marked faces into four, and their neighbours into two or three where they share a
/// split edge, so the surface stays closed
fn refine(mesh: &mut Mesh, marked: &[bool]) {
    let key = |a: u32, b: u32| (a.min(b), a.max(b));
    let faces = std::mem::take(&mut mesh.faces);
    let first = mesh.vertex_count() as u32;
    // every split edge once, in the order it is first met, which decides the order of its ends
    let mut middles: HashMap<(u32, u32), u32, BuildHasherDefault<EdgeHasher>> = HashMap::default();
    let mut split = Vec::new();
    for t in faces.chunks_exact(3).zip(marked).filter(|(_, &m)| m).map(|(t, _)| t) {
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            middles.entry(key(a, b)).or_insert_with(|| {
                split.push((a, b));
                first + split.len() as u32 - 1
            });
        }
    }
    // a mesh that grows by doubling holds up to twice its size
    mesh.positions.reserve_exact(split.len() * 3);
    mesh.normals.reserve_exact(split.len() * 3);
    if !mesh.colors.is_empty() {
        mesh.colors.reserve_exact(split.len());
    }
    mesh.groups.reserve_exact(split.len());
    for &(a, b) in &split {
        add_middle(mesh, a, b);
    }
    let m = |x: u32, y: u32| middles.get(&key(x, y)).copied();
    // a face with k split edges becomes k + 1 faces
    let count: usize = faces.chunks_exact(3).map(|t| 1 + [m(t[0], t[1]), m(t[1], t[2]), m(t[2], t[0])].iter().flatten().count()).sum();
    let mut out = Vec::with_capacity(count * 3);
    for t in faces.chunks_exact(3) {
        let [a, b, c] = [t[0], t[1], t[2]];
        match (m(a, b), m(b, c), m(c, a)) {
            (None, None, None) => out.extend([a, b, c]),
            (Some(ab), Some(bc), Some(ca)) => out.extend([a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca]),
            (Some(ab), None, None) => out.extend([a, ab, c, ab, b, c]),
            (None, Some(bc), None) => out.extend([b, bc, a, bc, c, a]),
            (None, None, Some(ca)) => out.extend([c, ca, b, ca, a, b]),
            (Some(ab), Some(bc), None) => out.extend([ab, b, bc, a, ab, bc, a, bc, c]),
            (None, Some(bc), Some(ca)) => out.extend([bc, c, ca, b, bc, ca, b, ca, a]),
            (Some(ab), None, Some(ca)) => out.extend([ca, a, ab, c, ca, ab, c, ab, b]),
        }
    }
    mesh.faces = out;
}

/// Puts the pattern on the tops, returns whether anything changed
fn paint(mesh: &mut Mesh, tops: &[Surface], pattern: &Pattern, color: [u8; 3]) -> bool {
    if !pattern.rings.iter().flatten().any(|&v| v > 0.0) {
        return false;
    }
    let mut located = Vec::with_capacity(mesh.vertex_count());
    locate_from(mesh, tops, &mut located);
    let groups = top_groups(mesh, &located);
    // the faces on the tops are split until they are about as fine as the pattern
    let detail = DETAIL * (pattern.outer - pattern.inner) / pattern.rings.len().saturating_sub(1).max(1) as f32;
    let limit = MAX_GROWTH * mesh.vertex_count();
    for _ in 0..MAX_SPLITS {
        let on_top = |v: u32| located[v as usize].as_ref().is_some_and(|(k, _)| groups.get(k) == Some(&mesh.groups[v as usize]));
        let position = |v: u32| Vec3::from_slice(&mesh.positions[v as usize * 3..v as usize * 3 + 3]);
        let marked: Vec<bool> = mesh
            .faces
            .chunks_exact(3)
            .map(|t| {
                t.iter().any(|&v| on_top(v))
                    && [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])].iter().any(|&(a, b)| position(a).distance(position(b)) > detail)
            })
            .collect();
        let count = marked.iter().filter(|&&m| m).count();
        if count == 0 || mesh.vertex_count() + 3 * count > limit {
            break;
        }
        refine(mesh, &marked);
        locate_from(mesh, tops, &mut located);
    }

    let n = mesh.vertex_count();
    let color = linear_rgba(opaque(color));
    let mut moved = vec![false; n];
    let mut painted = false;
    for (v, on) in located.into_iter().enumerate() {
        let Some((k, on)) = on else {
            continue;
        };
        if groups.get(&k) != Some(&mesh.groups[v]) {
            continue;
        }
        let (top, p) = (&tops[k], Vec3::from_slice(&mesh.positions[v * 3..v * 3 + 3]));
        let value = pattern.sample(on.angle, on.s).unwrap_or(0.0).clamp(0.0, 1.0) * on.weight;
        if value <= 0.0 {
            continue;
        }
        let reads = top.reads();
        let (lift, slide) = (reads.relief.at(on.alpha) * value, reads.slide.at(on.alpha) * value);
        if lift != 0.0 || slide != 0.0 {
            let normal = Vec3::from_slice(&mesh.normals[v * 3..v * 3 + 3]);
            let along = (on.along - normal * on.along.dot(normal)).normalize_or_zero();
            mesh.positions[v * 3..v * 3 + 3].copy_from_slice(&(p + normal * lift + along * slide).to_array());
            moved[v] = true;
        }
        let cover = (reads.opacity.at(on.alpha) * value).clamp(0.0, 1.0);
        if cover > 0.0 {
            if mesh.colors.is_empty() {
                mesh.colors = vec![NO_COLOR; n];
            }
            mesh.colors[v] = over(mesh.colors[v], color, cover);
            painted = true;
        }
    }
    let any_moved = moved.iter().any(|&m| m);
    if any_moved {
        renormal(mesh, &moved);
    }
    any_moved || painted
}

/// The input geometry as it is: in place when it is an input the host copied in
fn unchanged(input: Cow<[i32]>) -> Output {
    match input {
        Cow::Borrowed(words) => abi::frame_input(words, &[], &[]).map_or_else(|| words.to_vec().into(), Output::from),
        Cow::Owned(words) => words.into(),
    }
}

/// The input geometry again, from its brackets, header and faces and the vertices of the mesh it
/// was decoded into, which are the first ones of the mesh and unchanged
fn unchanged_from(head: &[i32], mesh: &Mesh) -> Vec<i32> {
    let (v, flags) = (head[3] as usize, head[6]);
    let mut words = Vec::with_capacity(head[1] as usize + 3);
    words.extend_from_slice(head);
    words.extend(mesh.positions[..v * 3].iter().map(|&p| encode_float(p)));
    words.extend(mesh.normals[..v * 3].iter().map(|&n| encode_float(n)));
    if flags & geometry_flags::COLORS != 0 {
        words.extend(mesh.colors[..v].iter().map(|&c| c as i32));
    }
    if flags & geometry_flags::GROUPS != 0 {
        words.extend(mesh.groups[..v].iter().map(|&g| g as i32));
    }
    if !mesh.creators.is_empty() {
        words.push(mesh.creators.len() as i32);
        words.extend(&mesh.creators);
    }
    words.extend([1, 1]);
    words
}

#[nodarium_execute]
pub fn execute(args: &[&[i32]]) -> Output {
    // an input nothing is connected to brings no geometry
    let Some(input) = geometry_input(args[0]) else {
        return Mesh::default().encode().into();
    };
    let Some(pattern) = Pattern::decode(args[2]) else {
        return unchanged(input);
    };
    let items = split_args(args[1]);
    let caps = Cap::all(&items);
    let mut ctx = Ctx::default();
    let mut tops: Vec<Surface> = caps
        .iter()
        .enumerate()
        .filter_map(|(rank, cap)| {
            ctx.set_path(items[cap.stipe], rank, caps.len());
            ctx.alpha = cap.frame.alpha;
            let reads = Reads::read(&mut ctx, args);
            Top::new(cap, &items, reads).map(Surface::Top)
        })
        .collect();
    let in_caps: HashSet<usize> = caps.iter().flat_map(|c| c.rays.iter().map(|r| r.path).chain([c.stipe])).collect();
    let ids: HashSet<i32> = items.iter().filter(|p| is_path(p)).map(|p| path_link(p).id).collect();
    let bare: Vec<usize> = (0..items.len())
        .filter(|&i| {
            let path = items[i];
            if !is_path(path) || in_caps.contains(&i) {
                return false;
            }
            let link = path_link(path);
            !(link.has_parent() && ids.contains(&link.parent_id))
        })
        .collect();
    for (rank, &i) in bare.iter().enumerate() {
        ctx.set_path(items[i], rank, bare.len());
        let reads = Reads::read(&mut ctx, args);
        tops.extend(Sleeve::new(items[i], reads).map(Surface::Sleeve));
    }
    tops.retain(|top| !top.reads().is_zero());
    if tops.is_empty() {
        return unchanged(input);
    }
    let mut mesh = Mesh::decode(&input);
    let faces_end = MeshWords::read(&input).map_or(0, |words| words.faces_end());
    // the vertices are decoded, of the input only its brackets, header and faces are read again,
    // when nothing changes. The rest of it would be in memory next to the mesh while it is refined.
    let head: Cow<[i32]> = match input {
        // SAFETY: `args[0]` isn't read again
        Cow::Borrowed(words) if std::ptr::eq(words, args[0]) => {
            Cow::Borrowed(unsafe { abi::shrink_input(args[0], faces_end) }.unwrap_or(&args[0][..faces_end]))
        }
        other => Cow::Owned(other[..faces_end].to_vec()),
    };
    if !paint(&mut mesh, &tops, &pattern, read_color(args[5])) {
        return unchanged_from(&head, &mesh).into();
    }
    mesh.encode().into()
}

#[cfg(test)]
mod tests;
