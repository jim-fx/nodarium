use glam::{Mat4, Vec3};
use nodarium_macros::{nodarium_definition_file, nodarium_execute};
use nodarium_utils::{
    concat_args, decode_points,
    geometry::{encode_instances, is_geometry, is_path, path_id, path_link, split_items, NO_CREATOR},
    group_points_by_parent, int, split_args, Ctx, Point,
};

nodarium_definition_file!("src/definition.json");

/// Where and how an instance sits on `point`. The geometry grows along its -z axis, its face
/// looks along +y. It sticks out along the direction of the point and faces up to the light as
/// far as it can.
fn transform(point: &Point, size: f32, angle: f32) -> Mat4 {
    // the angle tilts it along the path, positive toward the tip
    let out = point.direction * angle.cos() + point.tangent * angle.sin();
    let along = point.tangent * angle.cos() - point.direction * angle.sin();
    let up = Vec3::Y - out * Vec3::Y.dot(out);
    let face = if up.length_squared() <= 1e-6 {
        along
    } else {
        up.normalize()
    };
    let back = -out;
    let across = face.cross(back);

    Mat4::from_cols(
        (across * size).extend(0.0),
        (face * size).extend(0.0),
        (back * size).extend(0.0),
        point.position.extend(1.0),
    )
}

#[nodarium_execute]
pub fn execute(args: &[&[i32]]) -> Vec<i32> {
    let mut ctx = Ctx::default();
    let mut plant = split_args(args[0]);
    let points = decode_points(args[1]);

    // like instance, a link that brings no geometry places nothing
    let geometries: Vec<&[i32]> = split_items(args[2]).into_iter().filter(|item| is_geometry(item)).collect();
    if geometries.is_empty() {
        return concat_args(plant);
    }
    let seed = args.get(5).map_or(0, |s| s[0]);
    let creator = args.get(6).map_or(NO_CREATOR, |c| int(c));

    // the transforms of the instances of each geometry and the paths they sit on
    let mut placed: Vec<(Vec<[f32; 16]>, Vec<i32>)> = vec![Default::default(); geometries.len()];

    let groups = group_points_by_parent(&points);
    for (rank, (parent_id, group)) in groups.iter().enumerate() {
        // the random values of the instances start from the path they sit on
        let parent = plant
            .iter()
            .find(|p| is_path(p) && path_link(p).id == *parent_id);
        match parent {
            Some(parent) => ctx.set_path(parent, rank, groups.len()),
            None => ctx.seed_path(*parent_id),
        }
        let parent = parent.map(|p| path_link(p));
        for point in group {
            ctx.alpha = point.alpha;
            ctx.set_instance(point.index);
            ctx.thickness = point.scale;
            let size = ctx.float(args[3]);
            let angle = ctx.float(args[4]);
            // the path has not grown up to this point yet, or nothing is to be seen here. It reads
            // its inputs like the others so their random values stay
            if size == 0.0 || parent.is_some_and(|link| link.spot(point.alpha).is_none()) {
                continue;
            }
            let hash = path_id(seed, point.parent_id, point.index);
            let choice = hash as usize % geometries.len();
            placed[choice].0.push(transform(point, size, angle).to_cols_array());
            placed[choice].1.push(point.parent_id);
        }
    }

    let instance_data: Vec<Vec<i32>> = geometries
        .iter()
        .zip(&placed)
        .filter(|(_, (transforms, _))| !transforms.is_empty())
        .map(|(geometry, (transforms, path_ids))| encode_instances(geometry, transforms, path_ids, creator))
        .collect();
    plant.extend(instance_data.iter().map(Vec::as_slice));
    concat_args(plant)
}

#[cfg(test)]
mod tests {
    use super::__nodarium_execute_inner;
    use glam::{Mat4, Vec3};
    use nodarium_utils::{
        concat_args, encode_float, encode_points,
        geometry::{
            create_multiple_paths, has_instance_colors, path_link, with_geometry_colors,
            wrap_instance_data, NO_PARENT, NO_PATH,
        },
        split_args, wrap_arg, Point,
    };

    fn triangle() -> Vec<i32> {
        concat_args(vec![&[
            1, 3, 1, NO_PATH, 0, 0, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        ]])
    }

    #[test]
    fn an_instance_sits_on_every_point_and_knows_its_path() {
        let plant = create_multiple_paths(1, 4, 1, 6);
        let stem_id = path_link(split_args(&plant)[0]).id;
        let points: Vec<Point> = (0..3)
            .map(|i| Point {
                position: Vec3::new(0.0, i as f32, 0.0),
                direction: Vec3::X,
                tangent: Vec3::Y,
                scale: 0.09,
                parent_id: stem_id,
                alpha: i as f32 / 2.0,
                depth: 1,
                index: i,
            })
            .collect();

        let result = __nodarium_execute_inner(&[
            &plant,
            &encode_points(&points),
            &triangle(),
            &[encode_float(10.0)],
            &[encode_float(0.0)],
        ]);

        let items = split_args(&result);
        assert_eq!(items.len(), 2);
        let mut instance_data = items[1].to_vec();
        let instances = wrap_instance_data(&mut instance_data);
        assert_eq!(instances.instance_amount, 3);
        assert_eq!(instances.path_ids, &[stem_id; 3]);

        for (i, point) in points.iter().enumerate() {
            let matrix = Mat4::from_cols_slice(&instances.instances[i * 16..i * 16 + 16]);
            // it sits on the point and sticks out along its direction (the geometry grows along -z)
            assert!((matrix.w_axis.truncate() - point.position).length() < 1e-5);
            let out = -matrix.z_axis.truncate();
            assert!((out.normalize() - Vec3::X).length() < 1e-5);
            // the scale is the scale input, whatever the thickness of the path
            assert!((out.length() - 10.0).abs() < 1e-5);
        }
    }

    #[test]
    fn a_point_with_the_size_0_gets_no_instance() {
        let plant = create_multiple_paths(1, 4, 1, 6);
        let stem_id = path_link(split_args(&plant)[0]).id;
        let points: Vec<Point> = [0.0, 0.5, 0.0, 1.0]
            .iter()
            .enumerate()
            .map(|(i, &scale)| Point {
                position: Vec3::new(0.0, i as f32, 0.0),
                direction: Vec3::X,
                tangent: Vec3::Y,
                scale,
                parent_id: stem_id,
                alpha: i as f32 / 3.0,
                depth: 1,
                index: i as i32,
            })
            .collect();
        let run = |points: &[Point]| {
            // the size of every instance is the thickness of its point
            let thickness = concat_args(vec![&[5], &[8]]);
            __nodarium_execute_inner(&[&plant, &encode_points(points), &triangle(), &thickness, &[encode_float(0.0)]])
        };

        let mut item = split_args(&run(&points))[1].to_vec();
        let instances = wrap_instance_data(&mut item);
        let heights: Vec<f32> = instances.instances.chunks_exact(16).map(|m| m[13]).collect();
        assert_eq!(heights, [1.0, 3.0]);
        assert_eq!(instances.path_ids, &[stem_id; 2]);

        // like a link that brings no geometry
        assert_eq!(split_args(&run(&points[..1])), split_args(&plant));
    }

    #[test]
    fn an_instance_on_a_point_without_a_path_knows_the_node_that_placed_it() {
        let point = Point {
            position: Vec3::ZERO,
            direction: Vec3::X,
            tangent: Vec3::Y,
            scale: 1.0,
            parent_id: NO_PARENT,
            alpha: 0.0,
            depth: 0,
            index: 0,
        };
        let result = __nodarium_execute_inner(&[
            &concat_args(vec![]),
            &encode_points(&[point]),
            &triangle(),
            &[encode_float(1.0)],
            &[encode_float(0.0)],
            &[3],
            &[41],
        ]);

        let items = split_args(&result);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0][6], 41);
        let mut instance_data = items[0].to_vec();
        assert_eq!(wrap_instance_data(&mut instance_data).path_ids, &[NO_PATH]);
    }

    #[test]
    fn the_angle_tilts_the_instance_toward_the_tip() {
        let plant = create_multiple_paths(1, 4, 1, 6);
        let stem_id = path_link(split_args(&plant)[0]).id;
        let point = Point {
            position: Vec3::ZERO,
            direction: Vec3::X,
            tangent: Vec3::Y,
            scale: 0.09,
            parent_id: stem_id,
            alpha: 0.5,
            depth: 1,
            index: 0,
        };

        let result = __nodarium_execute_inner(&[
            &plant,
            &encode_points(&[point]),
            &triangle(),
            &[encode_float(10.0)],
            &[encode_float(90f32.to_radians())],
        ]);

        let mut instance_data = split_args(&result)[1].to_vec();
        let instances = wrap_instance_data(&mut instance_data);
        let matrix = Mat4::from_cols_slice(&instances.instances[..16]);
        let out = -matrix.z_axis.truncate();
        assert!((out.normalize() - Vec3::Y).length() < 1e-5);
        // pointing straight up, its face turns away from the direction of the point
        let face = matrix.y_axis.truncate().normalize();
        assert!((face - Vec3::NEG_X).length() < 1e-5);
    }

    #[test]
    fn the_face_looks_up() {
        let plant = create_multiple_paths(1, 4, 1, 6);
        let point = Point {
            position: Vec3::ZERO,
            direction: Vec3::Z,
            tangent: Vec3::X,
            scale: 0.09,
            parent_id: path_link(split_args(&plant)[0]).id,
            alpha: 0.5,
            depth: 1,
            index: 0,
        };
        let result = __nodarium_execute_inner(&[
            &plant,
            &encode_points(&[point]),
            &triangle(),
            &[encode_float(10.0)],
            &[encode_float(0.0)],
        ]);
        let mut instance_data = split_args(&result)[1].to_vec();
        let instances = wrap_instance_data(&mut instance_data);
        let face = Mat4::from_cols_slice(&instances.instances[..16]).y_axis.truncate().normalize();
        assert!((face - Vec3::Y).length() < 1e-5);
    }

    #[test]
    fn the_instances_bring_the_colors_of_the_geometry() {
        let plant = create_multiple_paths(1, 4, 1, 6);
        let stem_id = path_link(split_args(&plant)[0]).id;
        let point = Point {
            position: Vec3::ZERO,
            direction: Vec3::X,
            tangent: Vec3::Y,
            scale: 0.09,
            parent_id: stem_id,
            alpha: 0.5,
            depth: 1,
            index: 0,
        };
        let run = |geometry: &[i32]| {
            let result = __nodarium_execute_inner(&[
                &plant,
                &encode_points(&[point]),
                geometry,
                &[encode_float(10.0)],
                &[encode_float(0.0)],
            ]);
            split_args(&result)[1].to_vec()
        };

        let mut colored = run(&with_geometry_colors(&triangle(), &[4, 5, 6]));
        assert_eq!(wrap_instance_data(&mut colored).colors, &[4, 5, 6]);
        assert!(!has_instance_colors(&run(&triangle())));
    }

    #[test]
    fn a_link_without_geometry_places_nothing() {
        let plant = create_multiple_paths(1, 4, 1, 6);
        let stem_id = path_link(split_args(&plant)[0]).id;
        let point = Point {
            position: Vec3::ZERO,
            direction: Vec3::X,
            tangent: Vec3::Y,
            scale: 0.09,
            parent_id: stem_id,
            alpha: 0.5,
            depth: 1,
            index: 0,
        };
        let run = |geometry: &[i32]| {
            __nodarium_execute_inner(&[
                &plant,
                &encode_points(&[point]),
                geometry,
                &[encode_float(10.0)],
                &[encode_float(0.0)],
            ])
        };
        // a path, a list of paths and nothing connected pass the plant on as it is
        for geometry in [plant.clone(), split_args(&plant)[0].to_vec(), vec![0, 1, 1, 1]] {
            assert_eq!(split_args(&run(&geometry)), split_args(&plant));
        }
        // of a list of the same geometry, whichever is picked places it
        let framed = wrap_arg(&triangle()[2..triangle().len() - 2]);
        let list = concat_args(vec![&framed, &framed]);
        assert_eq!(run(&list), run(&triangle()));
    }

    #[test]
    fn a_random_per_instance_gives_size_and_angle_the_same_value() {
        let plant = create_multiple_paths(1, 4, 1, 6);
        let stem_id = path_link(split_args(&plant)[0]).id;
        let points: Vec<Point> = (0..6)
            .map(|i| Point {
                position: Vec3::new(0.0, i as f32, 0.0),
                direction: Vec3::X,
                tangent: Vec3::Y,
                scale: 0.09,
                parent_id: stem_id,
                alpha: i as f32 / 5.0,
                depth: 1,
                index: i,
            })
            .collect();
        // what the size and the angle inputs gave every instance, read back from its transform
        let read = |points: &[Point], per_instance: i32| -> Vec<(f32, f32)> {
            let (min, max) = ([encode_float(0.2)], [encode_float(1.4)]);
            let random = concat_args(vec![&[1], &min, &max, &[7], &[1], &[0], &[5], &[0], &[per_instance]]);
            let result = __nodarium_execute_inner(&[&plant, &encode_points(points), &triangle(), &random, &random]);
            let mut instance_data = split_args(&result)[1].to_vec();
            wrap_instance_data(&mut instance_data)
                .instances
                .chunks_exact(16)
                .map(|m| {
                    let out = -Mat4::from_cols_slice(m).z_axis.truncate();
                    (out.length(), (out.y / out.length()).asin())
                })
                .collect()
        };

        let instances = read(&points, 1);
        assert_eq!(instances.len(), 6);
        for (i, (size, angle)) in instances.iter().enumerate() {
            assert!((0.2..=1.4).contains(size), "{instances:?}");
            assert!((size - angle).abs() < 1e-4, "{instances:?}");
            for (other, _) in &instances[..i] {
                assert!((size - other).abs() > 1e-4, "{instances:?}");
            }
        }

        // an instance keeps its value when the points before its own are gone
        assert_eq!(read(&points[3..], 1), &instances[3..]);

        // without the option the two inputs draw one after the other
        let drawn = read(&points, 0);
        assert!(drawn.iter().all(|(size, angle)| (size - angle).abs() > 1e-4), "{drawn:?}");
    }

    /// A geometry of `vertices` points at the origin and a single face.
    fn geometry(vertices: i32) -> Vec<i32> {
        let mut data = vec![1, vertices, 1, NO_PATH, 0, 0, 1, 2];
        data.extend(vec![0; vertices as usize * 6]);
        wrap_arg(&data)
    }

    /// `amount` points along a stem, and how many instances of the geometries with 3, 4 and 5
    /// vertices sit on them.
    fn picked(amount: i32, seed: i32) -> [usize; 3] {
        let plant = create_multiple_paths(1, 4, 1, 6);
        let stem_id = path_link(split_args(&plant)[0]).id;
        let points: Vec<Point> = (0..amount)
            .map(|i| Point {
                position: Vec3::new(0.0, i as f32, 0.0),
                direction: Vec3::X,
                tangent: Vec3::Y,
                scale: 0.09,
                parent_id: stem_id,
                alpha: i as f32 / (amount - 1).max(1) as f32,
                depth: 1,
                index: i,
            })
            .collect();
        let list = concat_args(vec![&geometry(3), &geometry(4), &geometry(5)]);
        let points = encode_points(&points);
        let (size, angle, seed) = ([encode_float(10.0)], [encode_float(0.0)], [seed]);
        let result = __nodarium_execute_inner(&[&plant, &points, &list, &size, &angle, &seed]);
        let mut counts = [0; 3];
        for item in split_args(&result).iter().skip(1) {
            let mut data = item.to_vec();
            let instances = wrap_instance_data(&mut data);
            counts[instances.positions.len() / 3 - 3] += instances.instance_amount;
        }
        counts
    }

    #[test]
    fn every_instance_picks_a_geometry_of_a_list_at_random() {
        let counts = picked(300, 1);
        assert_eq!(counts.iter().sum::<usize>(), 300);
        assert!(counts.iter().all(|&c| c > 60), "{counts:?}");
        assert_ne!(counts, picked(300, 2), "another seed picks others");
        assert_eq!(counts, picked(300, 1));
    }

    #[test]
    fn the_scale_is_the_same_on_any_thickness_and_path_info_reads_the_thickness() {
        let plant = create_multiple_paths(1, 4, 1, 6);
        let stem_id = path_link(split_args(&plant)[0]).id;
        let point = |scale: f32, index: i32| Point {
            position: Vec3::new(0.0, index as f32, 0.0),
            direction: Vec3::X,
            tangent: Vec3::Y,
            scale,
            parent_id: stem_id,
            alpha: index as f32 / 2.0,
            depth: 1,
            index,
        };
        let points = encode_points(&[point(0.001, 0), point(0.5, 1), point(1.0, 2)]);
        let lengths = |scale: &[i32]| -> Vec<f32> {
            let zero = [encode_float(0.0)];
            let result = __nodarium_execute_inner(&[&plant, &points, &triangle(), scale, &zero, &[0]]);
            let mut instance_data = split_args(&result)[1].to_vec();
            wrap_instance_data(&mut instance_data)
                .instances
                .chunks_exact(16)
                .map(|m| Mat4::from_cols_slice(m).z_axis.truncate().length())
                .collect()
        };
        assert_eq!(lengths(&[encode_float(0.5)]), [0.5, 0.5, 0.5]);
        assert_eq!(lengths(&concat_args(vec![&[5], &[8]])), [0.001, 0.5, 1.0]);
    }
}
