//! Cắt màn hình kiểu Lightshot/Zalo (mục 5o), phần Windows: phím tắt toàn cục (`RegisterHotKey`), chụp cả màn hình ảo bằng GDI, giấu tạm cửa sổ của app
//! (DWM cloak: không đổi trạng thái/thứ tự cửa sổ), lớp phủ toàn màn hình (cửa sổ không viền, luôn trên cùng, trang `ui/screenshot.html` trong WebView2
//! phục vụ bằng giao thức riêng `svnshot`), chép ảnh vào bộ nhớ đệm Windows (CF_DIB + "PNG"). Mọi quyết định thuần ở `erp_assistant::shot`.

use std::borrow::Cow;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use erp_assistant::geometry::Rect;
use erp_assistant::log;
use erp_assistant::shot::{self, Hotkey, Layout, ShotAction};
use tao::dpi::{PhysicalPosition, PhysicalSize};
use tao::event_loop::{EventLoopProxy, EventLoopWindowTarget};
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
use tao::window::{Window, WindowBuilder, WindowId};
use windows::core::{BOOL, HSTRING};
use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND};
use windows::Win32::Graphics::Dwm::{DwmFlush, DwmSetWindowAttribute, DWMWINDOWATTRIBUTE};
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GdiFlush, GetDC, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    CAPTUREBLT, DIB_RGB_COLORS, HGDIOBJ, SRCCOPY,
};
use windows::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, RegisterClipboardFormatW, SetClipboardData};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::UI::Input::KeyboardAndMouse::{RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS, MOD_NOREPEAT};
use windows::Win32::UI::WindowsAndMessaging::{SetForegroundWindow, SetWindowPos, HWND_TOPMOST, MSG, SWP_NOACTIVATE, WM_HOTKEY};
use wry::http::{Request, Response};
use wry::{NewWindowResponse, WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows};

use super::{webview, Remote, UserEvent};

/// Mã phím tắt của app (một phím duy nhất, đăng ký cho luồng giao diện: `WM_HOTKEY` tới hàng đợi của luồng, `msg_hook` của tao bắt).
pub const HOTKEY_ID: i32 = 0x5356;
const CF_DIB: u32 = 8;
const ERROR_HOTKEY_ALREADY_REGISTERED: i32 = 1409;
/// Trang lớp phủ phải báo sẵn sàng trong chừng này, không thì đóng (không để cửa sổ của app bị giấu mãi).
pub const READY_TIMEOUT: Duration = Duration::from_secs(10);

const PAGE: &str = include_str!("../../ui/screenshot.html");
const PAGE_URL: &str = "http://svnshot.localhost/";
/// Chính sách nội dung của trang lớp phủ: không tải gì ngoài app (script khởi tạo của WebView2 không bị CSP chặn).
const PAGE_CSP: &str = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'";

static HOTKEY_PROXY: OnceLock<Mutex<EventLoopProxy<UserEvent>>> = OnceLock::new();

/// Gắn proxy cho `msg_hook` (gọi một lần ngay sau khi dựng vòng lặp sự kiện).
pub fn set_hotkey_proxy(proxy: EventLoopProxy<UserEvent>) {
    let _ = HOTKEY_PROXY.set(Mutex::new(proxy));
}

/// `msg_hook` của tao: thông điệp `WM_HOTKEY` của app (tới hàng đợi luồng, `hwnd` rỗng) → `UserEvent::Hotkey`. Trả `true` = đã xử lý.
pub fn on_thread_message(msg: *const std::ffi::c_void) -> bool {
    let Some(msg) = (unsafe { (msg as *const MSG).as_ref() }) else { return false };
    if msg.message != WM_HOTKEY || msg.wParam.0 as i32 != HOTKEY_ID {
        return false;
    }
    if let Some(proxy) = HOTKEY_PROXY.get().and_then(|p| p.lock().ok()) {
        let _ = proxy.send_event(UserEvent::Hotkey);
    }
    true
}

/// Đăng ký phím tắt toàn cục (luồng giao diện). Lỗi thì trả câu cho người dùng (trùng ứng dụng khác…).
pub fn register_hotkey(hotkey: Hotkey) -> Result<(), String> {
    let result = unsafe { RegisterHotKey(None, HOTKEY_ID, HOT_KEY_MODIFIERS(hotkey.modifiers) | MOD_NOREPEAT, hotkey.vk) };
    result.map_err(|error| {
        if error.code().0 & 0xFFFF == ERROR_HOTKEY_ALREADY_REGISTERED {
            format!("{} đang được Windows hoặc ứng dụng khác dùng. Hãy chọn tổ hợp khác.", hotkey.label())
        } else {
            format!("Không đăng ký được {} ({error}).", hotkey.label())
        }
    })
}

pub fn unregister_hotkey() {
    let _ = unsafe { UnregisterHotKey(None, HOTKEY_ID) };
}

/// Giấu (`true`) / hiện lại cửa sổ bằng DWM cloak: cửa sổ vẫn "đang hiện" với Windows và với app (không đổi trạng thái, focus, thứ tự), chỉ không vẽ lên màn hình.
pub fn cloak(hwnd: HWND, on: bool) {
    const DWMWA_CLOAK: i32 = 13;
    if hwnd.0.is_null() {
        return;
    }
    let value = BOOL::from(on);
    unsafe {
        let _ = DwmSetWindowAttribute(hwnd, DWMWINDOWATTRIBUTE(DWMWA_CLOAK), &value as *const BOOL as *const _, std::mem::size_of::<BOOL>() as u32);
    }
}

/// Chụp vùng `rect` của màn hình ảo (toạ độ vật lý) thành BGRA, hàng trên cùng trước, kênh alpha = 255. `CAPTUREBLT` để lấy cả cửa sổ trong suốt (layered).
pub fn capture(rect: Rect) -> Result<Vec<u8>, String> {
    if rect.w <= 0 || rect.h <= 0 {
        return Err("màn hình rỗng".into());
    }
    unsafe {
        let screen = GetDC(None);
        if screen.is_invalid() {
            return Err("không lấy được màn hình".into());
        }
        let memory = CreateCompatibleDC(Some(screen));
        let mut info = BITMAPINFO::default();
        info.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: rect.w,
            biHeight: -rect.h,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        };
        let mut bits: *mut std::ffi::c_void = std::ptr::null_mut();
        let result = match CreateDIBSection(Some(memory), &info, DIB_RGB_COLORS, &mut bits, None, 0) {
            Ok(bitmap) if !bits.is_null() => {
                let old = SelectObject(memory, HGDIOBJ(bitmap.0));
                let copied = BitBlt(memory, 0, 0, rect.w, rect.h, Some(screen), rect.x, rect.y, SRCCOPY | CAPTUREBLT);
                let _ = GdiFlush();
                let out = copied.map_err(|e| format!("BitBlt lỗi: {e}")).map(|()| {
                    let len = rect.w as usize * rect.h as usize * 4;
                    let mut pixels = std::slice::from_raw_parts(bits as *const u8, len).to_vec();
                    for alpha in pixels.iter_mut().skip(3).step_by(4) {
                        *alpha = 255;
                    }
                    pixels
                });
                SelectObject(memory, old);
                let _ = DeleteObject(HGDIOBJ(bitmap.0));
                out
            }
            Ok(bitmap) => {
                let _ = DeleteObject(HGDIOBJ(bitmap.0));
                Err("không cấp được bộ nhớ ảnh".into())
            }
            Err(error) => Err(format!("không cấp được bộ nhớ ảnh: {error}")),
        };
        let _ = DeleteDC(memory);
        ReleaseDC(None, screen);
        result
    }
}

/// Khung ảnh đã chụp (hoặc lỗi), chuyển từ luồng chụp về vòng lặp sự kiện.
pub struct Captured {
    pub layout: Layout,
    pub bmp: Result<Vec<u8>, String>,
}

impl std::fmt::Debug for Captured {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let size = self.bmp.as_ref().map(Vec::len);
        f.debug_struct("Captured").field("screen", &self.layout.screen).field("bmp", &size).finish()
    }
}

/// Chụp ở luồng nền (để cửa sổ vừa giấu kịp biến mất khỏi màn hình: chờ DWM vẽ xong một khung hình), rồi báo `UserEvent::ShotCaptured`.
pub fn capture_async(proxy: EventLoopProxy<UserEvent>, layout: Layout) {
    let spawned = std::thread::Builder::new().name("assistant-screenshot".into()).spawn(move || {
        std::thread::sleep(Duration::from_millis(60));
        unsafe {
            let _ = DwmFlush();
            let _ = DwmFlush();
        }
        let started = Instant::now();
        let screen = layout.screen;
        let bmp = capture(screen).and_then(|bgra| shot::bmp_top_down(screen.w as u32, screen.h as u32, &bgra).ok_or_else(|| "khung ảnh sai cỡ".to_owned()));
        log::info(&format!("cắt màn hình: chụp {}x{} trong {} ms", screen.w, screen.h, started.elapsed().as_millis()));
        let _ = proxy.send_event(UserEvent::ShotCaptured(Box::new(Captured { layout, bmp })));
    });
    if let Err(error) = spawned {
        log::warn(&format!("cắt màn hình: không tạo được luồng chụp: {error}"));
    }
}

/// Chép ảnh PNG (do trang lớp phủ xuất) vào bộ nhớ đệm Windows: CF_DIB 24 bit (mọi ứng dụng dán được) + định dạng "PNG" (Office, trình duyệt, Zalo đọc PNG
/// trước). `owner` phải là cửa sổ thật (OpenClipboard với cửa sổ rỗng làm SetClipboardData thất bại).
pub fn copy_png(owner: HWND, png: &[u8]) -> Result<(), String> {
    let decoded = shot::decode_png(png, shot::MAX_PIXELS)?;
    let dib = shot::dib24_bottom_up(decoded.width, decoded.height, &decoded.rgba).ok_or("ảnh sai cỡ")?;
    unsafe {
        let mut opened = false;
        for _ in 0..10 {
            if OpenClipboard(Some(owner)).is_ok() {
                opened = true;
                break;
            }
            // Ứng dụng khác đang giữ bộ nhớ đệm (trình quản lý clipboard…): chờ một chút.
            std::thread::sleep(Duration::from_millis(25));
        }
        if !opened {
            return Err("bộ nhớ đệm đang bị ứng dụng khác giữ".into());
        }
        let result = (|| {
            EmptyClipboard().map_err(|e| format!("không xoá được bộ nhớ đệm: {e}"))?;
            put(CF_DIB, &dib)?;
            let png_format = RegisterClipboardFormatW(&HSTRING::from("PNG"));
            if png_format != 0 {
                if let Err(error) = put(png_format, png) {
                    log::warn(&format!("cắt màn hình: không chép được dạng PNG ({error}); vẫn có dạng ảnh thường"));
                }
            }
            Ok(())
        })();
        let _ = CloseClipboard();
        result
    }
}

unsafe fn put(format: u32, bytes: &[u8]) -> Result<(), String> {
    let memory: HGLOBAL = GlobalAlloc(GMEM_MOVEABLE, bytes.len()).map_err(|e| format!("không cấp được bộ nhớ: {e}"))?;
    let target = GlobalLock(memory) as *mut u8;
    if target.is_null() {
        let _ = GlobalFree(Some(memory));
        return Err("không khoá được bộ nhớ".into());
    }
    std::ptr::copy_nonoverlapping(bytes.as_ptr(), target, bytes.len());
    let _ = GlobalUnlock(memory);
    if let Err(error) = SetClipboardData(format, Some(HANDLE(memory.0))) {
        let _ = GlobalFree(Some(memory));
        return Err(format!("không ghi được bộ nhớ đệm: {error}"));
    }
    Ok(())
}

/// Tên tệp ảnh theo giờ địa phương của máy.
pub fn file_name_now() -> String {
    let now = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    shot::file_name(now.wYear, now.wMonth, now.wDay, now.wHour, now.wMinute, now.wSecond)
}

/// Lượt cắt màn hình do trang chat/công việc xin: gửi kết quả lại đúng trang đó.
#[derive(Debug, Clone)]
pub struct ShotOrigin {
    pub remote: Remote,
    pub id: String,
}

/// Một lượt cắt màn hình: ai mở (trang nào), cửa sổ nào của app đang bị giấu tạm.
#[derive(Debug, Default)]
pub struct Session {
    pub origin: Option<ShotOrigin>,
    pub cloaked: Vec<isize>,
}

impl Session {
    /// Hiện lại các cửa sổ đã giấu (cũng tự chạy khi lượt kết thúc: `Drop`).
    pub fn uncloak(&mut self) {
        for raw in self.cloaked.drain(..) {
            cloak(HWND(raw as *mut _), false);
        }
    }
}

/// Cửa sổ lớp phủ đang mở.
pub struct Overlay {
    window: Window,
    view: WebView,
    pub layout: Layout,
    pub session: Session,
    pub shown: bool,
    pub created: Instant,
    /// Số lần đã kéo cửa sổ về đúng chỗ (đổi DPI lúc tạo có thể làm Windows đổi cỡ): có giới hạn để không giằng co mãi.
    fixes: u8,
}

impl Overlay {
    pub fn create(
        target: &EventLoopWindowTarget<UserEvent>,
        context: &mut WebContext,
        proxy: EventLoopProxy<UserEvent>,
        layout: Layout,
        bmp: Vec<u8>,
        session: Session,
        hotkey: Option<String>,
    ) -> Result<Overlay, String> {
        let screen = layout.screen;
        let window = WindowBuilder::new()
            .with_title("Cắt màn hình · SVN ERP")
            .with_decorations(false)
            .with_resizable(false)
            .with_visible(false)
            .with_skip_taskbar(true)
            .with_always_on_top(true)
            .with_position(PhysicalPosition::new(screen.x, screen.y))
            .with_inner_size(PhysicalSize::new(screen.w as u32, screen.h as u32))
            .with_window_icon(super::tray::window_icon())
            .build(target)
            .map_err(|error| format!("không tạo được cửa sổ cắt màn hình: {error}"))?;
        window.set_background_color(Some((0, 0, 0, 255)));
        let hwnd = HWND(window.hwnd() as *mut _);
        super::winsys::set_window_rect(hwnd, screen);
        let info = format!("window.__SHOT={};", layout.page_info(session.origin.is_some(), hotkey.as_deref()));
        let frame: Arc<Vec<u8>> = Arc::new(bmp);
        let action_proxy = Mutex::new(proxy.clone());
        let ipc_proxy = proxy;
        let view = WebViewBuilder::new_with_web_context(context)
            // Cùng thư mục dữ liệu với khung: phải cùng cờ trình duyệt (xem `call::BROWSER_ARGS`).
            .with_additional_browser_args(erp_assistant::call::BROWSER_ARGS)
            .with_custom_protocol("svnshot".into(), move |_id, request: Request<Vec<u8>>| serve(&request, &frame, &action_proxy))
            .with_initialization_script(&info)
            .with_url(PAGE_URL)
            .with_bounds(webview::bounds(Rect::new(0, 0, screen.w, screen.h)))
            .with_background_color((0, 0, 0, 255))
            .with_devtools(cfg!(debug_assertions))
            .with_navigation_handler(|url| url.starts_with(PAGE_URL))
            .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
            .with_ipc_handler(move |request| {
                if let Some(command) = shot::parse_command(request.body()) {
                    let _ = ipc_proxy.send_event(UserEvent::ShotUi(command));
                }
            })
            .build_as_child(&window)
            .map_err(|error| format!("không tạo được WebView của lớp cắt màn hình: {error}"))?;
        Ok(Overlay { window, view, layout, session, shown: false, created: Instant::now(), fixes: 0 })
    }

    pub fn id(&self) -> WindowId {
        self.window.id()
    }

    pub fn hwnd(&self) -> HWND {
        HWND(self.window.hwnd() as *mut _)
    }

    /// Đặt lại đúng chỗ + cỡ màn hình ảo (và WebView kín cửa sổ) nếu Windows đã đổi (đổi DPI lúc tạo cửa sổ trải nhiều màn hình).
    pub fn keep_in_place(&mut self) {
        let screen = self.layout.screen;
        let position = self.window.outer_position().unwrap_or_default();
        let size = self.window.inner_size();
        let actual = Rect::new(position.x, position.y, size.width as i32, size.height as i32);
        if actual != screen && self.fixes < 6 {
            self.fixes += 1;
            log::info(&format!("cắt màn hình: cửa sổ lệch ({actual:?}), đặt lại {screen:?}"));
            super::winsys::set_window_rect(self.hwnd(), screen);
        }
        let _ = self.view.set_bounds(webview::bounds(Rect::new(0, 0, screen.w, screen.h)));
    }

    /// Trang đã vẽ khung ảnh: hiện lớp phủ trên cùng và giao focus cho trang (để Esc/Enter/Ctrl+C tới được trang).
    pub fn show(&mut self) {
        self.keep_in_place();
        let hwnd = self.hwnd();
        let screen = self.layout.screen;
        unsafe {
            let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), screen.x, screen.y, screen.w, screen.h, SWP_NOACTIVATE);
        }
        self.window.set_visible(true);
        self.window.set_focus();
        unsafe {
            let _ = SetForegroundWindow(hwnd);
        }
        let _ = self.view.focus();
        self.shown = true;
    }

    /// Ẩn tạm (hộp "Lưu thành" cần hiện trên cùng) / hiện lại.
    pub fn set_visible(&self, visible: bool) {
        self.window.set_visible(visible);
        if visible {
            self.window.set_focus();
            let _ = self.view.focus();
        }
    }

    /// Báo trang: không làm được (mở khoá để thử lại) / người dùng huỷ hộp Lưu.
    pub fn fail(&self, message: &str) {
        let Ok(quoted) = serde_json::to_string(message) else { return };
        let _ = self.view.evaluate_script(&format!("window.shot && window.shot.fail({quoted});"));
    }

    pub fn resume(&self) {
        let _ = self.view.evaluate_script("window.shot && window.shot.resume();");
    }
}

impl Drop for Session {
    /// Lượt kết thúc theo đường nào (xong, huỷ, lỗi, app thoát) thì cửa sổ đã giấu cũng hiện lại.
    fn drop(&mut self) {
        self.uncloak();
    }
}

/// Phục vụ trang lớp phủ: `GET /` trang, `GET /frame.bmp` khung ảnh, `POST /action/<việc>` ảnh PNG đã cắt (chuyển về vòng lặp sự kiện).
fn serve(request: &Request<Vec<u8>>, frame: &Arc<Vec<u8>>, proxy: &Mutex<EventLoopProxy<UserEvent>>) -> Response<Cow<'static, [u8]>> {
    let uri = request.uri().to_string();
    let path = uri.split_once("://").map(|(_, rest)| rest).unwrap_or(&uri);
    let path = path.split_once('/').map(|(_, rest)| rest).unwrap_or("");
    let respond = |status: u16, kind: &str, body: Cow<'static, [u8]>| {
        Response::builder()
            .status(status)
            .header("Content-Type", kind)
            .header("Cache-Control", "no-store")
            .header("Content-Security-Policy", PAGE_CSP)
            .body(body)
            .unwrap_or_else(|_| Response::new(Cow::Borrowed(&[][..])))
    };
    if request.method() == "GET" {
        return match path.split('?').next().unwrap_or("") {
            "" | "index.html" => respond(200, "text/html; charset=utf-8", Cow::Borrowed(PAGE.as_bytes())),
            "frame.bmp" => respond(200, "image/bmp", Cow::Owned(frame.as_ref().clone())),
            _ => respond(404, "text/plain", Cow::Borrowed(&b"not found"[..])),
        };
    }
    if request.method() == "POST" {
        let Some((action, crop)) = shot::parse_action(&uri) else {
            return respond(404, "text/plain", Cow::Borrowed(&b"not found"[..]));
        };
        let body = request.body();
        if !shot::is_png(body) {
            log::warn("cắt màn hình: trang gửi dữ liệu không phải PNG");
            return respond(400, "text/plain", Cow::Borrowed(&b"bad image"[..]));
        }
        if let Ok(proxy) = proxy.lock() {
            let _ = proxy.send_event(UserEvent::ShotAction(action, crop, body.clone()));
        }
        return respond(200, "text/plain", Cow::Borrowed(&b"ok"[..]));
    }
    respond(405, "text/plain", Cow::Borrowed(&b"method not allowed"[..]))
}

/// Việc lớp phủ xin (đã kiểm là PNG): kiểm thêm cỡ ảnh khớp vùng cắt nằm trong khung.
pub fn check_image(layout: &Layout, crop: Option<(i64, i64, i64, i64)>, png: &[u8]) -> Result<Rect, String> {
    let (x, y, w, h) = crop.ok_or("thiếu vùng cắt")?;
    let rect = layout.crop(x, y, w, h).ok_or("vùng cắt nằm ngoài màn hình")?;
    let size = shot::png_size(png).ok_or("ảnh hỏng")?;
    if size != (rect.w as u32, rect.h as u32) {
        return Err(format!("ảnh {}x{} không khớp vùng cắt {}x{}", size.0, size.1, rect.w, rect.h));
    }
    Ok(rect)
}

/// Nhãn việc cho nhật ký.
pub fn action_label(action: ShotAction) -> &'static str {
    match action {
        ShotAction::Copy => "sao chép",
        ShotAction::Send => "gửi vào chat",
        ShotAction::Save => "lưu tệp",
    }
}
