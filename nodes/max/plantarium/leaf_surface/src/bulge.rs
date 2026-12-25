use glam::Vec2;

use crate::polygon::Polygon;
use crate::veins::Vein;

/// Edges of the mesh across the space between two veins.
const ACROSS: f32 = 3.0;

/// The space between the veins and the margin, which a bulge raises.
pub struct Between<'a> {
    veins: &'a [Vein],
    margin: Polygon<'a>,
}

impl<'a> Between<'a> {
    pub fn new(veins: &'a [Vein], margin: Polygon<'a>) -> Between<'a> {
        Between { veins, margin }
    }

    /// The distance of `p` to the margin.
    fn margin(&self, p: Vec2) -> f32 {
        self.margin.distance_within(p, f32::MAX)
    }

    /// The distance of `p` to a vein, `None` when it is `limit` or more by its bounds alone.
    fn vein(vein: &Vein, p: Vec2, limit: f32) -> Option<f32> {
        (vein.lower_bound(p) + vein.reach < limit)
            .then(|| vein.segments.iter().map(|s| s.closest(p).1).fold(f32::MAX, f32::min))
    }

    /// The height of the bulge over `p`. A smooth minimum of the distances to the veins and the
    /// margin: 0 on them, in proportion to the space between them, and without a crease halfway,
    /// where the distance to the nearest of them has one. Halfway between two long veins it is
    /// `amount` times the distance between them.
    pub fn height(&self, p: Vec2, amount: f32) -> f32 {
        let mut sum = self.margin(p).max(1e-9).powi(-2);
        for vein in self.veins {
            // a vein this much farther than the smooth minimum so far doesn't move it
            if let Some(d) = Self::vein(vein, p, 32.0 / sum.sqrt()) {
                sum += d.max(1e-9).powi(-2);
            }
        }
        amount * (8.0 / sum).sqrt()
    }

    /// The longest edge at `p` that still shows the bulge: a part of the way between the two
    /// closest of the veins and the margin.
    pub fn edge(&self, p: Vec2) -> f32 {
        let (mut first, mut second) = (self.margin(p), f32::MAX);
        for vein in self.veins {
            let Some(d) = Self::vein(vein, p, second) else {
                continue;
            };
            if d < first {
                (first, second) = (d, first);
            } else if d < second {
                second = d;
            }
        }
        (first + second) / ACROSS
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::veins::Segment;

    fn vein(x: f32) -> Vein {
        let (a, b) = (Vec2::new(x, -50.0), Vec2::new(x, 50.0));
        Vein {
            segments: vec![Segment { a, b, ha: 0.0, hb: 0.0, ra: 1.0, rb: 1.0 }],
            min: a,
            max: b,
            reach: 1.0,
            parent: None,
            path: 0,
        }
    }

    fn square() -> [Vec2; 4] {
        [Vec2::new(-60.0, -60.0), Vec2::new(60.0, -60.0), Vec2::new(60.0, 60.0), Vec2::new(-60.0, 60.0)]
    }

    #[test]
    fn it_rises_between_two_veins_without_a_crease_halfway() {
        let (veins, margin) = ([vein(0.0), vein(4.0)], square());
        let between = Between::new(&veins, Polygon::new(&margin));
        let h = |x: f32| between.height(Vec2::new(x, 0.0), 0.2);
        assert!(h(0.0) < 1e-6 && h(4.0) < 1e-6);
        assert!((h(2.0) - 0.8).abs() < 0.01, "{}", h(2.0));
        for k in 1..20 {
            assert!(h(k as f32 * 0.1) > h((k - 1) as f32 * 0.1), "it falls before the middle at {k}");
        }
        // the slope on both sides of the middle goes to 0, a crease would keep it
        let slope = |x: f32| (h(x + 0.01) - h(x - 0.01)) / 0.02;
        assert!(slope(1.95).abs() < 0.05 && slope(2.05).abs() < 0.05, "{} {}", slope(1.95), slope(2.05));
    }

    #[test]
    fn it_is_in_proportion_to_the_space_between_the_veins_and_fades_at_the_margin() {
        let margin = square();
        let narrow = [vein(0.0), vein(2.0)];
        let wide = [vein(0.0), vein(6.0)];
        let top = |veins: &[Vein], x: f32| Between::new(veins, Polygon::new(&margin)).height(Vec2::new(x, 0.0), 0.2);
        assert!((top(&wide, 3.0) / top(&narrow, 1.0) - 3.0).abs() < 0.05);
        assert!(Between::new(&wide, Polygon::new(&margin)).height(Vec2::new(60.0, 0.0), 0.2) < 1e-6);
    }

    #[test]
    fn a_vein_passed_over_by_its_bounds_does_not_change_the_edge() {
        let (veins, margin) = ([vein(0.0), vein(4.0), vein(40.0), vein(-40.0)], square());
        let edge = Between::new(&veins, Polygon::new(&margin)).edge(Vec2::new(1.0, 0.0));
        assert!((edge - 4.0 / ACROSS).abs() < 1e-4);
    }
}
