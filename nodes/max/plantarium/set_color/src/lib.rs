use nodarium_macros::{nodarium_definition_file, nodarium_execute};
use nodarium_utils::{
    abi::{self, Output},
    geometry::{
        encode_instances, instanced_geometry, is_geometry, push_path_with_colors, split_items, has_geometry_sides, vertex_places, with_geometry_colors, wrap_geometry_data,
        wrap_instance_data, wrap_path, DeepestPaths, InstanceHosts, MeshWords,
    },
    decode_float, opaque, reads_place, ColorExpr, Ctx,
};
use std::collections::HashMap;

nodarium_definition_file!("src/definition.json");

#[derive(Clone, Copy, PartialEq, Debug)]
enum Mode {
    Replace,
    Multiply,
}

impl Mode {
    fn from_index(index: i32) -> Self {
        if index == 1 {
            Mode::Multiply
        } else {
            Mode::Replace
        }
    }

    /// The color a vertex or point gets where it had `old`: a color without alpha is the
    /// viewer's material, which multiplying leaves to the new color.
    fn combine(self, old: Option<u32>, new: [u8; 3]) -> u32 {
        match (self, old) {
            (Mode::Multiply, Some(old)) if old >> 24 != 0 => {
                let channel = |i: usize| ((old >> (8 * i)) & 0xff) * new[i] as u32 / 255;
                channel(0) | channel(1) << 8 | channel(2) << 16 | 0xff00_0000
            }
            _ => opaque(new),
        }
    }
}

fn combined(mode: Mode, old: &[u32], new: impl Iterator<Item = [u8; 3]>) -> Vec<u32> {
    new.enumerate().map(|(i, c)| mode.combine(old.get(i).copied(), c)).collect()
}

fn color_geometry(ctx: &mut Ctx, geometry: &[i32], color: &[i32], mode: Mode) -> Vec<i32> {
    let Some(words) = MeshWords::read(geometry) else {
        return geometry.to_vec();
    };
    let positions: Vec<f32> = words.positions().iter().map(|&w| decode_float(w)).collect();
    let colors = ctx.colors_at(color, vertex_places(&positions, has_geometry_sides(geometry)));
    let old: Vec<u32> = words.colors().map_or_else(Vec::new, |c| c.iter().map(|&c| c as u32).collect());
    with_geometry_colors(geometry, &combined(mode, &old, colors.into_iter()))
}

/// The instances of `item` each in the color read for the path they sit on and their number on
/// it, like `instance` reads its inputs. Instances that come out the same share a geometry.
fn color_instances(ctx: &mut Ctx, item: &[i32], index: usize, hosts: &InstanceHosts, color: &[i32], mode: Mode) -> Vec<Vec<i32>> {
    let mut geometry = instanced_geometry(item);
    let data = wrap_geometry_data(&mut geometry);
    // instances keep no flags, so their sides are measured together
    let places = vertex_places(data.positions, false);
    let old = data.colors.to_vec();
    let expr = ColorExpr::new(color);
    let vein = ctx.vein;
    let mut copy = item.to_vec();
    let instances = wrap_instance_data(&mut copy);
    let transforms = |k: usize| -> [f32; 16] { instances.instances[k * 16..k * 16 + 16].try_into().unwrap() };
    let painted = |colors: &[u32]| with_geometry_colors(&geometry, colors);

    // a color that is the same for every instance colors the shared geometry once
    if let Some(plain) = expr.as_plain() {
        let colors = combined(mode, &old, std::iter::repeat_n(plain, places.len()));
        let all: Vec<[f32; 16]> = (0..instances.path_ids.len()).map(transforms).collect();
        return vec![encode_instances(&painted(&colors), &all, instances.path_ids, item[6])];
    }

    let mut groups: Vec<(Vec<i32>, Vec<[f32; 16]>, Vec<i32>)> = Vec::new();
    let mut by_colors: HashMap<Vec<u32>, usize> = HashMap::new();
    let mut path = None;
    for (k, &id) in instances.path_ids.iter().enumerate() {
        if path != Some(id) {
            hosts.set_path(ctx, id);
            path = Some(id);
        }
        ctx.set_instance(hosts.number(index, k));
        hosts.set_spot(ctx, id, &transforms(k));
        let colors = if expr.reads_alpha() {
            let mut read = Vec::with_capacity(places.len());
            ctx.colors_each(&expr, places.iter().map(|&(a, c)| (a, c, vein)), |c| read.push(c));
            combined(mode, &old, read.into_iter())
        } else {
            combined(mode, &old, std::iter::repeat_n(expr.eval(ctx), places.len()))
        };
        let group = match by_colors.get(&colors) {
            Some(&group) => group,
            None => {
                groups.push((painted(&colors), Vec::new(), Vec::new()));
                by_colors.insert(colors, groups.len() - 1);
                groups.len() - 1
            }
        };
        groups[group].1.push(transforms(k));
        groups[group].2.push(id);
    }
    groups.iter().map(|(geometry, transforms, ids)| encode_instances(geometry, transforms, ids, item[6])).collect()
}

/// A geometry in one color, its groups and everything else as they are. In place when it is an
/// input the host copied in, like the large surface of a mushroom.
fn paint(input: &[i32], geometry: MeshWords, color: u32) -> Output {
    let more = geometry.painted_len() - input.len();
    let in_place = if more == 0 { abi::frame_input(input, &[], &[]) } else { abi::extend_input(input, more) };
    match in_place {
        Some(mut words) => {
            // SAFETY: the input isn't read again
            MeshWords::paint_in_place(unsafe { words.words_mut() }, color);
            words.into()
        }
        None => abi::write_result(geometry.painted_len(), |words| {
            geometry.paint_into(color, words);
            words.len()
        })
        .into(),
    }
}

#[nodarium_execute(arena)]
pub fn execute(args: &[&[i32]]) -> Output {
    let mut ctx = Ctx::default();
    let mode = args.get(3).map_or(Mode::Replace, |mode| Mode::from_index(ctx.int(mode)));
    // a single geometry stays one, it is no list
    if let Some(geometry) = MeshWords::read(args[0]) {
        if mode == Mode::Replace && !reads_place(args[1]) {
            return paint(args[0], geometry, opaque(ctx.color(args[1])));
        }
        return color_geometry(&mut ctx, args[0], args[1], mode).into();
    }

    let items = split_items(args[0]);
    let hosts = InstanceHosts::new(&items);
    let depth = ctx.int(args[2]);
    let selected = DeepestPaths::new(&items, depth);
    let count = selected.count(&items);
    let mut rank = 0;
    // a color that reads no place is read once for the node, and one that reads only the path
    // (its index, depth, ...) once for each path
    let mut expr: Option<ColorExpr> = None;

    let mut out: Vec<i32> = Vec::with_capacity(args[0].len() + args[0].len() / 4 + 4);
    out.extend_from_slice(&[0, 1]);
    let mut last_closing_bracket = 1;
    for (i, item) in items.iter().enumerate() {
        let mark = out.len();
        if selected.contains(item) {
            let expr = expr.get_or_insert_with(|| ColorExpr::new(args[1]));
            ctx.set_path(item, rank, count);
            rank += 1;
            let (points, old) = (wrap_path(item).length, wrap_path(item).colors);
            push_path_with_colors(&mut out, item, |out| {
                let mut k = 0;
                let mut push = |c: [u8; 3]| {
                    out.push(mode.combine(old.get(k).copied(), c) as i32);
                    k += 1;
                };
                if expr.reads_alpha() {
                    let vein = ctx.vein;
                    let alphas = (0..points).map(|i| (i as f32 / (points - 1).max(1) as f32, 0.0, vein));
                    ctx.colors_each(expr, alphas, push);
                } else {
                    // the strands of a mushroom are many
                    let color = expr.eval(&mut ctx);
                    (0..points).for_each(|_| push(color));
                }
            });
        } else if is_geometry(item) {
            ctx.set_plain();
            out.extend(color_geometry(&mut ctx, item, args[1], mode));
        } else if hosts.places(i, item) {
            for colored in color_instances(&mut ctx, item, i, &hosts, args[1], mode) {
                out.extend(colored);
            }
        } else {
            out.extend_from_slice(item);
        }
        if out.len() - mark == 1 {
            // a single value counts at the closing bracket of the group before it
            out[last_closing_bracket] += 1;
        } else {
            last_closing_bracket = out.len() - 1;
            out[last_closing_bracket] = 1;
        }
    }
    out.extend_from_slice(&[1, 1]);
    out.into()
}

#[cfg(test)]
mod tests {
    use super::__nodarium_execute_inner;
    use nodarium_utils::{
        abi::{self, Output},
        concat_args, encode_color, encode_float,
        geometry::{
            create_multiple_paths, encode_instances, extrude_path, path_link, set_path_link, wrap_instance_data, PathLink, is_path, wrap_geometry_data, wrap_multiple_paths,
            wrap_path, Mesh, COLORED_PATH, NO_PATH,
        },
        mix_colors, opaque, split_args, wrap_arg, MIX_COLOR, NO_COLOR,
    };
    use std::sync::Mutex;

    /// The buffers of the ABI are global, tests that use them take turns
    static STATE: Mutex<()> = Mutex::new(());

    const GREEN: [u8; 3] = [60, 140, 50];
    const BROWN: [u8; 3] = [110, 80, 50];

    fn stems(amount: usize, points: usize) -> Vec<i32> {
        let mut stems = create_multiple_paths(amount, points, 1, 6);
        for (k, stem) in wrap_multiple_paths(&mut stems).iter_mut().enumerate() {
            for i in 0..points {
                stem.points[i * 4..i * 4 + 4].copy_from_slice(&[k as f32, i as f32, 0.0, 0.1]);
            }
        }
        stems
    }

    /// A leaf of two triangles: its base at the origin, its tip at z -2, 1 wide at z -1
    fn leaf() -> Vec<i32> {
        let mut data = vec![1, 4, 2, NO_PATH, 0, 0, 1, 2, 1, 3, 2];
        let positions = [0.0, 0.0, 0.0, -0.5, 0.0, -1.0, 0.5, 0.0, -1.0, 0.0, 0.0, -2.0f32];
        data.extend(positions.iter().map(|&p| encode_float(p)));
        data.extend([0.0, 1.0, 0.0f32].repeat(4).iter().map(|&n| encode_float(n)));
        wrap_arg(&data)
    }

    fn gradient() -> Vec<i32> {
        concat_args(vec![&[MIX_COLOR], &encode_color(BROWN), &encode_color(GREEN), &concat_args(vec![&[2], &[0]])])
    }

    fn run(input: &[i32], color: &[i32]) -> Vec<i32> {
        run_mode(input, color, 0)
    }

    fn run_mode(input: &[i32], color: &[i32], mode: i32) -> Vec<i32> {
        let _turn = STATE.lock().unwrap_or_else(|e| e.into_inner());
        unsafe { __nodarium_execute_inner(&[input, color, &[1], &[mode]]).words() }.to_vec()
    }

    #[test]
    fn a_path_gets_a_color_at_every_point() {
        let stems = stems(2, 3);
        let out = run(&stems, &encode_color(GREEN));
        let items = split_args(&out);
        assert_eq!(items.len(), 2);
        for (item, before) in items.iter().zip(split_args(&stems)) {
            assert!(is_path(item));
            assert_eq!(item[2], COLORED_PATH);
            let (path, plain) = (wrap_path(item), wrap_path(before));
            assert_eq!(path.points, plain.points);
            assert_eq!(path.link, plain.link);
            assert_eq!(path.colors, &[opaque(GREEN); 3]);
        }
    }

    #[test]
    fn a_gradient_goes_from_the_base_to_the_tip() {
        let out = run(&stems(1, 3), &gradient());
        let path = wrap_path(split_args(&out)[0]);
        assert_eq!(path.colors, &[opaque(BROWN), opaque(mix_colors(BROWN, GREEN, 0.5)), opaque(GREEN)]);

        // the extruded rings take the colors of their points
        let mut geometry = extrude_path(path, 4);
        let data = wrap_geometry_data(&mut geometry);
        assert_eq!(data.colors.len(), 3 * 4 + 4 + 1);
        assert_eq!(&data.colors[..4], &[opaque(BROWN); 4]);
        assert_eq!(&data.colors[4..8], &[opaque(mix_colors(BROWN, GREEN, 0.5)); 4]);
        assert!(data.colors[8..].iter().all(|&c| c == opaque(GREEN)));
    }

    #[test]
    fn only_the_deepest_paths_and_geometry_are_colored() {
        let stems = stems(1, 3);
        let mut deeper = split_args(&stems)[0].to_vec();
        deeper[3] = 2;
        let input = concat_args(vec![split_args(&stems)[0], &deeper, &leaf()]);
        let out = run(&input, &encode_color(GREEN));
        let items = split_args(&out);
        assert_eq!(items[0], split_args(&stems)[0]);
        assert_eq!(items[1][2], COLORED_PATH);
        let mut leaf = items[2].to_vec();
        assert_eq!(wrap_geometry_data(&mut leaf).colors, &[opaque(GREEN); 4]);
    }

    #[test]
    fn a_geometry_is_colored_from_its_base_to_its_tip_and_across() {
        let mut out = run(&leaf(), &gradient());
        // a single geometry comes back as one
        assert_eq!(out.len(), leaf().len() + 4);
        let colors = wrap_geometry_data(&mut out).colors.to_vec();
        assert_eq!(colors, vec![opaque(BROWN), opaque(mix_colors(BROWN, GREEN, 0.5)), opaque(mix_colors(BROWN, GREEN, 0.5)), opaque(GREEN)]);

        let across = concat_args(vec![&[MIX_COLOR], &encode_color(BROWN), &encode_color(GREEN), &concat_args(vec![&[2], &[1]])]);
        let mut out = run(&leaf(), &across);
        let colors = wrap_geometry_data(&mut out).colors.to_vec();
        assert_eq!(colors, vec![opaque(BROWN), opaque(GREEN), opaque(GREEN), opaque(BROWN)]);
    }

    #[test]
    fn a_color_that_reads_only_the_path_is_one_color_along_each_path() {
        let position = concat_args(vec![&[MIX_COLOR], &encode_color(BROWN), &encode_color(GREEN), &concat_args(vec![&[5], &[0]])]);
        let out = run(&stems(3, 4), &position);
        let items = split_args(&out);
        assert_eq!(items.len(), 3);
        for (k, item) in items.iter().enumerate() {
            let expected = opaque(mix_colors(BROWN, GREEN, k as f32 / 2.0));
            assert_eq!(wrap_path(item).colors, &[expected; 4]);
        }
    }

    #[test]
    fn nothing_connected_gives_nothing() {
        assert_eq!(run(&[0, 1, 1, 1], &encode_color(GREEN)), vec![0, 1, 1, 1]);
    }

    /// A plate of a Myzel node, three groups made by two nodes
    fn plate() -> Mesh {
        Mesh {
            faces: vec![0, 1, 2],
            positions: vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0],
            normals: vec![0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0],
            colors: Vec::new(),
            groups: vec![0, 1, 1],
            creators: vec![21, 22],
            paths: Vec::new(),
        }
    }

    #[test]
    fn a_geometry_with_groups_keeps_them() {
        let mesh = Mesh::decode(&run(&plate().encode(), &encode_color(BROWN)));
        assert_eq!(mesh.colors, vec![opaque(BROWN); 3]);
        assert_eq!(Mesh { colors: Vec::new(), ..mesh }, plate());
        // colors that were there are replaced
        let before = Mesh { colors: vec![NO_COLOR, opaque(GREEN), NO_COLOR], ..plate() };
        assert_eq!(Mesh::decode(&run(&before.encode(), &encode_color(BROWN))).colors, vec![opaque(BROWN); 3]);
        // and a gradient keeps them too
        let mesh = Mesh::decode(&run(&plate().encode(), &gradient()));
        assert_eq!((mesh.groups, mesh.creators), (plate().groups, plate().creators));
    }

    #[test]
    fn a_color_that_reads_no_place_is_the_one_of_every_vertex() {
        let half = concat_args(vec![&[MIX_COLOR], &encode_color(BROWN), &encode_color(GREEN), &[encode_float(0.5)]]);
        let mut out = run(&leaf(), &half);
        assert_eq!(wrap_geometry_data(&mut out).colors, &[opaque(mix_colors(BROWN, GREEN, 0.5)); 4]);
        let mut out = run(&leaf(), &encode_color(GREEN));
        assert_eq!(out.len(), leaf().len() + 4);
        assert_eq!(wrap_geometry_data(&mut out).colors, &[opaque(GREEN); 4]);
    }

    /// Two paths and, on each, two leaves placed by the node 9, after a leaf of node 3
    fn heads() -> (Vec<i32>, Vec<i32>) {
        let mut paths = create_multiple_paths(2, 3, 1, 1);
        let ids: Vec<i32> = wrap_multiple_paths(&mut paths).iter().map(|p| p.link.id).collect();
        let mut identity = [0.0f32; 16];
        for i in 0..4 {
            identity[i * 5] = 1.0;
        }
        let leaf = leaf();
        let placed = encode_instances(&leaf, &[identity; 4], &[ids[0], ids[0], ids[1], ids[1]], 9);
        let before = encode_instances(&leaf, &[identity; 1], &[ids[0]], 3);
        let each = split_args(&paths);
        (concat_args(vec![&before, each[0], each[1], &placed]), before)
    }

    fn colors_of(item: &[i32]) -> Vec<u32> {
        let mut item = item.to_vec();
        wrap_instance_data(&mut item).colors.to_vec()
    }

    fn items(out: &[i32]) -> Vec<Vec<i32>> {
        split_args(out).iter().map(|i| i.to_vec()).collect()
    }

    #[test]
    fn an_instance_gets_the_color_of_the_path_it_sits_on() {
        let (input, before) = heads();
        let by_position = concat_args(vec![&[MIX_COLOR], &encode_color(BROWN), &encode_color(GREEN), &concat_args(vec![&[5], &[0]])]);
        let out = items(&run(&input, &by_position));
        // the instances of the earlier node pass, the last node's instances split in two
        assert_eq!(out.len(), 5);
        assert_eq!(out[0], before);
        assert_eq!(wrap_path(&out[1]).points, wrap_path(split_args(&input)[1]).points);
        let (first, second) = (&out[3], &out[4]);
        assert_eq!(colors_of(first), vec![opaque(BROWN); 4]);
        assert_eq!(colors_of(second), vec![opaque(GREEN); 4]);
        assert_eq!(first[5], 2);
        assert_eq!(second[5], 2);
        assert_eq!(first[6], 9);
    }

    #[test]
    fn an_instance_color_that_reads_alpha_shades_every_leaf_and_a_random_per_instance_tints_each() {
        let (input, _) = heads();
        let out = items(&run(&input, &gradient()));
        // the same gradient on every leaf, so they all share one geometry
        assert_eq!(out.len(), 4);
        assert_eq!(colors_of(&out[3]), vec![opaque(BROWN), opaque(mix_colors(BROWN, GREEN, 0.5)), opaque(mix_colors(BROWN, GREEN, 0.5)), opaque(GREEN)]);
        assert_eq!(out[3][5], 4);

        let per_instance = concat_args(vec![&[1], &[encode_float(0.0)], &[encode_float(1.0)], &[7], &[1], &[0], &[0], &[0], &[1]]);
        let tint = concat_args(vec![&[MIX_COLOR], &encode_color(BROWN), &encode_color(GREEN), &per_instance]);
        let out = items(&run(&input, &tint));
        let colors: Vec<u32> = out[3..].iter().map(|item| colors_of(item)[0]).collect();
        let leaves: usize = out[3..].iter().map(|item| item[5] as usize).sum();
        assert_eq!(leaves, 4);
        assert!(out.len() > 4 && colors.windows(2).all(|w| w[0] != w[1]));
    }

    #[test]
    fn another_seed_of_a_random_gives_other_colors_to_the_instances() {
        let (input, _) = heads();
        let colors = |seed: i32, option: i32| {
            let random = concat_args(vec![&[1], &[encode_float(0.0)], &[encode_float(1.0)], &[seed], &[1], &[option], &[0], &[0], &[option ^ 1]]);
            let color = concat_args(vec![&[MIX_COLOR], &encode_color(BROWN), &encode_color(GREEN), &random]);
            items(&run(&input, &color)).iter().skip(3).flat_map(|item| colors_of(item)).collect::<Vec<u32>>()
        };
        for per_path in [1, 0] {
            assert_ne!(colors(7, per_path), colors(8, per_path));
            assert_eq!(colors(7, per_path), colors(7, per_path));
        }
    }

    /// One path of five points straight up from 0 to 4 in y, grown by `grown`
    fn upright(grown: f32) -> (Vec<i32>, i32) {
        let mut path = create_multiple_paths(1, 5, 1, 1);
        for data in wrap_multiple_paths(&mut path) {
            for i in 0..5 {
                data.points[i * 4..i * 4 + 4].copy_from_slice(&[0.0, i as f32, 0.0, 0.1]);
            }
        }
        let mut item = split_args(&path)[0].to_vec();
        let link = path_link(&item);
        set_path_link(&mut item, PathLink { grown, ..link });
        (item, link.id)
    }

    fn at(y: f32) -> [f32; 16] {
        let mut m = [0.0f32; 16];
        for i in 0..4 {
            m[i * 5] = 1.0;
        }
        m[13] = y;
        m
    }

    /// The color of every instance of the output by its height
    fn by_height(out: &[i32]) -> Vec<(f32, u32)> {
        let mut found = Vec::new();
        for item in items(out).iter().filter(|i| i[2] == 2) {
            let mut item = item.clone();
            let data = wrap_instance_data(&mut item);
            for k in 0..data.instance_amount {
                found.push((data.instances[k * 16 + 13], data.colors[0]));
            }
        }
        found.sort_by(|a, b| a.0.total_cmp(&b.0));
        found
    }

    fn list(path: &[i32], placed: &[&[i32]]) -> Vec<i32> {
        let mut all = vec![path];
        all.extend(placed);
        concat_args(all)
    }

    #[test]
    fn the_age_of_an_instance_is_read_where_it_sits_on_a_path_that_has_not_grown_up() {
        let (path, id) = upright(0.5);
        let placed = encode_instances(&leaf(), &[at(1.0), at(3.0)], &[id, id], 9);
        let by_age = concat_args(vec![&[MIX_COLOR], &encode_color(BROWN), &encode_color(GREEN), &concat_args(vec![&[5], &[7]])]);
        let colors = by_height(&run(&list(&path, &[&placed]), &by_age));
        // a quarter and three quarters up the path, which is half of its full length: alpha 0.125 and 0.375
        assert_eq!(colors.len(), 2);
        assert_eq!(colors[0].1, opaque(mix_colors(BROWN, GREEN, 0.5 - 0.125)));
        assert_eq!(colors[1].1, opaque(mix_colors(BROWN, GREEN, 0.5 - 0.375)));
    }

    #[test]
    fn the_instances_of_a_joined_geometry_are_numbered_along_the_path_like_one_geometry_is() {
        let (path, id) = upright(1.0);
        let other = run(&leaf(), &gradient());
        let per_instance = concat_args(vec![&[1], &[encode_float(0.0)], &[encode_float(1.0)], &[7], &[1], &[0], &[0], &[0], &[1]]);
        let tint = concat_args(vec![&[MIX_COLOR], &encode_color(BROWN), &encode_color(GREEN), &per_instance]);
        let one = encode_instances(&leaf(), &[at(1.0), at(2.0), at(3.0)], &[id; 3], 9);
        let first = encode_instances(&leaf(), &[at(1.0), at(3.0)], &[id; 2], 9);
        let second = encode_instances(&other, &[at(2.0)], &[id], 9);
        let single = by_height(&run(&list(&path, &[&one]), &tint));
        let joined = by_height(&run(&list(&path, &[&first, &second]), &tint));
        assert_eq!(single, joined);
        assert!(single[0].1 != single[1].1 && single[1].1 != single[2].1);
    }

    #[test]
    fn a_plain_geometry_after_instances_reads_no_path_and_no_instance() {
        let (path, id) = upright(0.5);
        let placed = encode_instances(&leaf(), &[at(1.0)], &[id], 9);
        let by_age = concat_args(vec![&[MIX_COLOR], &encode_color(BROWN), &encode_color(GREEN), &concat_args(vec![&[5], &[7]])]);
        let out = items(&run(&list(&path, &[&placed, &leaf()]), &by_age));
        let mut plain = out.last().unwrap().clone();
        let mut alone = run(&leaf(), &by_age);
        assert_eq!(wrap_geometry_data(&mut plain).colors, wrap_geometry_data(&mut alone).colors);
    }

    #[test]
    fn a_plain_color_colors_the_shared_geometry_of_the_last_instance_node_once() {
        let (input, before) = heads();
        let out = items(&run(&input, &encode_color(GREEN)));
        assert_eq!(out.len(), 4);
        assert_eq!(out[0], before);
        assert_eq!(colors_of(&out[3]), vec![opaque(GREEN); 4]);
        assert_eq!(out[3][5], 4);
        let mut path_ids = out[3].clone();
        assert_eq!(wrap_instance_data(&mut path_ids).path_ids.len(), 4);
    }

    #[test]
    fn multiply_keeps_the_color_there_was() {
        let colored = run(&leaf(), &gradient());
        let tint = encode_color([128, 255, 128]);
        let mut out = run_mode(&colored, &tint, 1);
        let half = |c: [u8; 3]| [c[0] / 2, c[1], c[2] / 2];
        let expected: Vec<u32> = [BROWN, mix_colors(BROWN, GREEN, 0.5), mix_colors(BROWN, GREEN, 0.5), GREEN].iter().map(|&c| opaque(half(c))).collect();
        let got = wrap_geometry_data(&mut out).colors.to_vec();
        for (g, e) in got.iter().zip(&expected) {
            for shift in [0, 8, 16] {
                assert!(((g >> shift & 0xff) as i32 - (e >> shift & 0xff) as i32).abs() <= 1);
            }
        }
        // no color there gives the color as it is
        let mut out = run_mode(&leaf(), &tint, 1);
        assert_eq!(wrap_geometry_data(&mut out).colors, &[opaque([128, 255, 128]); 4]);
    }

    /// A geometry larger than a page, so the host's buffer of it is in the arena
    fn large(colors: bool) -> Mesh {
        let v = 3000;
        Mesh {
            faces: (0..v as u32 - 2).flat_map(|i| [i, i + 1, i + 2]).collect(),
            positions: (0..v * 3).map(|i| i as f32 * 0.25).collect(),
            normals: [0.0, 0.0, 1.0].repeat(v),
            colors: if colors { (0..v as u32).collect() } else { Vec::new() },
            groups: (0..v as u32).map(|i| i % 3).collect(),
            creators: vec![1, 2, 3],
            paths: Vec::new(),
        }
    }

    /// What the host does: allocates a buffer and writes `words` into it
    fn host_input(words: &[i32]) -> &'static [i32] {
        let ptr = abi::alloc(words.len() * 4);
        unsafe {
            std::ptr::copy_nonoverlapping(words.as_ptr(), ptr, words.len());
            std::slice::from_raw_parts(ptr, words.len())
        }
    }

    #[test]
    fn a_geometry_the_host_copied_in_is_painted_where_it_is() {
        let _turn = STATE.lock().unwrap_or_else(|e| e.into_inner());
        abi::use_arena();
        let white = [240, 236, 228];
        for colors in [false, true] {
            abi::reset();
            let mesh = large(colors).encode();
            let input = host_input(&mesh);
            let color = host_input(&encode_color(white));
            let painted = __nodarium_execute_inner(&[input, color, &[1], &[0]]);
            assert!(matches!(painted, Output::InPlace(_)));
            let words = unsafe { painted.words() };
            assert_eq!(words.as_ptr(), input.as_ptr());
            assert_eq!(words, Mesh { colors: vec![opaque(white); 3000], ..large(false) }.encode());
            abi::store_result(painted);
        }
        abi::reset();
    }

    #[test]
    fn a_result_passed_back_in_is_painted_into_a_new_geometry() {
        let _turn = STATE.lock().unwrap_or_else(|e| e.into_inner());
        abi::use_arena();
        abi::reset();
        let input = host_input(&large(false).encode());
        let Output::InPlace(first) = __nodarium_execute_inner(&[input, &encode_color([1, 2, 3]), &[1], &[0]]) else {
            panic!("the input wasn't painted in place");
        };
        abi::store_result(Output::from(first));
        let before = unsafe { first.words() }.to_vec();
        // other nodes may still read the first result
        let second = __nodarium_execute_inner(&[unsafe { first.words() }, &encode_color([4, 5, 6]), &[1], &[0]]);
        assert_ne!(unsafe { second.words() }.as_ptr(), unsafe { first.words() }.as_ptr());
        assert_eq!(unsafe { first.words() }, before);
        assert_eq!(Mesh::decode(unsafe { second.words() }).colors, vec![opaque([4, 5, 6]); 3000]);
        abi::reset();
    }
}
