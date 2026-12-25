use glam::Vec3;
use nodarium_macros::{nodarium_definition_file, nodarium_execute};
use nodarium_utils::{
    concat_args,
    geometry::{face_toward, split_items, wrap_instance_data, InstanceHosts},
    Ctx,
};

nodarium_definition_file!("src/definition.json");

#[nodarium_execute]
pub fn execute(args: &[&[i32]]) -> Vec<i32> {
    let mut ctx = Ctx::default();
    let (light, amount) = (args[1], args[2]);
    let items = split_items(args[0]);
    let hosts = InstanceHosts::new(&items);

    let turned: Vec<Vec<i32>> = items
        .iter()
        .enumerate()
        .map(|(i, item)| {
            let mut item = item.to_vec();
            if !hosts.places(i, &item) {
                return item;
            }
            let data = wrap_instance_data(&mut item);
            let mut path = None;
            for (k, &id) in data.path_ids.iter().enumerate() {
                let transform: [f32; 16] = data.instances[k * 16..k * 16 + 16].try_into().unwrap();
                if path != Some(id) {
                    hosts.set_path(&mut ctx, id);
                    path = Some(id);
                }
                ctx.alpha = hosts.alpha(id, &transform);
                ctx.set_instance(hosts.number(i, k));
                hosts.set_spot(&mut ctx, id, &transform);
                let amount = ctx.float(amount);
                if amount > 0.0 {
                    let toward = Vec3::from_array(ctx.vec3(light));
                    data.instances[k * 16..k * 16 + 16]
                        .copy_from_slice(&face_toward(&transform, toward, amount));
                }
            }
            item
        })
        .collect();

    concat_args(turned.iter().map(Vec::as_slice).collect())
}

#[cfg(test)]
mod tests {
    use super::__nodarium_execute_inner;
    use glam::{Mat4, Vec3};
    use nodarium_utils::{
        concat_args, encode_float,
        geometry::{
            create_multiple_paths, encode_instances, path_link, wrap_instance_data,
            wrap_multiple_paths, NO_PATH,
        },
        split_args, wrap_arg,
    };

    /// Two instances on a stem, their base at x 1 and 2, growing along +x with the face up
    fn plant() -> Vec<i32> {
        let mut stems = create_multiple_paths(1, 4, 1, 6);
        for stem in wrap_multiple_paths(&mut stems).iter_mut() {
            for i in 0..4 {
                stem.points[i * 4..i * 4 + 4].copy_from_slice(&[0.0, i as f32, 0.0, 0.1]);
            }
        }
        let id = path_link(split_args(&stems)[0]).id;
        let mut leaf = vec![1, 3, 1, NO_PATH, 0, 0, 1, 2];
        leaf.extend([0; 18]);
        let place = |x: f32| {
            Mat4::from_cols(
                (Vec3::Z * 0.5).extend(0.0),
                (Vec3::Y * 0.5).extend(0.0),
                (Vec3::NEG_X * 0.5).extend(0.0),
                Vec3::new(x, x, 0.0).extend(1.0),
            )
            .to_cols_array()
        };
        let instances = encode_instances(&wrap_arg(&leaf), &[place(1.0), place(2.0)], &[id, id], 7);
        let mut plant = split_args(&stems);
        plant.push(&instances);
        concat_args(plant)
    }

    fn vec3(v: [f32; 3]) -> Vec<i32> {
        let v = v.map(|v| [encode_float(v)]);
        concat_args(vec![&v[0], &v[1], &v[2]])
    }

    fn matrices(result: &[i32]) -> Vec<Mat4> {
        let mut item = split_args(result)[1].to_vec();
        wrap_instance_data(&mut item).instances.chunks_exact(16).map(Mat4::from_cols_slice).collect()
    }

    fn run(light: [f32; 3], amount: &[i32]) -> Vec<i32> {
        __nodarium_execute_inner(&[&plant(), &vec3(light), amount])
    }

    #[test]
    fn an_amount_of_0_changes_nothing() {
        assert_eq!(run([1.0, 0.0, 1.0], &[encode_float(0.0)]), plant());
        assert_eq!(run([0.0, 0.0, 0.0], &[encode_float(1.0)]), plant());
    }

    #[test]
    fn the_face_turns_to_the_light_about_the_base() {
        let before = matrices(&plant());
        for light in [[1.0, 1.0, 0.0], [0.0, 0.0, 2.0], [-1.0, 0.2, -1.0], [0.0, -1.0, 0.0]] {
            let goal = Vec3::from_array(light).normalize();
            for (m, old) in matrices(&run(light, &[encode_float(1.0)])).iter().zip(&before) {
                assert!(m.y_axis.truncate().normalize().dot(goal) > 0.9999, "{light:?}");
                assert_eq!(m.w_axis, old.w_axis);
                for (a, b) in [(m.x_axis, old.x_axis), (m.y_axis, old.y_axis), (m.z_axis, old.z_axis)] {
                    assert!((a.length() - b.length()).abs() < 1e-5);
                }
                assert!(m.determinant() > 0.0);
            }
        }
    }

    #[test]
    fn half_the_amount_turns_half_the_way() {
        for m in matrices(&run([1.0, 0.0, 0.0], &[encode_float(0.5)])) {
            let face = m.y_axis.truncate().normalize();
            assert!((face.angle_between(Vec3::Y) - std::f32::consts::FRAC_PI_4).abs() < 1e-4);
        }
    }

    #[test]
    fn a_random_per_instance_gives_every_leaf_its_own() {
        let (min, max) = ([encode_float(0.1)], [encode_float(0.9)]);
        let random = concat_args(vec![&[1], &min, &max, &[7], &[1], &[0], &[5], &[0], &[1]]);
        let faces: Vec<Vec3> = matrices(&run([1.0, 0.0, 0.0], &random))
            .iter()
            .map(|m| m.y_axis.truncate().normalize())
            .collect();
        assert!(faces[0].dot(faces[1]) < 0.9999, "{faces:?}");
    }

    #[test]
    fn the_paths_pass_through() {
        let result = run([1.0, 0.0, 0.0], &[encode_float(1.0)]);
        assert_eq!(split_args(&result)[0], split_args(&plant())[0]);
    }
}
