//! Khung trợ lý: một cửa sổ ứng dụng không viền (có bóng của DWM, bo góc trên Windows 11) có ô trên thanh tác vụ và trong Alt+Tab, kéo
//! đổi cỡ từ mọi cạnh, thu nhỏ / phóng to / khôi phục do Windows làm (thanh tiêu đề do trang nội bộ vẽ). Bên trong là hai WebView con: trang nội bộ (thanh tab + Thông báo + Cài đặt) và trang chat từ xa (tạo khi cần). Trạng thái
//! thu/mở, tab, bố cục: `erp_assistant::panel` (có test); cỡ/chỗ: `erp_assistant::geometry` (có test).

use std::path::Path;
use std::time::{Duration, Instant};

use erp_assistant::chat::{open_message, visibility_message, ChatTarget};
use erp_assistant::geometry::{scaled, Rect};
use erp_assistant::split::{split_gap, window_min_logical, DETAIL_RATIO_DEFAULT};
use erp_assistant::log;
use erp_assistant::panel::{layout, side_width, ChatView, Panel, RAIL_LOGICAL};
use erp_assistant::winctl::{mode_change, page_visible, zoom_action, ModeChange, WindowMode, ZoomAction};
use tao::dpi::{LogicalSize, PhysicalPosition, PhysicalSize};
use tao::event_loop::{EventLoopProxy, EventLoopWindowTarget};
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
use tao::window::{CursorIcon, Window, WindowBuilder, WindowId};
use windows::Win32::Foundation::HWND;
use wry::{WebContext, WebView};

use super::{webview, winsys, Remote, UserEvent};

/// Chờ trang chat báo sẵn sàng tối đa chừng này sau khi giao địa chỉ; quá thì hiện thẻ "không tải được".
const CHAT_LOAD_TIMEOUT: Duration = Duration::from_secs(25);

/// Màu nền cửa sổ (chỉ lộ ra ở thanh chia giữa khung chi tiết và khung chat, dải viền trên): đúng màu `--line-strong` của trang nội bộ.
/// Trợ lý luôn tông sáng như web ERP, không theo chế độ tối của Windows.
const SPLITTER_COLOR: (u8, u8, u8, u8) = (0xe1, 0xe4, 0xea, 255);

pub struct PanelWindow {
    window: Window,
    internal: WebView,
    /// Thanh điều hướng trái (cùng trang nội bộ, chế độ `rail`); ở cửa sổ làm việc lớn gồm cả cột danh sách thông báo.
    rail: WebView,
    /// Bề rộng cột danh sách cạnh trang xử lý (vật lý), 0 khi không ở cửa sổ làm việc lớn. Tính lại ở mỗi lần `relayout`.
    side_w: std::cell::Cell<i32>,
    chat: Option<WebView>,
    /// Trang xử lý hồ sơ (giai đoạn 2), tạo khi mở hồ sơ lần đầu.
    case: Option<WebView>,
    case_ready: bool,
    pub case_deadline: Option<Instant>,
    /// Chi tiết công việc (khung bên trái tab Chat công việc), tạo khi cần, dùng chung hồ sơ đăng nhập với chat.
    detail: Option<WebView>,
    /// Đã giao địa chỉ trang chi tiết (đang tải hoặc đã xong): khung bên trái hiện NGAY từ lúc này, trang tự hiện "Đang mở công việc…".
    detail_started: bool,
    pub detail_deadline: Option<Instant>,
    /// Bề rộng khung chi tiết (vật lý) khi cửa sổ đang ở dạng hai khung; 0 = một khung.
    detail_w: i32,
    /// Bề rộng cửa sổ ngay sau khi mở rộng và bề rộng khung chat trước khi mở rộng (để thu về đúng như cũ).
    expanded_total: i32,
    chat_before: i32,
    /// Phần bề ngang của khung chi tiết đang dùng (giữ khi người dùng đổi cỡ cửa sổ; đổi khi kéo thanh chia).
    ratio: f64,
    /// Đang chạy hiệu ứng mở/đóng: bề rộng THẬT của trang chi tiết (trang giữ bề rộng này và trượt từ mép trái, `detail_w` là phần lộ ra).
    slide: Option<i32>,
    /// Đã bỏ chọn công việc nhưng cửa sổ còn đang thu về: giữ trang hiện để nó trượt ra, xong mới ẩn và về trang trống (`end_split`).
    detail_closing: bool,
    /// Trang chat đã chạy (báo `ready`/`unread`) kể từ lần giao địa chỉ gần nhất.
    chat_ready: bool,
    /// Đoạn cần mở khi trang chat sẵn sàng.
    pending_open: Option<ChatTarget>,
    pub chat_deadline: Option<Instant>,
    /// Đã báo cho trang chat là khung đang được nhìn thấy (hiện và không thu nhỏ) hay không: chỉ báo khi đổi.
    page_visible: std::cell::Cell<bool>,
    /// Trạng thái cửa sổ ở lần hỏi `mode_changed` gần nhất.
    seen_mode: std::cell::Cell<WindowMode>,
    base: String,
    proxy: EventLoopProxy<UserEvent>,
    // WebContext phải sống lâu hơn các WebView.
    context: WebContext,
}

impl PanelWindow {
    pub fn create(target: &EventLoopWindowTarget<UserEvent>, proxy: EventLoopProxy<UserEvent>, base: &str, data_dir: &Path) -> Result<PanelWindow, String> {
        let window = WindowBuilder::new()
            .with_title("SVN ERP")
            .with_decorations(false)
            .with_undecorated_shadow(true)
            .with_resizable(true)
            .with_visible(false)
            .with_window_icon(super::tray::window_icon())
            .with_inner_size(LogicalSize::new(420.0, 640.0))
            .with_min_inner_size(LogicalSize::new(360.0, 480.0))
            .build(target)
            .map_err(|error| format!("không tạo được khung: {error}"))?;
        winsys::round_corners(HWND(window.hwnd() as *mut _));
        window.set_background_color(Some(SPLITTER_COLOR));
        let mut context = WebContext::new(Some(data_dir.join("webview")));
        let size = window.inner_size();
        let l = layout((size.width as i32, size.height as i32), window.scale_factor(), top_inset(window.scale_factor()), false, 0, 0);
        let internal = webview::internal(&window, &mut context, l.internal, proxy.clone(), webview::InternalMode::Main)?;
        let rail = webview::internal(&window, &mut context, l.rail, proxy.clone(), webview::InternalMode::Rail)?;
        Ok(PanelWindow {
            window,
            internal,
            rail,
            side_w: std::cell::Cell::new(0),
            chat: None,
            case: None,
            case_ready: false,
            case_deadline: None,
            detail: None,
            detail_started: false,
            detail_deadline: None,
            detail_w: 0,
            expanded_total: 0,
            chat_before: 0,
            ratio: DETAIL_RATIO_DEFAULT,
            slide: None,
            detail_closing: false,
            chat_ready: false, pending_open: None,
            chat_deadline: None,
            page_visible: std::cell::Cell::new(false),
            seen_mode: std::cell::Cell::new(WindowMode::Normal),
            base: base.to_owned(),
            proxy,
            context,
        })
    }

    pub fn id(&self) -> WindowId {
        self.window.id()
    }

    pub fn hwnd(&self) -> HWND {
        HWND(self.window.hwnd() as *mut _)
    }

    pub fn is_visible(&self) -> bool {
        self.window.is_visible()
    }

    pub fn has_chat(&self) -> bool {
        self.chat.is_some()
    }

    pub fn chat_ready(&self) -> bool {
        self.chat_ready
    }

    /// Cỡ vùng khách hiện tại (vật lý).
    pub fn size(&self) -> (i32, i32) {
        let size = self.window.inner_size();
        (size.width as i32, size.height as i32)
    }

    /// Bề rộng thanh điều hướng trái (+ cột danh sách khi đang ở cửa sổ làm việc lớn), vật lý.
    pub fn rail_w(&self) -> i32 {
        scaled(RAIL_LOGICAL, self.window.scale_factor()) + self.side_w.get()
    }

    /// Bề rộng phần bên phải thanh điều hướng (chi tiết + chat): các phép chia khung chi tiết | chat tính trên phần này.
    pub fn body_w(&self) -> i32 {
        (self.size().0 - self.rail_w()).max(1)
    }

    /// Cỡ phần khung chat (không tính khung chi tiết và thanh chia): thứ được nhớ theo màn hình/DPI.
    pub fn chat_size(&self) -> (i32, i32) {
        let (w, h) = self.size();
        let gap = if self.detail_w > 0 { split_gap(self.window.scale_factor()) } else { 0 };
        ((w - self.detail_w - gap).max(1), h)
    }

    pub fn scale(&self) -> f64 {
        self.window.scale_factor()
    }

    pub fn ratio(&self) -> f64 {
        self.ratio
    }

    pub fn set_ratio(&mut self, ratio: f64) {
        self.ratio = ratio;
    }

    /// Vùng thanh chia đang hiện (vật lý, trong vùng khách), nếu cửa sổ đang ở dạng hai khung và khung chi tiết đang hiện.
    pub fn splitter(&self, panel: &Panel, chat: &ChatView) -> Option<Rect> {
        if self.detail.is_none() || !panel.detail_open(self.detail_started) || !(panel.chat_shown(chat) && self.chat.is_some()) {
            return None;
        }
        let scale = self.window.scale_factor();
        layout(self.size(), scale, self.inset(), true, self.detail_w, self.side_w.get()).splitter
    }

    /// Con trỏ chuột: mũi tên hai chiều khi nằm trên thanh chia (hoặc đang kéo).
    pub fn set_split_cursor(&self, on: bool) {
        self.window.set_cursor_icon(if on { CursorIcon::ColResize } else { CursorIcon::Default });
    }

    pub fn detail_w(&self) -> i32 {
        self.detail_w
    }

    pub fn expanded_total(&self) -> i32 {
        self.expanded_total
    }

    pub fn chat_before(&self) -> i32 {
        self.chat_before
    }

    /// Cửa sổ sang dạng hai khung: `detail_w` là bề rộng khung chi tiết, `total` bề rộng cửa sổ vừa đặt, `chat_before` bề rộng khung chat trước đó.
    /// CHƯA nâng cỡ tối thiểu (`lock_split_min`): nâng khi cửa sổ còn hẹp thì Windows nới ngay sang phải, cửa sổ giật.
    pub fn begin_split(&mut self, detail_w: i32, total: i32, chat_before: i32, ratio: f64) {
        self.detail_w = detail_w;
        self.ratio = ratio;
        self.expanded_total = total;
        self.chat_before = chat_before;
    }

    /// Cửa sổ đã ở dạng hai khung (sau hiệu ứng): cỡ tối thiểu đủ cho hai khung.
    pub fn lock_split_min(&self) {
        self.set_min_size(true);
    }

    /// Về một khung (chưa/không đặt lại cỡ cửa sổ). Trang chi tiết đang chờ trượt ra thì giờ mới ẩn và về trang trống.
    pub fn end_split(&mut self) {
        self.detail_w = 0;
        self.expanded_total = 0;
        self.slide = None;
        self.set_min_size(false);
        if self.detail_closing {
            self.detail_closing = false;
            if let Some(view) = &self.detail {
                let _ = view.set_visible(false);
                let _ = view.load_url("about:blank");
            }
        }
    }

    /// Bắt đầu/kết thúc hiệu ứng trượt của trang chi tiết (`Some(bề rộng thật)`).
    pub fn set_slide(&mut self, full: Option<i32>) {
        self.slide = full;
    }

    /// Cỡ tối thiểu về một khung ngay (trước khi thu cửa sổ bằng hiệu ứng).
    pub fn unlock_split_min(&self) {
        self.set_min_size(false);
    }

    /// Đặt chỗ và cỡ trong MỘT lần gọi (khung hình của hiệu ứng): đặt riêng cỡ rồi chỗ thì cạnh phải nhảy qua lại.
    pub fn place_frame(&self, rect: Rect) {
        let inner = self.window.inner_size();
        let outer = self.window.outer_size();
        let (dw, dh) = (outer.width as i32 - inner.width as i32, outer.height as i32 - inner.height as i32);
        winsys::set_window_rect(self.hwnd(), Rect::new(rect.x, rect.y, rect.w.max(1) + dw.max(0), rect.h.max(1) + dh.max(0)));
    }

    /// Người dùng đổi cỡ khi đang mở hai khung: cập nhật bề rộng khung chi tiết.
    pub fn set_detail_w(&mut self, detail_w: i32) {
        self.detail_w = detail_w;
    }

    fn set_min_size(&self, split: bool) {
        let (w, h) = window_min_logical(split);
        self.window.set_min_inner_size(Some(LogicalSize::new(w, h)));
    }


    pub fn rect(&self) -> Rect {
        let position = self.window.outer_position().unwrap_or_default();
        let (w, h) = self.size();
        Rect::new(position.x, position.y, w, h)
    }

    /// Đặt chỗ và cỡ (vật lý).
    pub fn place(&self, rect: Rect) {
        self.window.set_inner_size(PhysicalSize::new(rect.w.max(1) as u32, rect.h.max(1) as u32));
        self.window.set_outer_position(PhysicalPosition::new(rect.x, rect.y));
    }

    /// Dải trên cùng chừa cho viền kéo đổi cỡ: không cần khi phóng to (không kéo đổi cỡ được; chừa thì lộ một dải nền xám trên thanh tiêu đề).
    fn inset(&self) -> i32 {
        if self.window.is_maximized() {
            0
        } else {
            top_inset(self.window.scale_factor())
        }
    }

    /// Trạng thái cửa sổ theo hệ điều hành (thường / phóng to / thu nhỏ xuống thanh tác vụ).
    pub fn mode(&self) -> WindowMode {
        WindowMode::of(self.window.is_minimized(), self.window.is_maximized())
    }

    /// Trạng thái cửa sổ đã đổi kể từ lần hỏi trước chưa (thu nhỏ, phóng to, khôi phục, kể cả do người dùng bấm thanh tác vụ / Win+↑).
    pub fn mode_changed(&self) -> Option<ModeChange> {
        let now = self.mode();
        mode_change(self.seen_mode.replace(now), now)
    }

    /// Thu nhỏ xuống thanh tác vụ (app vẫn chạy).
    pub fn minimize(&self) {
        self.window.set_minimized(true);
    }

    /// Nút giữa của bộ ba / nhấp đúp thanh tiêu đề: phóng to kín vùng làm việc của màn hình chứa cửa sổ, hoặc khôi phục về đúng chỗ + cỡ
    /// trước đó (Windows nhớ). Đang thu nhỏ thì mở lại. Trả việc đã làm (cho nhật ký).
    pub fn toggle_maximize(&self) -> ZoomAction {
        let action = zoom_action(self.mode());
        match action {
            ZoomAction::Maximize => self.window.set_maximized(true),
            ZoomAction::Restore if self.window.is_minimized() => self.window.set_minimized(false),
            ZoomAction::Restore => self.window.set_maximized(false),
        }
        action
    }

    /// Phóng to ngay (mở lại app ở trạng thái đã nhớ). Cửa sổ phải đang hiện.
    pub fn maximize(&self) {
        self.window.set_maximized(true);
    }

    /// Sổ khung: hiện, bỏ thu nhỏ (về đúng trạng thái trước khi thu nhỏ: thường hoặc phóng to), đưa lên và chọn. Ghim = luôn nằm trên;
    /// không ghim là cửa sổ thường (không tự nổi lên trên, không tự thu khi bấm sang ứng dụng khác).
    pub fn show(&self, pinned: bool) {
        self.window.set_always_on_top(pinned);
        self.window.set_visible(true);
        self.window.set_minimized(false);
        self.window.set_focus();
        webview::set_hidden(&self.internal, false);
        webview::set_hidden(&self.rail, false);
        if let Some(case) = &self.case {
            webview::set_hidden(case, false);
        }
        if let Some(detail) = &self.detail {
            webview::set_hidden(detail, false);
        }
        if let Some(chat) = &self.chat {
            webview::set_hidden(chat, false);
        }
        self.sync_page_visibility();
    }

    /// Ẩn vào khay (nút Đóng, Alt+F4): cửa sổ biến mất khỏi thanh tác vụ, app vẫn chạy.
    pub fn hide(&self) {
        self.window.set_visible(false);
        webview::set_hidden(&self.internal, true);
        webview::set_hidden(&self.rail, true);
        if let Some(case) = &self.case {
            webview::set_hidden(case, true);
        }
        if let Some(detail) = &self.detail {
            webview::set_hidden(detail, true);
        }
        self.sync_page_visibility();
        if let Some(chat) = &self.chat {
            webview::set_hidden(chat, true);
        }
    }

    /// Trang chat có đang được nhìn thấy không (hiện và không thu nhỏ xuống thanh tác vụ).
    pub fn page_visible(&self) -> bool {
        page_visible(self.window.is_visible(), self.mode())
    }

    /// Báo cho trang chat khi "đang được nhìn thấy" đổi (hiện/ẩn, thu nhỏ/mở lại): trang dùng để đánh dấu đã đọc và để hiện tin mới.
    pub fn sync_page_visibility(&self) {
        let now = self.page_visible();
        if self.page_visible.replace(now) != now {
            if let Some(chat) = &self.chat {
                webview::post_json(chat, &visibility_message(now));
            }
        }
    }

    /// Đặt lại vùng của các WebView theo cỡ khung và việc trang từ xa nào (chat / hồ sơ) đang chiếm phần thân.
    pub fn relayout(&self, panel: &Panel, chat: &ChatView) {
        // Đang thu nhỏ xuống thanh tác vụ: vùng khách cỡ 0, không đặt vùng cho các WebView (mở lại sẽ dàn lại theo cỡ thật).
        if self.window.is_minimized() {
            return;
        }
        let chat_shown = panel.chat_shown(chat) && self.chat.is_some();
        let case_shown = panel.case_shown(self.case_ready) && self.case.is_some();
        let scale = self.window.scale_factor();
        // Cửa sổ làm việc lớn: trang xử lý đang hiện và cửa sổ đủ rộng → cột danh sách cạnh trang (mục 4c).
        self.side_w.set(side_width(self.size().0, scale, case_shown && self.detail_w == 0));
        let l = layout(self.size(), scale, self.inset(), chat_shown || case_shown, self.detail_w, self.side_w.get());
        let _ = self.rail.set_bounds(webview::bounds(l.rail));
        let _ = self.internal.set_bounds(webview::bounds(l.internal));
        // Khung chi tiết bên trái: chỉ hiện khi trang chat chiếm phần thân, cửa sổ đang ở dạng hai khung và trang đã sẵn sàng.
        if let Some(detail) = &self.detail {
            let wanted = panel.detail_open(self.detail_started) || self.detail_closing;
            match l.detail.filter(|_| chat_shown && wanted) {
                Some(rect) => {
                    // Đang trượt: trang giữ bề rộng thật, mép phải bám thanh chia (phần bên trái nằm ngoài cửa sổ).
                    let rect = match self.slide {
                        Some(full) if full > rect.w => Rect::new(rect.right() - full, rect.y, full, rect.h),
                        _ => rect,
                    };
                    let _ = detail.set_bounds(webview::bounds(rect));
                    let _ = detail.set_visible(true);
                }
                None => {
                    let _ = detail.set_visible(false);
                }
            }
        }
        for (view, shown) in [(&self.chat, chat_shown), (&self.case, case_shown)] {
            let Some(view) = view else { continue };
            match l.chat.filter(|_| shown) {
                Some(rect) => {
                    let _ = view.set_bounds(webview::bounds(rect));
                    let _ = view.set_visible(true);
                }
                None => {
                    let _ = view.set_visible(false);
                }
            }
        }
    }

    /// Tạo WebView chi tiết công việc (lần đầu, ẩn). `false` nếu không tạo được.
    pub fn ensure_detail(&mut self) -> bool {
        if self.detail.is_some() {
            return true;
        }
        let size = self.size();
        let scale = self.window.scale_factor();
        let rect = layout(size, scale, self.inset(), true, size.0 / 2, 0).detail.unwrap_or(Rect::new(0, 0, size.0, size.1));
        let owner = self.hwnd();
        match webview::remote(&self.window, owner, &mut self.context, rect, &self.base, Remote::Detail, self.proxy.clone()) {
            Ok(view) => {
                let _ = view.set_visible(false);
                if !self.window.is_visible() {
                    webview::set_hidden(&view, true);
                }
                self.detail = Some(view);
                true
            }
            Err(error) => {
                log::warn(&format!("không tạo được WebView chi tiết công việc: {error}"));
                false
            }
        }
    }

    /// Nạp trang chi tiết (địa chỉ cùng gốc ERP, dùng chung phiên đăng nhập với chat). Chờ `ready` tối đa như trang chat.
    pub fn detail_load(&mut self, url: &str) {
        if let Some(view) = &self.detail {
            self.detail_closing = false;
            self.detail_started = true;
            self.detail_deadline = Some(Instant::now() + CHAT_LOAD_TIMEOUT);
            if let Err(error) = view.load_url(url) {
                log::warn(&format!("không mở được chi tiết công việc: {error}"));
            }
        }
    }

    /// Trang chi tiết báo `ready`: thôi đếm giờ chờ (khung đã hiện từ lúc giao địa chỉ).
    pub fn mark_detail_ready(&mut self) {
        self.detail_deadline = None;
    }

    /// Trang chi tiết đã được giao địa chỉ (khung trái được hiện, không chờ `ready`).
    pub fn detail_started(&self) -> bool {
        self.detail_started
    }

    /// Đóng trang chi tiết: về trang trống (giải phóng bộ nhớ của trang), ẩn. Cửa sổ còn ở dạng hai khung thì chờ thu xong (`end_split`)
    /// để trang trượt ra cùng hiệu ứng, không biến mất để lộ nền trống.
    pub fn close_detail(&mut self) {
        self.detail_started = false;
        self.detail_deadline = None;
        if self.detail_w > 0 && self.detail.is_some() && self.window.is_visible() {
            self.detail_closing = true;
            return;
        }
        if let Some(view) = &self.detail {
            let _ = view.set_visible(false);
            let _ = view.load_url("about:blank");
        }
    }

    pub fn detail_webview(&self) -> Option<&WebView> {
        self.detail.as_ref()
    }

    /// Tạo WebView trang xử lý hồ sơ (lần đầu). `false` nếu không tạo được.
    pub fn ensure_case(&mut self) -> bool {
        if self.case.is_some() {
            return true;
        }
        let size = self.size();
        let scale = self.window.scale_factor();
        let rect = layout(size, scale, self.inset(), true, 0, 0).chat.unwrap_or(Rect::new(0, 0, size.0, size.1));
        let owner = self.hwnd();
        match webview::remote(&self.window, owner, &mut self.context, rect, &self.base, Remote::Case, self.proxy.clone()) {
            Ok(view) => {
                self.case = Some(view);
                true
            }
            Err(error) => {
                log::warn(&format!("không tạo được WebView trang hồ sơ: {error}"));
                false
            }
        }
    }

    /// Giao địa chỉ đổi phiên cho trang hồ sơ (chứa mã dùng một lần: không ghi nhật ký).
    pub fn case_load(&mut self, url: &str) {
        if let Some(view) = &self.case {
            self.case_ready = false;
            self.case_deadline = Some(Instant::now() + CHAT_LOAD_TIMEOUT);
            if let Err(error) = view.load_url(url) {
                log::warn(&format!("không mở được trang hồ sơ: {error}"));
            }
        }
    }

    pub fn mark_case_ready(&mut self) {
        self.case_ready = true;
        self.case_deadline = None;
    }

    pub fn case_ready(&self) -> bool {
        self.case_ready
    }

    /// Đóng trang hồ sơ: về trang trống (giải phóng bộ nhớ của trang), ẩn.
    pub fn close_case(&mut self) {
        self.case_ready = false;
        self.case_deadline = None;
        if let Some(view) = &self.case {
            let _ = view.set_visible(false);
            let _ = view.load_url("about:blank");
        }
    }

    pub fn case_webview(&self) -> Option<&WebView> {
        self.case.as_ref()
    }

    /// Đưa focus bàn phím vào trang đang hiện (sau khi sổ khung/đổi tab).
    pub fn focus_content(&self, panel: &Panel, chat: &ChatView) {
        let target = if panel.chat_shown(chat) {
            self.chat.as_ref()
        } else if panel.case_shown(self.case_ready) {
            self.case.as_ref()
        } else {
            Some(&self.internal)
        };
        if let Some(view) = target {
            let _ = view.focus();
        }
    }

    /// Tạo WebView chat (lần đầu). `true` nếu vừa tạo.
    pub fn ensure_chat(&mut self) -> bool {
        if self.chat.is_some() {
            return false;
        }
        let size = self.size();
        let scale = self.window.scale_factor();
        let rect = layout(size, scale, self.inset(), true, self.detail_w, 0).chat.unwrap_or(Rect::new(0, 0, size.0, size.1));
        let owner = self.hwnd();
        match webview::remote(&self.window, owner, &mut self.context, rect, &self.base, Remote::Chat, self.proxy.clone()) {
            Ok(view) => {
                if !self.window.is_visible() {
                    webview::set_hidden(&view, true);
                }
                self.chat = Some(view);
                true
            }
            Err(error) => {
                log::warn(&format!("không tạo được WebView chat: {error}"));
                false
            }
        }
    }

    /// Giao địa chỉ đổi phiên (mục 5b) cho WebView chat. Địa chỉ chứa mã dùng một lần: không ghi nhật ký.
    pub fn chat_load(&mut self, url: &str) {
        if let Some(chat) = &self.chat {
            self.chat_ready = false;
            self.chat_deadline = Some(Instant::now() + CHAT_LOAD_TIMEOUT);
            if let Err(error) = chat.load_url(url) {
                log::warn(&format!("không mở được trang chat: {error}"));
            }
        }
    }

    /// Tài khoản bị gỡ/đổi: xoá cookie phiên web, về trang trống.
    pub fn chat_reset(&mut self) {
        self.chat_ready = false;
        self.chat_deadline = None;
        self.pending_open = None;
        if let Some(chat) = &self.chat {
            let _ = chat.clear_all_browsing_data();
            let _ = chat.load_url("about:blank");
        }
        self.close_case();
        self.close_detail();
    }

    /// Trang chat báo sẵn sàng/đã đăng nhập: gửi đoạn đang chờ mở.
    pub fn mark_chat_ready(&mut self) {
        self.chat_ready = true;
        self.chat_deadline = None;
        if let (Some(chat), Some(target)) = (&self.chat, self.pending_open.take()) {
            webview::post_json(chat, &open_message(&target));
        }
        if let Some(chat) = &self.chat {
            let now = self.page_visible();
            self.page_visible.set(now);
            webview::post_json(chat, &visibility_message(now));
        }
    }

    pub fn mark_chat_loading(&mut self) {
        self.chat_ready = false;
    }

    /// Mở tab/đoạn chat: gửi ngay nếu trang đã sẵn sàng, không thì chờ.
    pub fn open_chat(&mut self, target: ChatTarget) {
        match (&self.chat, self.chat_ready) {
            (Some(chat), true) => webview::post_json(chat, &open_message(&target)),
            _ => self.pending_open = Some(target),
        }
    }

    pub fn chat_webview(&self) -> Option<&WebView> {
        self.chat.as_ref()
    }

    pub fn push(&self, json: &str) {
        webview::push_state(&self.internal, json);
        webview::push_state(&self.rail, json);
    }

    /// Hồ sơ đăng nhập WebView dùng chung (cửa sổ tách riêng dùng chung cookie phiên với khung).
    pub fn context_mut(&mut self) -> &mut WebContext {
        &mut self.context
    }

    /// Ghim = luôn nằm trên các cửa sổ khác; bỏ ghim = cửa sổ thường.
    pub fn set_pinned(&self, pinned: bool) {
        self.window.set_always_on_top(pinned);
    }

    pub fn drag(&self) {
        let _ = self.window.drag_window();
    }

    pub fn focus(&self) {
        self.window.set_focus();
    }
}

/// Dải trên cùng chừa cho viền kéo đổi cỡ phía trên (tao bắt `WM_NCHITTEST` ở đó; các cạnh khác nằm ngoài vùng khách). Cửa sổ phóng to: 0.
pub fn top_inset(scale: f64) -> i32 {
    scaled(5.0, scale)
}
