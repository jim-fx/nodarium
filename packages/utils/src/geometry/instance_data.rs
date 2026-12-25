use super::{
    append_colored_geometry_data, append_geometry_data, is_path, max_path_depth, path_link, wrap_geometry_data, wrap_path, DeepestPaths, GeometryData, NO_CREATOR, NO_PATH,
};
use crate::{Ctx, PathInfo};
use glam::{Mat4, Quat, Vec3, Vec4};
use std::collections::{HashMap, HashSet};

pub struct InstanceData<'a> {
    pub instances: &'a mut [f32],
    /// For every instance the id of the path it sits on, `NO_PATH` for none.
    pub path_ids: &'a mut [i32],
    pub instance_amount: usize,
    pub positions: &'a mut [f32],
    pub normals: &'a mut [f32],
    pub faces: &'a mut [i32],
    /// An RGBA8 color per vertex of the geometry, empty for a geometry without colors
    pub colors: &'a mut [u32],
}

impl InstanceData<'_> {
    pub fn set_geometry(&mut self, geometry: GeometryData) {
        assert_eq!(self.positions.len(), geometry.positions.len());

        for i in 0..self.positions.len() {
            self.positions[i] = geometry.positions[i];
        }
        for i in 0..self.normals.len() {
            self.normals[i] = geometry.normals[i];
        }
        for i in 0..self.faces.len() {
            self.faces[i] = geometry.faces[i];
        }
        if self.colors.len() == geometry.colors.len() {
            self.colors.copy_from_slice(geometry.colors);
        }
    }

    pub fn set_path_id(&mut self, index: usize, path_id: i32) {
        assert!(
            index < self.path_ids.len(),
            "Instance out of bounds. index: {} len: {}",
            index,
            self.path_ids.len()
        );
        self.path_ids[index] = path_id;
    }

    pub fn set_transformation_matrix(&mut self, index: usize, matrix: &[f32; 16]) {
        assert_eq!(matrix.len(), 16, "Matrix length must be 16.");
        assert!(
            index * 16 + 16 <= self.instances.len(),
            "Matrix does not fit. index: {} len: {}",
            index,
            self.instances.len()
        );

        (0..16).for_each(|i| {
            self.instances[index * 16 + i] = matrix[i];
        });
    }
}

static INSTANCE_HEADER_SIZE: usize = 5;
// 0: type instance = 2;
// 1: vertex amount
// 2: face amount
// 3: instance amount
// 4: creator, the id of the graph node that placed the instances, `NO_CREATOR` for none
// followed by faces, positions, normals, a 4x4 matrix per instance, the id of the path each
// instance sits on and, for a geometry with colors, an RGBA8 color per vertex

fn instance_data_len(vertex_amount: usize, face_amount: usize, instance_amount: usize) -> usize {
    INSTANCE_HEADER_SIZE // type, vertex_amount, face_amount, instance_amount, creator
      + 4 // opening and closing brackets
      + instance_amount * 16  // instances stored as 4x4 matrices
      + instance_amount // the id of the path each instance sits on
      + vertex_amount * 3  // positions
      + vertex_amount * 3  // normals
      + face_amount * 3 // faces
}

pub fn create_instance_data(
    vertex_amount: usize,
    face_amount: usize,
    instance_amount: usize,
) -> Vec<i32> {
    create_instances(vertex_amount, face_amount, instance_amount, false)
}

/// Like `create_instance_data`, with room for a color per vertex of the geometry.
pub fn create_colored_instance_data(
    vertex_amount: usize,
    face_amount: usize,
    instance_amount: usize,
) -> Vec<i32> {
    create_instances(vertex_amount, face_amount, instance_amount, true)
}

fn create_instances(
    vertex_amount: usize,
    face_amount: usize,
    instance_amount: usize,
    colored: bool,
) -> Vec<i32> {
    let colors = if colored { vertex_amount } else { 0 };
    let amount = instance_data_len(vertex_amount, face_amount, instance_amount) + colors;

    let mut geo = vec![0; amount];

    geo[0] = 0; // opening bracket
    geo[1] = amount as i32 - 3;
    geo[2] = 2; // type: instance
    geo[3] = vertex_amount as i32;
    geo[4] = face_amount as i32;
    geo[5] = instance_amount as i32;
    geo[6] = NO_CREATOR;
    // no instance sits on a path until it is set
    let path_ids = amount - 2 - colors - instance_amount;
    geo[path_ids..path_ids + instance_amount].fill(NO_PATH);
    geo[amount - 2 - colors..amount - 2].fill(crate::NO_COLOR as i32);

    geo[amount - 2] = 1; // closing bracket
    geo[amount - 1] = 1; // closing bracket

    geo
}

/// Which of `count` geometries an instance places, the `pick` of `instance` and
/// `instance_from_points`. By index, `value` 0 is the first geometry and 1 the last, they share
/// the range evenly. At random, `hash` picks and `value` is the bias: above 0 the later
/// geometries are picked more often, below 0 the earlier ones.
pub fn pick_geometry(by_index: bool, value: f32, hash: i32, count: usize) -> usize {
    let index = |v: f32| ((v.clamp(0.0, 1.0) * count as f32) as usize).min(count - 1);
    if by_index {
        return index(value);
    }
    if value == 0.0 {
        return hash as usize % count;
    }
    let x = hash as f32 / 2_147_483_648.0;
    index(x.powf(4.0_f32.powf(-value.clamp(-1.0, 1.0))))
}

/// Instances of `geometry` (brackets included), one per transform, each on the path of its id,
/// placed by the graph node `creator`.
pub fn encode_instances(geometry: &[i32], transforms: &[[f32; 16]], path_ids: &[i32], creator: i32) -> Vec<i32> {
    let mut geo_data = geometry.to_vec();
    let geo = super::wrap_geometry_data(&mut geo_data);
    let create = if geo.colors.is_empty() { create_instance_data } else { create_colored_instance_data };
    let mut data = create(geo.positions.len() / 3, geo.faces.len() / 3, transforms.len());
    let mut instances = wrap_instance_data(&mut data);
    instances.set_geometry(geo);
    for (i, (transform, path_id)) in transforms.iter().zip(path_ids).enumerate() {
        instances.set_transformation_matrix(i, transform);
        instances.set_path_id(i, *path_id);
    }
    data[6] = creator;
    data
}

/// Whether encoded instances (brackets included) bring a color per vertex of their geometry
pub fn has_instance_colors(instances: &[i32]) -> bool {
    let (v, f, n) = (instances[3] as usize, instances[4] as usize, instances[5] as usize);
    v > 0 && instances.len() == instance_data_len(v, f, n) + v
}

/// Whether a list item is a set of encoded instances, brackets included.
pub fn is_instances(item: &[i32]) -> bool {
    item.len() > 8 && item[2] == 2
}

/// The geometry the instances of `item` share, as an encoded geometry of its own
pub fn instanced_geometry(item: &[i32]) -> Vec<i32> {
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

/// The instances of the last instance node of a plant and the paths they sit on, for a node
/// that reads an input for each instance after `instance`, like `deform` and `set_color`.
/// Instances of earlier nodes are left alone.
pub struct InstanceHosts<'a> {
    last: Option<usize>,
    last_creator: i32,
    paths: HashMap<i32, (&'a [i32], usize)>,
    count: usize,
    numbers: HashMap<(usize, usize), i32>,
}

impl<'a> InstanceHosts<'a> {
    pub fn new(all: &[&'a [i32]]) -> Self {
        let last = all.iter().rposition(|item| is_instances(item));
        let last_creator = last.map_or(NO_CREATOR, |i| all[i][6]);
        let mut hosts = Self { last, last_creator, paths: HashMap::new(), count: 0, numbers: HashMap::new() };
        let mut ids: HashSet<i32> = HashSet::new();
        for item in all.iter().enumerate().filter(|(i, item)| hosts.places(*i, item)).map(|(_, item)| item) {
            let mut copy = item.to_vec();
            ids.extend(wrap_instance_data(&mut copy).path_ids.iter().copied());
        }
        // `instance` ranks the paths of its `depth` deepest levels, which is as deep as the
        // shallowest path that carries instances of that node
        let shallowest = all.iter().filter(|item| is_path(item) && ids.contains(&path_link(item).id)).map(|item| item[3]).min();
        let depth = shallowest.map_or(1, |d| (max_path_depth(all) - d + 1).max(1));
        let deepest = DeepestPaths::new(all, depth);
        hosts.count = deepest.count(all);
        for item in all.iter().filter(|item| deepest.contains(item)) {
            let rank = hosts.paths.len();
            hosts.paths.insert(path_link(item).id, (*item, rank));
        }
        let mut on_path: HashMap<i32, Vec<(f32, usize, usize)>> = HashMap::new();
        for (i, item) in all.iter().enumerate().filter(|(i, item)| hosts.places(*i, item)) {
            let mut copy = item.to_vec();
            let data = wrap_instance_data(&mut copy);
            for (k, &id) in data.path_ids.iter().enumerate() {
                let transform: [f32; 16] = data.instances[k * 16..k * 16 + 16].try_into().unwrap();
                let spot = hosts.spot_of(id, &transform).map_or(0.0, |s| s.0);
                on_path.entry(id).or_default().push((spot, i, k));
            }
        }
        for list in on_path.values_mut() {
            list.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));
            for (number, &(_, i, k)) in list.iter().enumerate() {
                hosts.numbers.insert((i, k), number as i32);
            }
        }
        hosts
    }

    /// Whether the item `i` was placed by the last instance node
    pub fn places(&self, i: usize, item: &[i32]) -> bool {
        is_instances(item) && if self.last_creator == NO_CREATOR { Some(i) == self.last } else { item[6] == self.last_creator }
    }

    /// Reads like `instance` does for the instances on the path with this id
    pub fn set_path(&self, ctx: &mut Ctx, id: i32) {
        match self.paths.get(&id) {
            Some(&(data, rank)) => ctx.set_path(data, rank, self.count),
            // an instance of no path, or of one `instance` did not rank, reads like a plain geometry
            None => ctx.set_path_info(PathInfo::default()),
        }
    }

    /// Where an instance with this matrix sits on the path with this id: its alpha when
    /// `instance` placed it, and the thickness of the path there.
    fn spot_of(&self, id: i32, transform: &[f32; 16]) -> Option<(f32, f32)> {
        let &(data, _) = self.paths.get(&id)?;
        let path = wrap_path(data);
        let n = path.points.len() / 4;
        if n < 2 {
            return None;
        }
        let at = [transform[12], transform[13], transform[14]];
        let point = |i: usize| &path.points[i * 4..i * 4 + 4];
        let mut best = (f32::MAX, 0.0f32, 0.0f32);
        for i in 0..n - 1 {
            let (a, b) = (point(i), point(i + 1));
            let ab: [f32; 3] = std::array::from_fn(|k| b[k] - a[k]);
            let ap: [f32; 3] = std::array::from_fn(|k| at[k] - a[k]);
            let len2: f32 = ab.iter().map(|v| v * v).sum();
            let t = if len2 > 0.0 { (ab.iter().zip(&ap).map(|(x, y)| x * y).sum::<f32>() / len2).clamp(0.0, 1.0) } else { 0.0 };
            let distance: f32 = (0..3).map(|k| (ap[k] - ab[k] * t).powi(2)).sum();
            if distance < best.0 {
                best = (distance, (i as f32 + t) / (n - 1) as f32, a[3] + (b[3] - a[3]) * t);
            }
        }
        Some((best.1 * path.link.share(), best.2))
    }

    /// The alpha `instance` gave the instance with this matrix on the path with this id, 0 when
    /// it sits on none
    pub fn alpha(&self, id: i32, transform: &[f32; 16]) -> f32 {
        self.spot_of(id, transform).map_or(0.0, |spot| spot.0)
    }

    /// Makes the age and the thickness of the path read where the instance with this matrix sits
    /// on the path with this id, as they did when `instance` placed it, not where on its geometry
    /// a vertex is. Call it after `set_path`.
    pub fn set_spot(&self, ctx: &mut Ctx, id: i32, transform: &[f32; 16]) {
        if let Some((spot, thickness)) = self.spot_of(id, transform) {
            ctx.set_spot(spot, thickness);
        }
    }

    /// The number `instance` gave the instance `k` of the item `item` on its path, from 0.
    /// `instance` numbers the instances of a path across all its geometries, along the path, and
    /// the items of a `join` come apart, so the number is the place of the instance among the
    /// instances of the path in all the items of the node, by their spot.
    pub fn number(&self, item: usize, k: usize) -> i32 {
        self.numbers.get(&(item, k)).copied().unwrap_or(0)
    }
}

/// The matrix of an instance turned about its base so that its face, its +y axis, goes `amount`
/// of the way (0 to 1) to the direction `toward`
pub fn face_toward(transform: &[f32; 16], toward: Vec3, amount: f32) -> [f32; 16] {
    let amount = amount.clamp(0.0, 1.0);
    let matrix = Mat4::from_cols_slice(transform);
    let face = matrix.y_axis.truncate().normalize_or_zero();
    let toward = toward.normalize_or_zero();
    if amount <= 0.0 || face == Vec3::ZERO || toward == Vec3::ZERO {
        return *transform;
    }
    // facing straight away from it, it rolls over around the axis it grows along
    let (axis, angle) = if face.dot(toward) < -0.9999 {
        (matrix.z_axis.truncate().normalize_or_zero(), std::f32::consts::PI)
    } else {
        Quat::from_rotation_arc(face, toward).to_axis_angle()
    };
    let turn = Quat::from_axis_angle(axis, angle * amount);
    let turned = |column: Vec4| (turn * column.truncate()).extend(column.w);
    Mat4::from_cols(turned(matrix.x_axis), turned(matrix.y_axis), turned(matrix.z_axis), matrix.w_axis)
        .to_cols_array()
}

pub fn wrap_instance_data(instances: &mut [i32]) -> InstanceData<'_> {
    assert!(
        instances.len() > INSTANCE_HEADER_SIZE,
        "Instance vector does not contain enough data for a header."
    );

    let colored = has_instance_colors(instances);
    let (header, rest) = instances.split_at_mut(2 + INSTANCE_HEADER_SIZE);

    let vertices_amount = header[3] as usize;
    let face_amount = header[4] as usize;
    let instance_amount = header[5] as usize;

    let (faces, rest) = rest.split_at_mut(face_amount * 3);
    let (positions_slice, rest) = rest.split_at_mut(vertices_amount * 3);
    let (normals_slice, rest) = rest.split_at_mut(vertices_amount * 3);
    let (instances_slice, rest) = rest.split_at_mut(instance_amount * 16);
    let (path_ids, rest) = rest.split_at_mut(instance_amount);
    let (colors_slice, _) = rest.split_at_mut(if colored { vertices_amount } else { 0 });

    let positions: &mut [f32] = unsafe {
        std::slice::from_raw_parts_mut(
            positions_slice.as_mut_ptr() as *mut f32,
            positions_slice.len(),
        )
    };

    let normals: &mut [f32] = unsafe {
        std::slice::from_raw_parts_mut(normals_slice.as_mut_ptr() as *mut f32, normals_slice.len())
    };

    let instances: &mut [f32] = unsafe {
        std::slice::from_raw_parts_mut(
            instances_slice.as_mut_ptr() as *mut f32,
            instances_slice.len(),
        )
    };

    let colors: &mut [u32] = unsafe {
        std::slice::from_raw_parts_mut(colors_slice.as_mut_ptr() as *mut u32, colors_slice.len())
    };

    InstanceData {
        instances,
        path_ids,
        instance_amount,
        positions,
        normals,
        faces,
        colors,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::{
        append_colored_geometry_data, create_geometry_data, has_geometry_colors,
        wrap_geometry_data,
    };

    #[test]
    fn instances_without_colors_stay_as_they_were() {
        let data = create_instance_data(3, 1, 2);
        assert_eq!(data.len(), 2 + 5 + 3 + 18 + 32 + 2 + 2);
        assert!(!has_instance_colors(&data));
    }

    #[test]
    fn colors_of_the_geometry_follow_the_path_ids() {
        let mut geometry = Vec::new();
        append_colored_geometry_data(&mut geometry, 3, 1);
        assert!(has_geometry_colors(&geometry));
        assert!(!has_geometry_colors(&create_geometry_data(3, 1)));
        wrap_geometry_data(&mut geometry).colors.copy_from_slice(&[1, 2, 3]);

        let mut data = create_colored_instance_data(3, 1, 2);
        assert!(has_instance_colors(&data));
        let mut instances = wrap_instance_data(&mut data);
        assert_eq!(instances.colors, &[crate::NO_COLOR; 3]);
        assert_eq!(instances.path_ids, &[NO_PATH; 2]);
        instances.set_geometry(wrap_geometry_data(&mut geometry));
        instances.set_path_id(1, 9);
        assert_eq!(instances.colors, &[1, 2, 3]);
        assert_eq!(&data[data.len() - 7..], &[NO_PATH, 9, 1, 2, 3, 1, 1]);
    }
}
