//! Khung trợ lý: một cửa sổ ứng dụng không viền (có bóng của DWM, bo góc trên Windows 11) có ô trên thanh tác vụ và trong Alt+Tab, kéo
//! đổi cỡ từ mọi cạnh, thu nhỏ / phóng to / khôi phục do Windows làm (thanh tiêu đề do trang nội bộ vẽ). Bên trong là hai WebView con: trang nội bộ (thanh tab + Thông báo + Cài đặt) và trang chat từ xa (tạo khi cần). Trạng thái
//! thu/mở, tab, bố cục: `erp_assistant::panel` (có test); cỡ/chỗ: `erp_assistant::geometry` (có test).

use std::path::Path;
use std::time::{Duration, Instant};

use erp_assistant::chat::{open_message, visibility_message, ChatTarget};
use erp_assistant::geometry::{scaled, Rect};
use erp_assistant::log;
use erp_assistant::panel::{layout, layout_with_rail, side_width, ChatView, Panel, Tab};
use erp_assistant::split::{fit_panes, min_logical, pane_rects, splitter_at, zoom_for, Side, PANE_HEAD_LOGICAL};
use erp_assistant::winctl::{mode_change, page_visible, zoom_action, ModeChange, WindowMode, ZoomAction};
use tao::dpi::{LogicalSize, PhysicalPosition, PhysicalSize};
use tao::event_loop::{EventLoopProxy, EventLoopWindowTarget};
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
use tao::window::{Window, WindowBuilder, WindowId};
use windows::Win32::Foundation::HWND;
use wry::{WebContext, WebView};

use super::{webview, winsys, Remote, UserEvent};

/// Chờ trang chat báo sẵn sàng tối đa chừng này sau khi giao địa chỉ; quá thì hiện thẻ "không tải được".
const CHAT_LOAD_TIMEOUT: Duration = Duration::from_secs(25);

/// Màu nền cửa sổ (chỉ lộ ra ở dải viền trên): đúng màu `--line-strong` của trang nội bộ.
/// Trợ lý luôn tông sáng như web ERP, không theo chế độ tối của Windows.
const SPLITTER_COLOR: (u8, u8, u8, u8) = (0xe1, 0xe4, 0xea, 255);

pub struct PanelWindow {
    window: Window,
    internal: WebView,
    /// Thanh điều hướng trái (cùng trang nội bộ, chế độ `rail`); ở cửa sổ làm việc lớn gồm cả cột danh sách thông báo.
    rail: WebView,
    /// Bề rộng cột danh sách cạnh trang xử lý (vật lý), 0 khi không ở cửa sổ làm việc lớn. Tính lại ở mỗi lần `relayout`.
    side_w: std::cell::Cell<i32>,
    /// Bề rộng thanh điều hướng trái (logic) người dùng kéo; đổi thì dàn lại khung.
    rail_logical: std::cell::Cell<f64>,
    /// Vùng hiển thị (bên phải thanh điều hướng, dưới thanh tiêu đề) ở lần dàn gần nhất: vùng thả khi kéo khu vào lúc chưa chia.
    body_rect: std::cell::Cell<Rect>,
    /// Vùng từng khung đang chia (vật lý, toạ độ vùng khách) ở lần dàn gần nhất; rỗng khi không chia (`crate::split`).
    pane_rects: std::cell::RefCell<Vec<Rect>>,
    /// Đang kéo một khu từ thanh điều hướng vào: ẩn các trang từ xa, trang nội bộ phủ cả vùng hiển thị để vẽ vùng thả.
    dragging: std::cell::Cell<bool>,
    /// Chỉ số (trong `panel.split.panes`) các khung đang hiện ở lần dàn gần nhất (cửa sổ hẹp thì bỏ tạm khung xa khung đang chọn).
    visible_panes: std::cell::RefCell<Vec<usize>>,
    /// Mức thu phóng đã đặt cho trang của từng khu (để chỉ gọi WebView2 khi đổi).
    zooms: std::cell::RefCell<std::collections::HashMap<Tab, f64>>,
    chat: Option<WebView>,
    /// Trang xử lý hồ sơ (giai đoạn 2), tạo khi mở hồ sơ lần đầu.
    case: Option<WebView>,
    case_ready: bool,
    /// Khu Tài liệu / Họp / Lịch / Đơn từ: WebView riêng (tạo khi chọn khu lần đầu, giữ nguyên khi đổi khu để cuộc họp / đơn đang soạn không bị ngắt).
    /// Tài liệu và Họp là trang của app (script chèn); Lịch và Đơn từ là trang web nhúng cùng gốc ERP, dùng chung hồ sơ đăng nhập với khung.
    docs: Option<WebView>,
    meet: Option<WebView>,
    cal: Option<WebView>,
    req: Option<WebView>,
    /// Dự án, Quy trình, Mạng nội bộ, Văn thư: cả phân hệ web nhúng (cùng cách với Lịch / Đơn từ).
    proj: Option<WebView>,
    procs: Option<WebView>,
    soc: Option<WebView>,
    corr: Option<WebView>,
    crm: Option<WebView>,
    fin: Option<WebView>,
    inv: Option<WebView>,
    mnt: Option<WebView>,
    rep: Option<WebView>,
    mail: Option<WebView>,
    /// Khách hàng (ERP Connect, ứng dụng lõi `/customers`).
    cust: Option<WebView>,
    /// Bit i (thứ tự `docs, meet, cal, req, proj, procs, soc, corr, crm, fin, inv, mnt, rep, mail, cust`) = khu i đang ở mức bộ nhớ thấp (đang ẩn). Chỉ đổi mức khi trạng thái đổi, không gọi mỗi lần dàn lại.
    low_mask: std::cell::Cell<u32>,
    pub case_deadline: Option<Instant>,
    /// Trang chat đã chạy (báo `ready`/`unread`) kể từ lần giao địa chỉ gần nhất.
    chat_ready: bool,
    /// Đoạn cần mở khi trang chat sẵn sàng.
    pending_open: Option<ChatTarget>,
    pub chat_deadline: Option<Instant>,
    /// Đã báo cho trang chat là khung đang được nhìn thấy (hiện và không thu nhỏ) hay không: chỉ báo khi đổi.
    page_visible: std::cell::Cell<bool>,
    /// Trang chat có đang chiếm một vùng của khung (phần thân hoặc một khung chia) ở lần dàn gần nhất không. Cuộc gọi đến mà trang chat không
    /// có chỗ (đang ở khu khác, cài đặt) thì phải đổi sang khu chat thì người dùng mới thấy hộp Nhận/Từ chối.
    chat_on_screen: std::cell::Cell<bool>,
    /// Trang chat đang đổ chuông / đang gọi (`call::CallWatch`): không hạ mức bộ nhớ của trang chat khi khung ẩn.
    call_busy: std::cell::Cell<bool>,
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
        let l = layout((size.width as i32, size.height as i32), window.scale_factor(), top_inset(window.scale_factor()), false, 0);
        let internal = webview::internal(&window, &mut context, l.internal, proxy.clone(), webview::InternalMode::Main)?;
        let rail = webview::internal(&window, &mut context, l.rail, proxy.clone(), webview::InternalMode::Rail)?;
        Ok(PanelWindow {
            window,
            internal,
            rail,
            side_w: std::cell::Cell::new(0),
            rail_logical: std::cell::Cell::new(erp_assistant::panel::RAIL_LOGICAL),
            body_rect: std::cell::Cell::new(Rect::new(0, 0, 1, 1)),
            pane_rects: std::cell::RefCell::new(Vec::new()),
            dragging: std::cell::Cell::new(false),
            visible_panes: std::cell::RefCell::new(Vec::new()),
            zooms: std::cell::RefCell::new(std::collections::HashMap::new()),
            chat: None,
            case: None,
            case_ready: false,
            docs: None,
            meet: None,
            cal: None,
            req: None,
            proj: None,
            procs: None,
            soc: None,
            corr: None,
            crm: None,
            fin: None,
            inv: None,
            mnt: None,
            rep: None,
            mail: None,
            cust: None,
            low_mask: std::cell::Cell::new(0),
            case_deadline: None,
            chat_ready: false, pending_open: None,
            chat_deadline: None,
            page_visible: std::cell::Cell::new(false),
            chat_on_screen: std::cell::Cell::new(false),
            call_busy: std::cell::Cell::new(false),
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

    /// Đặt chỗ và cỡ trong MỘT lần gọi (khung hình của hiệu ứng): đặt riêng cỡ rồi chỗ thì cạnh phải nhảy qua lại.
    pub fn place_frame(&self, rect: Rect) {
        let inner = self.window.inner_size();
        let outer = self.window.outer_size();
        let (dw, dh) = (outer.width as i32 - inner.width as i32, outer.height as i32 - inner.height as i32);
        winsys::set_window_rect(self.hwnd(), Rect::new(rect.x, rect.y, rect.w.max(1) + dw.max(0), rect.h.max(1) + dh.max(0)));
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
        if let Some(chat) = &self.chat {
            webview::set_hidden(chat, false);
        }
        for view in [&self.docs, &self.meet, &self.cal, &self.req, &self.proj, &self.procs, &self.soc, &self.corr, &self.crm, &self.fin, &self.inv, &self.mnt, &self.rep, &self.mail, &self.cust].into_iter().flatten() {
            webview::set_hidden(view, false);
        }
        // Mọi khu vừa về mức bình thường; lần dàn lại ngay sau đó hạ lại mức thấp cho khu không được chọn.
        self.low_mask.set(0);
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
        self.sync_page_visibility();
        // Đang đổ chuông / đang gọi: trang chat giữ mức bộ nhớ bình thường (mức thấp làm WebView2 dọn bộ nhớ, giảm ưu tiên: tiếng dễ rè/đứt).
        if let Some(chat) = self.chat.as_ref().filter(|_| !self.call_busy.get()) {
            webview::set_hidden(chat, true);
        }
        for view in [&self.docs, &self.meet, &self.cal, &self.req, &self.proj, &self.procs, &self.soc, &self.corr, &self.crm, &self.fin, &self.inv, &self.mnt, &self.rep, &self.mail, &self.cust].into_iter().flatten() {
            webview::set_hidden(view, true);
        }
        self.low_mask.set(u32::MAX);
    }

    /// Trang chat bắt đầu / thôi đổ chuông hoặc gọi. Bắt đầu: trang chat về mức bộ nhớ bình thường ngay (kể cả khung đang ẩn). Hết: khung đang ẩn thì
    /// hạ lại mức thấp như lúc ẩn.
    pub fn set_call_busy(&self, busy: bool) {
        if self.call_busy.replace(busy) == busy {
            return;
        }
        if let Some(chat) = &self.chat {
            webview::set_hidden(chat, !busy && !self.window.is_visible());
        }
    }

    /// Trang chat có đang chiếm một vùng của khung ở lần dàn gần nhất không (xem `chat_on_screen`).
    pub fn chat_on_screen(&self) -> bool {
        self.chat_on_screen.get()
    }

    /// "Luôn nằm trên" của khung: tạm bật khi có cuộc gọi đến (như cửa sổ chuông của Zalo), hết chuông thì về theo nút Ghim.
    pub fn set_topmost(&self, on: bool) {
        self.window.set_always_on_top(on);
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
    /// Đặt bề rộng thanh điều hướng (logic, đã kẹp); `true` nếu đổi (cần dàn lại).
    pub fn set_rail_logical(&self, width: f64) -> bool {
        let width = erp_assistant::panel::clamp_rail(Some(width));
        (self.rail_logical.replace(width) - width).abs() > f64::EPSILON
    }

    pub fn relayout(&self, panel: &Panel, chat: &ChatView) {
        // Đang thu nhỏ xuống thanh tác vụ: vùng khách cỡ 0, không đặt vùng cho các WebView (mở lại sẽ dàn lại theo cỡ thật).
        if self.window.is_minimized() {
            return;
        }
        let scale = self.window.scale_factor();
        let case_shown = panel.case_shown(self.case_ready) && self.case.is_some();
        // Cửa sổ làm việc lớn: trang xử lý đang hiện và cửa sổ đủ rộng → cột danh sách cạnh trang (mục 4c).
        self.side_w.set(side_width(self.size().0, scale, case_shown));
        let full = layout_with_rail(self.size(), scale, self.inset(), true, self.side_w.get(), self.rail_logical.get());
        let body = full.chat.unwrap_or(full.internal);
        self.body_rect.set(body);
        // Khu nào chiếm vùng nào: chia khung (`crate::split`) thì mỗi khung một vùng; cửa sổ quá hẹp cho các khung thì chỉ khung đang chọn.
        let mut assign: Vec<(Tab, Rect)> = Vec::new();
        let mut panes: Vec<Rect> = Vec::new();
        let mut visible: Vec<usize> = Vec::new();
        // Mỗi khung có dải tiêu đề riêng (tên khu + nút đóng) ngay trên khung, do trang nội bộ vẽ: trang nội bộ cao thêm dải đó.
        let mut head = 0;
        if panel.split_shown() {
            visible = fit_panes(&panel.split.panes, panel.tab, body.w, scale);
            let tabs: Vec<Tab> = visible.iter().map(|i| panel.split.panes[*i]).collect();
            let weights: Vec<f64> = visible.iter().map(|i| panel.split.weights.get(*i).copied().unwrap_or(1.0)).collect();
            let mins: Vec<f64> = tabs.iter().map(|t| min_logical(*t)).collect();
            if tabs.len() >= 2 {
                head = scaled(PANE_HEAD_LOGICAL, scale).min(body.h / 4);
            }
            let content = Rect::new(body.x, body.y + head, body.w, (body.h - head).max(1));
            match pane_rects(content, &weights, &mins, scale) {
                Some(rects) => {
                    for (tab, rect) in tabs.iter().zip(rects.iter()) {
                        if panel.pane_shown(*tab, chat) && self.has_view(*tab) {
                            assign.push((*tab, *rect));
                        }
                    }
                    panes = rects;
                }
                None => {
                    head = 0;
                    visible.clear();
                    if panel.pane_shown(panel.tab, chat) && self.has_view(panel.tab) {
                        assign.push((panel.tab, body));
                    }
                }
            }
            if visible.len() < 2 {
                head = 0;
                panes.clear();
            }
        } else if (panel.chat_shown(chat) && self.chat.is_some()) || (panel.tool_shown(chat) && self.has_view(panel.tab)) {
            assign.push((panel.tab, body));
        }
        *self.visible_panes.borrow_mut() = visible;
        // Trang phân hệ trong khung hẹp: thu nhỏ vừa đủ để bố cục của trang không vỡ (chat tự co theo khung). Không chia: về 100%.
        let split_on = !panes.is_empty();
        for (tab, rect) in &assign {
            let zoom = if split_on { zoom_for(*tab, f64::from(rect.w) / scale) } else { 1.0 };
            let changed = self.zooms.borrow().get(tab).copied().unwrap_or(1.0) != zoom;
            if changed {
                let view = if tab.chat().is_some() { self.chat.as_ref() } else { self.tool_view(*tab) };
                if let Some(view) = view {
                    let _ = view.zoom(zoom);
                    self.zooms.borrow_mut().insert(*tab, zoom);
                }
            }
        }
        *self.pane_rects.borrow_mut() = panes;
        let dragging = self.dragging.get();
        let body_shown = !dragging && (!assign.is_empty() || case_shown);
        let l = layout_with_rail(self.size(), scale, self.inset(), body_shown, self.side_w.get(), self.rail_logical.get());
        let _ = self.rail.set_bounds(webview::bounds(l.rail));
        let internal = if body_shown { Rect::new(l.internal.x, l.internal.y, l.internal.w, l.internal.h + head) } else { l.internal };
        let _ = self.internal.set_bounds(webview::bounds(internal));
        let rect_of = |tab: Tab| -> Option<Rect> { if dragging { None } else { assign.iter().find(|(t, _)| *t == tab).map(|(_, r)| *r) } };
        let chat_rect = if dragging { None } else { assign.iter().find(|(t, _)| t.chat().is_some()).map(|(_, r)| *r) };
        // Đang kéo khu vào (ẩn tạm vài giây) vẫn tính là trang chat đang có chỗ.
        self.chat_on_screen.set(assign.iter().any(|(t, _)| t.chat().is_some()) && self.chat.is_some());
        let case_rect = (case_shown && !dragging).then_some(body);
        for (index, (view, rect)) in [
            (&self.chat, chat_rect),
            (&self.case, case_rect),
            (&self.docs, rect_of(Tab::Documents)),
            (&self.meet, rect_of(Tab::Meetings)),
            (&self.cal, rect_of(Tab::Calendar)),
            (&self.req, rect_of(Tab::Requests)),
            (&self.proj, rect_of(Tab::Projects)),
            (&self.procs, rect_of(Tab::Procedures)),
            (&self.soc, rect_of(Tab::Social)),
            (&self.corr, rect_of(Tab::Correspondence)),
            (&self.crm, rect_of(Tab::Crm)),
            (&self.fin, rect_of(Tab::Finance)),
            (&self.inv, rect_of(Tab::Inventory)),
            (&self.mnt, rect_of(Tab::Maintenance)),
            (&self.rep, rect_of(Tab::Reports)),
            (&self.mail, rect_of(Tab::Mail)),
            (&self.cust, rect_of(Tab::Customers)),
        ]
        .into_iter()
        .enumerate()
        {
            let Some(view) = view else { continue };
            let shown = rect.is_some();
            match rect {
                Some(rect) => {
                    let _ = view.set_bounds(webview::bounds(rect));
                    let _ = view.set_visible(true);
                }
                None => {
                    let _ = view.set_visible(false);
                }
            }
            // Khu (không phải chat/hồ sơ) đã tạo sẵn nhưng đang ẩn: hạ mức bộ nhớ để WebView2 nhả bớt, chọn lại thì về bình thường.
            // Đang kéo khu vào (ẩn tạm vài giây) thì giữ nguyên mức.
            if dragging {
                continue;
            }
            if let Some(bit) = index.checked_sub(2).map(|i| 1u32 << i) {
                let low = self.low_mask.get() & bit != 0;
                if shown && low {
                    webview::set_hidden(view, false);
                    self.low_mask.set(self.low_mask.get() & !bit);
                } else if !shown && !low && self.window.is_visible() {
                    webview::set_hidden(view, true);
                    self.low_mask.set(self.low_mask.get() | bit);
                }
            }
        }
    }

    /// Khu `tab` đã có WebView để hiện (chat: trang chat; phân hệ: WebView của khu).
    fn has_view(&self, tab: Tab) -> bool {
        if tab.chat().is_some() {
            self.chat.is_some()
        } else {
            self.tool_view(tab).is_some()
        }
    }

    /// Bắt đầu / thôi kéo khu vào vùng hiển thị. `true` nếu trạng thái đổi (cần dàn lại).
    pub fn set_dragging(&self, dragging: bool) -> bool {
        self.dragging.replace(dragging) != dragging
    }

    /// Toạ độ màn hình vật lý → toạ độ vùng khách của khung.
    pub fn client_point(&self, at: (i32, i32)) -> Option<(i32, i32)> {
        let origin = self.window.inner_position().ok()?;
        Some((at.0 - origin.x, at.1 - origin.y))
    }

    /// Các vùng nhận thả khi kéo khu vào: từng khung đang chia, hoặc cả vùng hiển thị khi chưa chia.
    pub fn drop_rects(&self) -> Vec<Rect> {
        let panes = self.pane_rects.borrow();
        if panes.is_empty() {
            vec![self.body_rect.get()]
        } else {
            panes.clone()
        }
    }

    /// Con trỏ (toạ độ vùng khách) đang ở thanh kéo giữa hai khung nào (chỉ số khung bên phải thanh).
    pub fn splitter_at(&self, x: i32, y: i32) -> Option<usize> {
        let slack = scaled(2.0, self.window.scale_factor());
        splitter_at(&self.pane_rects.borrow(), x, y, slack)
    }

    /// Vùng các khung đang hiện (để tính tỉ lệ khi kéo thanh giữa) cùng chỉ số của chúng trong `panel.split.panes`.
    pub fn pane_rects(&self) -> (Vec<Rect>, Vec<usize>) {
        (self.pane_rects.borrow().clone(), self.visible_panes.borrow().clone())
    }

    pub fn scale(&self) -> f64 {
        self.window.scale_factor()
    }

    pub fn set_cursor_resize(&self, resize: bool) {
        self.window.set_cursor_icon(if resize { tao::window::CursorIcon::ColResize } else { tao::window::CursorIcon::Default });
    }

    /// Phần `splitView` gửi trang nội bộ (đơn vị CSS px của trang nội bộ, gốc là góc trên trái của trang): vùng từng khung trên thanh tiêu
    /// đề (vẽ tên khu + nút đóng), và khi đang kéo khu vào thì các vùng thả cùng vùng đang trỏ (`hover = [khung, 'left'|'right'|'replace']`).
    pub fn split_view(&self, panel: &Panel, drag: Option<(Tab, Option<(usize, Side)>)>) -> serde_json::Value {
        let scale = self.window.scale_factor().max(0.5);
        let body = self.body_rect.get();
        let origin = (body.x, self.inset());
        let logical = |r: &Rect| serde_json::json!({
            "x": (f64::from(r.x - origin.0) / scale).round(),
            "y": (f64::from(r.y - origin.1) / scale).round(),
            "w": (f64::from(r.w) / scale).round(),
            "h": (f64::from(r.h) / scale).round(),
        });
        let panes = self.pane_rects.borrow();
        let visible = self.visible_panes.borrow();
        let heads: Vec<serde_json::Value> = if panel.split_shown() && !panes.is_empty() {
            visible
                .iter()
                .zip(panes.iter())
                .map(|(index, rect)| serde_json::json!({ "index": index, "tab": panel.split.panes.get(*index), "rect": logical(rect) }))
                .collect()
        } else {
            Vec::new()
        };
        let hidden = if panel.split_shown() && !panes.is_empty() { panel.split.panes.len().saturating_sub(visible.len()) } else { 0 };
        let zones: Vec<serde_json::Value> = match drag {
            Some(_) => {
                let rects = if panes.is_empty() { vec![body] } else { panes.clone() };
                let tabs: Vec<Option<Tab>> = if panes.is_empty() {
                    vec![Some(panel.tab).filter(|t| erp_assistant::split::splittable(*t))]
                } else {
                    visible.iter().map(|i| panel.split.panes.get(*i).copied()).collect()
                };
                rects.iter().zip(tabs).map(|(rect, tab)| serde_json::json!({ "tab": tab, "rect": logical(rect) })).collect()
            }
            None => Vec::new(),
        };
        serde_json::json!({
            "heads": heads,
            "headH": PANE_HEAD_LOGICAL,
            "hidden": hidden,
            "zones": zones,
            "full": panel.split.panes.len() >= erp_assistant::split::MAX_PANES,
            "drag": drag.map(|(tab, hover)| serde_json::json!({ "tab": tab, "hover": hover.map(|(index, side)| serde_json::json!([index, side])) })),
        })
    }

    /// Tạo WebView trang xử lý hồ sơ (lần đầu). `false` nếu không tạo được.
    pub fn ensure_case(&mut self) -> bool {
        if self.case.is_some() {
            return true;
        }
        let size = self.size();
        let scale = self.window.scale_factor();
        let rect = layout(size, scale, self.inset(), true, 0).chat.unwrap_or(Rect::new(0, 0, size.0, size.1));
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
        } else if panel.tool_shown(chat) {
            self.tool_view(panel.tab)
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
        let rect = layout(size, scale, self.inset(), true, 0).chat.unwrap_or(Rect::new(0, 0, size.0, size.1));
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
        // Khu Tài liệu/Họp/Lịch/Đơn từ mang phiên của tài khoản cũ: bỏ, lần chọn khu sau tạo lại.
        self.docs = None;
        self.meet = None;
        self.cal = None;
        self.req = None;
        self.proj = None;
        self.procs = None;
        self.soc = None;
        self.corr = None;
        self.crm = None;
        self.fin = None;
        self.inv = None;
        self.mnt = None;
        self.rep = None;
        self.mail = None;
        self.cust = None;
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

    /// WebView của khu `tab` (Tài liệu / Họp / Lịch / Đơn từ) nếu đã tạo.
    fn tool_view(&self, tab: Tab) -> Option<&WebView> {
        match tab {
            Tab::Documents => self.docs.as_ref(),
            Tab::Meetings => self.meet.as_ref(),
            Tab::Calendar => self.cal.as_ref(),
            Tab::Requests => self.req.as_ref(),
            Tab::Projects => self.proj.as_ref(),
            Tab::Procedures => self.procs.as_ref(),
            Tab::Social => self.soc.as_ref(),
            Tab::Correspondence => self.corr.as_ref(),
            Tab::Crm => self.crm.as_ref(),
            Tab::Finance => self.fin.as_ref(),
            Tab::Inventory => self.inv.as_ref(),
            Tab::Maintenance => self.mnt.as_ref(),
            Tab::Reports => self.rep.as_ref(),
            Tab::Mail => self.mail.as_ref(),
            Tab::Customers => self.cust.as_ref(),
            _ => None,
        }
    }

    /// Tạo WebView của khu Tài liệu / Họp / Lịch / Đơn từ (lần đầu) và nạp địa chỉ riêng của khu đó (`workwin::EXPLORER_PAGE` / `MEETINGS_STUB` là trang của
    /// app; `chat::CALENDAR_PAGE` / `REQUESTS_PAGE` là trang web nhúng): cùng hồ sơ đăng nhập với khung nên đi thẳng tới địa chỉ, không xin phiên riêng.
    /// `true` nếu có WebView dùng được.
    pub fn ensure_tool(&mut self, tab: Tab) -> bool {
        let (kind, path) = match tab {
            Tab::Documents => (Remote::Docs, erp_assistant::workwin::EXPLORER_PAGE),
            Tab::Meetings => (Remote::Meet, erp_assistant::workwin::MEETINGS_STUB),
            Tab::Calendar => (Remote::Calendar, erp_assistant::chat::CALENDAR_PAGE),
            Tab::Requests => (Remote::Requests, erp_assistant::chat::HRM_PAGE),
            Tab::Projects => (Remote::Projects, erp_assistant::chat::PROJECTS_PAGE),
            Tab::Procedures => (Remote::Procedures, erp_assistant::chat::PROCEDURES_PAGE),
            Tab::Social => (Remote::Social, erp_assistant::chat::SOCIAL_PAGE),
            Tab::Correspondence => (Remote::Correspondence, erp_assistant::chat::CORRESPONDENCE_PAGE),
            Tab::Crm => (Remote::Crm, erp_assistant::chat::CRM_PAGE),
            Tab::Inventory => (Remote::Inventory, erp_assistant::chat::INVENTORY_PAGE),
            Tab::Maintenance => (Remote::Maintenance, erp_assistant::chat::MAINTENANCE_PAGE),
            Tab::Reports => (Remote::Reports, erp_assistant::chat::REPORTS_PAGE),
            Tab::Mail => (Remote::Mail, erp_assistant::chat::MAIL_PAGE),
            Tab::Customers => (Remote::Customers, erp_assistant::chat::CUSTOMERS_PAGE),
            Tab::Finance => (Remote::Finance, erp_assistant::chat::FINANCE_PAGE),
            _ => return false,
        };
        if self.tool_view(tab).is_some() {
            return true;
        }
        let Some(url) = erp_assistant::workwin::page_url(&self.base, path) else { return false };
        let size = self.size();
        let scale = self.window.scale_factor();
        let rect = layout(size, scale, self.inset(), true, 0).chat.unwrap_or(Rect::new(0, 0, size.0, size.1));
        let owner = self.hwnd();
        match webview::remote(&self.window, owner, &mut self.context, rect, &self.base, kind, self.proxy.clone()) {
            Ok(view) => {
                if let Err(error) = view.load_url(&url) {
                    log::warn(&format!("không nạp được khu {tab:?}: {error}"));
                }
                if !self.window.is_visible() {
                    webview::set_hidden(&view, true);
                }
                match tab {
                    Tab::Documents => self.docs = Some(view),
                    Tab::Meetings => self.meet = Some(view),
                    Tab::Calendar => self.cal = Some(view),
                    Tab::Projects => self.proj = Some(view),
                    Tab::Procedures => self.procs = Some(view),
                    Tab::Social => self.soc = Some(view),
                    Tab::Correspondence => self.corr = Some(view),
                    Tab::Crm => self.crm = Some(view),
                    Tab::Finance => self.fin = Some(view),
                    Tab::Inventory => self.inv = Some(view),
                    Tab::Maintenance => self.mnt = Some(view),
                    Tab::Reports => self.rep = Some(view),
                    Tab::Mail => self.mail = Some(view),
                    Tab::Customers => self.cust = Some(view),
                    _ => self.req = Some(view),
                }
                true
            }
            Err(error) => {
                log::warn(&format!("không tạo được WebView khu {tab:?}: {error}"));
                false
            }
        }
    }

    /// Khu `tab` đã có WebView (đã tạo, kể cả tạo sẵn ở nền) chưa.
    pub fn has_tool(&self, tab: Tab) -> bool {
        self.tool_view(tab).is_some()
    }

    pub fn tool_webview(&self, kind: Remote) -> Option<&WebView> {
        match kind {
            Remote::Docs => self.docs.as_ref(),
            Remote::Meet => self.meet.as_ref(),
            Remote::Calendar => self.cal.as_ref(),
            Remote::Requests => self.req.as_ref(),
            Remote::Projects => self.proj.as_ref(),
            Remote::Procedures => self.procs.as_ref(),
            Remote::Social => self.soc.as_ref(),
            Remote::Correspondence => self.corr.as_ref(),
            Remote::Crm => self.crm.as_ref(),
            Remote::Finance => self.fin.as_ref(),
            Remote::Inventory => self.inv.as_ref(),
            Remote::Maintenance => self.mnt.as_ref(),
            Remote::Reports => self.rep.as_ref(),
            Remote::Mail => self.mail.as_ref(),
            Remote::Customers => self.cust.as_ref(),
            _ => None,
        }
    }

    /// Nạp lại hai khu là trang web nhúng (Lịch, Đơn từ) sau khi khung vừa đăng nhập lại: trang bị đẩy ra màn đăng nhập lúc hết phiên thì quay về đúng trang.
    /// `customers_conversation`: hội thoại khách đang mở ở khu Khách hàng, để nạp lại mở lại đúng hội thoại đó (`chat::customers_page`).
    pub fn reload_web_tools(&self, customers_conversation: Option<&str>) {
        let customers = erp_assistant::chat::customers_page(customers_conversation);
        for (view, path) in [
            (&self.cal, erp_assistant::chat::CALENDAR_PAGE),
            (&self.req, erp_assistant::chat::HRM_PAGE),
            (&self.proj, erp_assistant::chat::PROJECTS_PAGE),
            (&self.procs, erp_assistant::chat::PROCEDURES_PAGE),
            (&self.soc, erp_assistant::chat::SOCIAL_PAGE),
            (&self.corr, erp_assistant::chat::CORRESPONDENCE_PAGE),
            (&self.crm, erp_assistant::chat::CRM_PAGE),
            (&self.fin, erp_assistant::chat::FINANCE_PAGE),
            (&self.inv, erp_assistant::chat::INVENTORY_PAGE),
            (&self.mnt, erp_assistant::chat::MAINTENANCE_PAGE),
            (&self.rep, erp_assistant::chat::REPORTS_PAGE),
            (&self.mail, erp_assistant::chat::MAIL_PAGE),
            (&self.cust, customers.as_str()),
        ] {
            let (Some(view), Some(url)) = (view, erp_assistant::workwin::page_url(&self.base, path)) else { continue };
            if let Err(error) = view.load_url(&url) {
                log::warn(&format!("không nạp lại được trang nhúng: {error}"));
            }
        }
    }

    /// Khu Tài liệu/Họp/Lịch/Đơn từ cần chỗ rộng: nới cửa sổ (đang ở trạng thái thường) lên ít nhất cỡ này (logic) khi chọn khu, kẹp trong vùng làm việc.
    pub fn widen_for_tools(&self, work: Rect) {
        if !self.mode().is_normal() {
            return;
        }
        let scale = self.window.scale_factor();
        let (want_w, want_h) = (scaled(1040.0, scale).min(work.w), scaled(680.0, scale).min(work.h));
        let rect = self.rect();
        if rect.w >= want_w && rect.h >= want_h {
            return;
        }
        let (w, h) = (rect.w.max(want_w), rect.h.max(want_h));
        let x = rect.x.min(work.right() - w).max(work.x);
        let y = rect.y.min(work.bottom() - h).max(work.y);
        self.place(Rect::new(x, y, w, h));
    }

    pub fn chat_webview(&self) -> Option<&WebView> {
        self.chat.as_ref()
    }

    pub fn push(&self, json: &str) {
        webview::push_state(&self.internal, json);
        webview::push_state(&self.rail, json);
    }

    /// Hồ sơ đăng nhập WebView dùng chung (cửa sổ công việc và cửa sổ họp dùng chung cookie phiên với khung).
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
