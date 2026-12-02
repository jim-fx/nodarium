use glam::{Mat4, Quat, Vec3};
use nodarium_macros::{nodarium_execute, nodarium_definition_file};
use nodarium_utils::{
    concat_args,
    geometry::{
        encode_instances, is_collapsed, NO_CREATOR, is_geometry, path_id, pick_geometry, split_items, wrap_path,
        DeepestPaths,
    },
    int, split_args, Ctx,
};

nodarium_definition_file!("src/definition.json");

/// Instances smaller than this part of the largest one of the node are too small to be seen
const MIN_RELATIVE_SIZE: f32 = 1e-3;

#[nodarium_execute]
pub fn execute(args: &[&[i32]]) -> Vec<i32> {
    let mut ctx = Ctx::default();
    let mut inputs = split_args(args[0]);

    let geometries: Vec<&[i32]> = split_items(args[1])
        .into_iter()
        .filter(|item| is_geometry(item))
        .collect();
    if geometries.is_empty() {
        return concat_args(inputs);
    }
    let seed = args[9][0];
    let by_index = int(args[10]) == 1;
    let face_path = args.get(13).is_some_and(|face| int(face) == 1);
    let creator = args.get(14).map_or(NO_CREATOR, |c| int(c));

    // the geometry, transform, path and size of every instance
    let mut placed: Vec<(usize, Mat4, i32, f32)> = Vec::new();

    let depth = ctx.int(args[6]);
    let selected = DeepestPaths::new(&inputs, depth);
    let path_count = selected.count(&inputs);
    let mut path_index = 0;

    for path_data in inputs.iter() {
        // skip everything that is not a path, e.g. instances from a previous instance node
        if !selected.contains(path_data) {
            continue;
        }

        // alpha is where this parent path sits among all paths, from 0 at the first to 1 at the last
        ctx.set_path(path_data, path_index, path_count);
        path_index += 1;
        let amount = ctx.int(args[2]);
        let lowest_instance = ctx.float(args[3]);
        let highest_instance = ctx.float(args[4]);

        let path = wrap_path(path_data);

        // each instance reads the rotation step itself, so a random node gives every
        // instance its own turn around the path
        let mut turn = 0.0;

        for i in 0..amount {
            let alpha = lowest_instance
                + (i as f32 / (amount - 1).max(1) as f32) * (highest_instance - lowest_instance);
            ctx.alpha = alpha;
            ctx.set_instance(i);

            // a path that has not grown up to this instance yet reads its inputs like a
            // full-grown one, so the random values of the instances below it stay
            let spot = path.link.spot(alpha.clamp(0.0, 1.0));
            let point = path.get_point_at(spot.unwrap_or(1.0));
            let tangent = Vec3::from_slice(&path.get_direction_at(spot.unwrap_or(1.0))).normalize();
            ctx.thickness = point[3];
            let size = ctx.float(args[7]);

            // the geometry grows along its -z axis, its face looks along +y.
            // It sticks out sideways from the path, turned around the path by the rotation,
            // and faces up to the light as far as it can
            let side = tangent.cross(Vec3::Y);
            let base = if side.length_squared() > 1e-6 {
                side.normalize()
            } else {
                Vec3::NEG_Z
            };
            let around = Quat::from_axis_angle(tangent, turn) * base;
            turn += ctx.float(args[5]);
            // the angle tilts it along the path, positive toward the tip
            let angle = ctx.float(args[8]);
            let pick = if by_index {
                ctx.float(args[11])
            } else {
                ctx.float(args[12])
            };
            let out = around * angle.cos() + tangent * angle.sin();
            // toward the tip and the inside of the ring, where the sky is on an upright path
            let along = tangent * angle.cos() - around * angle.sin();
            let up = Vec3::Y - out * Vec3::Y.dot(out);
            let face = if face_path || up.length_squared() <= 1e-6 {
                along
            } else {
                up.normalize()
            };
            let back = -out;
            let across = face.cross(back);

            let transform = Mat4::from_cols(
                (across * size).extend(0.0),
                (face * size).extend(0.0),
                (back * size).extend(0.0),
                Vec3::from_slice(&point).extend(1.0),
            );
            if spot.is_none() || is_collapsed(&transform) {
                continue;
            }

            let hash = path_id(seed, path.link.id, i);
            let choice = pick_geometry(by_index, pick, hash, geometries.len());
            placed.push((choice, transform, path.link.id, size.abs()));
        }
    }

    // compared to the largest instance and not in meters, so the instances of a plant of a few
    // millimeters stay, while those that have just started to grow are left out
    let largest = placed.iter().fold(0.0f32, |largest, p| largest.max(p.3));
    let mut groups: Vec<(Vec<[f32; 16]>, Vec<i32>)> = vec![Default::default(); geometries.len()];
    for (choice, transform, path_id, size) in placed {
        if size > largest * MIN_RELATIVE_SIZE {
            groups[choice].0.push(transform.to_cols_array());
            groups[choice].1.push(path_id);
        }
    }

    let instance_data: Vec<Vec<i32>> = geometries
        .iter()
        .zip(&groups)
        .filter(|(_, (transforms, _))| !transforms.is_empty())
        .map(|(geometry, (transforms, path_ids))| encode_instances(geometry, transforms, path_ids, creator))
        .collect();

    inputs.extend(instance_data.iter().map(Vec::as_slice));

    concat_args(inputs)
}

#[cfg(test)]
mod tests {
    use super::__nodarium_execute_inner;
    use glam::Mat4;
    use nodarium_utils::{
        concat_args, encode_float,
        geometry::{
            create_multiple_paths, has_instance_colors, path_id, path_link, with_geometry_colors,
            wrap_instance_data, wrap_multiple_paths, NO_CREATOR, NO_PATH,
        },
        split_args, wrap_arg,
    };

    /// Two straight stems of four points each.
    fn stems() -> Vec<i32> {
        let mut stems = create_multiple_paths(2, 4, 1, 6);
        for stem in wrap_multiple_paths(&mut stems).iter_mut() {
            for i in 0..4 {
                stem.points[i * 4..i * 4 + 4].copy_from_slice(&[0.0, i as f32, 0.0, 0.1]);
            }
        }
        stems
    }

    /// A geometry of `vertices` points at the origin and a single face.
    fn geometry(vertices: i32) -> Vec<i32> {
        let mut data = vec![1, vertices, 1, NO_PATH, 0, 0, 1, 2];
        data.extend(vec![0; vertices as usize * 6]);
        wrap_arg(&data)
    }

    fn run(stems: &[i32], geometry: &[i32], amount: i32, seed: i32) -> Vec<i32> {
        run_sized(stems, geometry, amount, seed, 1.0)
    }

    fn run_sized(stems: &[i32], geometry: &[i32], amount: i32, seed: i32, size: f32) -> Vec<i32> {
        run_with(stems, geometry, amount, seed, size, &[])
    }

    /// Runs with the picking inputs appended, so `&[]` is a graph saved before they existed.
    fn run_with(
        stems: &[i32],
        geometry: &[i32],
        amount: i32,
        seed: i32,
        size: f32,
        pick: &[&[i32]],
    ) -> Vec<i32> {
        let (amount, size, seed) = ([amount], [encode_float(size)], [seed]);
        let (zero, one) = ([encode_float(0.0)], [encode_float(1.0)]);
        let mut args: Vec<&[i32]> = vec![
            stems, geometry, &amount, &zero, &one, &zero, &[1], &size, &zero, &seed,
        ];
        let defaults: [&[i32]; 3] = [&[0], &[0], &[0]];
        args.extend((0..3).map(|i| pick.get(i).copied().unwrap_or(defaults[i])));
        args.extend(pick.iter().skip(3));
        __nodarium_execute_inner(&args)
    }

    fn three() -> Vec<i32> {
        concat_args(vec![&geometry(3), &geometry(4), &geometry(5)])
    }

    /// How many instances got the geometry with 3, 4 and 5 vertices.
    fn counts(result: &[i32]) -> [usize; 3] {
        let mut counts = [0; 3];
        for (vertices, ids) in groups(result) {
            counts[vertices - 3] = ids.len();
        }
        counts
    }

    /// The vertex amount and path ids of every instance group in the result.
    fn groups(result: &[i32]) -> Vec<(usize, Vec<i32>)> {
        split_args(result)
            .iter()
            .filter(|item| item[2] == 2)
            .map(|item| {
                let mut data = item.to_vec();
                let instances = wrap_instance_data(&mut data);
                (instances.positions.len() / 3, instances.path_ids.to_vec())
            })
            .collect()
    }

    #[test]
    fn every_instance_knows_the_path_it_sits_on() {
        let stems = stems();
        let stem_ids: Vec<i32> = split_args(&stems).iter().map(|p| path_link(p).id).collect();

        let groups = groups(&run(&stems, &geometry(3), 3, 0));

        assert_eq!(groups.len(), 1);
        let path_ids = &groups[0].1;
        assert_eq!(path_ids.len(), 6);
        assert_eq!(&path_ids[..3], &[stem_ids[0]; 3]);
        assert_eq!(&path_ids[3..], &[stem_ids[1]; 3]);
    }

    #[test]
    fn the_instances_know_the_node_that_placed_them() {
        let stems = stems();
        let creator_of = |result: &[i32]| -> Vec<i32> {
            split_args(result).iter().filter(|item| item[2] == 2).map(|item| item[6]).collect()
        };
        let pick: [&[i32]; 5] = [&[0], &[0], &[0], &[0], &[41]];
        assert_eq!(creator_of(&run_with(&stems, &three(), 6, 1, 1.0, &pick)), vec![41; 3]);
        // a graph saved before the creator existed
        assert_eq!(creator_of(&run(&stems, &geometry(3), 3, 0)), vec![NO_CREATOR]);
    }

    #[test]
    fn a_list_with_one_geometry_is_the_same_as_the_geometry() {
        let stems = stems();
        let single = run(&stems, &geometry(3), 3, 0);
        let list = run(&stems, &concat_args(vec![&geometry(3)]), 3, 0);
        assert_eq!(single, list);
    }

    #[test]
    fn every_instance_picks_one_geometry_of_the_list() {
        let stems = stems();
        let list = concat_args(vec![&geometry(3), &geometry(4), &geometry(5)]);

        let groups = groups(&run(&stems, &list, 20, 0));

        let mut vertices: Vec<usize> = groups.iter().map(|(v, _)| *v).collect();
        vertices.sort();
        assert_eq!(vertices, vec![3, 4, 5]);
        let total: usize = groups.iter().map(|(_, ids)| ids.len()).sum();
        assert_eq!(total, 40);
    }

    #[test]
    fn the_seed_decides_which_geometry_an_instance_picks() {
        let stems = stems();
        let list = concat_args(vec![&geometry(3), &geometry(4), &geometry(5)]);

        assert_eq!(run(&stems, &list, 20, 1), run(&stems, &list, 20, 1));
        assert_ne!(run(&stems, &list, 20, 1), run(&stems, &list, 20, 2));
    }

    #[test]
    fn the_paths_stay_in_the_output() {
        let stems = stems();
        let list = concat_args(vec![&geometry(3), &geometry(4)]);

        let result = run(&stems, &list, 5, 0);

        assert_eq!(&split_args(&result)[..2], &split_args(&stems)[..]);
    }

    #[test]
    fn instances_scaled_to_nothing_are_dropped() {
        let stems = stems();
        let list = concat_args(vec![&geometry(3), &geometry(4)]);

        let result = run_sized(&stems, &list, 5, 0, 0.0);

        assert!(groups(&result).is_empty());
        assert_eq!(split_args(&result), split_args(&stems));
    }

    #[test]
    fn tiny_instances_are_placed() {
        let stems = stems();

        // the instances are 0.1 mm big
        let result = run_sized(&stems, &geometry(3), 5, 0, 0.0001);

        let placed: usize = groups(&result).iter().map(|(_, ids)| ids.len()).sum();
        assert_eq!(placed, 10);
    }

    #[test]
    fn instances_far_smaller_than_the_largest_are_left_out() {
        let mut stems = stems();
        let thin_id = {
            let mut paths = wrap_multiple_paths(&mut stems);
            for (stem, thickness) in paths.iter_mut().zip([20.0, 0.01]) {
                for i in 0..4 {
                    stem.points[i * 4 + 3] = thickness;
                }
            }
            paths[1].link.id
        };

        // scaled by the thickness, the instances on the thin stem are 2000 times smaller
        let scale = concat_args(vec![&[5], &[8]]);
        let (zero, one) = ([encode_float(0.0)], [encode_float(1.0)]);
        let result = __nodarium_execute_inner(&[
            &stems, &geometry(3), &[5], &zero, &one, &zero, &[1], &scale, &zero, &[0], &[0], &[0], &[0],
        ]);

        let ids: Vec<i32> = groups(&result).into_iter().flat_map(|(_, ids)| ids).collect();
        assert_eq!(ids.len(), 5);
        assert!(!ids.contains(&thin_id));
    }

    #[test]
    fn an_unconnected_geometry_places_nothing() {
        let stems = stems();
        // the default value `[0, 0, 0]`, and the empty list the runtime sends without one
        for geometry in [&[0, 4, 0, 0, 0, 1, 1][..], &[0, 1, 1, 1][..]] {
            let result = run(&stems, geometry, 3, 0);
            assert!(groups(&result).is_empty());
            assert_eq!(split_args(&result).len(), 2);
        }
    }

    #[test]
    fn the_default_picks_like_before() {
        let stems = stems();
        let mut expected = vec![(3, vec![]), (4, vec![]), (5, vec![])];
        for stem in split_args(&stems) {
            let id = path_link(stem).id;
            for i in 0..50 {
                expected[path_id(7, id, i) as usize % 3].1.push(id);
            }
        }

        let result = run_with(&stems, &three(), 50, 7, 1.0, &[&[0], &[0], &[0]]);

        assert_eq!(groups(&result), expected);
    }

    #[test]
    fn unconnected_picking_inputs_pick_like_before() {
        let stems = stems();
        let list = three();
        let empty: &[i32] = &[0, 1, 1, 1];
        assert_eq!(
            run_with(&stems, &list, 20, 3, 1.0, &[empty, empty, empty]),
            run(&stems, &list, 20, 3)
        );
    }

    #[test]
    fn the_bias_skews_the_random_pick() {
        let stems = stems();
        let list = three();
        let pick = |bias: f32| {
            let bias = [encode_float(bias)];
            counts(&run_with(&stems, &list, 1000, 0, 1.0, &[&[0], &[0], &bias]))
        };

        let even = pick(0.0);
        assert!(even.iter().all(|&c| (550..=780).contains(&c)), "{even:?}");

        let late = pick(1.0);
        assert!(late[0] < late[1] && late[1] < late[2], "{late:?}");
        assert!(late[2] > 1400, "{late:?}");

        let early = pick(-1.0);
        assert!(early[0] > early[1] && early[1] > early[2], "{early:?}");
        assert!(early[0] > 1400, "{early:?}");

        let slight = pick(0.3);
        assert!(slight[2] > even[2] && slight[2] < late[2], "{slight:?}");
        assert_eq!(pick(5.0), late);
    }

    #[test]
    fn the_index_picks_the_geometry() {
        let stems = stems();
        let list = three();
        let pick = |index: f32| {
            let index = [encode_float(index)];
            counts(&run_with(&stems, &list, 10, 0, 1.0, &[&[1], &index]))
        };

        assert_eq!(pick(0.0), [20, 0, 0]);
        assert_eq!(pick(0.3), [20, 0, 0]);
        assert_eq!(pick(0.34), [0, 20, 0]);
        assert_eq!(pick(0.7), [0, 0, 20]);
        assert_eq!(pick(1.0), [0, 0, 20]);
        assert_eq!(pick(-2.0), [20, 0, 0]);
        assert_eq!(pick(7.0), [0, 0, 20]);
        assert_eq!(pick(f32::NAN), [20, 0, 0]);
    }

    #[test]
    fn an_alpha_index_goes_through_the_list_along_the_path() {
        let stems = stems();
        let list = three();
        let alpha = concat_args(vec![&[2], &[0]]);

        let result = run_with(&stems, &list, 9, 0, 1.0, &[&[1], &alpha]);

        assert_eq!(counts(&result), [6, 6, 6]);
        let unconnected: &[i32] = &[0, 1, 1, 1];
        assert_eq!(
            counts(&run_with(&stems, &list, 9, 0, 1.0, &[&[1], unconnected])),
            [18, 0, 0]
        );
    }

    /// What the size and the angle inputs gave every instance, read back from its transform.
    fn sizes_and_angles(stems: &[i32], size: &[i32], angle: &[i32]) -> Vec<(f32, f32)> {
        let (zero, one) = ([encode_float(0.0)], [encode_float(1.0)]);
        let result = __nodarium_execute_inner(&[
            stems, &geometry(3), &[4], &zero, &one, &zero, &[1], size, angle, &[0], &[0], &[0], &[0],
        ]);
        let mut item = split_args(&result).iter().find(|i| i[2] == 2).unwrap().to_vec();
        wrap_instance_data(&mut item)
            .instances
            .chunks_exact(16)
            .map(|m| {
                // the geometry grows along -z, on an upright stem the angle lifts that axis
                let out = -Mat4::from_cols_slice(m).z_axis.truncate();
                (out.length(), (out.y / out.length()).asin())
            })
            .collect()
    }

    #[test]
    fn a_random_per_instance_gives_size_and_angle_the_same_value() {
        let random = |per_instance: i32| {
            let (min, max) = ([encode_float(0.2)], [encode_float(1.4)]);
            concat_args(vec![&[1], &min, &max, &[7], &[1], &[0], &[5], &[0], &[per_instance]])
        };
        let stems = stems();

        let instances = sizes_and_angles(&stems, &random(1), &random(1));
        assert_eq!(instances.len(), 8);
        for (i, (size, angle)) in instances.iter().enumerate() {
            assert!((0.2..=1.4).contains(size), "{:?}", instances);
            assert!((size - angle).abs() < 1e-4, "{:?}", instances);
            for (other, _) in &instances[..i] {
                assert!((size - other).abs() > 1e-4, "{:?}", instances);
            }
        }

        // an instance keeps its value when the path before its own is gone
        let second = concat_args(vec![split_args(&stems)[1]]);
        assert_eq!(sizes_and_angles(&second, &random(1), &random(1)), &instances[4..]);

        // without the option the two inputs draw one after the other
        let drawn = sizes_and_angles(&stems, &random(0), &random(0));
        assert!(drawn.iter().all(|(size, angle)| (size - angle).abs() > 1e-4), "{:?}", drawn);
    }

    /// The face of the one instance on a path that lies along +x, with the face input `face`
    fn face_on_a_lying_path(face: i32, angle: f32) -> glam::Vec3 {
        let mut stems = create_multiple_paths(1, 4, 1, 6);
        for stem in wrap_multiple_paths(&mut stems).iter_mut() {
            for i in 0..4 {
                stem.points[i * 4..i * 4 + 4].copy_from_slice(&[i as f32, 1.0, 0.0, 0.1]);
            }
        }
        let zero = [encode_float(0.0)];
        let result = __nodarium_execute_inner(&[
            &stems,
            &geometry(3),
            &[1],
            &zero,
            &zero,
            &zero,
            &[1],
            &[encode_float(1.0)],
            &[encode_float(angle)],
            &[1],
            &[0],
            &zero,
            &zero,
            &[face],
        ]);
        let mut data = split_args(&result)[1].to_vec();
        let instances = wrap_instance_data(&mut data);
        Mat4::from_cols_slice(&instances.instances[..16]).y_axis.truncate().normalize()
    }

    #[test]
    fn the_face_looks_up_or_toward_the_tip_of_the_path() {
        // sticking out sideways from a lying path, up is in reach
        assert!((face_on_a_lying_path(0, 0.0) - glam::Vec3::Y).length() < 1e-5);
        // as if the path stood upright, it faces its tip
        assert!((face_on_a_lying_path(1, 0.0) - glam::Vec3::X).length() < 1e-5);
        // tilted toward the tip it faces the tip and the inside of the ring, the path, where the
        // instance sticks out along +z
        let face = face_on_a_lying_path(1, 60f32.to_radians());
        assert!((face - glam::Vec3::new(0.5, 0.0, -(0.75f32).sqrt())).length() < 1e-5);
    }

    #[test]
    fn instances_bring_the_colors_of_their_geometry() {
        let stems = stems();
        let colored = with_geometry_colors(&geometry(3), &[1, 2, 3]);
        let result = run(&stems, &colored, 2, 0);
        let mut item = split_args(&result).iter().find(|i| i[2] == 2).unwrap().to_vec();
        assert_eq!(wrap_instance_data(&mut item).colors, &[1, 2, 3]);
        assert_eq!(groups(&result), groups(&run(&stems, &geometry(3), 2, 0)));

        let plain = run(&stems, &geometry(3), 2, 0);
        assert!(split_args(&plain).iter().filter(|i| i[2] == 2).all(|i| !has_instance_colors(i)));
    }

    /// How long every instance is, the -z axis of its transform, placed with the scale `scale` on
    /// stems `thickness` thick
    fn lengths(thickness: f32, scale: &[i32]) -> Vec<f32> {
        let mut stems = stems();
        for stem in wrap_multiple_paths(&mut stems).iter_mut() {
            for i in 0..4 {
                stem.points[i * 4 + 3] = thickness;
            }
        }
        let (zero, one) = ([encode_float(0.0)], [encode_float(1.0)]);
        let result = __nodarium_execute_inner(&[
            &stems, &geometry(3), &[4], &zero, &one, &zero, &[1], scale, &zero, &[0], &[0], &[0], &[0],
        ]);
        split_args(&result)
            .iter()
            .filter(|i| i[2] == 2)
            .flat_map(|item| {
                let mut item = item.to_vec();
                let instances = wrap_instance_data(&mut item).instances.to_vec();
                instances
                    .chunks_exact(16)
                    .map(|m| Mat4::from_cols_slice(m).z_axis.truncate().length())
                    .collect::<Vec<_>>()
            })
            .collect()
    }

    #[test]
    fn the_scale_is_the_same_on_any_thickness() {
        for thickness in [0.001, 0.1, 20.0] {
            let placed = lengths(thickness, &[encode_float(0.5)]);
            assert_eq!(placed.len(), 8);
            assert!(placed.iter().all(|l| (l - 0.5).abs() < 1e-6), "{placed:?}");
        }
    }

    #[test]
    fn path_info_reads_the_thickness_where_the_instance_sits() {
        // (path_info(thickness) + 0.01) × 2, the size of an instance before graph version 20
        let plus = concat_args(vec![&[0], &[0], &concat_args(vec![&[5], &[8]]), &[encode_float(0.01)]]);
        let scale = concat_args(vec![&[0], &[2], &plus, &[encode_float(2.0)]]);
        let placed = lengths(0.1, &scale);
        assert_eq!(placed.len(), 8);
        assert!(placed.iter().all(|l| *l == (0.1 + 0.01) * 2.0), "{placed:?}");
    }
}
