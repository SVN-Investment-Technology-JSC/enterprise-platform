//! Cắt màn hình kiểu Lightshot/Zalo (mục 5o của `docs/desktop-assistant.md`): phần THUẦN, kiểm thử được trên mọi máy.
//!
//! - Phím tắt toàn cục: đọc/viết chuỗi `Ctrl+Alt+A` ↔ (cờ phím bổ trợ, mã phím ảo Windows), luật hợp lệ, cảnh báo trùng phím của ứng dụng hay gặp.
//! - Bố cục màn hình ảo: hợp mọi màn hình (toạ độ vật lý, PerMonitorV2) thành MỘT khung ảnh; màn hình và con trỏ đổi sang toạ độ trong khung ảnh
//!   (điểm ảnh của khung = điểm ảnh vật lý, nên vùng chọn trên màn 150% hay 100% đều cắt đúng điểm ảnh).
//! - Mã hoá: BMP (đưa khung ảnh vào lớp phủ WebView2), DIB 24 bit (bộ nhớ đệm Windows, dán được vào Zalo/Word/Paint), base64 (gửi ảnh vào trang chat),
//!   đọc PNG do lớp phủ xuất ra.
//! - Lệnh của trang lớp phủ (`ui/screenshot.html`) và tin trả cho trang chat.

use serde::Serialize;
use serde_json::{json, Value};

use crate::geometry::{Monitor, Rect};

/// Cờ phím bổ trợ của `RegisterHotKey` (MOD_ALT, MOD_CONTROL, MOD_SHIFT, MOD_WIN).
pub const MOD_ALT: u32 = 0x1;
pub const MOD_CONTROL: u32 = 0x2;
pub const MOD_SHIFT: u32 = 0x4;
pub const MOD_WIN: u32 = 0x8;

/// Phím tắt mặc định. Chọn Ctrl+Alt+A vì: không trùng Ctrl+Alt+S (chụp màn hình của Zalo PC), Win+Shift+S (Snipping Tool) hay PrintScreen (Windows 11 dành
/// cho Snipping Tool); là phím chụp màn hình quen thuộc của QQ/WeChat/TIM; không phải phím soạn thảo của Word/Excel/trình duyệt; bấm được bằng một tay trái.
pub const DEFAULT_HOTKEY: &str = "Ctrl+Alt+A";

const VK_PAUSE: u32 = 0x13;
const VK_SNAPSHOT: u32 = 0x2C;
const VK_INSERT: u32 = 0x2D;
const VK_F1: u32 = 0x70;
const VK_F4: u32 = 0x73;

/// Một tổ hợp phím tắt: cờ phím bổ trợ (`MOD_*`) và mã phím ảo Windows (`VK_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Hotkey {
    pub modifiers: u32,
    pub vk: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HotkeyError {
    Empty,
    /// Phần không hiểu được (đã cắt ngắn).
    Unknown(String),
    NoKey,
    TwoKeys,
    /// Chữ/số/F1–F12/Insert cần kèm Ctrl, Alt hoặc Win (không thì chiếm mất phím khi gõ).
    NeedModifier,
    /// Tổ hợp của hệ thống (Alt+F4, Win+L) — không cho chiếm.
    Reserved,
}

impl HotkeyError {
    pub fn message(&self) -> String {
        match self {
            HotkeyError::Empty => "Chưa có phím tắt.".into(),
            HotkeyError::Unknown(part) => format!("Không dùng được phím \"{part}\"."),
            HotkeyError::NoKey => "Cần thêm một phím chính (chữ, số hoặc F1–F24) ngoài Ctrl/Alt/Shift/Win.".into(),
            HotkeyError::TwoKeys => "Chỉ chọn một phím chính kèm Ctrl/Alt/Shift/Win.".into(),
            HotkeyError::NeedModifier => "Phím này cần kèm Ctrl, Alt hoặc Win để không chiếm mất phím khi gõ chữ.".into(),
            HotkeyError::Reserved => "Tổ hợp này dành cho Windows, hãy chọn tổ hợp khác.".into(),
        }
    }
}

fn key_from_name(name: &str) -> Option<u32> {
    let upper = name.to_ascii_uppercase();
    let bytes = upper.as_bytes();
    if bytes.len() == 1 && (bytes[0].is_ascii_uppercase() || bytes[0].is_ascii_digit()) {
        return Some(bytes[0] as u32);
    }
    if let Some(number) = upper.strip_prefix('F').and_then(|n| n.parse::<u32>().ok()) {
        if (1..=24).contains(&number) && !upper[1..].starts_with('0') {
            return Some(VK_F1 + number - 1);
        }
    }
    match upper.as_str() {
        "PRINTSCREEN" | "PRTSC" | "PRTSCN" | "PRINT" | "SNAPSHOT" => Some(VK_SNAPSHOT),
        "INSERT" | "INS" => Some(VK_INSERT),
        "PAUSE" | "BREAK" => Some(VK_PAUSE),
        _ => None,
    }
}

fn key_name(vk: u32) -> String {
    match vk {
        0x41..=0x5A | 0x30..=0x39 => char::from_u32(vk).map(String::from).unwrap_or_default(),
        v if (VK_F1..VK_F1 + 24).contains(&v) => format!("F{}", v - VK_F1 + 1),
        VK_SNAPSHOT => "PrintScreen".into(),
        VK_INSERT => "Insert".into(),
        VK_PAUSE => "Pause".into(),
        other => format!("0x{other:02X}"),
    }
}

impl Hotkey {
    /// Đọc `Ctrl+Alt+A`, `ctrl + shift + f9`, `Win+PrtSc`… (không phân biệt hoa thường, bỏ khoảng trắng, phím bổ trợ theo thứ tự nào cũng được).
    pub fn parse(text: &str) -> Result<Hotkey, HotkeyError> {
        let text = text.trim();
        if text.is_empty() {
            return Err(HotkeyError::Empty);
        }
        if text.len() > 64 {
            return Err(HotkeyError::Unknown(text.chars().take(20).collect()));
        }
        let mut modifiers = 0u32;
        let mut key: Option<u32> = None;
        for part in text.split('+').map(str::trim) {
            let flag = match part.to_ascii_lowercase().as_str() {
                "ctrl" | "control" => Some(MOD_CONTROL),
                "alt" => Some(MOD_ALT),
                "shift" => Some(MOD_SHIFT),
                "win" | "windows" | "meta" | "super" | "cmd" => Some(MOD_WIN),
                _ => None,
            };
            if let Some(flag) = flag {
                modifiers |= flag;
                continue;
            }
            let Some(vk) = key_from_name(part) else {
                return Err(if part.is_empty() { HotkeyError::NoKey } else { HotkeyError::Unknown(part.chars().take(20).collect()) });
            };
            if key.is_some() {
                return Err(HotkeyError::TwoKeys);
            }
            key = Some(vk);
        }
        let vk = key.ok_or(HotkeyError::NoKey)?;
        let hotkey = Hotkey { modifiers, vk };
        let strong = modifiers & (MOD_CONTROL | MOD_ALT | MOD_WIN) != 0;
        let may_be_bare = vk == VK_SNAPSHOT || vk == VK_PAUSE || (VK_F1 + 12..VK_F1 + 24).contains(&vk);
        if !strong && !may_be_bare {
            return Err(HotkeyError::NeedModifier);
        }
        if (modifiers == MOD_ALT && vk == VK_F4) || (modifiers == MOD_WIN && vk == b'L' as u32) {
            return Err(HotkeyError::Reserved);
        }
        Ok(hotkey)
    }

    /// Chuỗi chuẩn để lưu và hiện: `Ctrl+Alt+Shift+Win+<phím>`.
    pub fn label(&self) -> String {
        let mut parts: Vec<String> = Vec::new();
        for (flag, name) in [(MOD_CONTROL, "Ctrl"), (MOD_ALT, "Alt"), (MOD_SHIFT, "Shift"), (MOD_WIN, "Win")] {
            if self.modifiers & flag != 0 {
                parts.push(name.to_owned());
            }
        }
        parts.push(key_name(self.vk));
        parts.join("+")
    }

    /// Ứng dụng hay gặp đã dùng tổ hợp này (chỉ cảnh báo: phím vẫn lưu, đăng ký thất bại thì app báo riêng).
    pub fn known_conflict(&self) -> Option<&'static str> {
        match (self.modifiers, self.vk) {
            (m, v) if m == MOD_CONTROL | MOD_ALT && v == b'S' as u32 => Some("Zalo PC dùng Ctrl+Alt+S để chụp màn hình."),
            (m, v) if m == MOD_WIN | MOD_SHIFT && v == b'S' as u32 => Some("Windows dùng Win+Shift+S cho Snipping Tool."),
            (0, VK_SNAPSHOT) => Some("Windows 11 có thể dùng phím PrintScreen để mở Snipping Tool."),
            _ => None,
        }
    }
}

/// Chuỗi phím đã lưu → phím tắt dùng được; hỏng thì dùng mặc định (tệp cài đặt sửa tay hay bản cũ).
pub fn hotkey_or_default(text: &str) -> Hotkey {
    Hotkey::parse(text).or_else(|_| Hotkey::parse(DEFAULT_HOTKEY)).expect("phím mặc định hợp lệ")
}

/// Một màn hình trong khung ảnh (toạ độ điểm ảnh của khung, gốc là góc trên trái của màn hình ảo).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ShotMonitor {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    /// Tỉ lệ DPI của màn hình đó (1.0 = 100%, 1.5 = 150%).
    pub scale: f64,
    pub primary: bool,
}

/// Cạnh tối đa của khung ảnh (giới hạn canvas của Chromium), số điểm ảnh tối đa (~ 3 màn 4K).
pub const MAX_SIDE: i32 = 16_384;
pub const MAX_PIXELS: u64 = 3 * 3840 * 2160;

/// Màn hình ảo: chỗ của khung ảnh trên màn hình (toạ độ vật lý, có thể âm khi màn phụ nằm bên trái/trên màn chính), các màn hình trong khung, con trỏ lúc chụp.
#[derive(Debug, Clone, PartialEq)]
pub struct Layout {
    /// Chỗ + cỡ của khung ảnh trên màn hình ảo (cũng là chỗ + cỡ của cửa sổ lớp phủ).
    pub screen: Rect,
    pub monitors: Vec<ShotMonitor>,
    /// Con trỏ chuột trong khung ảnh (để trang hiện lời nhắc và chọn cả màn hình khi chỉ bấm một cái).
    pub cursor: (i32, i32),
}

/// Hợp mọi màn hình thành một khung ảnh. Không có màn hình nào / quá lớn thì `None`.
pub fn layout(monitors: &[Monitor], cursor: (i32, i32)) -> Option<Layout> {
    let usable: Vec<&Monitor> = monitors.iter().filter(|m| m.bounds.w > 0 && m.bounds.h > 0).collect();
    let first = usable.first()?;
    let (mut left, mut top, mut right, mut bottom) = (first.bounds.x, first.bounds.y, first.bounds.right(), first.bounds.bottom());
    for monitor in &usable {
        left = left.min(monitor.bounds.x);
        top = top.min(monitor.bounds.y);
        right = right.max(monitor.bounds.right());
        bottom = bottom.max(monitor.bounds.bottom());
    }
    let screen = Rect::new(left, top, right - left, bottom - top);
    if screen.w > MAX_SIDE || screen.h > MAX_SIDE || (screen.w as u64) * (screen.h as u64) > MAX_PIXELS {
        return None;
    }
    let monitors = usable
        .iter()
        .map(|m| ShotMonitor { x: m.bounds.x - left, y: m.bounds.y - top, w: m.bounds.w, h: m.bounds.h, scale: m.scale, primary: m.primary })
        .collect();
    let cursor = ((cursor.0 - left).clamp(0, screen.w - 1), (cursor.1 - top).clamp(0, screen.h - 1));
    Some(Layout { screen, monitors, cursor })
}

impl Layout {
    /// Màn hình chứa điểm (toạ độ khung ảnh).
    pub fn monitor_at(&self, x: i32, y: i32) -> Option<usize> {
        self.monitors.iter().position(|m| x >= m.x && x < m.x + m.w && y >= m.y && y < m.y + m.h)
    }

    /// Vùng cắt trang báo (điểm ảnh của khung): phải nằm trọn trong khung và có cỡ thật. Sai thì `None` (bỏ, không tin trang).
    pub fn crop(&self, x: i64, y: i64, w: i64, h: i64) -> Option<Rect> {
        let (fw, fh) = (self.screen.w as i64, self.screen.h as i64);
        if x < 0 || y < 0 || w < 1 || h < 1 || x + w > fw || y + h > fh {
            return None;
        }
        Some(Rect::new(x as i32, y as i32, w as i32, h as i32))
    }

    /// Vùng cắt (khung ảnh) → toạ độ màn hình vật lý (để ghi nhật ký / đặt cửa sổ cạnh vùng chọn).
    pub fn to_screen(&self, rect: Rect) -> Rect {
        Rect::new(rect.x + self.screen.x, rect.y + self.screen.y, rect.w, rect.h)
    }

    /// Đổi một vùng chọn theo điểm CSS của trang lớp phủ sang điểm ảnh của khung: trang báo bề rộng/cao CSS của nó, khung có `screen.w × screen.h`
    /// điểm ảnh nên mỗi điểm CSS là `screen.w / css_w` điểm ảnh (bằng tỉ lệ DPI của cửa sổ lớp phủ). Mép trái/trên làm tròn xuống, phải/dưới làm
    /// tròn lên (không hụt điểm ảnh nào đã nằm trong vùng chọn), rồi kẹp vào khung. Trang (`ui/screenshot.html`) dùng đúng công thức này.
    pub fn css_to_pixels(&self, css: (f64, f64, f64, f64), css_size: (f64, f64)) -> Option<Rect> {
        let (cw, ch) = css_size;
        if !(cw > 0.0 && ch > 0.0) {
            return None;
        }
        let (kx, ky) = (self.screen.w as f64 / cw, self.screen.h as f64 / ch);
        let (x0, y0) = (css.0.min(css.0 + css.2), css.1.min(css.1 + css.3));
        let (x1, y1) = (css.0.max(css.0 + css.2), css.1.max(css.1 + css.3));
        let left = ((x0 * kx).floor() as i64).clamp(0, self.screen.w as i64);
        let top = ((y0 * ky).floor() as i64).clamp(0, self.screen.h as i64);
        let right = ((x1 * kx).ceil() as i64).clamp(0, self.screen.w as i64);
        let bottom = ((y1 * ky).ceil() as i64).clamp(0, self.screen.h as i64);
        self.crop(left, top, right - left, bottom - top)
    }

    /// Thông tin cho trang lớp phủ (`window.__SHOT`): cỡ khung, màn hình, con trỏ, được gửi vào chat không, phím tắt đang dùng.
    pub fn page_info(&self, can_send: bool, hotkey: Option<&str>) -> Value {
        json!({
            "width": self.screen.w,
            "height": self.screen.h,
            "monitors": self.monitors,
            "cursor": { "x": self.cursor.0, "y": self.cursor.1 },
            "canSend": can_send,
            "hotkey": hotkey,
        })
    }
}

/// Khung ảnh BGRA (hàng trên cùng trước) → tệp BMP 32 bit trên-xuống (trình duyệt đọc thẳng, không phải nén như PNG nên mở lớp phủ nhanh).
pub fn bmp_top_down(width: u32, height: u32, bgra: &[u8]) -> Option<Vec<u8>> {
    let size = (width as usize).checked_mul(height as usize)?.checked_mul(4)?;
    if width == 0 || height == 0 || bgra.len() != size || size > u32::MAX as usize - 54 {
        return None;
    }
    let mut out = Vec::with_capacity(54 + size);
    out.extend_from_slice(b"BM");
    out.extend_from_slice(&((54 + size) as u32).to_le_bytes());
    out.extend_from_slice(&[0, 0, 0, 0]);
    out.extend_from_slice(&54u32.to_le_bytes());
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(width as i32).to_le_bytes());
    out.extend_from_slice(&(-(height as i32)).to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&32u16.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes()); // BI_RGB
    out.extend_from_slice(&(size as u32).to_le_bytes());
    out.extend_from_slice(&2835i32.to_le_bytes());
    out.extend_from_slice(&2835i32.to_le_bytes());
    out.extend_from_slice(&[0; 8]);
    out.extend_from_slice(bgra);
    Some(out)
}

/// Ảnh RGBA (hàng trên cùng trước) → CF_DIB 24 bit (BITMAPINFOHEADER + hàng dưới-lên, BGR, mỗi hàng đệm đủ bội 4). 24 bit là dạng mọi ứng dụng đọc
/// được (Paint, Word, Zalo, Outlook…); Windows tự sinh CF_BITMAP/CF_DIBV5 từ đây.
pub fn dib24_bottom_up(width: u32, height: u32, rgba: &[u8]) -> Option<Vec<u8>> {
    let (w, h) = (width as usize, height as usize);
    if w == 0 || h == 0 || rgba.len() != w.checked_mul(h)?.checked_mul(4)? {
        return None;
    }
    let stride = (w * 3 + 3) & !3;
    let image = stride.checked_mul(h)?;
    let mut out = Vec::with_capacity(40 + image);
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(width as i32).to_le_bytes());
    out.extend_from_slice(&(height as i32).to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&24u16.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&(image as u32).to_le_bytes());
    out.extend_from_slice(&2835i32.to_le_bytes());
    out.extend_from_slice(&2835i32.to_le_bytes());
    out.extend_from_slice(&[0; 8]);
    for row in (0..h).rev() {
        let line = &rgba[row * w * 4..(row + 1) * w * 4];
        for pixel in line.chunks_exact(4) {
            out.extend_from_slice(&[pixel[2], pixel[1], pixel[0]]);
        }
        out.resize(out.len() + (stride - w * 3), 0);
    }
    Some(out)
}

/// Ảnh tối đa trang lớp phủ được gửi (PNG).
pub const MAX_PNG_BYTES: usize = 96 * 1024 * 1024;

/// Ảnh PNG đã đọc: cỡ và điểm ảnh RGBA 8 bit.
pub struct Decoded {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

pub fn is_png(bytes: &[u8]) -> bool {
    bytes.len() > 8 && bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) && bytes.len() <= MAX_PNG_BYTES
}

/// Đọc PNG (do canvas của trang xuất) thành RGBA 8 bit; không quá `max_pixels`.
pub fn decode_png(bytes: &[u8], max_pixels: u64) -> Result<Decoded, String> {
    if !is_png(bytes) {
        return Err("không phải ảnh PNG".into());
    }
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().map_err(|e| format!("PNG hỏng: {e}"))?;
    let (width, height) = (reader.info().width, reader.info().height);
    if width == 0 || height == 0 || (width as u64) * (height as u64) > max_pixels {
        return Err(format!("ảnh {width}x{height} quá lớn"));
    }
    let mut buffer = vec![0; reader.output_buffer_size().ok_or("PNG quá lớn")?];
    let info = reader.next_frame(&mut buffer).map_err(|e| format!("PNG hỏng: {e}"))?;
    buffer.truncate(info.buffer_size());
    let rgba = match info.color_type {
        png::ColorType::Rgba => buffer,
        png::ColorType::Rgb => buffer.chunks_exact(3).flat_map(|p| [p[0], p[1], p[2], 255]).collect(),
        png::ColorType::Grayscale => buffer.iter().flat_map(|g| [*g, *g, *g, 255]).collect(),
        png::ColorType::GrayscaleAlpha => buffer.chunks_exact(2).flat_map(|p| [p[0], p[0], p[0], p[1]]).collect(),
        png::ColorType::Indexed => return Err("PNG bảng màu chưa được mở rộng".into()),
    };
    if rgba.len() != width as usize * height as usize * 4 {
        return Err("PNG sai cỡ".into());
    }
    Ok(Decoded { width, height, rgba })
}

/// Cỡ (rộng, cao) ghi trong phần đầu PNG mà không giải nén.
pub fn png_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if !is_png(bytes) || bytes.len() < 24 || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().ok()?);
    let height = u32::from_be_bytes(bytes[20..24].try_into().ok()?);
    Some((width, height))
}

/// Base64 chuẩn (có `=`), để gửi ảnh vào trang chat qua `PostWebMessageAsJson`.
pub fn base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (b[0] as u32) << 16 | (b[1] as u32) << 8 | b[2] as u32;
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { TABLE[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[n as usize & 63] as char } else { '=' });
    }
    out
}

/// Tên tệp ảnh theo giờ địa phương, giống web: `man-hinh-20261210-142530.png`.
pub fn file_name(year: u16, month: u16, day: u16, hour: u16, minute: u16, second: u16) -> String {
    format!("man-hinh-{year:04}{month:02}{day:02}-{hour:02}{minute:02}{second:02}.png")
}

/// Việc người dùng chọn trên thanh công cụ của lớp phủ (trang gửi ảnh PNG bằng `POST /action/<việc>`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShotAction {
    /// Chép vào bộ nhớ đệm của Windows (Ctrl+C, Enter, nút Sao chép).
    Copy,
    /// Gửi vào ô soạn của cuộc trò chuyện đã mở lớp phủ.
    Send,
    /// Lưu thành tệp (hộp "Lưu thành").
    Save,
}

/// `svnshot://localhost/action/copy?x=10&y=20&w=300&h=200` → việc + vùng cắt (điểm ảnh của khung) trang báo.
pub fn parse_action(uri: &str) -> Option<(ShotAction, Option<(i64, i64, i64, i64)>)> {
    let path = uri.split_once("://").map(|(_, rest)| rest).unwrap_or(uri);
    let path = path.split_once('/').map(|(_, rest)| rest).unwrap_or("");
    let (path, query) = path.split_once('?').unwrap_or((path, ""));
    let action = match path.trim_end_matches('/') {
        "action/copy" => ShotAction::Copy,
        "action/send" => ShotAction::Send,
        "action/save" => ShotAction::Save,
        _ => return None,
    };
    let value = |name: &str| query.split('&').find_map(|pair| pair.strip_prefix(name)?.strip_prefix('=')?.parse::<i64>().ok());
    let crop = match (value("x"), value("y"), value("w"), value("h")) {
        (Some(x), Some(y), Some(w), Some(h)) => Some((x, y, w, h)),
        _ => None,
    };
    Some((action, crop))
}

/// Lệnh trang lớp phủ gửi qua `window.ipc.postMessage` (JSON).
#[derive(Debug, Clone, PartialEq)]
pub enum ShotCommand {
    /// Đã vẽ xong khung ảnh: hiện cửa sổ. Kèm cỡ CSS và tỉ lệ điểm ảnh của trang (kiểm lớp phủ phủ đúng màn hình ảo).
    Ready { css_w: f64, css_h: f64, dpr: f64 },
    /// Esc, chuột phải, nút Huỷ.
    Cancel,
    /// Dòng chẩn đoán (đã bỏ ký tự điều khiển, cắt 300 ký tự).
    Log(String),
}

pub fn parse_command(text: &str) -> Option<ShotCommand> {
    if text.len() > 4096 {
        return None;
    }
    let value: Value = serde_json::from_str(text).ok()?;
    let number = |key: &str| value.get(key).and_then(Value::as_f64).filter(|n| n.is_finite() && *n > 0.0 && *n < 1.0e6);
    Some(match value.get("cmd")?.as_str()? {
        "ready" => ShotCommand::Ready { css_w: number("cssWidth")?, css_h: number("cssHeight")?, dpr: number("dpr").unwrap_or(1.0) },
        "cancel" => ShotCommand::Cancel,
        "log" => {
            let raw = value.get("message")?.as_str()?;
            let clean: String = raw.chars().filter(|c| !c.is_control()).take(300).collect();
            ShotCommand::Log(crate::chat::mask_queries(clean.trim()))
        }
        _ => return None,
    })
}

/// Mã lượt chụp do trang chat đặt (`{type:'screenshot', id}`): 1–64 ký tự chữ, số, `-`, `_`.
pub fn valid_request_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Kết quả của một lượt chụp do trang chat xin, gửi lại đúng trang đó.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShotOutcome {
    /// Ảnh PNG để trang đưa vào ô soạn như ảnh dán (tên tệp, base64).
    Sent { name: String, data: String },
    Copied,
    Saved,
    Cancelled,
    Failed(String),
}

/// Tin app → trang chat: `{type:'screenshot-result', id, status, name?, mime?, data?, message?}`.
pub fn result_message(id: &str, outcome: &ShotOutcome) -> String {
    let value = match outcome {
        ShotOutcome::Sent { name, data } => json!({ "type": "screenshot-result", "id": id, "status": "sent", "name": name, "mime": "image/png", "data": data }),
        ShotOutcome::Copied => json!({ "type": "screenshot-result", "id": id, "status": "copied" }),
        ShotOutcome::Saved => json!({ "type": "screenshot-result", "id": id, "status": "saved" }),
        ShotOutcome::Cancelled => json!({ "type": "screenshot-result", "id": id, "status": "cancelled" }),
        ShotOutcome::Failed(message) => json!({ "type": "screenshot-result", "id": id, "status": "error", "message": message }),
    };
    value.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn monitor(key: &str, x: i32, y: i32, w: i32, h: i32, scale: f64, primary: bool) -> Monitor {
        Monitor { key: key.into(), bounds: Rect::new(x, y, w, h), work: Rect::new(x, y, w, h - 40), scale, primary }
    }

    #[test]
    fn phim_tat_doc_viet_chuan_hoa() {
        let hotkey = Hotkey::parse("ctrl + alt + a").unwrap();
        assert_eq!(hotkey, Hotkey { modifiers: MOD_CONTROL | MOD_ALT, vk: 0x41 });
        assert_eq!(hotkey.label(), "Ctrl+Alt+A");
        assert_eq!(Hotkey::parse("Shift+Win+Control+9").unwrap().label(), "Ctrl+Shift+Win+9");
        assert_eq!(Hotkey::parse("Alt+F12").unwrap(), Hotkey { modifiers: MOD_ALT, vk: 0x7B });
        assert_eq!(Hotkey::parse("Ctrl+PrtSc").unwrap().label(), "Ctrl+PrintScreen");
        assert_eq!(Hotkey::parse("PrintScreen").unwrap(), Hotkey { modifiers: 0, vk: 0x2C }, "PrintScreen một mình được");
        assert_eq!(Hotkey::parse("F13").unwrap().label(), "F13");
        assert_eq!(Hotkey::parse("Meta+Shift+X").unwrap().label(), "Shift+Win+X");
        for text in ["Ctrl+Alt+A", "Ctrl+Shift+F9", "Win+PrintScreen", "Alt+Pause", "Ctrl+Insert", "F24"] {
            assert_eq!(Hotkey::parse(text).unwrap().label(), text, "đọc rồi viết lại phải y nguyên");
        }
        assert_eq!(Hotkey::parse(DEFAULT_HOTKEY).unwrap().label(), DEFAULT_HOTKEY);
    }

    #[test]
    fn phim_tat_sai_hoac_chiem_phim_go_thi_tu_choi() {
        assert_eq!(Hotkey::parse(""), Err(HotkeyError::Empty));
        assert_eq!(Hotkey::parse("Ctrl+Alt"), Err(HotkeyError::NoKey));
        assert_eq!(Hotkey::parse("Ctrl++"), Err(HotkeyError::NoKey));
        assert_eq!(Hotkey::parse("Ctrl+A+B"), Err(HotkeyError::TwoKeys));
        assert_eq!(Hotkey::parse("A"), Err(HotkeyError::NeedModifier));
        assert_eq!(Hotkey::parse("Shift+A"), Err(HotkeyError::NeedModifier), "Shift+chữ là gõ chữ hoa");
        assert_eq!(Hotkey::parse("F5"), Err(HotkeyError::NeedModifier), "F5 trần là làm mới trang");
        assert_eq!(Hotkey::parse("Shift+F10"), Err(HotkeyError::NeedModifier));
        assert_eq!(Hotkey::parse("Alt+F4"), Err(HotkeyError::Reserved));
        assert_eq!(Hotkey::parse("Win+L"), Err(HotkeyError::Reserved));
        assert!(matches!(Hotkey::parse("Ctrl+Alt+Enter"), Err(HotkeyError::Unknown(_))));
        assert!(matches!(Hotkey::parse("Ctrl+F0"), Err(HotkeyError::Unknown(_))));
        assert!(matches!(Hotkey::parse("Ctrl+F25"), Err(HotkeyError::Unknown(_))));
        assert!(matches!(Hotkey::parse("Ctrl+F01"), Err(HotkeyError::Unknown(_))));
        assert!(matches!(Hotkey::parse(&"Ctrl+".repeat(40)), Err(HotkeyError::Unknown(_))));
        for error in [HotkeyError::Empty, HotkeyError::NoKey, HotkeyError::TwoKeys, HotkeyError::NeedModifier, HotkeyError::Reserved, HotkeyError::Unknown("x".into())] {
            assert!(!error.message().is_empty());
        }
        // Tệp cài đặt hỏng: dùng mặc định.
        assert_eq!(hotkey_or_default("rác").label(), DEFAULT_HOTKEY);
        assert_eq!(hotkey_or_default("Ctrl+Shift+Q").label(), "Ctrl+Shift+Q");
    }

    #[test]
    fn canh_bao_trung_phim_zalo_snipping_va_mac_dinh_khong_trung() {
        assert!(Hotkey::parse("Ctrl+Alt+S").unwrap().known_conflict().unwrap().contains("Zalo"));
        assert!(Hotkey::parse("Shift+Win+S").unwrap().known_conflict().unwrap().contains("Snipping"));
        assert!(Hotkey::parse("PrintScreen").unwrap().known_conflict().is_some());
        assert_eq!(Hotkey::parse(DEFAULT_HOTKEY).unwrap().known_conflict(), None);
        assert_eq!(Hotkey::parse("Ctrl+Shift+S").unwrap().known_conflict(), None);
    }

    #[test]
    fn man_hinh_ao_hai_man_khac_dpi_va_toa_do_am() {
        // Màn chính 1920x1080 @100% ở (0,0); màn phụ 2560x1440 @150% ở BÊN TRÁI, lệch lên trên 200 điểm ảnh.
        let monitors = [monitor("A", 0, 0, 1920, 1080, 1.0, true), monitor("B", -2560, -200, 2560, 1440, 1.5, false)];
        let layout = layout(&monitors, (100, 50)).unwrap();
        assert_eq!(layout.screen, Rect::new(-2560, -200, 4480, 1440));
        assert_eq!(layout.monitors[0], ShotMonitor { x: 2560, y: 200, w: 1920, h: 1080, scale: 1.0, primary: true });
        assert_eq!(layout.monitors[1], ShotMonitor { x: 0, y: 0, w: 2560, h: 1440, scale: 1.5, primary: false });
        assert_eq!(layout.cursor, (2660, 250), "con trỏ đổi sang toạ độ khung ảnh");
        assert_eq!(layout.monitor_at(2660, 250), Some(0));
        assert_eq!(layout.monitor_at(10, 10), Some(1));
        assert_eq!(layout.monitor_at(3000, 100), None, "khoảng trống phía trên màn chính không thuộc màn nào");
        // Vùng cắt (khung ảnh) → màn hình vật lý: góc trên trái của màn chính là (0,0).
        assert_eq!(layout.to_screen(Rect::new(2560, 200, 10, 10)), Rect::new(0, 0, 10, 10));
        let info = layout.page_info(true, Some("Ctrl+Alt+A"));
        assert_eq!((info["width"].as_i64(), info["height"].as_i64(), info["canSend"].as_bool()), (Some(4480), Some(1440), Some(true)));
        assert_eq!(info["monitors"][1]["scale"].as_f64(), Some(1.5));
        assert_eq!(info["cursor"]["x"].as_i64(), Some(2660));
        // Con trỏ ngoài màn (vừa rút màn) bị kẹp vào khung.
        assert_eq!(super::layout(&monitors, (99_999, -99_999)).unwrap().cursor, (4479, 0));
        assert_eq!(super::layout(&[], (0, 0)), None);
        assert_eq!(super::layout(&[monitor("X", 0, 0, 20_000, 1000, 1.0, true)], (0, 0)), None, "quá giới hạn canvas");
    }

    #[test]
    fn vung_chon_css_doi_ra_diem_anh_theo_dpi() {
        let monitors = [monitor("A", 0, 0, 1920, 1080, 1.0, true), monitor("B", 1920, 0, 2880, 1620, 1.5, false)];
        let layout = layout(&monitors, (0, 0)).unwrap();
        assert_eq!(layout.screen, Rect::new(0, 0, 4800, 1620));
        // Cửa sổ lớp phủ ở 150%: trang thấy 3200x1080 điểm CSS cho 4800x1620 điểm ảnh.
        let css = (3200.0, 1080.0);
        assert_eq!(layout.css_to_pixels((100.0, 100.0, 200.0, 50.0), css), Some(Rect::new(150, 150, 300, 75)));
        // Kéo ngược (phải → trái, dưới → trên) cho cùng vùng.
        assert_eq!(layout.css_to_pixels((300.0, 150.0, -200.0, -50.0), css), Some(Rect::new(150, 150, 300, 75)));
        // Mép lẻ: trái/trên làm tròn xuống, phải/dưới làm tròn lên.
        assert_eq!(layout.css_to_pixels((10.3, 10.3, 10.0, 10.0), css), Some(Rect::new(15, 15, 16, 16)));
        // Vượt khung bị kẹp; vùng rỗng / cỡ CSS hỏng thì None.
        assert_eq!(layout.css_to_pixels((3100.0, 1000.0, 500.0, 500.0), css), Some(Rect::new(4650, 1500, 150, 120)));
        assert_eq!(layout.css_to_pixels((5000.0, 10.0, 10.0, 10.0), css), None);
        assert_eq!(layout.css_to_pixels((10.0, 10.0, 10.0, 10.0), (0.0, 1080.0)), None);
        // Cửa sổ lớp phủ ở 100%: 1 điểm CSS = 1 điểm ảnh.
        assert_eq!(layout.css_to_pixels((1920.0, 0.0, 2880.0, 1620.0), (4800.0, 1620.0)), Some(Rect::new(1920, 0, 2880, 1620)));
        // Vùng cắt trang báo kèm ảnh: phải nằm trọn trong khung.
        assert_eq!(layout.crop(0, 0, 4800, 1620), Some(Rect::new(0, 0, 4800, 1620)));
        assert_eq!(layout.crop(1, 0, 4800, 1620), None);
        assert_eq!(layout.crop(-1, 0, 10, 10), None);
        assert_eq!(layout.crop(0, 0, 0, 10), None);
    }

    #[test]
    fn bmp_tren_xuong_dung_dau_tep() {
        let pixels = [1u8, 2, 3, 255, 4, 5, 6, 255];
        let bmp = bmp_top_down(2, 1, &pixels).unwrap();
        assert_eq!(&bmp[0..2], b"BM");
        assert_eq!(u32::from_le_bytes(bmp[2..6].try_into().unwrap()), 62);
        assert_eq!(u32::from_le_bytes(bmp[10..14].try_into().unwrap()), 54);
        assert_eq!(i32::from_le_bytes(bmp[18..22].try_into().unwrap()), 2);
        assert_eq!(i32::from_le_bytes(bmp[22..26].try_into().unwrap()), -1, "chiều cao âm = hàng trên cùng trước");
        assert_eq!(u16::from_le_bytes(bmp[28..30].try_into().unwrap()), 32);
        assert_eq!(&bmp[54..], &pixels);
        assert_eq!(bmp_top_down(2, 2, &pixels), None, "thiếu điểm ảnh");
        assert_eq!(bmp_top_down(0, 1, &[]), None);
    }

    #[test]
    fn dib_24_bit_duoi_len_dem_hang() {
        // 3x2: mỗi hàng 9 byte → đệm 12 byte.
        let mut rgba = Vec::new();
        for i in 0..6u8 {
            rgba.extend_from_slice(&[i * 10, i * 10 + 1, i * 10 + 2, 255]);
        }
        let dib = dib24_bottom_up(3, 2, &rgba).unwrap();
        assert_eq!(dib.len(), 40 + 24);
        assert_eq!(u32::from_le_bytes(dib[0..4].try_into().unwrap()), 40);
        assert_eq!(i32::from_le_bytes(dib[8..12].try_into().unwrap()), 2, "chiều cao dương = hàng dưới cùng trước");
        assert_eq!(u16::from_le_bytes(dib[14..16].try_into().unwrap()), 24);
        assert_eq!(u32::from_le_bytes(dib[20..24].try_into().unwrap()), 24);
        // Hàng đầu tiên trong tệp là hàng DƯỚI của ảnh (điểm 3, 4, 5), dạng BGR.
        assert_eq!(&dib[40..43], &[32, 31, 30]);
        assert_eq!(&dib[49..52], &[0, 0, 0], "đệm");
        assert_eq!(&dib[52..55], &[2, 1, 0]);
        assert_eq!(dib24_bottom_up(3, 3, &rgba), None);
    }

    fn encode_png(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut out, width, height);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().unwrap();
            writer.write_image_data(rgba).unwrap();
        }
        out
    }

    #[test]
    fn doc_png_cua_trang_va_gioi_han() {
        let rgba: Vec<u8> = (0..4 * 3 * 2).map(|i| i as u8).collect();
        let png = encode_png(3, 2, &rgba);
        assert_eq!(png_size(&png), Some((3, 2)));
        let decoded = decode_png(&png, 100).unwrap();
        assert_eq!((decoded.width, decoded.height), (3, 2));
        assert_eq!(decoded.rgba, rgba);
        assert!(decode_png(&png, 5).is_err(), "quá số điểm ảnh cho phép");
        assert!(decode_png(b"GIF89a....", 100).is_err());
        assert!(!is_png(b"\x89PNG"));
        assert_eq!(png_size(b"not png"), None);
    }

    #[test]
    fn base64_chuan() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64(&[0xff, 0xfe, 0x00]), "//4A");
    }

    #[test]
    fn ten_tep_theo_gio() {
        assert_eq!(file_name(2026, 12, 10, 9, 5, 7), "man-hinh-20261210-090507.png");
    }

    #[test]
    fn lenh_cua_trang_lop_phu() {
        assert_eq!(
            parse_command(r#"{"cmd":"ready","cssWidth":3200,"cssHeight":1080,"dpr":1.5}"#),
            Some(ShotCommand::Ready { css_w: 3200.0, css_h: 1080.0, dpr: 1.5 })
        );
        assert_eq!(parse_command(r#"{"cmd":"ready","cssWidth":0,"cssHeight":1080}"#), None);
        assert_eq!(parse_command(r#"{"cmd":"cancel"}"#), Some(ShotCommand::Cancel));
        assert_eq!(parse_command(r#"{"cmd":"log","message":"lỗi\nxuất https://x.test/a?sig=1"}"#), Some(ShotCommand::Log("lỗixuất https://x.test/a ?…".into())));
        assert_eq!(parse_command(r#"{"cmd":"open","url":"https://evil.test"}"#), None);
        assert_eq!(parse_command("rác"), None);
        assert_eq!(parse_action("svnshot://localhost/action/copy?x=10&y=20&w=300&h=200"), Some((ShotAction::Copy, Some((10, 20, 300, 200)))));
        assert_eq!(parse_action("svnshot://localhost/action/send"), Some((ShotAction::Send, None)));
        assert_eq!(parse_action("svnshot://localhost/action/save?x=1"), Some((ShotAction::Save, None)));
        assert_eq!(parse_action("svnshot://localhost/action/delete"), None);
        assert_eq!(parse_action("svnshot://localhost/frame.bmp"), None);
    }

    #[test]
    fn ma_luot_chup_va_tin_tra_cho_trang_chat() {
        assert!(valid_request_id("shot-1a2b_3"));
        assert!(!valid_request_id(""));
        assert!(!valid_request_id("a b"));
        assert!(!valid_request_id(&"a".repeat(65)));
        let sent: Value = serde_json::from_str(&result_message("r1", &ShotOutcome::Sent { name: "man-hinh.png".into(), data: "AAAA".into() })).unwrap();
        assert_eq!(sent, json!({ "type": "screenshot-result", "id": "r1", "status": "sent", "name": "man-hinh.png", "mime": "image/png", "data": "AAAA" }));
        let failed: Value = serde_json::from_str(&result_message("r2", &ShotOutcome::Failed("lỗi".into()))).unwrap();
        assert_eq!((failed["status"].as_str(), failed["message"].as_str()), (Some("error"), Some("lỗi")));
        for (outcome, status) in [(ShotOutcome::Copied, "copied"), (ShotOutcome::Saved, "saved"), (ShotOutcome::Cancelled, "cancelled")] {
            let value: Value = serde_json::from_str(&result_message("r", &outcome)).unwrap();
            assert_eq!(value["status"].as_str(), Some(status));
        }
    }
}
