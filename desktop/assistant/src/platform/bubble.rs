//! Biểu tượng nổi: cửa sổ Win32 nhỏ (layered, trong suốt từng điểm ảnh), luôn trên cùng, không có ô trên thanh tác vụ, không lấy
//! focus khi bấm. Kéo thả (phân biệt với bấm), hít mép, đổi cỡ theo DPI màn hình. Vẽ bằng `erp_assistant::bubble` (tiny-skia) ở
//! đúng cỡ điểm ảnh vật lý nên DPI 125/150% vẫn nét. Mọi quyết định hình học nằm ở `erp_assistant::geometry` (có test).
//!
//! Hạ cấp: không dùng được cửa sổ trong suốt (RDP/VM/driver cũ: `UpdateLayeredWindow` lỗi) → cửa sổ không viền nền trắng cắt tròn,
//! vẫn kéo thả và luôn trên cùng.

use std::cell::RefCell;

use erp_assistant::bubble::{render_frame, Image};
use erp_assistant::shake::{frame, Frame};
use erp_assistant::geometry::{bubble_size, snap, DragTracker, Rect};
use erp_assistant::log;
use tao::event_loop::EventLoopProxy;
use windows::core::w;
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM};
use windows::Win32::Graphics::Gdi::{
    BeginPaint, InvalidateRect, CreateCompatibleDC, CreateDIBSection, CreateEllipticRgn, DeleteDC, DeleteObject, EndPaint, GetDC, ReleaseDC, SelectObject, SetDIBitsToDevice,
    SetWindowRgn, AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, BLENDFUNCTION, DIB_RGB_COLORS, HGDIOBJ, PAINTSTRUCT,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
/// `WM_MOUSELEAVE` (không có trong module WindowsAndMessaging của crate `windows`).
const WM_MOUSELEAVE: u32 = 0x02A3;
const WM_POWERBROADCAST: u32 = 0x0218;
const PBT_APMRESUMESUSPEND: u32 = 0x0007;
const PBT_APMRESUMEAUTOMATIC: u32 = 0x0012;

use windows::Win32::UI::Input::KeyboardAndMouse::{ReleaseCapture, SetCapture, TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, KillTimer, SetTimer, WM_TIMER, GetWindowLongPtrW, GetWindowRect, LoadCursorW, RegisterClassExW, SetWindowLongPtrW,
    SetWindowPos, ShowWindow, UpdateLayeredWindow, GWLP_USERDATA, GWL_EXSTYLE, HWND_NOTOPMOST, HWND_TOPMOST, IDC_HAND, MA_NOACTIVATE, SWP_NOACTIVATE, SWP_NOSIZE,
    SWP_NOZORDER, SW_HIDE, SW_SHOWNOACTIVATE, ULW_ALPHA, WM_CAPTURECHANGED, WM_DISPLAYCHANGE, WM_DPICHANGED, WM_LBUTTONDOWN, WM_LBUTTONUP,
    WM_MOUSEACTIVATE, WM_MOUSEMOVE, WM_PAINT, WM_RBUTTONUP, WM_SETTINGCHANGE, WNDCLASSEXW, WS_EX_LAYERED, WS_EX_NOACTIVATE,
    WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
};

use super::{winsys, UserEvent};

/// Việc của biểu tượng gửi về vòng lặp chính.
#[derive(Debug, Clone, Copy)]
pub enum BubbleEvent {
    /// Bấm (không kéo).
    Click,
    /// Chuột phải: mở menu.
    Menu,
    /// Thả sau khi kéo (đã hít mép): nhớ vị trí mới.
    Dropped,
    /// Màn hình/DPI/vùng làm việc đổi: kiểm lại chỗ đứng.
    DisplayChanged,
    /// Máy vừa thức dậy (WM_POWERBROADCAST): nối lại realtime ngay.
    Resumed,
}

struct State {
    proxy: EventLoopProxy<UserEvent>,
    unread: u64,
    hover: bool,
    tracking: bool,
    scale: f64,
    drag: Option<DragTracker>,
    /// `false`: đã rơi về chế độ nền đặc (không layered).
    layered: bool,
    image: Option<Image>,
    /// Đang rung: thời điểm bắt đầu (vẽ lại mỗi ~16ms bằng WM_TIMER tới khi xong, rồi tắt hẳn bộ đếm).
    shake_started: Option<std::time::Instant>,
    /// Cài đặt "luôn nằm trên các cửa sổ khác" (mặc định bật): bật thì biểu tượng là cửa sổ `WS_EX_TOPMOST`, tắt thì là cửa sổ thường.
    topmost: bool,
}

const SHAKE_TIMER: usize = 1;

pub struct Bubble {
    hwnd: HWND,
    state: Box<RefCell<State>>,
}

fn window_rect(hwnd: HWND) -> Rect {
    let mut r = windows::Win32::Foundation::RECT::default();
    unsafe {
        let _ = GetWindowRect(hwnd, &mut r);
    }
    Rect::new(r.left, r.top, r.right - r.left, r.bottom - r.top)
}

fn state_of(hwnd: HWND) -> Option<&'static RefCell<State>> {
    let pointer = unsafe { GetWindowLongPtrW(hwnd, GWLP_USERDATA) } as *const RefCell<State>;
    // SAFETY: con trỏ do `Bubble::create` đặt, sống tới khi `Bubble` bị huỷ (huỷ cửa sổ trước khi giải phóng).
    (!pointer.is_null()).then(|| unsafe { &*pointer })
}

fn send(state: &RefCell<State>, event: BubbleEvent) {
    if let Ok(state) = state.try_borrow() {
        let _ = state.proxy.send_event(UserEvent::Bubble(event));
    }
}

/// Vẽ lên cửa sổ layered (alpha từng điểm ảnh). `false` nếu hệ thống không cho (RDP/VM...).
fn present_layered(hwnd: HWND, image: &Image, at: (i32, i32)) -> bool {
    unsafe {
        let screen = GetDC(None);
        let memory = CreateCompatibleDC(Some(screen));
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: image.w as i32,
                biHeight: -(image.h as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let ok = match CreateDIBSection(Some(memory), &info, DIB_RGB_COLORS, &mut bits, None, 0) {
            Ok(bitmap) if !bits.is_null() => {
                let bgra = image.to_bgra();
                std::ptr::copy_nonoverlapping(bgra.as_ptr(), bits as *mut u8, bgra.len());
                let old = SelectObject(memory, HGDIOBJ(bitmap.0));
                let blend = BLENDFUNCTION { BlendOp: AC_SRC_OVER as u8, BlendFlags: 0, SourceConstantAlpha: 255, AlphaFormat: AC_SRC_ALPHA as u8 };
                let position = POINT { x: at.0, y: at.1 };
                let size = SIZE { cx: image.w as i32, cy: image.h as i32 };
                let source = POINT { x: 0, y: 0 };
                let result =
                    UpdateLayeredWindow(hwnd, Some(screen), Some(&position), Some(&size), Some(memory), Some(&source), COLORREF(0), Some(&blend), ULW_ALPHA);
                SelectObject(memory, old);
                let _ = DeleteObject(HGDIOBJ(bitmap.0));
                result.is_ok()
            }
            _ => false,
        };
        let _ = DeleteDC(memory);
        ReleaseDC(None, screen);
        ok
    }
}

/// Chế độ nền đặc: trộn ảnh lên nền trắng rồi vẽ khi WM_PAINT; cửa sổ cắt tròn bằng vùng (region).
fn paint_solid(hwnd: HWND, image: &Image) {
    unsafe {
        let mut paint = PAINTSTRUCT::default();
        let dc = BeginPaint(hwnd, &mut paint);
        let mut bgra = image.to_bgra();
        for px in bgra.chunks_exact_mut(4) {
            let inverse = 255 - px[3] as u32;
            for c in 0..3 {
                px[c] = (px[c] as u32 + inverse).min(255) as u8;
            }
            px[3] = 255;
        }
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: image.w as i32,
                biHeight: -(image.h as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        SetDIBitsToDevice(dc, 0, 0, image.w, image.h, 0, 0, 0, image.h, bgra.as_ptr() as *const _, &info, DIB_RGB_COLORS);
        let _ = EndPaint(hwnd, &paint);
    }
}

fn redraw(hwnd: HWND, state: &RefCell<State>) {
    let Ok(mut s) = state.try_borrow_mut() else { return };
    let current = match s.shake_started {
        Some(started) => frame(started.elapsed().as_millis() as u64).unwrap_or(Frame::REST),
        None => Frame::REST,
    };
    let image = render_frame(s.scale, s.unread, s.hover, current);
    let rect = window_rect(hwnd);
    let size = image.w as i32;
    if s.layered {
        if present_layered(hwnd, &image, (rect.x, rect.y)) {
            s.image = Some(image);
            return;
        }
        // Không dùng được cửa sổ trong suốt: rơi về nền đặc (một lần).
        log::warn("cửa sổ trong suốt không dùng được, biểu tượng chuyển sang nền đặc");
        s.layered = false;
        unsafe {
            let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) & !(WS_EX_LAYERED.0 as isize);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style);
        }
    }
    unsafe {
        if rect.w != size || rect.h != size {
            let _ = SetWindowPos(hwnd, None, 0, 0, size, size, SWP_NOZORDER | SWP_NOACTIVATE | windows::Win32::UI::WindowsAndMessaging::SWP_NOMOVE);
        }
        let region = CreateEllipticRgn(1, 1, size, size);
        SetWindowRgn(hwnd, Some(region), true);
        s.image = Some(image);
        let _ = InvalidateRect(Some(hwnd), None, false);
    }
}

/// Kết thúc một lần giữ chuột: bấm → `Click`; kéo → hít mép rồi `Dropped`.
fn finish_press(hwnd: HWND, state: &RefCell<State>) {
    let drag = state.try_borrow_mut().ok().and_then(|mut s| s.drag.take());
    let Some(drag) = drag else { return };
    if drag.released() {
        send(state, BubbleEvent::Click);
        return;
    }
    let rect = window_rect(hwnd);
    if let Some(monitor) = winsys::monitor_of_window(hwnd) {
        let target = snap(rect, &monitor);
        unsafe {
            let _ = SetWindowPos(hwnd, None, target.x, target.y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        }
    }
    send(state, BubbleEvent::Dropped);
}

unsafe extern "system" fn wndproc(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let Some(state) = state_of(hwnd) else {
        return DefWindowProcW(hwnd, message, wparam, lparam);
    };
    match message {
        WM_MOUSEACTIVATE => return LRESULT(MA_NOACTIVATE as isize),
        WM_LBUTTONDOWN => {
            SetCapture(hwnd);
            let rect = window_rect(hwnd);
            if let Ok(mut s) = state.try_borrow_mut() {
                let scale = s.scale;
                s.drag = Some(DragTracker::press(winsys::cursor(), (rect.x, rect.y), scale));
            }
            return LRESULT(0);
        }
        WM_MOUSEMOVE => {
            let (moved, start_hover) = match state.try_borrow_mut() {
                Ok(mut s) => {
                    let moved = s.drag.as_mut().and_then(|d| d.moved(winsys::cursor()));
                    let start_hover = !s.hover;
                    s.hover = true;
                    if !s.tracking {
                        s.tracking = true;
                        let mut track = TRACKMOUSEEVENT {
                            cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                            dwFlags: TME_LEAVE,
                            hwndTrack: hwnd,
                            dwHoverTime: 0,
                        };
                        let _ = TrackMouseEvent(&mut track);
                    }
                    (moved, start_hover)
                }
                Err(_) => (None, false),
            };
            if let Some((x, y)) = moved {
                let _ = SetWindowPos(hwnd, None, x, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
            }
            if start_hover {
                redraw(hwnd, state);
            }
            return LRESULT(0);
        }
        WM_MOUSELEAVE => {
            if let Ok(mut s) = state.try_borrow_mut() {
                s.hover = false;
                s.tracking = false;
            }
            redraw(hwnd, state);
            return LRESULT(0);
        }
        WM_LBUTTONUP => {
            let _ = ReleaseCapture();
            finish_press(hwnd, state);
            return LRESULT(0);
        }
        WM_CAPTURECHANGED => {
            // Mất capture giữa chừng (vd hộp thoại hệ thống): coi như thả.
            finish_press(hwnd, state);
            return LRESULT(0);
        }
        WM_RBUTTONUP => {
            send(state, BubbleEvent::Menu);
            return LRESULT(0);
        }
        WM_DPICHANGED => {
            if let Ok(mut s) = state.try_borrow_mut() {
                s.scale = (((wparam.0 & 0xffff) as f64) / 96.0).max(0.5);
            }
            redraw(hwnd, state);
            send(state, BubbleEvent::DisplayChanged);
            return LRESULT(0);
        }
        WM_TIMER if wparam.0 == SHAKE_TIMER => {
            let done = match state.try_borrow_mut() {
                Ok(mut s) => {
                    let done = s.shake_started.is_none_or(|started| frame(started.elapsed().as_millis() as u64).is_none());
                    if done {
                        s.shake_started = None;
                    }
                    done
                }
                Err(_) => false,
            };
            if done {
                let _ = KillTimer(Some(hwnd), SHAKE_TIMER);
            }
            redraw(hwnd, state);
            return LRESULT(0);
        }
        WM_DISPLAYCHANGE | WM_SETTINGCHANGE => send(state, BubbleEvent::DisplayChanged),
        WM_POWERBROADCAST if matches!(wparam.0 as u32, PBT_APMRESUMEAUTOMATIC | PBT_APMRESUMESUSPEND) => send(state, BubbleEvent::Resumed),
        WM_PAINT => {
            let image = state.try_borrow().ok().filter(|s| !s.layered).and_then(|s| s.image.clone());
            if let Some(image) = image {
                paint_solid(hwnd, &image);
                return LRESULT(0);
            }
        }
        _ => {}
    }
    DefWindowProcW(hwnd, message, wparam, lparam)
}

impl Bubble {
    pub fn create(proxy: EventLoopProxy<UserEvent>, at: Rect, scale: f64, topmost: bool) -> Result<Bubble, String> {
        unsafe {
            let instance = GetModuleHandleW(None).map_err(|e| e.to_string())?;
            let class = WNDCLASSEXW {
                cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                lpfnWndProc: Some(wndproc),
                hInstance: instance.into(),
                lpszClassName: w!("SVNERPAssistantBubble"),
                hCursor: LoadCursorW(None, IDC_HAND).unwrap_or_default(),
                ..Default::default()
            };
            // Đăng ký lần hai (tạo lại) trả 0: không sao.
            RegisterClassExW(&class);
            let size = bubble_size(scale);
            let hwnd = CreateWindowExW(
                if topmost { WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE } else { WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE },
                w!("SVNERPAssistantBubble"),
                w!("SVN ERP"),
                WS_POPUP,
                at.x,
                at.y,
                size,
                size,
                None,
                None,
                Some(instance.into()),
                None,
            )
            .map_err(|e| e.to_string())?;
            let state = Box::new(RefCell::new(State { proxy, unread: 0, hover: false, tracking: false, scale, drag: None, layered: true, image: None, shake_started: None, topmost }));
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, &*state as *const RefCell<State> as isize);
            let bubble = Bubble { hwnd, state };
            redraw(hwnd, &bubble.state);
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            Ok(bubble)
        }
    }

    pub fn hwnd(&self) -> HWND {
        self.hwnd
    }

    pub fn rect(&self) -> Rect {
        window_rect(self.hwnd)
    }

    pub fn set_unread(&self, unread: u64) {
        let changed = match self.state.try_borrow_mut() {
            Ok(mut s) if s.unread != unread => {
                s.unread = unread;
                true
            }
            _ => false,
        };
        if changed {
            redraw(self.hwnd, &self.state);
        }
    }

    fn is_topmost(&self) -> bool {
        self.state.try_borrow().map(|s| s.topmost).unwrap_or(true)
    }

    /// Đặt chỗ (và cỡ theo DPI của màn hình đích); luôn trên cùng chỉ khi cài đặt bật, không thì giữ nguyên thứ tự chồng hiện tại.
    pub fn place(&self, rect: Rect, scale: f64) {
        if let Ok(mut s) = self.state.try_borrow_mut() {
            s.scale = scale;
        }
        unsafe {
            if self.is_topmost() {
                let _ = SetWindowPos(self.hwnd, Some(HWND_TOPMOST), rect.x, rect.y, rect.w, rect.h, SWP_NOACTIVATE);
            } else {
                let _ = SetWindowPos(self.hwnd, None, rect.x, rect.y, rect.w, rect.h, SWP_NOACTIVATE | SWP_NOZORDER);
            }
        }
        redraw(self.hwnd, &self.state);
        unsafe {
            let _ = ShowWindow(self.hwnd, SW_SHOWNOACTIVATE);
        }
    }

    /// Rung ngắn (~700ms): lắc kiểu chuông, huy hiệu nảy. Đang rung thì bỏ qua.
    pub fn shake(&self) {
        let start = match self.state.try_borrow_mut() {
            Ok(mut s) if s.shake_started.is_none() => {
                s.shake_started = Some(std::time::Instant::now());
                true
            }
            _ => false,
        };
        if start {
            unsafe {
                SetTimer(Some(self.hwnd), SHAKE_TIMER, 16, None);
            }
        }
    }

    /// Đưa lại lên trên cùng (sau khi ứng dụng toàn màn hình hay cửa sổ "luôn trên" khác chen lên). Chỉ khi cài đặt "luôn nằm trên" đang bật:
    /// còn không biểu tượng là cửa sổ thường, nằm ở đâu theo thứ tự chồng của Windows.
    pub fn raise(&self) {
        if !self.is_topmost() {
            return;
        }
        unsafe {
            let _ = SetWindowPos(self.hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOSIZE | windows::Win32::UI::WindowsAndMessaging::SWP_NOMOVE);
        }
    }

    /// Bật/tắt "luôn nằm trên" ngay (không cần chạy lại app). `true` nếu có đổi.
    pub fn set_topmost(&self, on: bool) -> bool {
        match self.state.try_borrow_mut() {
            Ok(mut s) if s.topmost != on => s.topmost = on,
            _ => return false,
        }
        unsafe {
            let after = if on { HWND_TOPMOST } else { HWND_NOTOPMOST };
            let _ = SetWindowPos(self.hwnd, Some(after), 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOSIZE | windows::Win32::UI::WindowsAndMessaging::SWP_NOMOVE);
        }
        true
    }
}

impl Drop for Bubble {
    fn drop(&mut self) {
        unsafe {
            let _ = ShowWindow(self.hwnd, SW_HIDE);
            SetWindowLongPtrW(self.hwnd, GWLP_USERDATA, 0);
            let _ = DestroyWindow(self.hwnd);
        }
    }
}
