use nodarium_macros::nodarium_definition_file;
use nodarium_macros::nodarium_execute;
use nodarium_utils::concat_args;

nodarium_definition_file!("src/definition.json");

#[nodarium_execute]
pub fn execute(args: &[&[i32]]) -> Vec<i32> {
    // the points arrive as [0, n + 1, ...points, 1, 1]. They go into the expression
    // one word each, a slice of several words would be read as a nested list
    let points = &args[0][2..args[0].len() - 2];

    // an unconnected value is the plain 0 of its definition, then the curve shapes alpha. Any
    // other single word is a float an app gave the input, read as that constant. A connected
    // constant of exactly 0 can't be told from the field and reads alpha too
    let alpha = concat_args(vec![&[2], &[0]]);
    let value = if args[1] == [0] { &alpha[..] } else { args[1] };
    let mut parts: Vec<&[i32]> = vec![&[3], value, args[2], args[3]];
    parts.extend(points.chunks(1));
    concat_args(parts)
}

#[cfg(test)]
mod tests {
    use super::*;
    use nodarium_utils::{encode_float, Ctx};

    fn read(value: &[i32]) -> f32 {
        let curve = [&[0, 4][..], &[encode_float(0.0), encode_float(0.0)], &[encode_float(1.0), encode_float(1.0)], &[1, 1]].concat();
        let (min, max) = ([encode_float(0.0)], [encode_float(10.0)]);
        let out = __nodarium_execute_inner(&[&curve, value, &min, &max]);
        Ctx::default().float_along(&out, [0.25])[0]
    }

    #[test]
    fn plain_float_on_value_is_that_constant() {
        assert!((read(&[encode_float(0.8)]) - 8.0).abs() < 0.1);
    }

    #[test]
    fn unconnected_value_reads_alpha() {
        assert!((read(&[0]) - 2.5).abs() < 0.1);
    }
}
