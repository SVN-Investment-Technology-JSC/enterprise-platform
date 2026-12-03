//! Vẽ biểu tượng nổi (logo SVN ERP trong vòng tròn trắng + huy hiệu số chưa đọc) thành ảnh RGBA đã nhân alpha, đúng cỡ điểm ảnh vật lý
//! của màn hình (DPI 125/150% vẫn nét: vẽ thẳng ở cỡ thật, không phóng ảnh nhỏ). Thuần, kiểm thử được trên mọi máy.
//!
//! Chữ số của huy hiệu: tập con Be Vietnam Pro Bold (`assets/badge-digits.ttf`, chỉ `0-9+`, SIL OFL 1.1), cùng font với web.

use std::sync::OnceLock;

use tiny_skia::{Color, FillRule, FilterQuality, Paint, PathBuilder, Pixmap, PixmapPaint, Transform};

use crate::chat::badge_text;
use crate::geometry::bubble_size;
use crate::shake::Frame;

const LOGO_PNG: &[u8] = include_bytes!("../assets/icon.png");
const DIGITS_TTF: &[u8] = include_bytes!("../assets/badge-digits.ttf");

/// Ảnh đã vẽ: `w`×`h`, RGBA đã nhân alpha (premultiplied), từng hàng liền nhau.
#[derive(Debug, Clone)]
pub struct Image {
    pub w: u32,
    pub h: u32,
    pub rgba: Vec<u8>,
}

impl Image {
    pub fn pixel(&self, x: u32, y: u32) -> [u8; 4] {
        let i = ((y * self.w + x) * 4) as usize;
        [self.rgba[i], self.rgba[i + 1], self.rgba[i + 2], self.rgba[i + 3]]
    }

    /// BGRA đã nhân alpha (định dạng của `UpdateLayeredWindow` trên Windows).
    pub fn to_bgra(&self) -> Vec<u8> {
        let mut out = self.rgba.clone();
        for px in out.chunks_exact_mut(4) {
            px.swap(0, 2);
        }
        out
    }
}

fn logo() -> Option<&'static Pixmap> {
    static LOGO: OnceLock<Option<Pixmap>> = OnceLock::new();
    LOGO.get_or_init(|| {
        let mut reader = png::Decoder::new(std::io::Cursor::new(LOGO_PNG)).read_info().ok()?;
        let mut buffer = vec![0; reader.output_buffer_size()?];
        let info = reader.next_frame(&mut buffer).ok()?;
        buffer.truncate(info.buffer_size());
        let rgba: Vec<u8> = match info.color_type {
            png::ColorType::Rgba => buffer,
            png::ColorType::Rgb => buffer.chunks_exact(3).flat_map(|p| [p[0], p[1], p[2], 255]).collect(),
            _ => return None,
        };
        let mut pixmap = Pixmap::new(info.width, info.height)?;
        for (dst, src) in pixmap.pixels_mut().iter_mut().zip(rgba.chunks_exact(4)) {
            let color = tiny_skia::ColorU8::from_rgba(src[0], src[1], src[2], src[3]);
            *dst = color.premultiply();
        }
        Some(pixmap)
    })
    .as_ref()
}

struct Outline<'a> {
    builder: &'a mut PathBuilder,
    scale: f32,
    x: f32,
    baseline: f32,
}

impl ttf_parser::OutlineBuilder for Outline<'_> {
    fn move_to(&mut self, x: f32, y: f32) {
        self.builder.move_to(self.x + x * self.scale, self.baseline - y * self.scale);
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.builder.line_to(self.x + x * self.scale, self.baseline - y * self.scale);
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        self.builder.quad_to(self.x + x1 * self.scale, self.baseline - y1 * self.scale, self.x + x * self.scale, self.baseline - y * self.scale);
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        self.builder.cubic_to(
            self.x + x1 * self.scale,
            self.baseline - y1 * self.scale,
            self.x + x2 * self.scale,
            self.baseline - y2 * self.scale,
            self.x + x * self.scale,
            self.baseline - y * self.scale,
        );
    }
    fn close(&mut self) {
        self.builder.close();
    }
}

/// Đường viền của chuỗi `text` cỡ `size` (px), canh giữa quanh (`cx`, `cy`). Ký tự ngoài tập con bị bỏ.
fn text_path(text: &str, size: f32, cx: f32, cy: f32) -> Option<(tiny_skia::Path, f32)> {
    let face = ttf_parser::Face::parse(DIGITS_TTF, 0).ok()?;
    let scale = size / face.units_per_em() as f32;
    let glyphs: Vec<_> = text.chars().filter_map(|c| face.glyph_index(c)).collect();
    let width: f32 = glyphs.iter().map(|g| face.glyph_hor_advance(*g).unwrap_or(0) as f32 * scale).sum();
    // Chữ số cao bằng "cap height"; canh giữa theo chiều dọc bằng nửa chiều cao đó.
    let cap = face.capital_height().unwrap_or((face.units_per_em() as f32 * 0.7) as i16) as f32 * scale;
    let mut builder = PathBuilder::new();
    let mut x = cx - width / 2.0;
    let baseline = cy + cap / 2.0;
    for glyph in glyphs {
        let mut outline = Outline { builder: &mut builder, scale, x, baseline };
        face.outline_glyph(glyph, &mut outline);
        x += face.glyph_hor_advance(glyph).unwrap_or(0) as f32 * scale;
    }
    builder.finish().map(|path| (path, width))
}

fn fill_circle(pixmap: &mut Pixmap, cx: f32, cy: f32, r: f32, color: Color) {
    if let Some(path) = PathBuilder::from_circle(cx, cy, r) {
        let mut paint = Paint::default();
        paint.set_color(color);
        paint.anti_alias = true;
        pixmap.fill_path(&path, &paint, FillRule::Winding, Transform::identity(), None);
    }
}

fn fill_pill(pixmap: &mut Pixmap, x: f32, y: f32, w: f32, h: f32, color: Color) {
    let r = h / 2.0;
    let mut builder = PathBuilder::new();
    if w <= h {
        if let Some(path) = PathBuilder::from_circle(x + w / 2.0, y + r, r) {
            let mut paint = Paint::default();
            paint.set_color(color);
            paint.anti_alias = true;
            pixmap.fill_path(&path, &paint, FillRule::Winding, Transform::identity(), None);
        }
        return;
    }
    // Hình viên thuốc: hai nửa tròn nối bằng hai cạnh thẳng (đường cong bậc ba xấp xỉ cung tròn).
    let k = 0.552_284_8 * r;
    builder.move_to(x + r, y);
    builder.line_to(x + w - r, y);
    builder.cubic_to(x + w - r + k, y, x + w, y + r - k, x + w, y + r);
    builder.cubic_to(x + w, y + r + k, x + w - r + k, y + h, x + w - r, y + h);
    builder.line_to(x + r, y + h);
    builder.cubic_to(x + r - k, y + h, x, y + r + k, x, y + r);
    builder.cubic_to(x, y + r - k, x + r - k, y, x + r, y);
    builder.close();
    if let Some(path) = builder.finish() {
        let mut paint = Paint::default();
        paint.set_color(color);
        paint.anti_alias = true;
        pixmap.fill_path(&path, &paint, FillRule::Winding, Transform::identity(), None);
    }
}

/// Vùng (theo đơn vị của khung 56×56 logic) của vòng tròn chính: chừa chỗ cho bóng đổ và huy hiệu.
pub const CIRCLE_CENTER: (f32, f32) = (28.0, 29.0);
pub const CIRCLE_RADIUS: f32 = 23.0;

/// Vẽ biểu tượng ở `scale` (DPI/96) với `unread` mục chưa đọc. `hover`: viền xanh nhạt khi rê chuột.
pub fn render(scale: f64, unread: u64, hover: bool) -> Image {
    render_frame(scale, unread, hover, Frame::REST)
}

/// Như `render`, ở một khung hình của hiệu ứng rung: logo lắc quanh tâm (kèm xê dịch ngang nhỏ), huy hiệu nảy.
pub fn render_frame(scale: f64, unread: u64, hover: bool, frame: Frame) -> Image {
    let size = bubble_size(scale).max(16) as u32;
    let mut pixmap = Pixmap::new(size, size).expect("cỡ biểu tượng hợp lệ");
    // Bố cục vẽ theo khung 56 đơn vị rồi phóng theo cỡ thật (`geometry::BUBBLE_LOGICAL` × DPI): mọi phần to theo tỉ lệ.
    let k = size as f32 / 56.0;
    // Vùng bấm rộng hơn hình: vòng tròn gần như trong suốt (alpha 1/255) phủ cả khung, để bấm/kéo sát mép hình (phần bóng mờ) vẫn
    // trúng; bốn góc ngoài vòng vẫn trong suốt hẳn (bấm lọt xuống cửa sổ bên dưới).
    let half = size as f32 / 2.0;
    fill_circle(&mut pixmap, half, half, half, Color::from_rgba8(0, 0, 0, 1));
    let sway = frame.angle_deg / crate::shake::MAX_ANGLE_DEG * 0.8 * k;
    let (cx, cy) = (CIRCLE_CENTER.0 * k + sway, CIRCLE_CENTER.1 * k);
    let r = CIRCLE_RADIUS * k;

    // Bóng đổ mềm: vài vòng mờ dần, lệch xuống một chút.
    for (grow, alpha) in [(3.0f32, 0.05f32), (2.0, 0.07), (1.0, 0.10)] {
        fill_circle(&mut pixmap, cx, cy + 1.2 * k, r + grow * k, Color::from_rgba(0.06, 0.09, 0.16, alpha).unwrap_or(Color::BLACK));
    }
    // Viền (xanh thương hiệu khi rê chuột, xám nhạt khi không) rồi nền trắng.
    let ring = if hover { Color::from_rgba8(0x01, 0x67, 0xd9, 255) } else { Color::from_rgba8(0xe1, 0xe4, 0xea, 255) };
    fill_circle(&mut pixmap, cx, cy, r, ring);
    fill_circle(&mut pixmap, cx, cy, r - (if hover { 2.0 } else { 1.0 }) * k, Color::WHITE);

    if let Some(logo) = logo() {
        let side = 2.0 * r * 0.70;
        let s = side / logo.width().max(1) as f32;
        let transform = Transform::from_row(s, 0.0, 0.0, s, cx - side / 2.0, cy - side / 2.0).post_rotate_at(frame.angle_deg, cx, cy);
        let paint = PixmapPaint { quality: FilterQuality::Bicubic, ..PixmapPaint::default() };
        pixmap.draw_pixmap(0, 0, logo.as_ref(), &paint, transform, None);
    }

    if let Some(text) = badge_text(unread) {
        let h0 = 20.0 * k;
        let font0 = 12.0 * k;
        let text_width = text_path(&text, font0, 0.0, 0.0).map(|(_, w)| w).unwrap_or(font0);
        let w0 = (text_width + 10.0 * k).max(h0);
        let border = 1.5 * k;
        let x0 = (size as f32 - w0 - border - 0.5 * k).max(border);
        let y0 = border + 0.5 * k;
        // Nảy: phóng quanh tâm huy hiệu, giữ trong ảnh.
        let pop = frame.badge_scale.clamp(1.0, 1.3);
        let (w, h, font) = (w0 * pop, h0 * pop, font0 * pop);
        let x = (x0 + w0 / 2.0 - w / 2.0).clamp(border, (size as f32 - w - border).max(border));
        let y = (y0 + h0 / 2.0 - h / 2.0).max(border);
        // Viền trắng tách huy hiệu khỏi logo, rồi nền đỏ, rồi chữ số trắng.
        fill_pill(&mut pixmap, x - border, y - border, w + 2.0 * border, h + 2.0 * border, Color::WHITE);
        fill_pill(&mut pixmap, x, y, w, h, Color::from_rgba8(0xdc, 0x26, 0x26, 255));
        if let Some((path, _)) = text_path(&text, font, x + w / 2.0, y + h / 2.0) {
            let mut paint = Paint::default();
            paint.set_color(Color::WHITE);
            paint.anti_alias = true;
            pixmap.fill_path(&path, &paint, FillRule::Winding, Transform::identity(), None);
        }
    }

    Image { w: size, h: size, rgba: pixmap.take() }
}

/// Điểm (toạ độ trong ảnh) có thuộc phần bấm được của biểu tượng không (vòng tròn hoặc huy hiệu): bấm vào góc trong suốt thì lọt
/// xuống cửa sổ bên dưới (Windows tự làm với cửa sổ layered khi alpha = 0; hàm này dùng cho kiểm thử và xử lý chuột).
pub fn hit(image: &Image, x: u32, y: u32) -> bool {
    x < image.w && y < image.h && image.pixel(x, y)[3] > 24
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ve_dung_co_theo_dpi() {
        for (scale, size) in [(1.0, 64), (1.25, 80), (1.5, 96), (1.75, 112), (2.0, 128)] {
            let image = render(scale, 0, false);
            assert_eq!((image.w, image.h), (size, size));
            assert_eq!(image.rgba.len(), (size * size * 4) as usize);
        }
    }

    #[test]
    fn goc_trong_suot_tam_co_mau_va_alpha_da_nhan() {
        let image = render(1.5, 0, false);
        assert_eq!(image.pixel(0, image.h - 1)[3], 0, "góc dưới trái trong suốt (bấm lọt xuống)");
        assert!(!hit(&image, 0, image.h - 1));
        let center = image.pixel(image.w / 2, image.h / 2 + 1);
        assert_eq!(center[3], 255, "tâm đục");
        assert!(hit(&image, image.w / 2, image.h / 2));
        // Premultiplied: không kênh màu nào vượt alpha.
        for px in image.rgba.chunks_exact(4) {
            assert!(px[0] <= px[3] && px[1] <= px[3] && px[2] <= px[3]);
        }
        // Có logo (màu xanh) ở giữa, không chỉ toàn trắng.
        let blue = (0..image.h).flat_map(|y| (0..image.w).map(move |x| (x, y))).filter(|(x, y)| {
            let p = image.pixel(*x, *y);
            p[3] == 255 && p[2] > 150 && p[0] < 80
        });
        assert!(blue.count() > 50);
    }

    #[test]
    fn huy_hieu_do_khi_co_chua_doc_an_khi_bang_0() {
        let red = |image: &Image| {
            (0..image.h)
                .flat_map(|y| (0..image.w).map(move |x| (x, y)))
                .filter(|(x, y)| {
                    let p = image.pixel(*x, *y);
                    p[3] == 255 && p[0] > 200 && p[1] < 60 && p[2] < 60
                })
                .count()
        };
        let none = render(1.0, 0, false);
        let one = render(1.0, 3, false);
        let many = render(1.0, 250, false);
        assert_eq!(red(&none), 0);
        assert!(red(&one) > 100, "có huy hiệu đỏ");
        assert!(red(&many) > red(&one), "99+ rộng hơn");
        // Huy hiệu nằm góc trên phải.
        let image = render(2.0, 5, false);
        let p = image.pixel(image.w - 12, 20);
        assert!(p[0] > 200 && p[1] < 60, "{p:?}");
        // Chữ số trắng trong huy hiệu.
        let white_in_badge = (0..40).flat_map(|y| (image.w - 40..image.w).map(move |x| (x, y))).any(|(x, y)| image.pixel(x, y) == [255, 255, 255, 255]);
        assert!(white_in_badge);
    }

    #[test]
    fn doi_sang_bgra() {
        let image = Image { w: 1, h: 1, rgba: vec![1, 2, 3, 4] };
        assert_eq!(image.to_bgra(), vec![3, 2, 1, 4]);
    }

    #[test]
    fn re_chuot_doi_vien() {
        let a = render(1.0, 0, false);
        let b = render(1.0, 0, true);
        assert_ne!(a.rgba, b.rgba);
    }

    #[test]
    fn khung_hinh_rung_khac_anh_dung_yen_va_giu_trong_anh() {
        let rest = render(1.5, 5, false);
        let shaking = render_frame(1.5, 5, false, Frame { angle_deg: 12.0, badge_scale: 1.18 });
        assert_eq!((shaking.w, shaking.h), (rest.w, rest.h), "cỡ cửa sổ không đổi khi rung");
        assert_ne!(rest.rgba, shaking.rgba);
        assert_eq!(render_frame(1.5, 5, false, Frame::REST).rgba, rest.rgba);
        // Huy hiệu nảy vẫn nằm trong ảnh, góc dưới trái vẫn trong suốt (bấm lọt).
        assert_eq!(shaking.pixel(0, shaking.h - 1)[3], 0);
        let red = |img: &Image| img.rgba.chunks_exact(4).filter(|p| p[3] == 255 && p[0] > 200 && p[1] < 60 && p[2] < 60).count();
        assert!(red(&shaking) > red(&rest), "huy hiệu to hơn khi nảy");
    }

    #[test]
    fn huy_hieu_doc_duoc_99_khong_tran_vung_bam_rong_hon_hinh() {
        let image = render(1.0, 250, false);
        let red_rows: Vec<u32> = (0..image.h)
            .filter(|y| (0..image.w).any(|x| {
                let p = image.pixel(x, *y);
                p[3] == 255 && p[0] > 200 && p[1] < 60 && p[2] < 60
            }))
            .collect();
        let height = red_rows.last().unwrap() - red_rows.first().unwrap() + 1;
        assert!(height >= 14, "huy hiệu cao {height}px ở 100%");
        // "99+" nằm trọn trong ảnh: cột ngoài cùng không có màu đỏ bị cắt.
        assert!((0..image.h).all(|y| {
            let p = image.pixel(image.w - 1, y);
            !(p[3] == 255 && p[0] > 200 && p[1] < 60)
        }));
        // Vùng bấm thừa: sát mép giữa cạnh trái (ngoài hình) vẫn có alpha > 0 (Windows nhận bấm) nhưng gần như vô hình.
        let edge = image.pixel(1, image.h / 2);
        assert!(edge[3] >= 1 && edge[3] < 24, "{edge:?}");
    }
}
