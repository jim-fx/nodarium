use super::*;
use nodarium_utils::{
    concat_args, encode_float,
    geometry::{
        create_geometry_data, create_multiple_paths, create_path, encode_instances, wrap_instance_data,
        wrap_multiple_paths, geometry_path_id, set_geometry_path_id, with_geometry_colors,
        wrap_geometry_data,
    },
    split_args,
};
use std::f32::consts::PI;

const BEND: i32 = 0;
const CURL: i32 = 1;
const TWIST: i32 = 2;
const RIPPLE: i32 = 3;

/// A flat strip facing +y, `columns` vertices across from -`half` to `half` and `rows` along from
/// its base at the origin to -`length`
fn strip(columns: usize, rows: usize, half: f32, length: f32) -> Vec<i32> {
    let faces = (columns - 1) * (rows - 1) * 2;
    let mut geometry = create_geometry_data(columns * rows, faces);
    let data = wrap_geometry_data(&mut geometry);
    for i in 0..rows {
        for j in 0..columns {
            let v = i * columns + j;
            let x = -half + 2.0 * half * j as f32 / (columns - 1) as f32;
            let z = -length * i as f32 / (rows - 1) as f32;
            data.positions[v * 3..v * 3 + 3].copy_from_slice(&[x, 0.0, z]);
            data.normals[v * 3..v * 3 + 3].copy_from_slice(&[0.0, 1.0, 0.0]);
        }
    }
    let mut f = 0;
    for i in 0..rows - 1 {
        for j in 0..columns - 1 {
            let a = (i * columns + j) as i32;
            let (right, next) = (a + 1, a + columns as i32);
            data.faces[f * 3..f * 3 + 6].copy_from_slice(&[a, right, next, right, next + 1, next]);
            f += 2;
        }
    }
    geometry
}

fn run(input: &[i32], mode: i32, amount: &[i32]) -> Vec<i32> {
    __nodarium_execute_inner(&[input, &[mode], amount, &[encode_float(6.0)]])
}

fn vertices(geometry: &[i32]) -> (Vec<Vec3>, Vec<Vec3>) {
    let mut geometry = geometry.to_vec();
    let data = wrap_geometry_data(&mut geometry);
    let read = |s: &[f32]| s.chunks_exact(3).map(Vec3::from_slice).collect();
    (read(data.positions), read(data.normals))
}

/// An amount of `turns` turns, in radians
fn plain(turns: f32) -> Vec<i32> {
    vec![encode_float(turns * std::f32::consts::TAU)]
}

fn alpha(field: i32) -> Vec<i32> {
    concat_args(vec![&[2], &[field]])
}

/// A curve of `value` from 0 to `top` turns, 0 up to `from` and `top` beyond `to`
fn ramp(value: &[i32], from: f32, to: f32, top: f32) -> Vec<i32> {
    let points = [0.0, 0.0, from, 0.0, to, 1.0, 1.0, 1.0].map(encode_float);
    let (bottom, top) = ([encode_float(0.0)], [encode_float(top * std::f32::consts::TAU)]);
    let mut parts: Vec<&[i32]> = vec![&[3], value, &bottom, &top];
    parts.extend(points.iter().map(std::slice::from_ref));
    concat_args(parts)
}

fn close(a: Vec3, b: Vec3, tolerance: f32) -> bool {
    a.distance(b) < tolerance
}

#[test]
fn no_amount_changes_nothing() {
    let input = strip(5, 9, 0.5, 1.0);
    for mode in [BEND, CURL, TWIST, RIPPLE] {
        assert_eq!(run(&input, mode, &plain(0.0)), input);
    }
}

#[test]
fn a_quarter_bend_turns_the_tip_up_by_a_right_angle() {
    let input = strip(3, 41, 0.1, 1.0);
    let (positions, normals) = vertices(&run(&input, BEND, &plain(0.25)));
    // a quarter of a circle as long as the strip
    let radius = 2.0 / PI;
    let tip = 40 * 3 + 1;
    assert!(close(positions[tip], Vec3::new(0.0, radius, -radius), 1e-3), "{:?}", positions[tip]);
    // the normal of the last vertex is the one of the last row of faces, half a step back
    assert!(close(normals[tip], Vec3::Z, 3e-2), "{:?}", normals[tip]);
    assert!(close(positions[1], Vec3::ZERO, 1e-6));

    // the midrib keeps its length
    let midrib: f32 = (0..40).map(|i| positions[i * 3 + 1].distance(positions[(i + 1) * 3 + 1])).sum();
    assert!((midrib - 1.0).abs() < 1e-3, "{}", midrib);
    // and the width stays across
    for i in 0..41 {
        assert!((positions[i * 3].x + 0.1).abs() < 1e-6 && (positions[i * 3 + 2].x - 0.1).abs() < 1e-6);
    }
}

#[test]
fn a_bend_goes_past_a_right_angle_and_down_with_a_negative_amount() {
    let input = strip(3, 41, 0.1, 1.0);
    let (positions, _) = vertices(&run(&input, BEND, &plain(0.4)));
    let tip = positions[40 * 3 + 1];
    // past upright, the tip leans back towards the base
    assert!(tip.y > 0.3 && tip.z > -0.4, "{:?}", tip);

    let (positions, normals) = vertices(&run(&input, BEND, &plain(-0.25)));
    let radius = 2.0 / PI;
    assert!(close(positions[40 * 3 + 1], Vec3::new(0.0, -radius, -radius), 1e-3));
    assert!(close(normals[40 * 3 + 1], -Vec3::Z, 3e-2));
}

#[test]
fn a_curve_of_alpha_bends_only_where_it_is_more_than_0() {
    let input = strip(3, 41, 0.1, 1.0);
    let (before, _) = vertices(&input);
    let (after, _) = vertices(&run(&input, BEND, &ramp(&alpha(0), 0.5, 0.6, 1.0)));
    for (i, (a, b)) in before.iter().zip(&after).enumerate() {
        if a.z >= -0.5 {
            assert!(close(*a, *b, 1e-5), "{}: {:?} -> {:?}", i, a, b);
        }
    }
    assert!(after[40 * 3 + 1].y > 0.1);
}

#[test]
fn a_half_curl_rolls_both_halves_into_a_tube() {
    let input = strip(41, 5, 1.0, 1.0);
    let (positions, normals) = vertices(&run(&input, CURL, &plain(0.5)));
    // each half becomes half a circle, its edge meets the other one above the middle
    let radius = 1.0 / PI;
    for row in 0..5 {
        let z = -(row as f32) / 4.0;
        let (left, middle, right) = (positions[row * 41], positions[row * 41 + 20], positions[row * 41 + 40]);
        assert!(close(left, Vec3::new(0.0, 2.0 * radius, z), 2e-3), "{:?}", left);
        assert!(close(right, Vec3::new(0.0, 2.0 * radius, z), 2e-3), "{:?}", right);
        assert!(close(middle, Vec3::new(0.0, 0.0, z), 1e-6));
        // the quarter is at the side of the tube
        let quarter = positions[row * 41 + 30];
        assert!(close(quarter, Vec3::new(radius, radius, z), 2e-3), "{:?}", quarter);
        assert!(close(normals[row * 41 + 30], -Vec3::X, 3e-2), "{:?}", normals[row * 41 + 30]);
    }
}

#[test]
fn a_negative_curl_rolls_down() {
    let input = strip(41, 5, 1.0, 1.0);
    let (positions, _) = vertices(&run(&input, CURL, &plain(-0.25)));
    let edge = positions[40];
    assert!(edge.y < -0.3 && edge.x > 0.3, "{:?}", edge);
    assert!(positions[0].y < -0.3 && positions[0].x < -0.3);
}

#[test]
fn a_curve_of_across_rolls_only_the_margin() {
    let input = strip(41, 5, 1.0, 1.0);
    let (before, _) = vertices(&input);
    let (after, _) = vertices(&run(&input, CURL, &ramp(&alpha(1), 0.7, 0.8, 3.0)));
    for (a, b) in before.iter().zip(&after) {
        if a.x.abs() <= 0.7 {
            assert!(close(*a, *b, 1e-5), "{:?} -> {:?}", a, b);
        }
    }
    // the margin rolled most of a turn, back under itself
    let edge = after[40];
    assert!(edge.y > 0.05 && edge.x < 0.95, "{:?}", edge);
}

#[test]
fn a_curl_shaped_by_alpha_rolls_the_tip_more_than_the_base() {
    let input = strip(21, 9, 1.0, 1.0);
    let (after, _) = vertices(&run(&input, CURL, &ramp(&alpha(0), 0.0, 1.0, 0.25)));
    let edge = |row: usize| after[row * 21 + 20];
    assert!(edge(0).y.abs() < 1e-5);
    assert!(edge(4).y > 0.05 && edge(8).y > edge(4).y, "{:?} {:?}", edge(4), edge(8));
}

#[test]
fn a_quarter_twist_turns_the_tip_upright() {
    let input = strip(3, 41, 0.5, 1.0);
    let (positions, normals) = vertices(&run(&input, TWIST, &plain(0.25)));
    assert!(close(positions[0], Vec3::new(-0.5, 0.0, 0.0), 1e-6));
    let tip = 40 * 3;
    assert!(close(positions[tip + 2], Vec3::new(0.0, 0.5, -1.0), 1e-4), "{:?}", positions[tip + 2]);
    assert!(close(positions[tip], Vec3::new(0.0, -0.5, -1.0), 1e-4));
    // halfway it turned by half as much
    let half = 20 * 3 + 2;
    let eighth = Vec2::from_angle(PI / 4.0) * 0.5;
    assert!(close(positions[half], Vec3::new(eighth.x, eighth.y, -0.5), 1e-4), "{:?}", positions[half]);
    // the middle faces sideways at the tip, tilted towards the base by the faces next to it,
    // which lean with the helix
    let n = normals[tip + 1];
    assert!(n.x < -0.95 && n.y.abs() < 0.02 && n.z > 0.1, "{:?}", n);
    assert!(normals.iter().all(|n| (n.length() - 1.0).abs() < 1e-4));
}

#[test]
fn a_curve_of_alpha_twists_only_the_end() {
    let input = strip(3, 41, 0.5, 1.0);
    let (before, _) = vertices(&input);
    let (after, _) = vertices(&run(&input, TWIST, &ramp(&alpha(0), 0.5, 0.6, 1.0)));
    for (a, b) in before.iter().zip(&after) {
        if a.z >= -0.5 {
            assert!(close(*a, *b, 1e-5), "{:?} -> {:?}", a, b);
        }
    }
    assert!(after[40 * 3 + 2].y.abs() > 0.1, "{:?}", after[40 * 3 + 2]);
}

#[test]
fn colors_faces_and_the_path_id_are_kept() {
    let mut input = strip(5, 9, 0.5, 1.0);
    set_geometry_path_id(&mut input, 1234);
    let colors: Vec<u32> = (0..45).map(|i| 0xff00_0000 | i).collect();
    let input = with_geometry_colors(&input, &colors);
    for mode in [BEND, CURL, TWIST] {
        let mut out = run(&input, mode, &plain(0.3));
        assert_eq!(out.len(), input.len());
        assert_eq!(geometry_path_id(&out), 1234);
        let mut before = input.clone();
        let (a, b) = (wrap_geometry_data(&mut before), wrap_geometry_data(&mut out));
        assert_eq!(a.colors, b.colors);
        assert_eq!(a.faces, b.faces);
        assert_ne!(a.positions, b.positions);
    }
}

#[test]
fn every_geometry_of_a_list_is_deformed_and_paths_pass() {
    let (a, b) = (strip(3, 5, 0.2, 1.0), strip(3, 9, 0.1, 0.5));
    let path = create_path(4, 1);
    let input = concat_args(vec![&a, &path, &b]);
    let out = run(&input, BEND, &plain(0.25));
    let items = split_args(&out);
    assert_eq!(items.len(), 3);
    assert_eq!(items[0], run(&a, BEND, &plain(0.25)).as_slice());
    assert_eq!(items[1], path.as_slice());
    assert_eq!(items[2], run(&b, BEND, &plain(0.25)).as_slice());

    // the shorter one bends as far, it is a quarter circle as well
    let (positions, _) = vertices(items[2]);
    let radius = 0.5 * 2.0 / PI;
    assert!(close(positions[8 * 3 + 1], Vec3::new(0.0, radius, -radius), 1e-3));
}

#[test]
fn a_geometry_that_does_not_reach_along_the_axis_stays() {
    let mut input = strip(3, 3, 0.5, 1.0);
    let data = wrap_geometry_data(&mut input);
    for p in data.positions.chunks_exact_mut(3) {
        p[2] = -p[2];
    }
    for mode in [BEND, CURL, TWIST] {
        assert_eq!(run(&input, mode, &plain(0.5)), input);
    }
}

#[test]
fn a_curl_keeps_the_height_of_a_bent_geometry() {
    let flat = strip(21, 9, 1.0, 1.0);
    let mut bent = flat.clone();
    let data = wrap_geometry_data(&mut bent);
    for p in data.positions.chunks_exact_mut(3) {
        p[1] = -0.6 * p[2] * p[2];
    }
    let (heights, _) = vertices(&bent);
    let (rolled, _) = vertices(&run(&flat, CURL, &plain(0.5)));
    let (both, _) = vertices(&run(&bent, CURL, &plain(0.5)));
    for ((r, b), h) in rolled.iter().zip(&both).zip(&heights) {
        assert!(close(*b, *r + Vec3::Y * h.y, 1e-5), "{:?} vs {:?}", b, r);
    }
}

#[test]
fn nothing_connected_gives_nothing() {
    assert_eq!(run(&[0, 1, 1, 1], BEND, &plain(0.5)), vec![0, 1, 1, 1]);
}

/// Two paths and, on each, two instances of `shape` placed by the node 9, after instances of node 3
fn heads(shape: &[i32]) -> (Vec<i32>, Vec<i32>, Vec<i32>) {
    let mut paths = create_multiple_paths(2, 3, 1, 1);
    let ids: Vec<i32> = wrap_multiple_paths(&mut paths).iter().map(|p| p.link.id).collect();
    assert_ne!(ids[0], ids[1]);
    let mut identity = [0.0f32; 16];
    for i in 0..4 {
        identity[i * 5] = 1.0;
    }
    let placed = encode_instances(shape, &[identity; 4], &[ids[0], ids[0], ids[1], ids[1]], 9);
    let before = encode_instances(shape, &[identity; 1], &[ids[0]], 3);
    let each = split_args(&paths);
    let input = concat_args(vec![&before, each[0], each[1], &placed]);
    (input, placed, before)
}

fn instances_of(item: &[i32]) -> (Vec<i32>, Vec<i32>) {
    let mut item = item.to_vec();
    let data = wrap_instance_data(&mut item);
    (data.path_ids.to_vec(), data.positions.iter().map(|p| p.to_bits() as i32).collect())
}

#[test]
fn an_amount_of_the_path_bends_every_instance_by_the_path_it_sits_on() {
    let shape = strip(3, 5, 0.2, 1.0);
    let (input, placed, before) = heads(&shape);
    // the position of the path among the paths, a quarter turn for the last one
    let position = concat_args(vec![&[5], &[0]]);
    let amount = concat_args(vec![&[0], &[2], &position, &plain(0.25)]);
    let out = split_args(&run(&input, BEND, &amount)).iter().map(|i| i.to_vec()).collect::<Vec<_>>();

    // what an earlier node placed and the paths stay, the last node's instances split in two
    assert_eq!(out.len(), 5);
    assert_eq!(out[0], before);
    let (flat, bent) = (&out[3], &out[4]);
    assert_eq!(instances_of(flat).0.len(), 2);
    assert_eq!(instances_of(bent).0.len(), 2);
    assert_ne!(instances_of(flat).0, instances_of(bent).0);
    for (a, b) in instances_of(flat).1.iter().zip(instances_of(&placed).1) {
        assert!((f32::from_bits(*a as u32) - f32::from_bits(b as u32)).abs() < 1e-5);
    }
    let expected = encode_instances(&run(&shape, BEND, &plain(0.25)), &[[0.0; 16]; 2], &[0, 0], 9);
    assert_eq!(instances_of(bent).1, instances_of(&expected).1);
}

#[test]
fn a_plain_amount_bends_the_shared_geometry_of_the_last_instance_node_once() {
    let shape = strip(3, 5, 0.2, 1.0);
    let (input, placed, before) = heads(&shape);
    let out: Vec<Vec<i32>> = split_args(&run(&input, BEND, &plain(0.25))).iter().map(|i| i.to_vec()).collect();
    assert_eq!(out.len(), 4);
    assert_eq!(out[0], before);
    let (path_ids, positions) = instances_of(&out[3]);
    assert_eq!(path_ids, instances_of(&placed).0);
    assert_ne!(positions, instances_of(&placed).1);
}

#[test]
fn instances_on_a_shallower_path_are_ranked_among_the_levels_instance_ranked() {
    let shape = strip(3, 5, 0.2, 1.0);
    let mut shallow = create_multiple_paths(2, 3, 1, 1);
    let ids: Vec<i32> = wrap_multiple_paths(&mut shallow).iter().map(|p| p.link.id).collect();
    let deep = create_multiple_paths(1, 3, 2, 2);
    let each = [split_args(&shallow)[0].to_vec(), split_args(&shallow)[1].to_vec(), split_args(&deep)[0].to_vec()];
    let mut identity = [0.0f32; 16];
    for i in 0..4 {
        identity[i * 5] = 1.0;
    }
    let placed = encode_instances(&shape, &[identity; 2], &[ids[0], ids[1]], 9);
    let input = concat_args(vec![&each[0], &each[1], &each[2], &placed]);
    let position = concat_args(vec![&[5], &[0]]);
    let amount = concat_args(vec![&[0], &[2], &position, &plain(0.25)]);
    let out: Vec<Vec<i32>> = split_args(&run(&input, BEND, &amount)).iter().map(|i| i.to_vec()).collect();
    // the three paths rank 0, 0.5 and 1, the instance of the second path reads 0.5
    assert_eq!(out.len(), 5);
    let expected = run(&shape, BEND, &plain(0.125));
    let (_, bent) = instances_of(&out[4]);
    let (_, reference) = instances_of(&encode_instances(&expected, &[identity], &[0], 9));
    assert_eq!(bent, reference);
}

fn ripple(input: &[i32], amount: &[i32], waves: f32) -> Vec<i32> {
    __nodarium_execute_inner(&[input, &[RIPPLE], amount, &[encode_float(waves)]])
}

fn lift(amount: f32) -> Vec<i32> {
    vec![encode_float(amount)]
}

#[test]
fn a_ripple_leaves_the_middle_and_a_curve_of_across_lifts_the_edge_most() {
    let input = strip(9, 65, 0.5, 1.0);
    let (before, _) = vertices(&input);
    let amount = ramp(&alpha(1), 0.0, 1.0, 0.1 / std::f32::consts::TAU);
    let (after, _) = vertices(&ripple(&input, &amount, 4.0));
    let height = |column: usize| (0..65).map(|row| after[row * 9 + column].y.abs()).fold(0.0f32, f32::max);
    assert!(height(4) < 1e-6, "{}", height(4));
    assert!(height(0) > 0.04 && height(8) > 0.04, "{} {}", height(0), height(8));
    assert!(height(2) > 0.005 && height(2) < height(0) * 0.6, "{} {}", height(2), height(0));
    for (a, b) in before.iter().zip(&after) {
        assert!((a.x - b.x).abs() + (a.z - b.z).abs() < 1e-6, "ripple moves only the height");
    }
}

#[test]
fn a_ripple_changes_its_height_as_many_times_as_it_has_waves() {
    let input = strip(5, 129, 0.5, 1.0);
    for waves in [2.0, 4.0, 7.0] {
        let (after, normals) = vertices(&ripple(&input, &lift(0.3), waves));
        let edge: Vec<f32> = (0..129).map(|row| after[row * 5 + 4].y).filter(|y| y.abs() > 1e-3).collect();
        let changes = edge.windows(2).filter(|w| w[0].signum() != w[1].signum()).count();
        assert_eq!(changes as f32, 2.0 * waves - 1.0, "{} waves", waves);
        assert!(edge.iter().all(|y| y.abs() < 0.151));
        assert!(normals.iter().all(|n| (n.length() - 1.0).abs() < 1e-3));
        // the middle of a ripple with a plain amount is lifted as well, nothing shapes it
        assert!(after[64 * 5 + 2].y.abs() < 0.151);
    }
}

#[test]
fn a_ripple_of_no_amount_or_no_waves_leaves_the_geometry() {
    let input = strip(5, 33, 0.5, 1.0);
    assert_eq!(ripple(&input, &lift(0.0), 5.0), input);
    let (before, _) = vertices(&input);
    let (after, _) = vertices(&ripple(&input, &lift(0.3), 0.0));
    assert_eq!(before, after);
}

#[test]
fn waves_that_grow_towards_the_edge_crowd_the_crests_on_the_margin() {
    let input = strip(9, 129, 0.5, 1.0);
    let rates = ramp(&alpha(1), 0.0, 1.0, 8.0 / std::f32::consts::TAU);
    let out = __nodarium_execute_inner(&[&input, &[RIPPLE], &lift(0.2), &rates]);
    let (after, _) = vertices(&out);
    let changes = |column: usize| {
        let line: Vec<f32> = (0..129).map(|row| after[row * 9 + column].y).filter(|y| y.abs() > 1e-3).collect();
        line.windows(2).filter(|w| w[0].signum() != w[1].signum()).count()
    };
    assert!(changes(8) > 2 * changes(4) && changes(8) >= 13, "{} {}", changes(8), changes(4));
}

#[test]
fn every_instance_ripples_with_the_waves_of_its_own_path() {
    let shape = strip(5, 65, 0.2, 1.0);
    let (input, _, _) = heads(&shape);
    let position = concat_args(vec![&[5], &[0]]);
    // 0 waves on the first path, 4 on the second
    let waves = concat_args(vec![&[0], &[2], &position, &lift(4.0)]);
    let out = __nodarium_execute_inner(&[&input, &[RIPPLE], &lift(0.2), &waves]);
    let out: Vec<Vec<i32>> = split_args(&out).iter().map(|i| i.to_vec()).collect();
    assert_eq!(out.len(), 5);
    let flat = instanced_geometry(&out[3]);
    let rippled = instanced_geometry(&out[4]);
    assert_eq!(flat, shape);
    assert_eq!(rippled, ripple(&shape, &lift(0.2), 4.0));
    assert_ne!(rippled, flat);
}

#[test]
fn two_ripples_with_a_different_count_of_waves_have_their_crests_in_different_places() {
    let input = strip(5, 65, 0.5, 1.0);
    let crest = |waves: f32| {
        let (after, _) = vertices(&ripple(&input, &lift(0.2), waves));
        (0..65).max_by(|&a, &b| after[a * 5 + 4].y.total_cmp(&after[b * 5 + 4].y)).unwrap()
    };
    assert_ne!(crest(3.0), crest(5.0));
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
    let link = nodarium_utils::geometry::path_link(&item);
    nodarium_utils::geometry::set_path_link(&mut item, nodarium_utils::geometry::PathLink { grown, ..link });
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

#[test]
fn the_age_of_an_instance_is_read_where_it_sits_on_a_path_that_has_not_grown_up() {
    let shape = strip(3, 5, 0.2, 1.0);
    let (path, id) = upright(0.5);
    let placed = encode_instances(&shape, &[at(1.0), at(3.0)], &[id, id], 9);
    let age = concat_args(vec![&[5], &[7]]);
    let out: Vec<Vec<i32>> = split_args(&run(&concat_args(vec![&path, &placed]), BEND, &age)).iter().map(|i| i.to_vec()).collect();
    // a quarter and three quarters up a path that is half grown: age 0.5 - 0.125 and 0.5 - 0.375
    assert_eq!(out.len(), 3);
    for (item, age) in out[1..].iter().zip([0.375, 0.125]) {
        let expected = encode_instances(&run(&shape, BEND, &[encode_float(age)]), &[[0.0; 16]], &[0], 9);
        assert_eq!(instances_of(item).1, instances_of(&expected).1);
    }
}

#[test]
fn a_plain_geometry_after_instances_reads_no_path_and_no_instance() {
    let shape = strip(3, 5, 0.2, 1.0);
    let (path, id) = upright(0.5);
    let placed = encode_instances(&shape, &[at(1.0)], &[id], 9);
    let age = concat_args(vec![&[5], &[7]]);
    let out: Vec<Vec<i32>> = split_args(&run(&concat_args(vec![&path, &placed, &shape]), BEND, &age)).iter().map(|i| i.to_vec()).collect();
    assert_eq!(out.last().unwrap(), &run(&shape, BEND, &age));
}

#[test]
fn a_geometry_with_uneven_sides_curls_each_edge_alike() {
    // 0.5 wide left of the middle, 0.25 right of it
    let mut input = strip(5, 9, 0.5, 1.0);
    for p in wrap_geometry_data(&mut input).positions.chunks_exact_mut(3) {
        if p[0] > 0.0 {
            p[0] *= 0.5;
        }
    }
    let edges = |geometry: &[i32]| {
        let (positions, _) = vertices(geometry);
        (positions[20].y / 0.5, positions[24].y / 0.25)
    };
    let (left, right) = edges(&run(&input, CURL, &plain(0.25)));
    assert!(right < left * 0.9, "the narrow edge curls less when both are measured together");

    input[6] |= nodarium_utils::geometry::geometry_flags::SIDES;
    let (left, right) = edges(&run(&input, CURL, &plain(0.25)));
    assert!((left - right).abs() < 1e-4, "{left} {right}");
}
