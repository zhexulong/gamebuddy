use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde_json::Value;

pub(crate) const BRAND_ICON_SIZE: usize = 32;
const BRAND_ICON_RGBA_LEN: usize = BRAND_ICON_SIZE * BRAND_ICON_SIZE * 4;
pub(crate) const ANIMATION_FRAME_COUNT: usize = 5;

const VIEWBOX_SIZE: f64 = 100.0;
const SAMPLES_PER_AXIS: usize = 4;
const SAMPLES_PER_PIXEL: u32 = 16;
const CURVE_SEGMENTS: usize = 10;
const VARIANT_COUNT: usize = 3;

const IVORY_RGB: [u8; 3] = [0xf7, 0xf5, 0xf0];
const AMBER_RGB: [u8; 3] = [0xe0, 0x7a, 0x3d];

const PREFERENCE_FILE_NAME: &str = "player-preference.json";
const PREFERENCE_SETTINGS_DIRECTORY: &str = "settings";
const BRAND_ICON_VARIANT_KEY: &str = "brandIconVariant";

const CORE_BREATH_SCALES: [f64; ANIMATION_FRAME_COUNT] = [1.0, 1.06, 1.13, 0.94, 0.88];
const DOT_CENTERS_X: [f64; 3] = [34.0, 50.0, 66.0];
const DOT_WAVE_SCALES: [[f64; 3]; ANIMATION_FRAME_COUNT] = [
    [1.0, 1.0, 1.0],
    [1.18, 1.02, 0.88],
    [0.96, 1.18, 0.96],
    [0.88, 1.02, 1.18],
    [1.06, 1.08, 0.96],
];
const BAR_LEFT_X: [f64; 3] = [35.5, 46.4, 57.3];
const BAR_WIDTH: f64 = 8.0;
const BAR_BASE_HEIGHT: f64 = 32.0;
const BAR_RHYTHM_SCALES: [[f64; 3]; ANIMATION_FRAME_COUNT] = [
    [1.0, 1.0, 1.0],
    [1.16, 0.88, 1.04],
    [0.86, 1.16, 0.90],
    [1.04, 0.86, 1.16],
    [0.94, 1.06, 0.98],
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum BrandIconVariant {
    #[default]
    Core,
    Dots,
    Bars,
}

impl BrandIconVariant {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Core => "core",
            Self::Dots => "dots",
            Self::Bars => "bars",
        }
    }

    fn from_contract_name(name: &str) -> Option<Self> {
        match name {
            "core" => Some(Self::Core),
            "dots" => Some(Self::Dots),
            "bars" => Some(Self::Bars),
            _ => None,
        }
    }

    fn cache_index(self) -> usize {
        match self {
            Self::Core => 0,
            Self::Dots => 1,
            Self::Bars => 2,
        }
    }
}

pub(crate) fn parse_brand_icon_variant_from_preference_json(raw: &str) -> BrandIconVariant {
    let Ok(value) = serde_json::from_str::<Value>(raw) else {
        return BrandIconVariant::Core;
    };
    let Some(name) = value
        .as_object()
        .and_then(|object| object.get(BRAND_ICON_VARIANT_KEY))
        .and_then(Value::as_str)
    else {
        return BrandIconVariant::Core;
    };
    BrandIconVariant::from_contract_name(name).unwrap_or(BrandIconVariant::Core)
}

pub(crate) fn preference_path_in_operational_root(operational_root: &Path) -> PathBuf {
    operational_root
        .join(PREFERENCE_SETTINGS_DIRECTORY)
        .join(PREFERENCE_FILE_NAME)
}

pub(crate) fn read_brand_icon_variant_from_preference_file(path: &Path) -> BrandIconVariant {
    match std::fs::read_to_string(path) {
        Ok(raw) => parse_brand_icon_variant_from_preference_json(&raw),
        Err(_) => BrandIconVariant::Core,
    }
}

pub(crate) fn read_brand_icon_variant_from_operational_root(
    operational_root: &Path,
) -> BrandIconVariant {
    read_brand_icon_variant_from_preference_file(&preference_path_in_operational_root(
        operational_root,
    ))
}

#[derive(Debug, Clone, Copy, Default)]
struct Point {
    x: f64,
    y: f64,
}

impl Point {
    const fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }

    fn rotated_180(self) -> Self {
        Self::new(VIEWBOX_SIZE - self.x, VIEWBOX_SIZE - self.y)
    }
}

fn push_cubic(
    polygon: &mut Vec<Point>,
    start: Point,
    control1: Point,
    control2: Point,
    end: Point,
) {
    let total = CURVE_SEGMENTS as f64;
    for step in 1..=CURVE_SEGMENTS {
        let t = step as f64 / total;
        let inverse = 1.0 - t;
        let inverse2 = inverse * inverse;
        let t2 = t * t;
        let x = inverse2 * inverse * start.x
            + 3.0 * inverse2 * t * control1.x
            + 3.0 * inverse * t2 * control2.x
            + t2 * t * end.x;
        let y = inverse2 * inverse * start.y
            + 3.0 * inverse2 * t * control1.y
            + 3.0 * inverse * t2 * control2.y
            + t2 * t * end.y;
        polygon.push(Point::new(x, y));
    }
}

fn upper_left_bracket_polygon() -> Vec<Point> {
    let mut polygon = Vec::new();
    let p0 = Point::new(10.0, 36.0);
    polygon.push(p0);
    let p1 = Point::new(36.0, 10.0);
    push_cubic(
        &mut polygon,
        p0,
        Point::new(10.0, 16.0),
        Point::new(16.0, 10.0),
        p1,
    );
    let p2 = Point::new(49.0, 10.0);
    polygon.push(p2);
    let p3 = Point::new(53.0, 14.0);
    push_cubic(
        &mut polygon,
        p2,
        Point::new(51.8, 10.0),
        Point::new(53.0, 11.2),
        p3,
    );
    let p4 = Point::new(53.0, 20.5);
    polygon.push(p4);
    let p5 = Point::new(49.0, 24.5);
    push_cubic(
        &mut polygon,
        p4,
        Point::new(53.0, 23.3),
        Point::new(51.8, 24.5),
        p5,
    );
    let p6 = Point::new(33.0, 24.5);
    polygon.push(p6);
    let p7 = Point::new(24.5, 33.0);
    push_cubic(
        &mut polygon,
        p6,
        Point::new(26.8, 24.5),
        Point::new(24.5, 26.8),
        p7,
    );
    let p8 = Point::new(24.5, 49.0);
    polygon.push(p8);
    let p9 = Point::new(20.5, 53.0);
    push_cubic(
        &mut polygon,
        p8,
        Point::new(24.5, 51.8),
        Point::new(23.3, 53.0),
        p9,
    );
    let p10 = Point::new(14.0, 53.0);
    polygon.push(p10);
    let p11 = Point::new(10.0, 49.0);
    push_cubic(
        &mut polygon,
        p10,
        Point::new(11.2, 53.0),
        Point::new(10.0, 51.8),
        p11,
    );
    polygon
}

fn lower_right_bracket_polygon() -> Vec<Point> {
    upper_left_bracket_polygon()
        .into_iter()
        .map(Point::rotated_180)
        .collect()
}

fn signed_square_root(value: f64) -> f64 {
    if value > 0.0 {
        value.sqrt()
    } else if value < 0.0 {
        -(-value).sqrt()
    } else {
        0.0
    }
}

fn squircle_polygon(cx: f64, cy: f64, rx: f64, ry: f64) -> Vec<Point> {
    const SAMPLE_COUNT: usize = 16;
    let samples: Vec<Point> = (0..SAMPLE_COUNT)
        .map(|index| {
            let angle = (index as f64 / SAMPLE_COUNT as f64) * std::f64::consts::TAU;
            let cosine = angle.cos();
            let sine = angle.sin();
            Point::new(
                cx + rx * signed_square_root(cosine),
                cy + ry * signed_square_root(sine),
            )
        })
        .collect();
    let mut polygon = Vec::new();
    polygon.push(samples[0]);
    for index in 0..SAMPLE_COUNT {
        let previous = samples[(index + SAMPLE_COUNT - 1) % SAMPLE_COUNT];
        let current = samples[index];
        let next = samples[(index + 1) % SAMPLE_COUNT];
        let after = samples[(index + 2) % SAMPLE_COUNT];
        let control1 = Point::new(
            current.x + (next.x - previous.x) / 6.0,
            current.y + (next.y - previous.y) / 6.0,
        );
        let control2 = Point::new(
            next.x - (after.x - current.x) / 6.0,
            next.y - (after.y - current.y) / 6.0,
        );
        push_cubic(&mut polygon, current, control1, control2, next);
    }
    polygon
}

fn frame_scales(table: &[[f64; 3]; ANIMATION_FRAME_COUNT], frame_index: usize) -> [f64; 3] {
    table
        .get(frame_index % ANIMATION_FRAME_COUNT)
        .copied()
        .unwrap_or([1.0; 3])
}

fn accent_polygons(variant: BrandIconVariant, frame_index: usize) -> Vec<Vec<Point>> {
    match variant {
        BrandIconVariant::Core => {
            let scale = CORE_BREATH_SCALES
                .get(frame_index % ANIMATION_FRAME_COUNT)
                .copied()
                .unwrap_or(1.0);
            vec![squircle_polygon(52.0, 48.0, 10.5 * scale, 10.5 * scale)]
        }
        BrandIconVariant::Dots => {
            let scales = frame_scales(&DOT_WAVE_SCALES, frame_index);
            DOT_CENTERS_X
                .iter()
                .enumerate()
                .map(|(index, x)| {
                    let scale = scales.get(index).copied().unwrap_or(1.0);
                    squircle_polygon(*x, 50.0, 5.5 * scale, 5.5 * scale)
                })
                .collect()
        }
        BrandIconVariant::Bars => {
            let scales = frame_scales(&BAR_RHYTHM_SCALES, frame_index);
            BAR_LEFT_X
                .iter()
                .enumerate()
                .map(|(index, x)| {
                    let scale = scales.get(index).copied().unwrap_or(1.0);
                    let height = BAR_BASE_HEIGHT * scale;
                    squircle_polygon(x + BAR_WIDTH / 2.0, 50.0, BAR_WIDTH / 2.0, height / 2.0)
                })
                .collect()
        }
    }
}

fn point_in_polygon(point: Point, polygon: &[Point]) -> bool {
    if polygon.len() < 3 {
        return false;
    }
    let mut inside = false;
    let mut previous = polygon[polygon.len() - 1];
    for &current in polygon {
        let crosses = (current.y > point.y) != (previous.y > point.y);
        if crosses {
            let boundary_x = (previous.x - current.x) * (point.y - current.y)
                / (previous.y - current.y)
                + current.x;
            if point.x < boundary_x {
                inside = !inside;
            }
        }
        previous = current;
    }
    inside
}

fn sample_coordinate(pixel: usize, sub_index: usize) -> f64 {
    let pixel_span = VIEWBOX_SIZE / BRAND_ICON_SIZE as f64;
    let pixel_start = pixel as f64 * pixel_span;
    let subspan = pixel_span / SAMPLES_PER_AXIS as f64;
    pixel_start + (sub_index as f64 + 0.5) * subspan
}

fn coverage_alpha(count: u8) -> u8 {
    let scaled = (u16::from(count) * 255 + u16::try_from(SAMPLES_PER_PIXEL / 2).unwrap_or(0))
        / u16::try_from(SAMPLES_PER_PIXEL).unwrap_or(1);
    u8::try_from(scaled).unwrap_or(0)
}

fn bracket_coverage_mask() -> &'static [u8] {
    static MASK: OnceLock<Vec<u8>> = OnceLock::new();
    MASK.get_or_init(|| {
        let polygons = [upper_left_bracket_polygon(), lower_right_bracket_polygon()];
        let mut mask = vec![0_u8; BRAND_ICON_SIZE * BRAND_ICON_SIZE];
        for y in 0..BRAND_ICON_SIZE {
            for x in 0..BRAND_ICON_SIZE {
                let mut covered = 0_u8;
                for sy in 0..SAMPLES_PER_AXIS {
                    let point_y = sample_coordinate(y, sy);
                    for sx in 0..SAMPLES_PER_AXIS {
                        let point = Point::new(sample_coordinate(x, sx), point_y);
                        if polygons
                            .iter()
                            .any(|polygon| point_in_polygon(point, polygon))
                        {
                            covered += 1;
                        }
                    }
                }
                mask[y * BRAND_ICON_SIZE + x] = covered;
            }
        }
        mask
    })
}

fn render_frame_rgba(variant: BrandIconVariant, frame_index: usize) -> Vec<u8> {
    let bracket_mask = bracket_coverage_mask();
    let accents = accent_polygons(variant, frame_index);
    let mut rgba = vec![0_u8; BRAND_ICON_RGBA_LEN];
    for y in 0..BRAND_ICON_SIZE {
        for x in 0..BRAND_ICON_SIZE {
            let mut amber_coverage = 0_u8;
            for sy in 0..SAMPLES_PER_AXIS {
                let point_y = sample_coordinate(y, sy);
                for sx in 0..SAMPLES_PER_AXIS {
                    let point = Point::new(sample_coordinate(x, sx), point_y);
                    if accents
                        .iter()
                        .any(|polygon| point_in_polygon(point, polygon))
                    {
                        amber_coverage += 1;
                    }
                }
            }
            let offset = (y * BRAND_ICON_SIZE + x) * 4;
            if amber_coverage > 0 {
                rgba[offset] = AMBER_RGB[0];
                rgba[offset + 1] = AMBER_RGB[1];
                rgba[offset + 2] = AMBER_RGB[2];
                rgba[offset + 3] = coverage_alpha(amber_coverage);
            } else {
                let ivory_coverage = bracket_mask[y * BRAND_ICON_SIZE + x];
                if ivory_coverage > 0 {
                    rgba[offset] = IVORY_RGB[0];
                    rgba[offset + 1] = IVORY_RGB[1];
                    rgba[offset + 2] = IVORY_RGB[2];
                    rgba[offset + 3] = coverage_alpha(ivory_coverage);
                }
            }
        }
    }
    rgba
}

struct FrameCache {
    slots: [[OnceLock<Vec<u8>>; ANIMATION_FRAME_COUNT]; VARIANT_COUNT],
}

impl FrameCache {
    fn new() -> Self {
        Self {
            slots: std::array::from_fn(|_| std::array::from_fn(|_| OnceLock::new())),
        }
    }
}

fn cached_frame_rgba(variant: BrandIconVariant, frame_index: usize) -> &'static [u8] {
    static CACHE: OnceLock<FrameCache> = OnceLock::new();
    let cache = CACHE.get_or_init(FrameCache::new);
    let slot = variant.cache_index() % VARIANT_COUNT;
    let frame = frame_index % ANIMATION_FRAME_COUNT;
    cache.slots[slot][frame]
        .get_or_init(|| render_frame_rgba(variant, frame))
        .as_slice()
}

pub(crate) fn idle_frame_rgba(variant: BrandIconVariant) -> Vec<u8> {
    cached_frame_rgba(variant, 0).to_vec()
}

pub(crate) fn animation_frames_rgba(variant: BrandIconVariant) -> Vec<Vec<u8>> {
    (0..ANIMATION_FRAME_COUNT)
        .map(|frame_index| cached_frame_rgba(variant, frame_index).to_vec())
        .collect()
}

pub(crate) struct BrandIconAnimator {
    variant: BrandIconVariant,
    thinking: bool,
    frame_index: usize,
    frames: Vec<Vec<u8>>,
}

impl BrandIconAnimator {
    pub(crate) fn new(variant: BrandIconVariant) -> Self {
        Self {
            variant,
            thinking: false,
            frame_index: 0,
            frames: animation_frames_rgba(variant),
        }
    }

    pub(crate) fn variant(&self) -> BrandIconVariant {
        self.variant
    }

    pub(crate) fn thinking(&self) -> bool {
        self.thinking
    }

    #[cfg(test)]
    pub(crate) fn frame_index(&self) -> usize {
        self.frame_index
    }

    pub(crate) fn current_frame_rgba(&self) -> Vec<u8> {
        self.frames
            .get(self.frame_index)
            .cloned()
            .unwrap_or_else(|| idle_frame_rgba(self.variant))
    }

    pub(crate) fn set_variant(&mut self, variant: BrandIconVariant) -> Option<usize> {
        if self.variant == variant {
            return None;
        }
        self.variant = variant;
        self.frames = animation_frames_rgba(variant);
        self.frame_index = 0;
        Some(0)
    }

    pub(crate) fn set_thinking(&mut self, thinking: bool) -> Option<usize> {
        if self.thinking == thinking {
            if !thinking && self.frame_index != 0 {
                self.frame_index = 0;
                return Some(0);
            }
            return None;
        }
        self.thinking = thinking;
        if thinking {
            self.frame_index = 0;
            None
        } else {
            self.frame_index = 0;
            Some(0)
        }
    }

    pub(crate) fn advance(&mut self) -> Option<usize> {
        if !self.thinking {
            self.frame_index = 0;
            return None;
        }
        self.frame_index = (self.frame_index + 1) % ANIMATION_FRAME_COUNT;
        Some(self.frame_index)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    const CONTRACT_INK_RGB: [u8; 3] = [0x1b, 0x1c, 0x21];

    fn exact_rgba(color: [u8; 3]) -> [u8; 4] {
        [color[0], color[1], color[2], 255]
    }

    fn has_exact_color(frame: &[u8], color: [u8; 3]) -> bool {
        let expected = exact_rgba(color);
        frame.as_chunks::<4>().0.contains(&expected)
    }

    fn has_non_transparent_pixel(frame: &[u8]) -> bool {
        frame.as_chunks::<4>().0.iter().any(|pixel| pixel[3] > 0)
    }

    struct Scratch {
        path: PathBuf,
    }

    impl Scratch {
        fn new(name: &str) -> Self {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "gamebuddy-brand-icon-test-{name}-{}-{stamp}",
                std::process::id()
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self { path }
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn variant_contract_names_match_the_vocabulary_contract() {
        assert_eq!(BrandIconVariant::default(), BrandIconVariant::Core);
        assert_eq!(BrandIconVariant::Core.as_str(), "core");
        assert_eq!(BrandIconVariant::Dots.as_str(), "dots");
        assert_eq!(BrandIconVariant::Bars.as_str(), "bars");
        let variants = [
            BrandIconVariant::Core,
            BrandIconVariant::Dots,
            BrandIconVariant::Bars,
        ];
        let names: Vec<&str> = variants.iter().map(|variant| variant.as_str()).collect();
        assert_eq!(names, vec!["core", "dots", "bars"]);
    }

    #[test]
    fn preference_json_parses_known_variants_and_falls_back_to_core() {
        for (raw, expected) in [
            (r#"{"brandIconVariant":"core"}"#, BrandIconVariant::Core),
            (r#"{"brandIconVariant":"dots"}"#, BrandIconVariant::Dots),
            (r#"{"brandIconVariant":"bars"}"#, BrandIconVariant::Bars),
            (
                r#"{"schemaVersion":1,"revision":3,"brandIconVariant":"dots","locale":"zh"}"#,
                BrandIconVariant::Dots,
            ),
            (r#"{}"#, BrandIconVariant::Core),
            (r#"{"brandIconVariant":null}"#, BrandIconVariant::Core),
            (r#"{"brandIconVariant":7}"#, BrandIconVariant::Core),
            (r#"{"brandIconVariant":["dots"]}"#, BrandIconVariant::Core),
            (r#"{"brandIconVariant":"ring"}"#, BrandIconVariant::Core),
            (r#"{"brandIconVariant":"DOTS"}"#, BrandIconVariant::Core),
            (r#"{"brandIconVariant":""}"#, BrandIconVariant::Core),
            ("not json", BrandIconVariant::Core),
            ("", BrandIconVariant::Core),
            ("[]", BrandIconVariant::Core),
            ("null", BrandIconVariant::Core),
        ] {
            assert_eq!(
                parse_brand_icon_variant_from_preference_json(raw),
                expected,
                "unexpected variant for preference JSON: {raw}"
            );
        }
    }

    #[test]
    fn preference_file_reads_from_operational_root_and_handles_absent_or_broken_files() {
        let scratch = Scratch::new("preference");
        assert_eq!(
            read_brand_icon_variant_from_operational_root(&scratch.path),
            BrandIconVariant::Core
        );
        let settings = scratch.path.join("settings");
        std::fs::create_dir_all(&settings).unwrap();
        let path = settings.join("player-preference.json");
        std::fs::write(&path, r#"{"brandIconVariant":"bars"}"#).unwrap();
        assert_eq!(
            read_brand_icon_variant_from_operational_root(&scratch.path),
            BrandIconVariant::Bars
        );
        std::fs::write(&path, "{broken").unwrap();
        assert_eq!(
            read_brand_icon_variant_from_operational_root(&scratch.path),
            BrandIconVariant::Core
        );
        std::fs::remove_file(&path).unwrap();
        assert_eq!(
            read_brand_icon_variant_from_operational_root(&scratch.path),
            BrandIconVariant::Core
        );
    }

    #[test]
    fn every_frame_has_expected_shape_opaque_pixels_and_contract_palette() {
        for variant in [
            BrandIconVariant::Core,
            BrandIconVariant::Dots,
            BrandIconVariant::Bars,
        ] {
            let frames = animation_frames_rgba(variant);
            assert!(frames.len() >= 4 && frames.len() <= 6);
            for (frame_index, frame) in frames.iter().enumerate() {
                assert_eq!(
                    frame.len(),
                    32 * 32 * 4,
                    "frame {frame_index} of {:?} must be 32x32 RGBA",
                    variant.as_str()
                );
                assert!(
                    has_non_transparent_pixel(frame),
                    "frame {frame_index} of {:?} must contain visible pixels",
                    variant.as_str()
                );
                assert!(
                    has_exact_color(frame, AMBER_RGB),
                    "frame {frame_index} of {:?} must contain exact amber #e07a3d",
                    variant.as_str()
                );
                assert!(
                    has_exact_color(frame, IVORY_RGB),
                    "frame {frame_index} of {:?} must contain exact ivory #f7f5f0",
                    variant.as_str()
                );
            }
            let idle = idle_frame_rgba(variant);
            assert_eq!(idle.len(), 32 * 32 * 4);
            assert!(has_non_transparent_pixel(&idle));
            assert!(has_exact_color(&idle, AMBER_RGB));
            assert!(has_exact_color(&idle, IVORY_RGB));
            assert_eq!(idle, frames[0], "frame 0 must equal the idle frame");
        }
        assert_eq!(CONTRACT_INK_RGB, [0x1b, 0x1c, 0x21]);
        assert_eq!(IVORY_RGB, [0xf7, 0xf5, 0xf0]);
        assert_eq!(AMBER_RGB, [0xe0, 0x7a, 0x3d]);
    }

    #[test]
    fn variants_produce_distinct_idle_frames() {
        let core = idle_frame_rgba(BrandIconVariant::Core);
        let dots = idle_frame_rgba(BrandIconVariant::Dots);
        let bars = idle_frame_rgba(BrandIconVariant::Bars);
        assert_ne!(core, dots);
        assert_ne!(core, bars);
        assert_ne!(dots, bars);
    }

    #[test]
    fn animation_frames_are_distinct_across_the_cycle() {
        for variant in [
            BrandIconVariant::Core,
            BrandIconVariant::Dots,
            BrandIconVariant::Bars,
        ] {
            let frames = animation_frames_rgba(variant);
            assert!(frames.len() >= 4 && frames.len() <= 6);
            assert_eq!(frames[0], idle_frame_rgba(variant));
            for left in 0..frames.len() {
                for right in (left + 1)..frames.len() {
                    assert_ne!(
                        frames[left],
                        frames[right],
                        "frames {left} and {right} of {:?} must differ",
                        variant.as_str()
                    );
                }
            }
        }
    }

    #[test]
    fn animator_advances_only_while_thinking_and_resets_immediately_to_idle() {
        for variant in [
            BrandIconVariant::Core,
            BrandIconVariant::Dots,
            BrandIconVariant::Bars,
        ] {
            let frames = animation_frames_rgba(variant);
            let mut animator = BrandIconAnimator::new(variant);
            assert_eq!(animator.variant(), variant);
            assert!(!animator.thinking());
            assert_eq!(animator.frame_index(), 0);
            assert_eq!(animator.current_frame_rgba(), idle_frame_rgba(variant));
            assert_eq!(animator.advance(), None);
            assert_eq!(animator.frame_index(), 0);

            assert_eq!(animator.set_thinking(false), None);
            assert_eq!(animator.set_thinking(true), None);
            assert!(animator.thinking());
            assert_eq!(animator.frame_index(), 0);

            for (expected_index, expected_frame) in frames.iter().enumerate().skip(1) {
                assert_eq!(animator.advance(), Some(expected_index));
                assert_eq!(animator.frame_index(), expected_index);
                assert_eq!(
                    &animator.current_frame_rgba(),
                    expected_frame,
                    "animator frame {expected_index} must map to animation frame bytes"
                );
            }
            assert_eq!(animator.advance(), Some(0));
            assert_eq!(animator.current_frame_rgba(), idle_frame_rgba(variant));

            assert_eq!(animator.advance(), Some(1));
            assert_eq!(animator.set_thinking(false), Some(0));
            assert!(!animator.thinking());
            assert_eq!(animator.frame_index(), 0);
            assert_eq!(animator.current_frame_rgba(), idle_frame_rgba(variant));
            assert_eq!(animator.advance(), None);
            assert_eq!(animator.frame_index(), 0);
            assert_eq!(animator.current_frame_rgba(), idle_frame_rgba(variant));
        }
    }

    #[test]
    fn animator_variant_change_resets_to_the_new_variant_idle_frame() {
        let mut animator = BrandIconAnimator::new(BrandIconVariant::Core);
        assert_eq!(animator.set_thinking(true), None);
        assert_eq!(animator.advance(), Some(1));
        assert_eq!(animator.frame_index(), 1);
        assert_eq!(animator.set_variant(BrandIconVariant::Dots), Some(0));
        assert_eq!(animator.variant(), BrandIconVariant::Dots);
        assert_eq!(animator.frame_index(), 0);
        assert_eq!(
            animator.current_frame_rgba(),
            idle_frame_rgba(BrandIconVariant::Dots)
        );
        assert_eq!(animator.set_variant(BrandIconVariant::Dots), None);
        assert_eq!(animator.set_thinking(true), None);
        assert_eq!(animator.advance(), Some(1));
        assert_eq!(animator.set_variant(BrandIconVariant::Bars), Some(0));
        assert_eq!(animator.frame_index(), 0);
        assert_eq!(
            animator.current_frame_rgba(),
            idle_frame_rgba(BrandIconVariant::Bars)
        );
    }
}
