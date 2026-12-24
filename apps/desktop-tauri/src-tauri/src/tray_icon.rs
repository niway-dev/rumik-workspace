//! The tray item's pictures, drawn in memory.
//!
//! One colour, like every macOS menu bar icon: the app mark plus a small glyph whose *shape* tells
//! the state (dot, crossed microphone, two bars, triangle). On macOS the picture is a template
//! image (black with alpha), so the system tints it to follow the menu bar. Windows and Linux have
//! no template images and trays sit on any colour, so there the colour app icon stays and the glyph
//! goes on a small light plate in its corner, readable on a light or a dark tray.
//!
//! The glyph outlines are the board's 16-unit icon paths; the mark is the board's logo rendered
//! once to a 32x32 alpha map (`icons/tray-mark-32.alpha`).

const MARK_SIZE: usize = 32;
const MARK_ALPHA: &[u8] = include_bytes!("../icons/tray-mark-32.alpha");
/// Supersampling per axis for the glyph edges.
const SAMPLES: usize = 4;
const STROKE: f32 = 1.5;

/// The state shape next to the mark. The clock itself is the tray title, not part of the picture.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Glyph {
    None,
    Dot,
    MicOff,
    Pause,
    Warn,
}

pub struct Raster {
    pub rgba: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

/// Where a glyph sits: the part of its 16-unit box that is drawn, and the pixels per unit.
struct Fit {
    x0: f32,
    units: f32,
    scale: f32,
    /// Pixels of empty glyph box the board draws before the visible shape (its icons are 16-unit
    /// SVGs with padding; the dot is a bare 8px span with none).
    lead: usize,
}

fn fit(glyph: Glyph) -> Option<Fit> {
    match glyph {
        Glyph::None => None,
        Glyph::Dot => Some(Fit {
            x0: 4.0,
            units: 8.0,
            scale: 2.0,
            lead: 0,
        }),
        Glyph::MicOff => Some(Fit {
            x0: 1.0,
            units: 14.0,
            scale: 1.625,
            lead: 2,
        }),
        Glyph::Pause => Some(Fit {
            x0: 4.0,
            units: 8.0,
            scale: 1.5,
            lead: 6,
        }),
        Glyph::Warn => Some(Fit {
            x0: 1.0,
            units: 14.0,
            scale: 1.625,
            lead: 2,
        }),
    }
}

type Point = (f32, f32);

fn distance_to_segment(p: Point, a: Point, b: Point) -> f32 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let length_squared = dx * dx + dy * dy;
    let t = if length_squared == 0.0 {
        0.0
    } else {
        (((p.0 - a.0) * dx + (p.1 - a.1) * dy) / length_squared).clamp(0.0, 1.0)
    };
    let (cx, cy) = (a.0 + t * dx, a.1 + t * dy);
    ((p.0 - cx).powi(2) + (p.1 - cy).powi(2)).sqrt()
}

fn arc(centre: Point, radius: f32, from_degrees: f32, to_degrees: f32) -> Vec<Point> {
    const STEPS: usize = 12;
    (0..=STEPS)
        .map(|step| {
            let angle = (from_degrees + (to_degrees - from_degrees) * step as f32 / STEPS as f32)
                .to_radians();
            (
                centre.0 + radius * angle.cos(),
                centre.1 + radius * angle.sin(),
            )
        })
        .collect()
}

/// The strokes of the crossed microphone, as polylines in the 16-unit box.
fn mic_off_strokes() -> Vec<Vec<Point>> {
    let mut capsule = vec![(6.0, 4.0), (6.0, 8.0)];
    // Screen y points down, so 0..180 degrees sweeps the lower half.
    capsule.extend(arc((8.0, 8.0), 2.0, 180.0, 0.0));
    capsule.push((10.0, 4.0));
    capsule.extend(arc((8.0, 4.0), 2.0, 0.0, -180.0));
    capsule.push((6.0, 4.0));
    vec![
        capsule,
        arc((8.0, 8.0), 4.0, 180.0, 0.0),
        vec![(8.0, 12.0), (8.0, 14.0)],
        vec![(2.5, 2.5), (13.5, 13.5)],
    ]
}

fn in_rect(p: Point, x: f32, y: f32, w: f32, h: f32) -> bool {
    p.0 >= x && p.0 <= x + w && p.1 >= y && p.1 <= y + h
}

fn in_triangle(p: Point, a: Point, b: Point, c: Point) -> bool {
    let sign = |p1: Point, p2: Point, p3: Point| {
        (p1.0 - p3.0) * (p2.1 - p3.1) - (p2.0 - p3.0) * (p1.1 - p3.1)
    };
    let (d1, d2, d3) = (sign(p, a, b), sign(p, b, c), sign(p, c, a));
    let negative = d1 < 0.0 || d2 < 0.0 || d3 < 0.0;
    let positive = d1 > 0.0 || d2 > 0.0 || d3 > 0.0;
    !(negative && positive)
}

/// Whether the glyph covers `p`, a point of its 16-unit box.
fn covers(glyph: Glyph, strokes: &[Vec<Point>], p: Point) -> bool {
    match glyph {
        Glyph::None => false,
        Glyph::Dot => (p.0 - 8.0).powi(2) + (p.1 - 8.0).powi(2) <= 16.0,
        Glyph::Pause => in_rect(p, 4.0, 3.0, 2.8, 10.0) || in_rect(p, 9.2, 3.0, 2.8, 10.0),
        Glyph::Warn => {
            in_triangle(p, (8.0, 1.8), (15.0, 14.0), (1.0, 14.0))
                && !in_rect(p, 7.3, 6.0, 1.4, 4.0)
                && !in_rect(p, 7.3, 11.2, 1.4, 1.4)
        }
        Glyph::MicOff => strokes.iter().any(|line| {
            line.windows(2)
                .any(|pair| distance_to_segment(p, pair[0], pair[1]) <= STROKE / 2.0)
        }),
    }
}

/// Coverage 0..=255 of the glyph for the pixel whose top-left unit coordinate is `(ux, uy)` and
/// whose side is `unit_per_pixel` units.
fn coverage(glyph: Glyph, strokes: &[Vec<Point>], ux: f32, uy: f32, unit_per_pixel: f32) -> u8 {
    let mut hits = 0usize;
    for sy in 0..SAMPLES {
        for sx in 0..SAMPLES {
            let p = (
                ux + (sx as f32 + 0.5) / SAMPLES as f32 * unit_per_pixel,
                uy + (sy as f32 + 0.5) / SAMPLES as f32 * unit_per_pixel,
            );
            if covers(glyph, strokes, p) {
                hits += 1;
            }
        }
    }
    (hits * 255 / (SAMPLES * SAMPLES)) as u8
}

fn strokes_of(glyph: Glyph) -> Vec<Vec<Point>> {
    if glyph == Glyph::MicOff {
        mic_off_strokes()
    } else {
        Vec::new()
    }
}

/// Gap between the mark and the glyph box (the board's 6px at 2x), and after the glyph (where the
/// title starts), in pixels.
const GAP: usize = 12;
const TRAILING: usize = 4;

/// The macOS template image: black pixels whose alpha is the shape.
pub fn template_icon(glyph: Glyph) -> Raster {
    let strokes = strokes_of(glyph);
    let placement = fit(glyph);
    let glyph_width = placement
        .as_ref()
        .map_or(0, |f| (f.units * f.scale).round() as usize);
    let width = MARK_SIZE
        + if glyph_width == 0 {
            0
        } else {
            GAP + placement.as_ref().map_or(0, |f| f.lead) + glyph_width + TRAILING
        };
    let height = MARK_SIZE;
    let mut alpha = vec![0u8; width * height];
    for y in 0..MARK_SIZE {
        for x in 0..MARK_SIZE {
            alpha[y * width + x] = MARK_ALPHA.get(y * MARK_SIZE + x).copied().unwrap_or(0);
        }
    }
    if let Some(f) = placement {
        let left = MARK_SIZE + GAP + f.lead;
        // The glyph's vertical centre (unit 8) is the canvas centre.
        let top_unit = 8.0 - (height as f32 / 2.0) / f.scale;
        for y in 0..height {
            for x in 0..glyph_width {
                let ux = f.x0 + x as f32 / f.scale;
                let uy = top_unit + y as f32 / f.scale;
                let value = coverage(glyph, &strokes, ux, uy, 1.0 / f.scale);
                alpha[y * width + left + x] = alpha[y * width + left + x].max(value);
            }
        }
    }
    let mut rgba = vec![0u8; width * height * 4];
    for (index, value) in alpha.iter().enumerate() {
        rgba[index * 4 + 3] = *value;
    }
    Raster {
        rgba,
        width: width as u32,
        height: height as u32,
    }
}

fn blend(over: &mut [u8], colour: [u8; 3], alpha: u8) {
    let a = alpha as u32;
    for channel in 0..3 {
        over[channel] =
            ((colour[channel] as u32 * a + over[channel] as u32 * (255 - a)) / 255) as u8;
    }
    over[3] = over[3].max(alpha);
}

const PLATE: [u8; 3] = [0xF4, 0xF4, 0xF1];
const PLATE_RING: [u8; 3] = [0x1A, 0x1A, 0x19];

/// The Windows and Linux picture: the colour app icon with the glyph on a plate in its corner.
/// `base` that does not match its dimensions comes back unchanged.
pub fn plated_icon(base: &[u8], width: u32, height: u32, glyph: Glyph) -> Raster {
    let mut rgba = base.to_vec();
    if glyph == Glyph::None
        || width == 0
        || height == 0
        || rgba.len() != width as usize * height as usize * 4
    {
        return Raster {
            rgba,
            width,
            height,
        };
    }
    let strokes = strokes_of(glyph);
    let side = width.min(height) as f32;
    let radius = (side * 0.34).max(4.0);
    let centre = (width as f32 - radius - 0.5, height as f32 - radius - 0.5);
    // The glyph is drawn into the plate's inscribed square, 16 units across.
    let glyph_side = radius * 1.45;
    let unit_per_pixel = 16.0 / glyph_side;
    for y in 0..height as usize {
        for x in 0..width as usize {
            let (dx, dy) = (x as f32 + 0.5 - centre.0, y as f32 + 0.5 - centre.1);
            let distance = (dx * dx + dy * dy).sqrt();
            let pixel = &mut rgba[(y * width as usize + x) * 4..][..4];
            if distance <= radius {
                let edge = ((radius - distance).clamp(0.0, 1.0) * 255.0) as u8;
                let colour = if distance > radius - 1.0 {
                    PLATE_RING
                } else {
                    PLATE
                };
                pixel[..3].copy_from_slice(&colour);
                pixel[3] = pixel[3].max(edge);
                let ux = 8.0 + (dx - 0.5) * unit_per_pixel;
                let uy = 8.0 + (dy - 0.5) * unit_per_pixel;
                let value = coverage(glyph, &strokes, ux, uy, unit_per_pixel);
                if value > 0 && distance <= radius - 1.0 {
                    blend(pixel, PLATE_RING, value);
                }
            }
        }
    }
    Raster {
        rgba,
        width,
        height,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    const ALL: [Glyph; 5] = [
        Glyph::None,
        Glyph::Dot,
        Glyph::MicOff,
        Glyph::Pause,
        Glyph::Warn,
    ];

    fn ink(raster: &Raster) -> usize {
        raster.rgba.chunks(4).filter(|px| px[3] > 127).count()
    }

    #[test]
    fn the_mark_asset_is_a_32_by_32_alpha_map() {
        assert_eq!(MARK_ALPHA.len(), MARK_SIZE * MARK_SIZE);
        assert!(MARK_ALPHA.iter().any(|alpha| *alpha > 0));
    }

    #[test]
    fn the_idle_template_is_the_bare_mark_and_every_state_adds_ink_to_its_right() {
        let idle = template_icon(Glyph::None);
        assert_eq!((idle.width, idle.height), (32, 32));
        for glyph in ALL.into_iter().filter(|glyph| *glyph != Glyph::None) {
            let icon = template_icon(glyph);
            assert!(icon.width > idle.width, "{glyph:?} adds width");
            assert_eq!(icon.height, idle.height);
            let glyph_ink = icon
                .rgba
                .chunks(4)
                .enumerate()
                .filter(|(index, px)| index % icon.width as usize >= MARK_SIZE && px[3] > 127)
                .count();
            assert!(glyph_ink > 20, "{glyph:?} draws a visible shape");
        }
    }

    #[test]
    fn a_template_is_one_colour_so_the_system_can_tint_it() {
        for glyph in ALL {
            let icon = template_icon(glyph);
            assert!(icon.rgba.chunks(4).all(|px| px[..3] == [0, 0, 0]));
        }
    }

    #[test]
    fn the_shapes_differ_from_each_other() {
        let mut seen: Vec<Vec<u8>> = Vec::new();
        for glyph in ALL {
            let icon = template_icon(glyph);
            let alpha: Vec<u8> = icon.rgba.chunks(4).map(|px| px[3]).collect();
            assert!(!seen.contains(&alpha), "{glyph:?} repeats another shape");
            seen.push(alpha);
        }
    }

    #[test]
    fn a_plated_icon_keeps_the_base_and_changes_only_the_corner() {
        let base = vec![[30u8, 60, 90, 255]; 32 * 32].concat();
        let idle = plated_icon(&base, 32, 32, Glyph::None);
        assert_eq!(idle.rgba, base);
        for glyph in ALL.into_iter().filter(|glyph| *glyph != Glyph::None) {
            let icon = plated_icon(&base, 32, 32, glyph);
            assert_eq!((icon.width, icon.height), (32, 32));
            // The plate's circle starts past the ninth pixel on both axes of a 32px icon.
            for (index, (drawn, original)) in icon.rgba.chunks(4).zip(base.chunks(4)).enumerate() {
                let (x, y) = (index % 32, index / 32);
                if x < 9 || y < 9 {
                    assert_eq!(drawn, original, "{glyph:?} leaves ({x}, {y}) alone");
                }
            }
            assert_ne!(icon.rgba, base, "{glyph:?} changes the icon");
            let plate = icon.rgba.chunks(4).filter(|px| px[..3] == PLATE).count();
            assert!(plate > 30, "{glyph:?} shows a plate");
        }
    }

    #[test]
    fn a_mismatched_base_is_returned_unchanged() {
        let odd = vec![9u8; 7];
        assert_eq!(plated_icon(&odd, 32, 32, Glyph::Dot).rgba, odd);
        assert_eq!(plated_icon(&[], 0, 0, Glyph::Dot).rgba, Vec::<u8>::new());
    }

    /// A stored-deflate PNG writer, enough to look at the icons without a PNG dependency.
    fn png(raster: &Raster, scale: usize) -> Vec<u8> {
        fn crc32(bytes: &[u8]) -> u32 {
            let mut crc = 0xFFFF_FFFFu32;
            for byte in bytes {
                crc ^= *byte as u32;
                for _ in 0..8 {
                    crc = if crc & 1 == 1 {
                        (crc >> 1) ^ 0xEDB8_8320
                    } else {
                        crc >> 1
                    };
                }
            }
            !crc
        }
        fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
            out.extend((data.len() as u32).to_be_bytes());
            let mut body = kind.to_vec();
            body.extend(data);
            out.extend(&body);
            out.extend(crc32(&body).to_be_bytes());
        }
        let (width, height) = (
            raster.width as usize * scale,
            raster.height as usize * scale,
        );
        let mut raw = Vec::new();
        for y in 0..height {
            raw.push(0);
            for x in 0..width {
                let source = ((y / scale) * raster.width as usize + x / scale) * 4;
                raw.extend(&raster.rgba[source..source + 4]);
            }
        }
        let mut zlib = vec![0x78, 0x01];
        let blocks: Vec<&[u8]> = raw.chunks(65_535).collect();
        for (index, block) in blocks.iter().enumerate() {
            zlib.push(u8::from(index + 1 == blocks.len()));
            zlib.extend((block.len() as u16).to_le_bytes());
            zlib.extend((!(block.len() as u16)).to_le_bytes());
            zlib.extend(*block);
        }
        let (mut a, mut b) = (1u32, 0u32);
        for byte in &raw {
            a = (a + *byte as u32) % 65_521;
            b = (b + a) % 65_521;
        }
        zlib.extend(((b << 16) | a).to_be_bytes());
        let mut out = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        let mut header = Vec::new();
        header.extend((width as u32).to_be_bytes());
        header.extend((height as u32).to_be_bytes());
        header.extend([8, 6, 0, 0, 0]);
        chunk(&mut out, b"IHDR", &header);
        chunk(&mut out, b"IDAT", &zlib);
        chunk(&mut out, b"IEND", &[]);
        out
    }

    /// Writes every variant to a temp directory (or `RUMIK_TRAY_PREVIEW_DIR`) for a visual check:
    /// each template over a menu bar grey, and each plated icon over a light and a dark tray.
    /// Run it with `cargo test writes_the_icon_variants -- --ignored`.
    #[test]
    #[ignore = "writes PNG files for a person to look at"]
    fn writes_the_icon_variants_for_a_visual_check() {
        let dir = std::env::var_os("RUMIK_TRAY_PREVIEW_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| std::env::temp_dir().join("rumik-tray-icons"));
        std::fs::create_dir_all(&dir).expect("preview directory");
        let base = vec![[0x6C, 0x8E, 0xEF, 0xFFu8]; 32 * 32].concat();
        for (name, glyph) in [
            ("idle", Glyph::None),
            ("recording", Glyph::Dot),
            ("muted", Glyph::MicOff),
            ("paused", Glyph::Pause),
            ("no-speech", Glyph::Warn),
        ] {
            let template = template_icon(glyph);
            // Black on the board's menu bar grey would vanish: flip to white for the preview.
            let mut light = Raster {
                rgba: template.rgba.clone(),
                width: template.width,
                height: template.height,
            };
            for px in light.rgba.chunks_mut(4) {
                px[..3].copy_from_slice(&[0xE6, 0xE6, 0xE3]);
            }
            for (suffix, raster, scale) in [
                ("template-white", &light, 8),
                ("template", &template, 8),
                ("plated", &plated_icon(&base, 32, 32, glyph), 8),
            ] {
                let path = dir.join(format!("{name}-{suffix}.png"));
                std::fs::write(&path, png(raster, scale)).expect("write preview");
                assert!(ink(raster) > 0);
            }
        }
    }
}
