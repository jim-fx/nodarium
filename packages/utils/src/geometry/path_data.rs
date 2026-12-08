use glam::{vec3, vec4, Vec3, Vec4, Vec4Swizzles};

// 0: type, the values the path carries at its points (`point_values`), 0 for a plain path
// 1: depth
// 2: id, a hash of the creator, the parent and the index, so it is unique in a list of paths
//    and stays the same when other paths come or go
// 3: id of the parent path, `NO_PARENT` for a path that grows on its own
// 4: where on the parent this path is attached (f32 bits, 0..1 along its length)
// 5: creator, the id of the graph node that made the path
// 6: index among the paths the creator made on the same parent, the first is 0
// 7: how much of the path has grown (f32 bits), see `PathLink::grown`
static PATH_HEADER_SIZE: usize = 8;

/// The length of a bud, a path that has not started to grow. It is too short to see and long
/// enough to have a direction, so the nodes that work on paths take it like any other.
pub const BUD_LENGTH: f32 = 1e-5;

/// The parent id of a path that is not attached to another path.
pub const NO_PARENT: i32 = -1;

/// What a path carries at each of its points besides the point itself. The type of a path is the
/// sum of the values it carries. Each value is one word per point after the points, in the order
/// of these flags. A plain path has the type 0.
pub mod point_values {
    /// An RGBA8 color, see `with_path_colors`
    pub const COLORS: i32 = 16;
    /// The strength of the fibrous relief of `hyphae_to_mesh` around the path (f32), see
    /// `with_path_fibres`
    pub const FIBRES: i32 = 32;
    /// The fill of `hyphae_to_mesh` between the path and its neighbours, in radii of its
    /// thickest path (f32), see `with_path_fill`
    pub const FILL: i32 = 64;
    pub const ALL: i32 = COLORS | FIBRES | FILL;
}

/// The type of a path that carries a color at every point and nothing else
pub const COLORED_PATH: i32 = point_values::COLORS;

/// Whether a list item is an encoded path with at least one point, brackets included.
pub fn is_path(item: &[i32]) -> bool {
    item.len() >= 2 + PATH_HEADER_SIZE + 4 + 2 && item[2] & !point_values::ALL == 0
}

/// The words after the header of a path apart: how many are its points, colors, fibres and fill
fn split_point_words(kind: i32, words: usize) -> [usize; 4] {
    let per_point = 4 + (kind & point_values::ALL).count_ones() as usize;
    assert!(
        words.is_multiple_of(per_point),
        "a path of type {} has {} words per point, got {}",
        kind,
        per_point,
        words
    );
    let n = words / per_point;
    let has = |flag: i32| if kind & flag != 0 { n } else { 0 };
    [n * 4, has(point_values::COLORS), has(point_values::FIBRES), has(point_values::FILL)]
}

/// A copy of the path (brackets included) with other values at its points: `None` keeps the
/// one the path has, an empty slice leaves it out.
fn with_values(path: &[i32], colors: Option<&[u32]>, fibres: Option<&[f32]>, fill: Option<&[f32]>) -> Vec<i32> {
    let old = wrap_path(path);
    let colors = colors.unwrap_or(old.colors);
    let fibres = fibres.unwrap_or(old.fibres);
    let fill = fill.unwrap_or(old.fill);
    for len in [colors.len(), fibres.len(), fill.len()] {
        assert!(len == 0 || len == old.length, "one value per point, {} for {} points", len, old.length);
    }
    let flag = |values: usize, flag: i32| if values > 0 { flag } else { 0 };
    let kind = flag(colors.len(), point_values::COLORS)
        | flag(fibres.len(), point_values::FIBRES)
        | flag(fill.len(), point_values::FILL);
    let words = PATH_HEADER_SIZE + old.points.len() + colors.len() + fibres.len() + fill.len();
    let mut out = Vec::with_capacity(words + 4);
    out.extend_from_slice(&[0, words as i32 + 1, kind]);
    out.extend_from_slice(&path[3..2 + PATH_HEADER_SIZE]);
    out.extend(old.points.iter().map(|p| p.to_bits() as i32));
    out.extend(colors.iter().map(|&c| c as i32));
    out.extend(fibres.iter().chain(fill).map(|f| f.to_bits() as i32));
    out.extend_from_slice(&[1, 1]);
    out
}

/// A copy of the path (brackets included) with a color at every point, `colors` holds one
/// RGBA8 word per point. Colors the path had are replaced, its other values stay.
pub fn with_path_colors(path: &[i32], colors: &[u32]) -> Vec<i32> {
    assert!(!colors.is_empty(), "one color per point");
    with_values(path, Some(colors), None, None)
}

/// Appends a copy of the path (brackets included) with a color at every point to `out`, like
/// `with_path_colors`, without building the colors first: `colors` pushes one RGBA8 word per
/// point onto the vector it is given.
pub fn push_path_with_colors(out: &mut Vec<i32>, path: &[i32], colors: impl FnOnce(&mut Vec<i32>)) {
    let old = wrap_path(path);
    let flag = |values: usize, flag: i32| if values > 0 { flag } else { 0 };
    let kind = point_values::COLORS | flag(old.fibres.len(), point_values::FIBRES) | flag(old.fill.len(), point_values::FILL);
    let words = PATH_HEADER_SIZE + old.points.len() + old.length + old.fibres.len() + old.fill.len();
    let start = out.len();
    out.extend_from_slice(&[0, words as i32 + 1, kind]);
    out.extend_from_slice(&path[3..2 + PATH_HEADER_SIZE]);
    out.extend(old.points.iter().map(|p| p.to_bits() as i32));
    let before = out.len();
    colors(out);
    assert!(out.len() - before == old.length, "one color per point");
    out.extend(old.fibres.iter().chain(old.fill).map(|f| f.to_bits() as i32));
    out.extend_from_slice(&[1, 1]);
    debug_assert_eq!(out.len() - start, words + 4);
}

/// A copy of the path (brackets included) with the strength of its fibres at every point, see
/// `point_values::FIBRES`. Fibres the path had are replaced, its other values stay.
pub fn with_path_fibres(path: &[i32], fibres: &[f32]) -> Vec<i32> {
    assert!(!fibres.is_empty(), "one value per point");
    with_values(path, None, Some(fibres), None)
}

/// A copy of the path (brackets included) with its fill at every point, see
/// `point_values::FILL`. A fill the path had is replaced, its other values stay.
pub fn with_path_fill(path: &[i32], fill: &[f32]) -> Vec<i32> {
    assert!(!fill.is_empty(), "one value per point");
    with_values(path, None, None, Some(fill))
}

/// The values a path carries at its points, see `point_values`, for a node that makes the path
/// anew with other points. An empty one is a value the path doesn't carry.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PointValues {
    pub colors: Vec<u32>,
    pub fibres: Vec<f32>,
    pub fill: Vec<f32>,
}

impl PointValues {
    /// The values of `path` at shares of its length. Between two points they mix.
    pub fn at_lengths(path: &PathData, shares: &[f32]) -> Self {
        let colors = match path.colors {
            [] => Vec::new(),
            colors => colors_at_lengths(path.points, colors, shares.iter().copied()),
        };
        let floats = |values: &[f32]| match values {
            [] => Vec::new(),
            values => values_at_lengths(path.points, values, shares.iter().copied()),
        };
        PointValues { colors, fibres: floats(path.fibres), fill: floats(path.fill) }
    }

    pub fn is_empty(&self) -> bool {
        self.colors.is_empty() && self.fibres.is_empty() && self.fill.is_empty()
    }

    /// Writes the values into a path that carries the same ones at as many points
    pub fn write_into(&self, path: &mut PathDataMut) {
        path.colors.copy_from_slice(&self.colors);
        path.fibres.copy_from_slice(&self.fibres);
        path.fill.copy_from_slice(&self.fill);
    }

    /// A copy of the path (brackets included) with these values in place of the ones it had
    pub fn give_to(&self, path: &[i32]) -> Vec<i32> {
        with_values(path, Some(&self.colors), Some(&self.fibres), Some(&self.fill))
    }
}

/// How far along a path each of its points lies, as a share of its length from 0 to 1
pub fn length_shares(points: &[f32]) -> Vec<f32> {
    let mut lengths = vec![0.0f32];
    for pair in points.chunks_exact(4).collect::<Vec<_>>().windows(2) {
        let step = Vec3::from_slice(pair[0]).distance(Vec3::from_slice(pair[1]));
        lengths.push(lengths[lengths.len() - 1] + step);
    }
    let total = lengths[lengths.len() - 1];
    let last = (lengths.len() - 1).max(1) as f32;
    lengths
        .iter()
        .enumerate()
        .map(|(i, l)| if total > 0.0 { l / total } else { i as f32 / last })
        .collect()
}

/// The colors of a path (`points` with a color each) at shares of its length, for a node that
/// makes a path anew with other points. Between two points the colors mix.
pub fn colors_at_lengths(
    points: &[f32],
    colors: &[u32],
    shares: impl IntoIterator<Item = f32>,
) -> Vec<u32> {
    let at = length_shares(points);
    shares
        .into_iter()
        .map(|share| {
            let i = at.partition_point(|&a| a <= share).clamp(1, at.len().max(2) - 1);
            if colors.len() < 2 {
                return colors[0];
            }
            let span = at[i] - at[i - 1];
            let t = if span > 0.0 { (share - at[i - 1]) / span } else { 0.0 };
            crate::mix_words(colors[i - 1], colors[i], t.clamp(0.0, 1.0))
        })
        .collect()
}

/// The values of a path (`points` with a value each) at shares of its length, like
/// `colors_at_lengths`.
pub fn values_at_lengths(points: &[f32], values: &[f32], shares: impl IntoIterator<Item = f32>) -> Vec<f32> {
    let at = length_shares(points);
    shares
        .into_iter()
        .map(|share| {
            if values.len() < 2 {
                return values[0];
            }
            let i = at.partition_point(|&a| a <= share).clamp(1, at.len() - 1);
            let span = at[i] - at[i - 1];
            let t = if span > 0.0 { ((share - at[i - 1]) / span).clamp(0.0, 1.0) } else { 0.0 };
            values[i - 1] + (values[i] - values[i - 1]) * t
        })
        .collect()
}

/// The depth of the deepest path in a list, 0 when there is no path.
pub fn max_path_depth<T: AsRef<[i32]>>(items: &[T]) -> i32 {
    items
        .iter()
        .map(AsRef::as_ref)
        .filter(|item| is_path(item))
        .map(|item| item[3])
        .max()
        .unwrap_or(0)
}

/// The paths on the last `depth` levels of a list, counted from the deepest path. These are the
/// paths a node with a depth input works on, a depth of 1 is only the deepest level.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DeepestPaths {
    pub min_depth: i32,
}

impl DeepestPaths {
    pub fn new<T: AsRef<[i32]>>(items: &[T], depth: i32) -> Self {
        Self {
            min_depth: max_path_depth(items) - depth + 1,
        }
    }

    pub fn contains(&self, item: &[i32]) -> bool {
        is_path(item) && item[3] >= self.min_depth
    }

    pub fn count<T: AsRef<[i32]>>(&self, items: &[T]) -> usize {
        items
            .iter()
            .filter(|item| self.contains(item.as_ref()))
            .count()
    }
}

/// The id of the path number `index` that `creator` grows on `parent_id` (`NO_PARENT` for a path
/// that grows on its own). It only depends on these three, so it is the same in every run and
/// when the paths around it change. It is never negative, so it can't be mistaken for `NO_PARENT`.
pub fn path_id(creator: i32, parent_id: i32, index: i32) -> i32 {
    let mut hash = 0x811c_9dc5_u32;
    for word in [creator, parent_id, index] {
        hash = (hash ^ word as u32).wrapping_mul(0x9e37_79b1);
        hash ^= hash >> 15;
        hash = hash.wrapping_mul(0x85eb_ca6b);
        hash ^= hash >> 13;
    }
    (hash & 0x7fff_ffff) as i32
}

/// A number from 0 to 1 that only depends on the seed, the path and `salt`.
pub fn path_random(seed: i32, id: i32, salt: i32) -> f32 {
    path_id(seed, id, salt) as f32 / i32::MAX as f32
}

/// Where a path sits in the structure of paths: its own id, who made it and the spot on its
/// parent it grows from.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PathLink {
    pub id: i32,
    pub parent_id: i32,
    pub parent_alpha: f32,
    pub creator: i32,
    pub index: i32,
    /// How much of the path has grown. 1 is a full-grown path. Below 1 the path is that share
    /// of its final length, above 1 it has been full-grown for that much longer. Places on the
    /// path (`parent_alpha`, the alpha of a point) are shares of its final length, so they stay
    /// where they are while the path grows, `spot` finds them on the path as it is now.
    ///
    /// At 0 the path is a bud: it is in the plant with its id and its place, `BUD_LENGTH` long,
    /// and is not drawn. A branch above the tip of its parent is a bud too. So a plant has the
    /// same paths on the same layers at every time, only their lengths change.
    pub grown: f32,
}

impl PathLink {
    /// The `index`-th path `creator` grows on its own.
    pub fn root(creator: i32, index: i32) -> Self {
        Self {
            id: path_id(creator, NO_PARENT, index),
            parent_id: NO_PARENT,
            parent_alpha: 0.0,
            creator,
            index,
            grown: 1.0,
        }
    }

    /// The `index`-th path `creator` grows on the path `parent_id`, `parent_alpha` along its length.
    pub fn child(creator: i32, parent_id: i32, parent_alpha: f32, index: i32) -> Self {
        Self {
            id: path_id(creator, parent_id, index),
            parent_id,
            parent_alpha,
            creator,
            index,
            grown: 1.0,
        }
    }

    pub fn has_parent(&self) -> bool {
        self.parent_id != NO_PARENT
    }

    /// The share of its final length the path has, from 0 to 1.
    pub fn share(&self) -> f32 {
        self.grown.clamp(0.0, 1.0)
    }

    /// A path that has not started to grow.
    pub fn is_bud(&self) -> bool {
        self.grown <= 0.0
    }

    /// Where `alpha` of the full-grown path lies on the path as it is now, from 0 to 1. `None`
    /// when the path has not grown that far yet: what sits there is dormant, a node keeps it at
    /// the tip (`spot_or_tip`) and leaves it out of what is drawn.
    pub fn spot(&self, alpha: f32) -> Option<f32> {
        let share = self.share();
        (share > 0.0 && alpha <= share).then(|| alpha / share)
    }

    /// Like `spot`, the tip for a place the path has not grown to yet.
    pub fn spot_or_tip(&self, alpha: f32) -> f32 {
        self.spot(alpha).unwrap_or(1.0)
    }
}

/// Reads the link of an encoded path, brackets included.
pub fn path_link(path: &[i32]) -> PathLink {
    PathLink {
        id: path[4],
        parent_id: path[5],
        parent_alpha: f32::from_bits(path[6] as u32),
        creator: path[7],
        index: path[8],
        grown: f32::from_bits(path[9] as u32),
    }
}

/// Writes the link of an encoded path, brackets included.
pub fn set_path_link(path: &mut [i32], link: PathLink) {
    path[4] = link.id;
    path[5] = link.parent_id;
    path[6] = link.parent_alpha.to_bits() as i32;
    path[7] = link.creator;
    path[8] = link.index;
    path[9] = link.grown.to_bits() as i32;
}

fn read_link(header: &[i32]) -> PathLink {
    PathLink {
        id: header[2],
        parent_id: header[3],
        parent_alpha: f32::from_bits(header[4] as u32),
        creator: header[5],
        index: header[6],
        grown: f32::from_bits(header[7] as u32),
    }
}

#[derive(Debug)]
pub struct PathDataMut<'a> {
    pub length: usize,
    pub depth: i32,
    pub link: PathLink,
    pub points: &'a mut [f32],
    /// An RGBA8 color per point, empty for a path without colors
    pub colors: &'a mut [u32],
    /// The fibres and the fill at every point, see `point_values`, empty for a path without them
    pub fibres: &'a mut [f32],
    pub fill: &'a mut [f32],
    grown: &'a mut i32,
}

impl PathDataMut<'_> {
    /// Sets how much of the path has grown, see `PathLink::grown`.
    pub fn set_grown(&mut self, grown: f32) {
        self.link.grown = grown;
        *self.grown = grown.to_bits() as i32;
    }

    pub fn get_length(&self) -> f32 {
        let mut l = 0.0;
        for i in 0..(self.length - 1) {
            let a = vec3(
                self.points[i * 4],
                self.points[i * 4 + 1],
                self.points[i * 4 + 2],
            );
            let b = vec3(
                self.points[(i + 1) * 4],
                self.points[(i + 1) * 4 + 1],
                self.points[(i + 1) * 4 + 2],
            );
            l += (b - a).length();
        }
        l
    }
}

#[derive(Debug)]
pub struct PathData<'a> {
    pub depth: i32,
    pub link: PathLink,
    pub length: usize,
    pub points: &'a [f32],
    /// An RGBA8 color per point, empty for a path without colors
    pub colors: &'a [u32],
    /// The fibres and the fill at every point, see `point_values`, empty for a path without them
    pub fibres: &'a [f32],
    pub fill: &'a [f32],
}

impl PathData<'_> {
    /// Whether the path carries values at its points, see `point_values`
    pub fn has_values(&self) -> bool {
        !(self.colors.is_empty() && self.fibres.is_empty() && self.fill.is_empty())
    }

    pub fn get_length(&self) -> f32 {
        let mut l = 0.0;
        for i in 0..(self.length - 1) {
            let a = vec3(
                self.points[i * 4],
                self.points[i * 4 + 1],
                self.points[i * 4 + 2],
            );
            let b = vec3(
                self.points[(i + 1) * 4],
                self.points[(i + 1) * 4 + 1],
                self.points[(i + 1) * 4 + 2],
            );
            l += (b - a).length();
        }
        l
    }
    pub fn get_point_at(&self, alpha: f32) -> [f32; 4] {
        get_point_at_path(self.points, alpha)
    }
    pub fn get_direction_at(&self, alpha: f32) -> [f32; 3] {
        get_direction_at_path(self.points, alpha)
    }
    pub fn interpolate_along(&self, alpha: f32) -> (Vec4, Vec3, Vec3) {
        interpolate_along_path(self.points, alpha)
    }
}

/// `amount` paths that grow on their own, made by the graph node `creator`.
pub fn create_multiple_paths(
    amount: usize,
    point_amount: usize,
    depth: i32,
    creator: i32,
) -> Vec<i32> {
    let output_size = amount * (point_amount * 4 + PATH_HEADER_SIZE + 4) + 4;

    let mut path: Vec<i32> = vec![0; output_size];

    path[0] = 0;
    path[1] = 1;
    path[output_size - 2] = 1;
    path[output_size - 1] = 1;

    for i in 0..amount {
        let start_index = 2 + i * (point_amount * 4 + PATH_HEADER_SIZE + 4);
        let end_index = 2 + (i + 1) * (point_amount * 4 + PATH_HEADER_SIZE + 4);

        path[start_index] = 0;
        path[start_index + 1] = (point_amount * 4 + PATH_HEADER_SIZE + 1) as i32;
        path[start_index + 2] = 0;
        path[start_index + 3] = depth;
        set_path_link(
            &mut path[start_index..end_index],
            PathLink::root(creator, i as i32),
        );

        path[end_index - 2] = 1;
        path[end_index - 1] = 1;
    }

    path
}

pub fn wrap_multiple_paths(mut input: &mut [i32]) -> Vec<PathDataMut<'_>> {
    let mut paths = Vec::new();
    let mut end_index = 2;

    // remove starting bracket
    input = &mut input[2..];

    while end_index < input.len() - 1 {
        end_index = input[1] as usize + 3;
        if end_index < input.len() {
            let (path_slice, remaining) = input.split_at_mut(end_index);
            let path_data = wrap_path_mut(path_slice);
            paths.push(path_data);
            input = remaining;
        } else {
            break;
        }
    }

    paths
}

pub fn create_path(point_amount: usize, depth: i32) -> Vec<i32> {
    let output_size = point_amount * 4 + PATH_HEADER_SIZE + 4;

    let mut path: Vec<i32> = vec![0; output_size];

    path[0] = 0;
    path[1] = ((point_amount * 4) + PATH_HEADER_SIZE + 1) as i32;
    path[2] = 0;
    path[3] = depth;
    set_path_link(&mut path, PathLink::root(0, 0));
    path[output_size - 2] = 1;
    path[output_size - 1] = 1;

    path
}

pub fn wrap_path(input: &[i32]) -> PathData<'_> {
    assert!(
        input.len() > PATH_HEADER_SIZE,
        "Geometry vector does not contain enough data for a header."
    );

    let rest = &input[2..];
    let header = &rest[..PATH_HEADER_SIZE];
    let words = &rest[PATH_HEADER_SIZE..rest.len() - 2];
    let [points, colors, fibres, _] = split_point_words(header[0], words.len());
    let (points_slice, rest) = words.split_at(points);
    let (colors_slice, rest) = rest.split_at(colors);
    let (fibres_slice, fill_slice) = rest.split_at(fibres);

    // SAFETY: i32, u32 and f32 have the same size and alignment
    let floats = |s: &[i32]| unsafe { std::slice::from_raw_parts(s.as_ptr() as *const f32, s.len()) };
    PathData {
        depth: header[1],
        link: read_link(header),
        length: points / 4,
        points: floats(points_slice),
        colors: unsafe { std::slice::from_raw_parts(colors_slice.as_ptr() as *const u32, colors_slice.len()) },
        fibres: floats(fibres_slice),
        fill: floats(fill_slice),
    }
}

pub fn wrap_path_mut<'a>(geometry: &'a mut [i32]) -> PathDataMut<'a> {
    assert!(
        geometry.len() > PATH_HEADER_SIZE,
        "Geometry vector does not contain enough data for a header."
    );

    let (_opening_brackets, rest) = geometry.split_at_mut(2);
    let (header, rest) = rest.split_at_mut(PATH_HEADER_SIZE);
    // split after points, excluding last two that encode closing bracket
    let (words, _closing_bracket) = rest.split_at_mut(rest.len() - 2);
    let [points, colors, fibres, _] = split_point_words(header[0], words.len());
    let (points_slice, rest) = words.split_at_mut(points);
    let (colors_slice, rest) = rest.split_at_mut(colors);
    let (fibres_slice, fill_slice) = rest.split_at_mut(fibres);

    // SAFETY: i32, u32 and f32 have the same size and alignment
    fn floats(s: &mut [i32]) -> &mut [f32] {
        unsafe { std::slice::from_raw_parts_mut(s.as_mut_ptr() as *mut f32, s.len()) }
    }
    PathDataMut {
        depth: header[1],
        link: read_link(header),
        length: points / 4,
        points: floats(points_slice),
        colors: unsafe { std::slice::from_raw_parts_mut(colors_slice.as_mut_ptr() as *mut u32, colors_slice.len()) },
        fibres: floats(fibres_slice),
        fill: floats(fill_slice),
        grown: &mut header[7],
    }
}

pub fn get_point_at_path(path: &[f32], alpha: f32) -> [f32; 4] {
    let a = alpha.min(0.999999).max(0.000001);

    let num_points = path.len() / 4;
    let segment_length = 1.0 / (num_points - 1) as f32;
    let mut target_index = (a / segment_length).floor() as usize;
    target_index = target_index.min(num_points - 2);

    let start_index = target_index * 4;
    let end_index = (target_index + 1) * 4;

    let t = (a - target_index as f32 * segment_length) / segment_length;

    let x1 = path[start_index];
    let y1 = path[start_index + 1];
    let z1 = path[start_index + 2];
    let w1 = path[start_index + 3];

    let x2 = path[end_index];
    let y2 = path[end_index + 1];
    let z2 = path[end_index + 2];
    let w2 = path[end_index + 3];

    let x = x1 + t * (x2 - x1);
    let y = y1 + t * (y2 - y1);
    let z = z1 + t * (z2 - z1);
    let w = w1 + t * (w2 - w1);

    [x, y, z, w]
}

pub fn get_direction_at_path(path: &[f32], alpha: f32) -> [f32; 3] {
    let num_points = path.len() / 4;

    let a = alpha.min(0.999999).max(0.000001);

    let segment_length = 1.0 / (num_points - 1) as f32;
    let target_index = (a / segment_length).floor() as usize;

    let start_index = target_index * 4;
    let end_index = (target_index + 1) * 4;

    let x1 = path[start_index];
    let y1 = path[start_index + 1];
    let z1 = path[start_index + 2];
    let x2 = path[end_index];
    let y2 = path[end_index + 1];
    let z2 = path[end_index + 2];

    let dx = x2 - x1;
    let dy = y2 - y1;
    let dz = z2 - z1;

    let norm = (dx * dx + dy * dy + dz * dz).sqrt();

    if norm == 0.0 {
        return [0.0, 1.0, 0.0];
    }

    [dx / norm, dy / norm, dz / norm]
}

/// The direction of a segment and a vector orthogonal to it. A vertical segment has no
/// orthogonal in the horizontal plane, it gets one along the z axis instead.
fn segment_frame(start: Vec3, end: Vec3) -> (Vec3, Vec3) {
    let tangent = (end - start).try_normalize().unwrap_or(Vec3::Y);
    (orthogonal_to(tangent), tangent)
}

/// A unit vector orthogonal to `tangent`, in the horizontal plane where there is one. A vertical
/// tangent has none there, it gets one along the z axis instead. This is the side a branch or an
/// instance points to before it is turned around the path.
pub fn orthogonal_to(tangent: Vec3) -> Vec3 {
    tangent
        .cross(Vec3::Y)
        .try_normalize()
        .unwrap_or_else(|| tangent.cross(Vec3::X).normalize())
}

/// The position (with thickness) at `alpha` along the length of the path, a vector orthogonal
/// to the path there and the direction of the path.
pub fn interpolate_along_path(points_data: &[f32], _alpha: f32) -> (Vec4, Vec3, Vec3) {
    let alpha = _alpha.min(0.999999).max(0.000001);
    assert!(
        points_data.len().is_multiple_of(4),
        "The points data must be a multiple of 4."
    );

    let num_points = points_data.len() / 4;
    assert!(
        num_points > 1,
        "There must be at least two points to define a path."
    );

    let mut segment_lengths = Vec::with_capacity(num_points - 1);
    let mut total_length = 0.0;
    for i in 0..num_points - 1 {
        let start_index = i * 4;
        let end_index = (i + 1) * 4;
        let start_point = vec3(
            points_data[start_index],
            points_data[start_index + 1],
            points_data[start_index + 2],
        );
        let end_point = vec3(
            points_data[end_index],
            points_data[end_index + 1],
            points_data[end_index + 2],
        );
        let length = (end_point - start_point).length();
        segment_lengths.push(length);
        total_length += length;
    }

    let target_length = alpha * total_length;
    let mut accumulated_length = 0.0;

    for (i, &length) in segment_lengths.iter().enumerate() {
        if accumulated_length + length >= target_length {
            let segment_alpha = if length > 0.0 {
                (target_length - accumulated_length) / length
            } else {
                0.0
            };
            let start_index = i * 4;
            let end_index = (i + 1) * 4;
            let start_point = vec4(
                points_data[start_index],
                points_data[start_index + 1],
                points_data[start_index + 2],
                points_data[start_index + 3],
            );
            let end_point = vec4(
                points_data[end_index],
                points_data[end_index + 1],
                points_data[end_index + 2],
                points_data[end_index + 3],
            );
            let position = start_point + (end_point - start_point) * segment_alpha;
            let (orthogonal, tangent) = segment_frame(start_point.xyz(), end_point.xyz());

            return (position, orthogonal, tangent);
        }
        accumulated_length += length;
    }

    // As a fallback for numerical precision issues, use the last point and a default orthogonal vector.
    let last_start_index = (num_points - 2) * 4;
    let last_end_index = (num_points - 1) * 4;
    let last_start_point = vec4(
        points_data[last_start_index],
        points_data[last_start_index + 1],
        points_data[last_start_index + 2],
        points_data[last_start_index + 3],
    );
    let last_end_point = vec4(
        points_data[last_end_index],
        points_data[last_end_index + 1],
        points_data[last_end_index + 2],
        points_data[last_end_index + 3],
    );
    let (last_orthogonal, last_tangent) =
        segment_frame(last_start_point.xyz(), last_end_point.xyz());
    (last_end_point, last_orthogonal, last_tangent)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_random_is_in_unit_range_and_repeatable() {
        for seed in [0, 1, -7, i32::MAX] {
            for id in [0, 3, 12_345, i32::MIN] {
                for salt in 0..4 {
                    let value = path_random(seed, id, salt);
                    assert!((0.0..=1.0).contains(&value), "{value} for {seed} {id} {salt}");
                    assert_eq!(value, path_random(seed, id, salt));
                }
            }
        }
        assert_ne!(path_random(1, 2, 0), path_random(1, 2, 1));
    }

    fn assert_frame(path: &[f32], alpha: f32) {
        let (position, orthogonal, tangent) = interpolate_along_path(path, alpha);

        assert!(position.is_finite(), "position {:?}", position);
        assert!(orthogonal.is_normalized(), "orthogonal {:?}", orthogonal);
        assert!(tangent.is_normalized(), "tangent {:?}", tangent);
        assert!(orthogonal.dot(tangent).abs() < 1e-6);
    }

    #[test]
    fn test_interpolate_along_vertical_path() {
        let path = [0.0, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.5, 0.0, 2.0, 0.0, 0.0];

        for alpha in [0.0, 0.3, 0.5, 1.0] {
            assert_frame(&path, alpha);
        }
    }

    #[test]
    fn test_interpolate_along_collapsed_path() {
        let path = [1.0, 2.0, 3.0, 1.0, 1.0, 2.0, 3.0, 0.0];

        assert_frame(&path, 0.5);
    }

    #[test]
    fn multiple_paths_get_their_own_id_and_no_parent() {
        let mut data = create_multiple_paths(3, 4, 1, 42);
        let paths = wrap_multiple_paths(&mut data);

        assert_eq!(paths.len(), 3);
        for (index, path) in paths.iter().enumerate() {
            assert_eq!(path.link, PathLink::root(42, index as i32));
            assert_eq!(path.link.creator, 42);
            assert_eq!(path.link.index, index as i32);
            assert_eq!(path.length, 4);
            assert!(!path.link.has_parent());
        }
        let mut ids: Vec<i32> = paths.iter().map(|p| p.link.id).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), 3);
    }

    #[test]
    fn the_link_survives_a_round_trip_through_the_header() {
        let mut data = create_path(3, 2);
        let link = PathLink {
            id: 7,
            parent_id: 3,
            parent_alpha: 0.25,
            creator: 11,
            index: 5,
            grown: 0.5,
        };
        set_path_link(&mut data, link);

        assert_eq!(path_link(&data), link);
        assert_eq!(wrap_path(&data).link, link);
        assert_eq!(wrap_path_mut(&mut data).link, link);
        assert_eq!(wrap_path(&data).depth, 2);
        assert_eq!(wrap_path(&data).length, 3);

        wrap_path_mut(&mut data).set_grown(1.5);
        assert_eq!(path_link(&data), PathLink { grown: 1.5, ..link });
    }

    #[test]
    fn a_new_path_is_full_grown() {
        assert_eq!(path_link(&create_path(3, 1)).grown, 1.0);
        let mut paths = create_multiple_paths(2, 3, 1, 4);
        for path in wrap_multiple_paths(&mut paths) {
            assert_eq!(path.link.grown, 1.0);
        }
    }

    #[test]
    fn a_spot_is_a_share_of_the_full_grown_path() {
        let link = |grown: f32| PathLink { grown, ..PathLink::root(1, 0) };
        // on a full-grown path a spot is where its alpha says, also when the path is older
        assert_eq!(link(1.0).spot(0.4), Some(0.4));
        assert_eq!(link(1.0).spot(1.0), Some(1.0));
        assert_eq!(link(2.5).spot(0.4), Some(0.4));
        // half of the path is there: its tip is the middle of the full-grown path
        assert_eq!(link(0.5).spot(0.25), Some(0.5));
        assert_eq!(link(0.5).spot(0.5), Some(1.0));
        assert_eq!(link(0.5).spot(0.6), None);
        assert_eq!(link(0.5).spot_or_tip(0.6), 1.0);
        // nothing sits on a bud yet
        assert!(link(0.0).is_bud());
        assert_eq!(link(0.0).spot(0.0), None);
        assert_eq!(link(0.0).spot(0.1), None);
    }

    #[test]
    fn an_id_only_depends_on_creator_parent_and_index() {
        assert_eq!(path_id(4, 9, 2), path_id(4, 9, 2));
        assert_ne!(path_id(4, 9, 2), path_id(5, 9, 2));
        assert_ne!(path_id(4, 9, 2), path_id(4, 8, 2));
        assert_ne!(path_id(4, 9, 2), path_id(4, 9, 3));
        // the same index under a different parent is another path
        assert_ne!(path_id(4, NO_PARENT, 0), path_id(4, path_id(4, NO_PARENT, 0), 0));
    }

    #[test]
    fn an_id_is_never_negative_and_rarely_collides() {
        let mut ids = std::collections::HashSet::new();
        for creator in 0..20 {
            for parent in -1..30 {
                for index in 0..50 {
                    let id = path_id(creator, parent, index);
                    assert!(id >= 0);
                    ids.insert(id);
                }
            }
        }
        assert_eq!(ids.len(), 20 * 31 * 50);
    }

    #[test]
    fn is_path_accepts_a_path_with_one_point_and_nothing_shorter() {
        let one_point = create_path(1, 0);
        assert!(is_path(&one_point));
        assert_eq!(wrap_path(&one_point).length, 1);

        assert!(!is_path(&create_path(0, 0)));
        assert!(!is_path(&one_point[..one_point.len() - 1]));
        assert!(!is_path(&[0, 1, 1, 1]));
        assert!(!is_path(&[5]));

        let mut geometry = create_path(3, 0);
        geometry[2] = 1;
        assert!(!is_path(&geometry));
    }

    #[test]
    fn deepest_paths_keep_the_last_levels() {
        let items = vec![
            create_path(3, 0),
            create_path(3, 1),
            create_path(3, 2),
            vec![7],
            create_path(0, 5),
        ];
        assert_eq!(max_path_depth(&items), 2);
        assert_eq!(max_path_depth::<Vec<i32>>(&[]), 0);

        let deepest = DeepestPaths::new(&items, 1);
        assert_eq!(deepest.min_depth, 2);
        assert!(deepest.contains(&items[2]));
        assert!(!deepest.contains(&items[1]));
        assert_eq!(deepest.count(&items), 1);

        let slices: Vec<&[i32]> = items.iter().map(|item| item.as_slice()).collect();
        assert_eq!(DeepestPaths::new(&slices, 2).count(&slices), 2);
        assert_eq!(DeepestPaths::new(&slices, 9).count(&slices), 3);
    }

    #[test]
    fn a_child_is_linked_to_its_parent() {
        let parent = PathLink::root(3, 1);
        let child = PathLink::child(8, parent.id, 0.5, 2);

        assert_eq!(child.parent_id, parent.id);
        assert_eq!(child.parent_alpha, 0.5);
        assert_eq!(child.creator, 8);
        assert_eq!(child.index, 2);
        assert!(child.has_parent());
        assert_eq!(child.id, path_id(8, parent.id, 2));
    }

    fn straight(points: usize) -> Vec<i32> {
        let mut path = create_path(points, 2);
        set_path_link(&mut path, PathLink::child(5, 8, 0.5, 2));
        for (i, point) in wrap_path_mut(&mut path).points.chunks_exact_mut(4).enumerate() {
            point.copy_from_slice(&[0.0, i as f32, 0.0, 0.1]);
        }
        path
    }

    #[test]
    fn a_path_with_colors_reads_like_one_without() {
        let plain = straight(3);
        let colored = with_path_colors(&plain, &[1, 2, 3]);
        assert!(is_path(&colored));
        assert_eq!(colored[2], COLORED_PATH);
        assert_eq!(colored.len(), plain.len() + 3);
        assert_eq!(crate::split_args(&crate::concat_args(vec![&colored, &plain])).len(), 2);

        let (a, b) = (wrap_path(&colored), wrap_path(&plain));
        assert_eq!((a.points, a.link, a.depth, a.length), (b.points, b.link, b.depth, b.length));
        assert_eq!(a.colors, &[1, 2, 3]);
        assert!(b.colors.is_empty());
        assert_eq!(max_path_depth(&[colored.clone()]), 2);

        let mut copy = colored.clone();
        let path = wrap_path_mut(&mut copy);
        path.points[1] = 7.0;
        path.colors[2] = 9;
        assert_eq!(wrap_path(&copy).colors, &[1, 2, 9]);
        assert_eq!(wrap_path(&copy).points[1], 7.0);
        // new colors replace the old ones
        assert_eq!(wrap_path(&with_path_colors(&copy, &[4, 5, 6])).colors, &[4, 5, 6]);
    }

    #[test]
    fn a_path_carries_colors_fibres_and_fill_apart() {
        let plain = straight(3);
        let with_fibres = with_path_fibres(&plain, &[0.5, 1.0, 1.5]);
        assert_eq!(with_fibres[2], point_values::FIBRES);
        let all = with_path_fill(&with_path_colors(&with_fibres, &[1, 2, 3]), &[4.0; 3]);
        assert!(is_path(&all));
        assert_eq!(all[2], point_values::ALL);
        assert_eq!(all.len(), plain.len() + 9);
        let path = wrap_path(&all);
        assert_eq!((path.points, path.link, path.length), (wrap_path(&plain).points, wrap_path(&plain).link, 3));
        assert_eq!((path.colors, path.fibres, path.fill), (&[1, 2, 3][..], &[0.5, 1.0, 1.5][..], &[4.0; 3][..]));
        assert!(path.has_values() && !wrap_path(&plain).has_values());

        // new colors keep the fibres and the fill, writing in place changes one value only
        let mut recolored = with_path_colors(&all, &[7, 8, 9]);
        wrap_path_mut(&mut recolored).fill[1] = 2.0;
        let path = wrap_path(&recolored);
        assert_eq!((path.colors, path.fibres, path.fill), (&[7, 8, 9][..], &[0.5, 1.0, 1.5][..], &[4.0, 2.0, 4.0][..]));
        // a type with a flag no path has is no path
        let mut other = plain.clone();
        other[2] = 128;
        assert!(!is_path(&other));
    }

    #[test]
    fn values_are_found_by_the_share_of_the_length() {
        let all = with_path_fill(&with_path_colors(&straight(3), &[0xff00_0000, 0xffff_ffff, 0xffff_ffff]), &[0.0, 2.0, 4.0]);
        let path = wrap_path(&all);
        let values = PointValues::at_lengths(&path, &[0.0, 0.25, 1.0]);
        assert_eq!(values.fill, vec![0.0, 1.0, 4.0]);
        assert_eq!(values.colors, colors_at_lengths(path.points, path.colors, [0.0, 0.25, 1.0]));
        assert!(values.fibres.is_empty());
        let given = wrap_path(&values.give_to(&straight(3))).fill.to_vec();
        assert_eq!(given, vec![0.0, 1.0, 4.0]);
    }

    #[test]
    fn colors_are_found_by_the_share_of_the_length() {
        let path = straight(3);
        let points = wrap_path(&path).points;
        assert_eq!(length_shares(points), vec![0.0, 0.5, 1.0]);
        let (black, white) = (0xff00_0000, 0xffff_ffff);
        let colors = colors_at_lengths(points, &[black, white, white], [0.0, 0.25, 0.5, 1.0]);
        assert_eq!(colors[0], black);
        assert!(colors[1] != black && colors[1] != white);
        assert_eq!(&colors[2..], &[white, white]);
        assert_eq!(colors_at_lengths(&points[..4], &[black], [0.0, 1.0]), vec![black, black]);
    }
}

/// Resamples `points` to cover the path from its base up to `alpha` along its length, with the
/// same number of points, so the broken path keeps its resolution.
pub fn resample_up_to(points: &[Vec4], alpha: f32) -> Vec<Vec4> {
    let mut distances = Vec::with_capacity(points.len());
    let mut sum = 0.0;
    for (i, point) in points.iter().enumerate() {
        if i > 0 {
            sum += (point.xyz() - points[i - 1].xyz()).length();
        }
        distances.push(sum);
    }
    let end = sum * alpha;
    let last = points.len() - 1;

    let mut segment = 0;
    (0..points.len())
        .map(|k| {
            let target = end * k as f32 / last as f32;
            while segment < last - 1 && distances[segment + 1] < target {
                segment += 1;
            }
            let span = distances[segment + 1] - distances[segment];
            let t = if span > 0.0 {
                ((target - distances[segment]) / span).clamp(0.0, 1.0)
            } else {
                0.0
            };
            points[segment].lerp(points[segment + 1], t)
        })
        .collect()
}
