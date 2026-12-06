//! Vòng lặp chính trên Windows: khởi động (tự cài/cập nhật, một bản duy nhất), biểu tượng nổi (kênh chính, luôn hiện), khung trợ
//! lý, khay hệ thống (đường dự phòng), thông báo, tự cập nhật, WebView2 Runtime (tự cài, hạ cấp mềm khi thiếu).

use std::io::Cursor;
use std::os::windows::process::CommandExt;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use erp_assistant::badge::with_unread_dot;
use erp_assistant::chat::{
    chat_path, detail_path, doc_drag_targets, parse_bridge, work_detail_message, BridgeMessage, CallBridgeState, ChatTab, ChatTarget, DocDrag, DragPeer, PageLogLevel,
};
use erp_assistant::deeplink::{self, StartupAction};
use erp_assistant::engine::{Command, Core, CoreConfig, CoreDeps, LinkView, Snapshot};
use erp_assistant::geometry::{
    ensure_visible, grow_for_work, keep_panel_visible, panel_key, panel_open_rect, place_of, remember_panel, restore, shrink_after_work, zoom_updates, Monitor, Rect,
};
use erp_assistant::install::{self, InstallError};
use erp_assistant::ipc::UiCommand;
use erp_assistant::log;
use erp_assistant::model::{link_url, APP_VERSION, DEFAULT_BASE_URL};
use erp_assistant::panel::{ui_payload, ChatView, Panel, PanelEffect, PanelEvent, Tab};
use erp_assistant::secret::Secret;
use erp_assistant::shake::{Context as ShakeContext, Counts, ShakeGate};
use erp_assistant::split::{collapse_rect, detail_ratio, drag_detail, ease_out, fit_detail, plan_expand, ratio_of, slide_width, tween_rect, SPLIT_ANIM_MS};
use erp_assistant::system::{RuntimeState, EXIT_UNSUPPORTED_WINDOWS, EXIT_WEBVIEW2_MISSING};
use erp_assistant::update::{installer_args, UpdateTiming};
use erp_assistant::winctl::{icon_click, is_on_top, sample_points, zoom_to_remember, IconClick, WindowMode, ZoomAction};
use tao::event::{ElementState, Event, MouseButton as PointerButton, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tray_icon::menu::{CheckMenuItem, ContextMenu, Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows::Win32::UI::WindowsAndMessaging::{EVENT_SYSTEM_FOREGROUND, WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS};
use zeroize::Zeroize;

// Cửa sổ tách riêng (mục 5l) nằm ở tệp riêng để dễ ghép với các nhánh khác cùng sửa tệp này.
#[path = "tray_panes.rs"]
mod panes;
// Cửa sổ họp riêng (mục 5n): mở/đưa lên/đóng có xác nhận.
#[path = "tray_meeting.rs"]
mod meeting_glue;
// Menu chuột phải của thanh điều hướng / thanh tiêu đề cửa sổ tách, và thứ tự chồng giữa khung với cửa sổ tách.
#[path = "tray_menu.rs"]
mod context_menu;

use super::bubble::{Bubble, BubbleEvent};
use super::credential::CredentialStore;
use super::instance::{self, Role};
use super::detached::PaneWindow;
use super::meeting::MeetingWindow;
use super::panel::PanelWindow;
use super::toast::{self, WinPlatform, WinUi};
use super::{autostart, dialogs, installer, runtime, webview, winsys, Remote, RemoteRequest, UserEvent, APP_ID};

const ICON_PNG: &[u8] = include_bytes!("../../assets/icon.png");
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn decode_icon() -> (Vec<u8>, u32, u32) {
    let mut reader = png::Decoder::new(Cursor::new(ICON_PNG)).read_info().expect("biểu tượng hỏng");
    let mut buffer = vec![0; reader.output_buffer_size().unwrap_or(0)];
    let info = reader.next_frame(&mut buffer).expect("biểu tượng hỏng");
    buffer.truncate(info.buffer_size());
    let rgba = match info.color_type {
        png::ColorType::Rgba => buffer,
        png::ColorType::Rgb => buffer.chunks_exact(3).flat_map(|p| [p[0], p[1], p[2], 255]).collect(),
        other => panic!("biểu tượng phải là RGB hoặc RGBA, không phải {other:?}"),
    };
    (rgba, info.width, info.height)
}

/// Biểu tượng của cửa sổ (nút trên thanh tác vụ, Alt+Tab): cùng logo với khay.
pub(super) fn window_icon() -> Option<tao::window::Icon> {
    let (rgba, w, h) = decode_icon();
    tao::window::Icon::from_rgba(rgba, w, h).ok()
}

/// Chỗ + cỡ ngắn gọn cho nhật ký: `420×640 tại (1200, 300)`.
pub(super) fn rect_label(rect: Rect) -> String {
    format!("{}×{} tại ({}, {})", rect.w, rect.h, rect.x, rect.y)
}

fn tray_icon_image(unread: bool) -> Icon {
    let (rgba, w, h) = decode_icon();
    let rgba = if unread { with_unread_dot(&rgba, w, h) } else { rgba };
    Icon::from_rgba(rgba, w, h).expect("biểu tượng hỏng")
}

fn device_name() -> String {
    std::env::var("COMPUTERNAME").ok().filter(|name| !name.trim().is_empty()).unwrap_or_else(|| "Máy Windows".to_owned())
}

/// Thoát với mã `code`; nếu không phải chế độ im lặng thì báo lỗi bằng hộp thoại (người dùng bình thường không xem nhật ký).
fn fail(error: &InstallError, silent: bool) -> ! {
    // Thông báo lỗi do code soạn, không chứa mã liên kết hay khoá.
    log::warn(&format!("cài đặt thất bại: {error}"));
    if !silent {
        dialogs::error(None, &format!("Không cài đặt được trợ lý SVN ERP.\n\n{error}"));
    }
    std::process::exit(error.exit_code());
}

/// Mã liên kết trong tên tệp đang chạy (tệp tải từ web: `SVN-ERP-Assistant-<mã>.exe`).
fn code_in_own_file_name() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    deeplink::code_from_exe_name(&exe.file_name()?.to_string_lossy())
}

// ---------------------------------------------------------------- cửa sổ được chọn đổi (đóng menu chuột phải, giữ cửa sổ phụ nổi khi ghim)

static FOREGROUND_PROXY: OnceLock<Mutex<EventLoopProxy<UserEvent>>> = OnceLock::new();

unsafe extern "system" fn on_foreground(_: HWINEVENTHOOK, _: u32, _: HWND, _: i32, _: i32, _: u32, _: u32) {
    if let Some(proxy) = FOREGROUND_PROXY.get().and_then(|p| p.lock().ok()) {
        let _ = proxy.send_event(UserEvent::Foreground);
    }
}

// ---------------------------------------------------------------- menu

struct TrayMenus {
    show: MenuItem,
    pause: MenuItem,
    autostart: CheckMenuItem,
    shortcut: MenuItem,
    uninstall: MenuItem,
    quit: MenuItem,
}

struct BubbleMenus {
    menu: Menu,
    open: MenuItem,
    open_web: MenuItem,
    settings: MenuItem,
    quit: MenuItem,
}

/// Việc của menu rút gọn (máy chưa có WebView2: bấm biểu tượng hiện menu này thay cho khung).
enum FallbackAction {
    Notice(String),
    OpenChatInBrowser,
    OpenWeb,
    Link,
    InstallWebView,
    Quit,
}

struct App {
    core: Core,
    base_url: String,
    proxy: EventLoopProxy<UserEvent>,
    icon_path: Option<std::path::PathBuf>,
    tray: Option<TrayIcon>,
    tray_menu: Menu,
    tray_menus: TrayMenus,
    bubble_menus: BubbleMenus,
    fallback: Vec<(MenuId, FallbackAction)>,
    bubble: Option<Bubble>,
    panel_window: Option<PanelWindow>,
    panel: Panel,
    runtime: RuntimeState,
    dot: bool,
    was_linked: bool,
    /// Quyết định rung biểu tượng khi số chưa đọc tăng.
    shake: ShakeGate,
    last_quiet_seq: u64,
    chat_focused: bool,
    /// Đã có trang chat chạy được thì giữ thẻ "ready"; lỗi gần nhất khi xin phiên.
    chat_error: Option<String>,
    /// Hẹn giờ: lưu cỡ khung sau khi kéo đổi cỡ; kiểm khung nằm trong màn hình sau khi kéo đi.
    save_size_at: Option<Instant>,
    keep_visible_at: Option<Instant>,
    /// Đang tự đặt chỗ/cỡ khung (bỏ qua sự kiện Resized/Moved do chính app gây ra).
    placing: bool,
    /// Cỡ vừa tự đặt: sự kiện Resized tới sau (tao gom lại) với đúng cỡ này không phải do người dùng kéo, nên không ghi nhớ cỡ.
    expected_size: Option<((i32, i32), Instant)>,
    /// Thanh chia khung chi tiết | chat: vị trí chuột gần nhất trong vùng khách, đang trỏ vào thanh chia, và đang kéo (độ lệch chỗ nắm).
    pointer: (i32, i32),
    split_hover: bool,
    split_drag: Option<i32>,
    /// Hiệu ứng nới/thu cửa sổ khi mở/đóng khung chi tiết đang chạy.
    anim: Option<SplitAnim>,
    /// Lượt kéo tài liệu Workspace đang diễn ra giữa hai trang (chat | chi tiết công việc); app chỉ chuyển tin, trang tự nhận.
    doc_drag: DocDrag,
    hook: HWINEVENTHOOK,
    /// Cửa sổ tách riêng đang có (mục 5l) và bố trí đã nhớ; ghi xuống cài đặt sau khi kéo/đổi cỡ một lúc.
    panes: Vec<PaneWindow>,
    pane_layout: erp_assistant::detach::PaneLayout,
    panes_save_at: Option<Instant>,
    /// Khung tự nới ra khi mở trang xử lý lúc đang nhỏ (cửa sổ làm việc lớn, mục 4c): (chỗ + cỡ cũ, chỗ + cỡ đã nới). Đóng trang thì về như
    /// cũ nếu người dùng chưa đụng vào cửa sổ. Trong lúc nới không ghi nhớ chỗ/cỡ.
    grew_for_case: Option<(Rect, Rect)>,
    /// Đã đặt chỗ cho khung ở lần sổ đầu tiên của lần chạy này (chỗ đã nhớ hoặc cạnh biểu tượng); các lần sổ lại giữ chỗ hiện tại như cửa sổ thường.
    panel_placed: bool,
    /// Cửa sổ menu chuột phải (tạo khi bấm phải lần đầu).
    menu: Option<super::menu::MenuWindow>,
    /// Cửa sổ họp riêng (mục 5n, tối đa một), các cửa sổ vừa đóng còn giữ ẩn cho trang rời họp êm, lượt hỏi "đang họp không?" và giờ hết chờ.
    meeting: Option<MeetingWindow>,
    meeting_dying: Vec<(MeetingWindow, Instant)>,
    meeting_probe: erp_assistant::meeting::Probe,
    meeting_probe_deadline: Option<Instant>,
    /// Trang chat (khung / cửa sổ tách) đang báo có cuộc gọi hoặc họp diễn ra (`call: active`): link họp từ ngoài không mở cửa sổ họp thứ hai.
    chat_calls: Vec<Remote>,
}

/// Trang từ xa → vai trò trong lượt kéo tài liệu.
fn drag_peer_of(remote: Remote) -> DragPeer {
    match remote {
        Remote::Chat => DragPeer::Chat,
        Remote::Detail => DragPeer::Detail,
        Remote::Case => DragPeer::Case,
        Remote::Pane(tab) => DragPeer::Pane(tab),
        // Trang họp không bao giờ là nguồn/đích kéo tài liệu (`on_meeting_remote` bỏ tin `doc-drag`); giá trị này không dùng tới.
        Remote::Meeting => DragPeer::Chat,
    }
}

/// Hiệu ứng mở/đóng khung chi tiết: cửa sổ đi từ `from` tới `to` (cạnh phải đứng yên), trang chi tiết bề rộng `full` trượt vào/ra.
#[derive(Debug, Clone, Copy)]
struct SplitAnim {
    from: Rect,
    to: Rect,
    full: i32,
    opening: bool,
    start: Instant,
    /// Hiệu ứng phóng to / thu nhỏ khung (không mở/đóng chi tiết): bề rộng khung chi tiết đi từ `detail_from` tới `detail_to`.
    resize: bool,
    detail_from: i32,
    detail_to: i32,
}

/// Khoảng giữa hai khung hình của hiệu ứng (~60 hình/giây; bộ hẹn giờ của Windows có thể thưa hơn, hiệu ứng tính theo thời gian thật).
const ANIM_FRAME: Duration = Duration::from_millis(15);

impl App {
    fn snapshot(&self) -> Snapshot {
        self.core.snapshot()
    }

    fn chat_view(&self, snapshot: &Snapshot) -> ChatView {
        match &self.runtime {
            RuntimeState::Installing => {
                return ChatView::Unavailable { installing: true, message: "Đang cài thành phần WebView2 của Microsoft…".into() }
            }
            RuntimeState::Missing(_) => {
                return ChatView::Unavailable { installing: false, message: "Máy này chưa có thành phần WebView2 để mở chat ngay trong trợ lý.".into() }
            }
            RuntimeState::Ready(_) => {}
        }
        if !snapshot.linked {
            return ChatView::Unlinked;
        }
        match &self.panel_window {
            Some(window) if window.has_chat() && window.chat_ready() => ChatView::Ready,
            _ => match &self.chat_error {
                Some(message) => ChatView::Failed { message: message.clone() },
                None => ChatView::Loading,
            },
        }
    }

    fn monitors(&self) -> Vec<Monitor> {
        winsys::monitors()
    }

    /// Cập nhật biểu tượng nổi (huy hiệu), khay, menu và trang nội bộ theo trạng thái mới.
    fn refresh(&mut self) {
        let snapshot = self.snapshot();
        // Vừa liên kết xong mà WebView chat đã có: đăng nhập khung chat theo tài khoản mới (mục 5b).
        if snapshot.linked && !self.was_linked {
            if self.panel_window.as_ref().is_some_and(|w| w.has_chat()) {
                let next = chat_path(&ChatTarget::tab(self.panel.tab.chat().unwrap_or(ChatTab::Internal)));
                self.core.send(Command::ChatSession { next });
            }
            self.load_all_panes();
        }
        self.was_linked = snapshot.linked;
        let total = snapshot.badge_total;
        if let Some(bubble) = &self.bubble {
            bubble.set_unread(total as u64);
        }
        // Rung khi tổng chưa đọc tăng vì tin mới (không khi đang xem đúng tab đó, tối đa 1 lần/3 giây, tôn trọng tắt hiệu ứng của Windows).
        let counts = Counts {
            notification: snapshot.categories.iter().find(|c| c.id == "notification").map(|c| c.unread).unwrap_or(0),
            internal: snapshot.chat_unread.internal,
            work: snapshot.chat_unread.work,
        };
        let viewing = self
            .panel_window
            .as_ref()
            .filter(|w| w.is_visible() && winsys::foreground_root() == w.hwnd() && !self.panel.settings_open)
            .map(|_| self.panel.tab);
        let quiet = snapshot.quiet_seq != self.last_quiet_seq;
        self.last_quiet_seq = snapshot.quiet_seq;
        let context =
            ShakeContext { enabled: snapshot.shake, animations: winsys::animations_enabled(), viewing, chat_live: snapshot.chat_unread.live, quiet };
        if self.shake.observe(counts, context, erp_assistant::clock::now_millis()) {
            if let Some(bubble) = &self.bubble {
                bubble.shake();
            }
        }
        if let Some(tray) = &self.tray {
            let _ = tray.set_tooltip(Some(if total > 0 { format!("SVN ERP · {total} chưa đọc") } else { "SVN ERP · trợ lý".to_owned() }));
            if self.dot != (total > 0) {
                self.dot = total > 0;
                let _ = tray.set_icon(Some(tray_icon_image(self.dot)));
            }
        }
        self.tray_menus.pause.set_enabled(snapshot.linked);
        self.tray_menus.pause.set_text(if snapshot.paused { "Báo lại thông báo" } else { "Tạm dừng báo 1 giờ" });
        self.tray_menus.autostart.set_checked(snapshot.autostart);
        // Hộp xác nhận chuyển tài khoản: các trang từ xa nhường chỗ; app KHÔNG tự đổi gì cho tới khi người dùng chọn.
        self.panel.modal = snapshot.switch_request.is_some();
        let view = self.chat_view(&snapshot);
        self.sync_detail();
        if let Some(window) = &self.panel_window {
            window.relayout(&self.panel, &view);
            if let Ok(value) = serde_json::to_value(&snapshot) {
                let maximized = window.mode() == WindowMode::Maximized;
                let mut payload = ui_payload(value, &self.panel, maximized, &view, window.case_ready(), window.detail_started(), APP_VERSION);
                // Khu đang tách ra cửa sổ riêng: thanh điều hướng đánh dấu, bấm thì đưa cửa sổ đó lên (mục 5l).
                let detached: Vec<Tab> = self.pane_layout.detached.iter().map(|entry| entry.tab).collect();
                payload["panel"]["detached"] = serde_json::json!(detached);
                // Cửa sổ tách nào đang "Luôn nằm trên" (nút ghim của thanh tiêu đề đúng trạng thái kể cả khi đổi bằng menu chuột phải).
                let pinned: Vec<Tab> = self.panes.iter().filter(|pane| pane.is_pinned()).map(|pane| pane.tab).collect();
                payload["panel"]["panesPinned"] = serde_json::json!(pinned);
                // Cửa sổ tách nào đang phóng to (nút giữa của bộ ba hiện "Khôi phục").
                let zoomed: Vec<Tab> = self.panes.iter().filter(|pane| pane.mode() == WindowMode::Maximized).map(|pane| pane.tab).collect();
                payload["panel"]["panesMaximized"] = serde_json::json!(zoomed);
                let json = payload.to_string();
                window.push(&json);
                self.push_panes(&json);
            }
        }
        self.update_chat_focus();
    }

    /// Khung đang hiện, được chọn và đang hiện trang chat → báo bộ điều phối (để không toast trùng đoạn đang đọc).
    fn update_chat_focus(&mut self) {
        let snapshot = self.snapshot();
        let view = self.chat_view(&snapshot);
        let focused = match &self.panel_window {
            Some(window) => window.is_visible() && self.panel.chat_shown(&view) && winsys::foreground_root() == window.hwnd(),
            None => false,
        } || self.pane_focused();
        if focused != self.chat_focused {
            self.chat_focused = focused;
            self.core.send(Command::ChatFocus(focused));
        }
    }

    /// Tự đặt chỗ/cỡ khung và nhớ cỡ vừa đặt để bỏ qua sự kiện Resized do chính mình gây ra.
    fn place_panel(&mut self, rect: Rect) {
        let Some(window) = &self.panel_window else { return };
        // Phóng to / thu nhỏ là việc của hệ điều hành: đặt chỗ + cỡ lúc đó làm hỏng chỗ "Khôi phục" (và cỡ vùng khách đang bằng 0).
        if !window.mode().is_normal() {
            return;
        }
        self.expected_size = Some(((rect.w.max(1), rect.h.max(1)), Instant::now() + Duration::from_secs(2)));
        self.placing = true;
        window.place(rect);
        self.placing = false;
    }

    /// Chuột di trong vùng khách của khung (chỉ tới được chỗ không có WebView: thanh chia, dải viền trên; khi đang kéo thì mọi chỗ vì
    /// cửa sổ giữ chuột). Đang kéo: đổi bề rộng khung chi tiết theo chuột; không thì đổi con trỏ khi trỏ vào thanh chia.
    fn split_pointer(&mut self, x: i32, y: i32) {
        self.pointer = (x, y);
        if let Some(grab) = self.split_drag {
            let Some(window) = &mut self.panel_window else { return };
            let Some(detail_w) = drag_detail(x - grab - window.rail_w(), window.body_w(), window.scale()) else { return };
            if detail_w != window.detail_w() {
                window.set_detail_w(detail_w);
                let view = self.chat_view(&self.snapshot());
                if let Some(window) = &self.panel_window {
                    window.relayout(&self.panel, &view);
                }
            }
            return;
        }
        let view = self.chat_view(&self.snapshot());
        let hover = self.panel_window.as_ref().and_then(|w| w.splitter(&self.panel, &view)).is_some_and(|r| r.contains(x, y));
        if hover != self.split_hover {
            self.split_hover = hover;
            if let Some(window) = &self.panel_window {
                window.set_split_cursor(hover);
            }
        }
    }

    /// Nhấn chuột trái trên thanh chia: bắt đầu kéo (nhớ độ lệch so với mép trái thanh để thanh không nhảy).
    fn split_press(&mut self) {
        if !self.split_hover {
            return;
        }
        let Some(window) = &self.panel_window else { return };
        self.split_drag = Some(self.pointer.0 - window.rail_w() - window.detail_w());
    }

    /// Thả chuột sau khi kéo: nhớ tỉ lệ cho lần mở sau.
    fn split_release(&mut self) {
        if self.split_drag.take().is_none() {
            return;
        }
        if let Some(window) = &mut self.panel_window {
            let ratio = ratio_of(window.body_w(), window.detail_w(), window.scale());
            window.set_ratio(ratio);
            self.core.send(Command::SaveDetailRatio(ratio));
        }
        let (x, y) = self.pointer;
        self.split_hover = false;
        self.split_pointer(x, y);
        if !self.split_hover {
            if let Some(window) = &self.panel_window {
                window.set_split_cursor(false);
            }
        }
    }

    /// Đưa cửa sổ về đúng dạng một/hai khung: hai khung khi tab Chat công việc đã chọn công việc, người dùng không ẩn khung chi tiết
    /// và app đã giao địa chỉ trang chi tiết (không chờ trang báo `ready`); chỉ khi khung đang hiện (cửa sổ ẩn thì lần mở sau tính lại).
    /// Cửa sổ nới sang trái / thu về bằng hiệu ứng ngắn (`SPLIT_ANIM_MS`), trang chi tiết trượt vào/ra; Windows tắt hiệu ứng thì đặt thẳng.
    fn sync_detail(&mut self) {
        let Some(window) = &self.panel_window else { return };
        let mode = window.mode();
        // Đang thu nhỏ xuống thanh tác vụ: vùng khách cỡ 0, chưa dàn gì; mở lại thì Resized gọi lại hàm này.
        if mode == WindowMode::Minimized {
            return;
        }
        let want = self.panel.detail_open(window.detail_started()) && window.is_visible();
        // Đang phóng to: cửa sổ đã kín vùng làm việc nên KHÔNG nới/thu cửa sổ; khung chi tiết chỉ chia lại bề ngang đang có (không hiệu ứng).
        if mode == WindowMode::Maximized {
            if self.anim.is_some() {
                self.cancel_anim();
            }
            self.sync_detail_in_place(want);
            return;
        }
        if let Some(anim) = self.anim {
            if !anim.resize && anim.opening == want {
                return;
            }
            // Đổi ý giữa chừng (bấm X ngay khi đang mở...): về cuối hiệu ứng đang chạy rồi làm chiều ngược lại.
            self.finish_anim();
        }
        let Some(window) = &self.panel_window else { return };
        let is_open = window.detail_w() > 0;
        if want == is_open {
            return;
        }
        let Some(monitor) = winsys::monitor_of_window(window.hwnd()) else { return };
        let rect = window.rect();
        let animate = winsys::animations_enabled();
        if want {
            // Mở rộng sang TRÁI, giữ cạnh phải, kẹp trong vùng làm việc.
            let ratio = detail_ratio(self.core.settings().detail_ratio);
            let Some(plan) = plan_expand(rect, &monitor, ratio) else { return };
            self.flush_size();
            if let Some(window) = &mut self.panel_window {
                window.begin_split(plan.detail_w, plan.window.w, rect.w, ratio);
            }
            if animate {
                self.start_anim(SplitAnim { from: rect, to: plan.window, full: plan.detail_w, opening: true, start: Instant::now(), resize: false, detail_from: 0, detail_to: 0 });
            } else {
                self.place_panel(plan.window);
                if let Some(window) = &self.panel_window {
                    window.lock_split_min();
                }
            }
        } else {
            let (detail_w, expanded_total, chat_before) = (window.detail_w(), window.expanded_total(), window.chat_before());
            self.flush_size();
            let target = collapse_rect(rect, detail_w, expanded_total, chat_before, &monitor);
            if animate {
                if let Some(window) = &self.panel_window {
                    window.unlock_split_min();
                }
                self.start_anim(SplitAnim { from: rect, to: target, full: detail_w, opening: false, start: Instant::now(), resize: false, detail_from: 0, detail_to: 0 });
            } else {
                if let Some(window) = &mut self.panel_window {
                    window.end_split();
                }
                self.place_panel(target);
            }
        }
    }

    /// Mở/đóng khung chi tiết khi cửa sổ đang phóng to: chia bề ngang đang có theo tỉ lệ (hoặc về một khung), không đổi cỡ cửa sổ. Khôi phục
    /// về cỡ thường thì `Resized` chia lại (hoặc mở rộng cửa sổ bằng đường thường nếu cỡ thường quá hẹp cho hai khung).
    fn sync_detail_in_place(&mut self, want: bool) {
        let ratio = detail_ratio(self.core.settings().detail_ratio);
        let Some(window) = &mut self.panel_window else { return };
        let is_open = window.detail_w() > 0;
        if want == is_open {
            return;
        }
        if want {
            let Some(detail_w) = fit_detail(window.body_w(), ratio, window.scale()) else { return };
            let width = window.size().0;
            window.begin_split(detail_w, width, width, ratio);
            window.lock_split_min();
        } else {
            window.end_split();
        }
    }

    /// Các trang từ xa đang có (đã tạo) có thể nhận tin `doc-drag`: chat, chi tiết công việc, trang xử lý của khung, và trang chat của
    /// mọi cửa sổ tách đang mở.
    fn drag_peers(&self) -> Vec<(DragPeer, &wry::WebView)> {
        let mut peers = Vec::new();
        if let Some(window) = &self.panel_window {
            if let Some(view) = window.chat_webview() {
                peers.push((DragPeer::Chat, view));
            }
            if let Some(view) = window.detail_webview().filter(|_| window.detail_started()) {
                peers.push((DragPeer::Detail, view));
            }
            if let Some(view) = window.case_webview().filter(|_| window.case_ready()) {
                peers.push((DragPeer::Case, view));
            }
        }
        for pane in &self.panes {
            if let Some(view) = pane.content().filter(|_| pane.is_ready()) {
                peers.push((DragPeer::Pane(pane.tab), view));
            }
        }
        peers
    }

    /// Gửi tin `doc-drag` cho mọi trang trừ `from` (`None`: cho tất cả) và ghi nhật ký đích.
    fn post_doc_drag(&self, from: Option<DragPeer>, message: &str) {
        let peers = self.drag_peers();
        let kinds: Vec<DragPeer> = peers.iter().map(|(peer, _)| *peer).collect();
        let targets = doc_drag_targets(from, &kinds);
        for (peer, view) in &peers {
            if targets.contains(peer) {
                webview::post_json(view, message);
            }
        }
        let what = if message.contains("\"payload\":null") { "kết thúc" } else { "bắt đầu" };
        match (from, targets.is_empty()) {
            (_, true) => log::warn(&format!("kéo tài liệu: {what} từ {from:?} nhưng KHÔNG có trang nào khác để nhận (đang có: {kinds:?})")),
            (Some(source), false) => log::info(&format!("kéo tài liệu: {what} từ {source:?} → chuyển cho {targets:?}")),
            (None, false) => log::info(&format!("kéo tài liệu: app báo kết thúc cho {targets:?}")),
        }
    }

    /// Một trang báo đang kéo/thôi kéo tài liệu Workspace: chuyển cho MỌI trang khác (chat, chi tiết, trang xử lý, cửa sổ tách; trang nguồn
    /// tự có dữ liệu kéo của chính nó). Cần khi WebView2 không đưa dữ liệu kéo qua ranh giới hai WebView riêng (hai trang, hai cửa sổ); nếu
    /// nó đưa qua được thì tin này chỉ thừa, vô hại. Tin tới trong handler `WebMessageReceived` trên luồng giao diện của app rồi đi qua
    /// `EventLoopProxy`: vòng lặp kéo thả (OLE `DoDragDrop`) chạy trong tiến trình trình duyệt của WebView2, không chặn vòng lặp của app.
    fn relay_doc_drag(&mut self, from: Remote, payload: Option<String>) {
        let peer = drag_peer_of(from);
        let Some(message) = self.doc_drag.update(peer, payload) else { return };
        self.post_doc_drag(Some(peer), &message);
    }

    /// Một trang/cửa sổ bị ẩn giữa lượt kéo: báo kết thúc cho mọi trang (khung ẩn: luôn; một cửa sổ tách ẩn: chỉ khi nó là nguồn).
    fn end_doc_drag(&mut self, hidden: Option<DragPeer>) {
        let message = match hidden {
            None => self.doc_drag.clear(),
            Some(peer) => self.doc_drag.clear_from(peer),
        };
        if let Some(message) = message {
            self.post_doc_drag(None, &message);
        }
    }

    /// Tin nhật ký của trang (`{type:'log'}`): ghi vào nhật ký của app, kèm trang nào gửi.
    fn page_log(&self, from: Remote, level: PageLogLevel, message: &str) {
        let line = format!("trang ({from:?}): {message}");
        match level {
            PageLogLevel::Warn => log::warn(&line),
            PageLogLevel::Info => log::info(&line),
        }
    }

    fn start_anim(&mut self, anim: SplitAnim) {
        if let Some(window) = &mut self.panel_window {
            // Chỉ trang chi tiết mở/đóng mới trượt; phóng to/thu nhỏ dàn lại hai khung theo từng khung hình.
            window.set_slide((!anim.resize).then_some(anim.full));
        }
        self.anim = Some(anim);
        self.step_anim();
    }

    /// Một khung hình: đặt chỗ + cỡ cửa sổ trong một lần gọi, rồi đặt lại vùng các WebView (trang chi tiết giữ bề rộng, chỉ trượt).
    fn step_anim(&mut self) {
        let Some(anim) = self.anim else { return };
        // Windows vừa thu nhỏ/phóng to cửa sổ giữa chừng (thanh tác vụ, Win+↑): bỏ hiệu ứng, không đặt cỡ lên cửa sổ đó.
        if self.panel_window.as_ref().is_some_and(|w| !w.mode().is_normal()) {
            self.cancel_anim();
            return;
        }
        let t = anim.start.elapsed().as_secs_f64() * 1000.0 / SPLIT_ANIM_MS as f64;
        if t >= 1.0 {
            self.finish_anim();
            return;
        }
        let e = ease_out(t);
        let rect = tween_rect(anim.from, anim.to, e);
        let view = self.chat_view(&self.snapshot());
        self.placing = true;
        if let Some(window) = &mut self.panel_window {
            let detail_w = if anim.resize {
                anim.detail_from + ((anim.detail_to - anim.detail_from) as f64 * e).round() as i32
            } else {
                slide_width(anim.full, e, anim.opening)
            };
            window.set_detail_w(detail_w);
            window.place_frame(rect);
            window.relayout(&self.panel, &view);
        }
        self.placing = false;
    }

    /// Hiệu ứng xong (hoặc bị cắt ngang): đặt đúng trạng thái cuối.
    fn finish_anim(&mut self) {
        if self.panel_window.as_ref().is_some_and(|w| !w.mode().is_normal()) {
            self.cancel_anim();
            return;
        }
        let Some(anim) = self.anim.take() else { return };
        let view = self.chat_view(&self.snapshot());
        self.expected_size = Some(((anim.to.w.max(1), anim.to.h.max(1)), Instant::now() + Duration::from_secs(2)));
        self.placing = true;
        if let Some(window) = &mut self.panel_window {
            window.set_slide(None);
            if anim.resize {
                window.set_detail_w(anim.detail_to);
            } else if anim.opening {
                window.set_detail_w(anim.full);
            } else {
                window.end_split();
            }
            window.place_frame(anim.to);
            if anim.opening && !anim.resize {
                window.lock_split_min();
            }
            window.relayout(&self.panel, &view);
        }
        self.placing = false;
    }

    /// Bỏ hiệu ứng đang chạy (khung bị thu/ẩn): không đặt cỡ gì thêm.
    fn cancel_anim(&mut self) {
        if self.anim.take().is_some() {
            if let Some(window) = &mut self.panel_window {
                window.set_slide(None);
            }
        }
    }

    /// Nạp trang chi tiết của công việc đang chọn: cùng hồ sơ đăng nhập với chat nên đi thẳng tới địa chỉ (không xin phiên mới); trang
    /// báo `session-expired` thì chat đăng nhập lại rồi nạp lại.
    fn load_detail(&mut self, work_item_id: &str) {
        let Some(url) = self.web(&detail_path(work_item_id)) else { return };
        if let Some(window) = &mut self.panel_window {
            if window.ensure_detail() {
                window.detail_load(&url);
            }
        }
    }

    // ------------------------------------------------------------ biểu tượng nổi

    fn create_bubble(&mut self) {
        let monitors = self.monitors();
        let settings = self.core.settings();
        let rect = restore(settings.bubble.as_ref(), &monitors).unwrap_or(Rect::new(100, 100, 56, 56));
        let scale = erp_assistant::geometry::monitor_at(&monitors, rect.center().0, rect.center().1).map(|m| m.scale).unwrap_or(1.0);
        match Bubble::create(self.proxy.clone(), rect, scale) {
            Ok(bubble) => self.bubble = Some(bubble),
            Err(error) => log::warn(&format!("không tạo được biểu tượng nổi (dùng khay): {error}")),
        }
    }

    /// Màn hình/DPI đổi hoặc người dùng chạy lại shortcut: đưa biểu tượng về chỗ nhìn thấy (mất màn hình → mép phải giữa màn hình chính).
    fn keep_bubble_visible(&mut self, reset: bool) {
        let monitors = self.monitors();
        let Some(bubble) = &self.bubble else { return };
        let target = if reset { restore(None, &monitors) } else { ensure_visible(bubble.rect(), &monitors) };
        if let Some(rect) = target {
            let scale = erp_assistant::geometry::monitor_at(&monitors, rect.center().0, rect.center().1).map(|m| m.scale).unwrap_or(1.0);
            bubble.place(rect, scale);
            if let Some(place) = place_of(rect, &monitors) {
                self.core.send(Command::SaveBubble(place));
            }
        }
    }

    // ------------------------------------------------------------ khung

    fn ensure_panel(&mut self, target: &EventLoopWindowTarget<UserEvent>) -> bool {
        if self.panel_window.is_some() {
            return true;
        }
        if !matches!(self.runtime, RuntimeState::Ready(_)) {
            return false;
        }
        match PanelWindow::create(target, self.proxy.clone(), &self.base_url, &toast::data_dir()) {
            Ok(window) => {
                self.panel_window = Some(window);
                true
            }
            Err(error) => {
                log::warn(&format!("không tạo được khung trợ lý: {error}"));
                self.runtime = RuntimeState::Missing(error);
                false
            }
        }
    }

    /// Chỗ + cỡ khung ở lần sổ đầu tiên của lần chạy này, và lần trước có đang phóng to không: chỗ + cỡ đã nhớ theo màn hình + DPI của màn hình
    /// chứa biểu tượng nổi; chưa nhớ thì cạnh biểu tượng (lật bên khi sát mép).
    fn panel_open(&self) -> Option<(Rect, bool)> {
        let settings = self.core.settings();
        let (anchor, monitor) = match &self.bubble {
            Some(bubble) => (Some(bubble.rect()), winsys::monitor_of_window(bubble.hwnd())?),
            None => (None, winsys::monitor_at_cursor()?),
        };
        let saved = settings.panel_sizes.get(&panel_key(&monitor)).copied();
        Some((panel_open_rect(saved.as_ref(), anchor, &monitor), saved.is_some_and(|s| s.zoomed)))
    }

    /// Chuẩn bị chỗ cho khung sắp sổ ra từ trạng thái ẩn. Lần đầu: chỗ đã nhớ hoặc cạnh biểu tượng. Các lần sau: GIỮ chỗ + cỡ hiện tại như cửa
    /// sổ thường (đóng bằng X rồi mở lại không nhảy chỗ), chỉ kéo vào màn hình nếu đang nằm ngoài (rút màn hình). Trả `true` nếu lần
    /// trước đang phóng to (phóng to lại sau khi hiện).
    fn place_for_show(&mut self) -> bool {
        let Some(window) = &self.panel_window else { return false };
        let monitors = self.monitors();
        if self.panel_placed {
            if window.mode().is_normal() {
                let rect = window.rect();
                if let Some(fix) = keep_panel_visible(rect, &monitors).filter(|fix| *fix != rect) {
                    self.place_panel(fix);
                }
            }
            return false;
        }
        let Some((rect, zoomed)) = self.panel_open() else { return false };
        self.panel_placed = true;
        self.place_panel(rect);
        log::info(&format!("khung: sổ lần đầu tại {}{}", rect_label(rect), if zoomed { ", sẽ phóng to (lần trước đang phóng to)" } else { "" }));
        zoomed
    }

    fn apply(&mut self, effect: PanelEffect) {
        let snapshot = self.snapshot();
        if effect.need_chat {
            if let Some(window) = &mut self.panel_window {
                if window.ensure_chat() && snapshot.linked {
                    let target = effect.open_chat.clone().unwrap_or_else(|| ChatTarget::tab(self.panel.tab.chat().unwrap_or(ChatTab::Internal)));
                    self.chat_error = None;
                    self.core.send(Command::ChatSession { next: chat_path(&target) });
                }
            }
        }
        if let (Some(target), Some(window)) = (effect.open_chat.clone(), self.panel_window.as_mut()) {
            window.open_chat(target);
        }
        if effect.close_case {
            if let Some(window) = &mut self.panel_window {
                window.close_case();
            }
        }
        if effect.close_detail {
            if let Some(window) = &mut self.panel_window {
                window.close_detail();
            }
        }
        if let Some(id) = effect.open_detail.clone() {
            // Chỉ nạp khi chat đã đăng nhập (id do chính trang chat báo nên thường là đã); chưa thì nạp sau khi chat sẵn sàng.
            if self.panel_window.as_ref().is_some_and(|w| w.chat_ready()) {
                self.load_detail(&id);
            }
        }
        if let Some(instance_id) = effect.open_case.clone() {
            let created = self.panel_window.as_mut().is_some_and(|w| w.ensure_case());
            if created && snapshot.linked {
                if let Some(window) = &mut self.panel_window {
                    window.close_case();
                }
                self.core.send(Command::ChatSession { next: instance_id.clone() });
            } else {
                // Chưa liên kết hoặc không tạo được WebView: mở hồ sơ trên web như cũ, khung về danh sách.
                self.case_in_browser(&instance_id);
                self.panel.handle(PanelEvent::CloseCase);
            }
        }
        if effect.show {
            let hidden = self.panel_window.as_ref().is_some_and(|w| !w.is_visible());
            let mut zoom = false;
            if hidden {
                // Mở lại luôn bắt đầu ở dạng một khung; cần khung chi tiết thì `sync_detail` mở rộng ngay sau đó.
                if self.anim.is_some() || self.panel_window.as_ref().is_some_and(|w| w.detail_w() > 0) {
                    self.cancel_anim();
                    if let Some(window) = &mut self.panel_window {
                        window.end_split();
                    }
                }
                zoom = self.place_for_show();
            }
            if let Some(window) = &self.panel_window {
                let before = window.mode();
                window.show(self.panel.pinned);
                if zoom {
                    window.maximize();
                }
                log::info(&format!("khung: hiện (trước đó {}{}, ghim {})", if hidden { "ẩn vào khay" } else { before.label() }, if zoom { ", phóng to như lần trước" } else { "" }, self.panel.pinned));
            }
        }
        if effect.hide {
            // Ẩn vào khay (nút Đóng, Alt+F4): app vẫn chạy. Ghi chỗ + cỡ (phần khung chat) rồi về dạng một khung: cửa sổ giữ chỗ cho lần sổ sau.
            self.cancel_anim();
            self.collapse_before_hide();
            self.flush_size();
            // Khung ẩn giữa lúc đang kéo tài liệu: báo hết kéo cho cả hai trang, không để chỉ báo "Thả để đính kèm" treo.
            self.end_doc_drag(None);
            if let Some(window) = &mut self.panel_window {
                log::info(&format!("khung: đóng, ẩn vào khay, app vẫn chạy (đang {}, vùng {})", window.mode().label(), rect_label(window.rect())));
                window.hide();
                window.end_split();
            }
        }
        // Cửa sổ làm việc lớn (mục 4c): mở trang xử lý khi khung đang nhỏ thì tự nới ra (danh sách | nội dung); đóng trang thì thu về như cũ
        // nếu người dùng chưa đụng vào cửa sổ. Đang phóng to hoặc đã đủ lớn thì không đổi gì.
        if effect.open_case.is_some() && self.panel.case.is_some() && self.grew_for_case.is_none() {
            self.grow_for_case();
        }
        if effect.close_case {
            self.shrink_after_case();
        }
        self.refresh();
        if effect.show || effect.relayout {
            let view = self.chat_view(&self.snapshot());
            if let Some(window) = &self.panel_window {
                window.focus_content(&self.panel, &view);
            }
        }
    }

    fn panel_event(&mut self, target: &EventLoopWindowTarget<UserEvent>, event: PanelEvent) {
        let opening = matches!(event, PanelEvent::Show(_) | PanelEvent::OpenChat(_));
        if opening && !self.ensure_panel(target) {
            // Chưa có WebView2: hỏi chuyển tài khoản bằng hộp thoại của Windows (nếu đang chờ), còn lại menu rút gọn ở biểu tượng.
            if let Some(request) = self.snapshot().switch_request {
                let text = format!(
                    "Chuyển trợ lý từ {} sang {}?\n\nThông báo và chat của tài khoản cũ sẽ ngừng trên máy này.",
                    request.from, request.to
                );
                self.core.send(Command::ConfirmSwitch(dialogs::confirm(None, &text)));
                return;
            }
            self.show_fallback_menu();
            return;
        }
        let effect = self.panel.handle(event);
        self.apply(effect);
    }

    /// Ghi chỗ + cỡ khung (logic) cho màn hình/DPI hiện tại. CHỈ khi cửa sổ đang hiện ở trạng thái thường: phóng to là cả vùng làm việc, thu
    /// nhỏ là toạ độ -32000 cỡ 0 (nhớ vào thì "Khôi phục" và lần mở sau mất đúng cỡ cũ); đang tự nới cho trang xử lý cũng không nhớ.
    fn flush_size(&mut self) {
        if self.save_size_at.take().is_none() {
            return;
        }
        let Some(window) = &self.panel_window else { return };
        if !window.is_visible() || !window.mode().is_normal() || self.anim.is_some() || self.grew_for_case.is_some() {
            return;
        }
        let Some(monitor) = winsys::monitor_of_window(window.hwnd()) else { return };
        let key = panel_key(&monitor);
        let size = remember_panel(window.chat_size(), window.rect(), &monitor, false);
        if self.core.settings().panel_sizes.get(&key) != Some(&size) {
            self.core.send(Command::SavePanelSize { key, size });
        }
    }

    /// Trước khi ẩn vào khay khi đang hai khung (không phóng to): thu cửa sổ về bề rộng một khung, cạnh phải giữ nguyên, để chỗ + cỡ được giữ/nhớ
    /// là của khung chat chứ không phải của cả hai khung.
    fn collapse_before_hide(&mut self) {
        let Some(window) = &self.panel_window else { return };
        if window.detail_w() == 0 || !window.mode().is_normal() {
            return;
        }
        let Some(monitor) = winsys::monitor_of_window(window.hwnd()) else { return };
        let target = collapse_rect(window.rect(), window.detail_w(), window.expanded_total(), window.chat_before(), &monitor);
        self.place_panel(target);
        if let Some(window) = &mut self.panel_window {
            window.set_detail_w(0);
        }
        self.save_size_at = Some(Instant::now());
    }

    /// Đi tới `to` bằng hiệu ứng ngắn (một `SetWindowPos` mỗi khung hình); Windows tắt hiệu ứng thì đặt thẳng. Chỉ ở trạng thái thường.
    fn animate_to(&mut self, from: Rect, to: Rect) {
        self.save_size_at = None;
        if winsys::animations_enabled() && from != to {
            let detail_w = self.panel_window.as_ref().map_or(0, |w| w.detail_w());
            self.start_anim(SplitAnim { from, to, full: detail_w, opening: false, start: Instant::now(), resize: true, detail_from: detail_w, detail_to: detail_w });
        } else {
            self.place_panel(to);
        }
    }

    /// Mở trang xử lý khi khung đang nhỏ: nới ra đủ chỗ cho danh sách | nội dung (mục 4c). Không đụng vào khung đang phóng to, đang thu nhỏ,
    /// đang hai khung, hoặc đã đủ lớn.
    fn grow_for_case(&mut self) {
        self.finish_anim();
        let Some(window) = &self.panel_window else { return };
        if !window.is_visible() || !window.mode().is_normal() || window.detail_w() > 0 {
            return;
        }
        let Some(monitor) = winsys::monitor_of_window(window.hwnd()) else { return };
        let from = window.rect();
        let Some(to) = grow_for_work(from, &monitor) else { return };
        self.flush_size();
        log::info(&format!("khung: tự nới cho trang xử lý {} → {}", rect_label(from), rect_label(to)));
        self.grew_for_case = Some((from, to));
        self.animate_to(from, to);
    }

    /// Đóng trang xử lý: về chỗ + cỡ trước khi nới, trừ khi người dùng đã đụng vào cửa sổ (kéo, đổi cỡ, phóng to, thu nhỏ).
    fn shrink_after_case(&mut self) {
        self.finish_anim();
        let Some((previous, grown)) = self.grew_for_case.take() else { return };
        let Some(window) = &self.panel_window else { return };
        if !window.is_visible() || !window.mode().is_normal() || window.detail_w() > 0 {
            return;
        }
        let current = window.rect();
        if let Some(to) = shrink_after_work(previous, grown, current) {
            log::info(&format!("khung: đóng trang xử lý, về cỡ cũ {} → {}", rect_label(current), rect_label(to)));
            self.animate_to(current, to);
        }
    }

    /// Nút Thu nhỏ: thu khung xuống thanh tác vụ (app vẫn chạy: khay, biểu tượng nổi, thông báo, cuộc gọi). Mở lại bằng thanh tác vụ, biểu
    /// tượng khay/nổi, thông báo.
    fn minimize_panel(&mut self) {
        self.finish_anim();
        self.flush_size();
        let Some(window) = &self.panel_window else { return };
        log::info(&format!("khung: yêu cầu thu nhỏ xuống thanh tác vụ (đang {}, vùng {})", window.mode().label(), rect_label(window.rect())));
        window.minimize();
    }

    /// Nút giữa của bộ ba / nhấp đúp thanh tiêu đề: Phóng to (kín vùng làm việc của màn hình chứa cửa sổ, do Windows làm) hoặc Khôi phục
    /// (đúng chỗ + cỡ trước khi phóng to). Bố cục hai khung tự dàn lại theo cỡ mới ở sự kiện `Resized`.
    fn toggle_maximize(&mut self) {
        self.finish_anim();
        // Ghi nốt chỗ + cỡ thường đang chờ ghi trước khi phóng to (sau đó chỉ còn nhớ cờ phóng to).
        self.flush_size();
        let Some(window) = &self.panel_window else { return };
        let before = window.mode();
        let rect = window.rect();
        let work = winsys::monitor_of_window(window.hwnd()).map(|m| rect_label(m.work)).unwrap_or_default();
        let action = window.toggle_maximize();
        log::info(&format!("khung: yêu cầu {} (đang {}, vùng {}, vùng làm việc {work})", if action == ZoomAction::Maximize { "phóng to" } else { "khôi phục" }, before.label(), rect_label(rect)));
    }

    /// Trạng thái cửa sổ vừa đổi (nút của app, hoặc Windows: thanh tác vụ, Win+↑, kéo thanh tiêu đề khi đang phóng to): nhật ký, nhớ cờ phóng
    /// to, báo trang chat có đang được nhìn thấy không.
    fn panel_mode_changed(&mut self) {
        let Some(window) = &self.panel_window else { return };
        let Some(change) = window.mode_changed() else { return };
        let monitor = winsys::monitor_of_window(window.hwnd());
        let (area, key) = monitor.as_ref().map(|m| (rect_label(m.work), panel_key(m))).unwrap_or_default();
        log::info(&format!("khung: {} (vùng {}, vùng làm việc {area}, màn hình {key})", change.label(), rect_label(window.rect())));
        window.sync_page_visibility();
        if let (Some(zoomed), Some(_)) = (zoom_to_remember(change), monitor.as_ref()) {
            let saved = self.core.settings().panel_sizes;
            for (key, size) in zoom_updates(&saved, &key, zoomed) {
                self.core.send(Command::SavePanelSize { key, size });
            }
        }
    }

    /// Bấm biểu tượng nổi hoặc biểu tượng khay: như ứng dụng thường. Khung ẩn vào khay → sổ ra; đang thu nhỏ → mở lại; đang hiện mà bị cửa sổ
    /// khác che → đưa lên; đang hiện và nằm trên → ẩn vào khay.
    fn icon_clicked(&mut self, target: &EventLoopWindowTarget<UserEvent>, source: &str) {
        let (visible, mode, on_top) = match &self.panel_window {
            Some(window) if self.panel.visible && window.is_visible() => {
                let mode = window.mode();
                let on_top = mode != WindowMode::Minimized && {
                    let points = sample_points(window.rect());
                    is_on_top(winsys::hits_at(window.hwnd(), &points), points.len())
                };
                (true, mode, on_top)
            }
            _ => (false, WindowMode::Normal, false),
        };
        let action = icon_click(visible, mode, on_top);
        log::info(&format!("bấm {source}: {} (khung {}, {})", action.label(), if visible { "đang hiện" } else { "ẩn vào khay" }, if on_top { "nằm trên" } else { "không nằm trên" }));
        match action {
            IconClick::Hide => self.panel_event(target, PanelEvent::Collapse),
            IconClick::Open | IconClick::Restore | IconClick::Raise => self.panel_event(target, PanelEvent::Show(None)),
        }
    }

    // ------------------------------------------------------------ menu

    fn show_bubble_menu(&self) {
        if let Some(bubble) = &self.bubble {
            unsafe {
                self.bubble_menus.menu.show_context_menu_for_hwnd(bubble.hwnd().0 as isize, None);
            }
        }
    }

    fn show_fallback_menu(&mut self) {
        let menu = Menu::new();
        self.fallback.clear();
        let reason = match &self.runtime {
            RuntimeState::Installing => "Đang cài thành phần WebView2… (tạm dùng menu rút gọn)",
            _ => "Chưa có WebView2: đang dùng menu rút gọn",
        };
        let _ = menu.append(&MenuItem::new(reason, false, None));
        let _ = menu.append(&PredefinedMenuItem::separator());
        let snapshot = self.snapshot();
        if !snapshot.linked {
            let item = MenuItem::new("Liên kết tài khoản…", true, None);
            self.fallback.push((item.id().clone(), FallbackAction::Link));
            let _ = menu.append(&item);
        }
        for category in &snapshot.categories {
            for notice in category.items.iter().take(if category.id == "notification" { 6 } else { 3 }) {
                let mut title: String = notice.title.chars().take(60).collect();
                if !notice.read {
                    title = format!("● {title}");
                }
                let item = MenuItem::new(title, true, None);
                self.fallback.push((item.id().clone(), FallbackAction::Notice(notice.id.clone())));
                let _ = menu.append(&item);
            }
        }
        let _ = menu.append(&PredefinedMenuItem::separator());
        for (text, action) in [
            ("Mở chat bằng trình duyệt", FallbackAction::OpenChatInBrowser),
            ("Mở SVN ERP trên trình duyệt", FallbackAction::OpenWeb),
            ("Thử cài lại WebView2", FallbackAction::InstallWebView),
            ("Thoát trợ lý", FallbackAction::Quit),
        ] {
            let enabled = !matches!(action, FallbackAction::InstallWebView) || !matches!(self.runtime, RuntimeState::Installing);
            let item = MenuItem::new(text, enabled, None);
            self.fallback.push((item.id().clone(), action));
            let _ = menu.append(&item);
        }
        match self.bubble.as_ref().map(|b| b.hwnd().0 as isize) {
            Some(hwnd) => unsafe {
                menu.show_context_menu_for_hwnd(hwnd, None);
            },
            // Không có biểu tượng nổi (hiếm): mở trang thông báo trên web thay vì thay menu của khay.
            None => {
                self.fallback.clear();
                if let Some(url) = self.web("/dashboard") {
                    toast::open_url(&url);
                }
            }
        }
    }

    fn start_runtime_install(&mut self, offline: Option<std::path::PathBuf>) {
        if matches!(self.runtime, RuntimeState::Installing) {
            return;
        }
        self.runtime = RuntimeState::Installing;
        let proxy = self.proxy.clone();
        let dir = toast::data_dir();
        std::thread::Builder::new()
            .name("assistant-webview2".into())
            .spawn(move || {
                let result = runtime::install(&dir, offline.as_deref());
                let _ = proxy.send_event(UserEvent::RuntimeInstalled(result));
            })
            .ok();
        self.refresh();
    }

    /// Trang xử lý trong khung không dùng được: mở đúng trang đó trên trình duyệt (hành vi cũ). `page` là đường dẫn của trang xử lý
    /// (hồ sơ quy trình, công việc, hoặc trang phân hệ nhúng — `erp_assistant::route`).
    fn case_in_browser(&self, page: &str) {
        if let Some(url) = self.web(&erp_assistant::route::browser_link(page)) {
            toast::open_url(&url);
        }
    }

    /// Đóng trang hồ sơ và mở nó trên trình duyệt (trang lỗi/quá giờ).
    fn case_failed(&mut self, target: &EventLoopWindowTarget<UserEvent>) {
        if let Some(instance_id) = self.panel.case.clone() {
            log::warn("trang xử lý hồ sơ không mở được, chuyển sang trình duyệt");
            self.case_in_browser(&instance_id);
        }
        self.panel_event(target, PanelEvent::CloseCase);
    }

    /// Trang từ xa điều hướng/mở cửa sổ ra ngoài: liên kết ERP đi qua định tuyến của bộ điều phối (mở ngay trong trợ lý nếu được, mục 6),
    /// địa chỉ ngoài ERP mở bằng trình duyệt.
    fn open_external(&self, url: String) {
        if erp_assistant::route::relative_to(&self.base_url, &url).is_some() {
            self.core.send(Command::Bridge(BridgeMessage::OpenExternal(url)));
        } else {
            toast::open_external(&url);
        }
    }

    fn web(&self, path: &str) -> Option<String> {
        link_url(&self.base_url, path)
    }

    /// Mở tab đang chọn bằng trình duyệt (đúng đoạn chat nếu biết).
    fn open_tab_in_browser(&self) {
        if let (Tab::Notification, Some(instance_id)) = (self.panel.tab, &self.panel.case) {
            self.case_in_browser(instance_id);
            return;
        }
        let path = match self.panel.tab {
            Tab::Notification => "/dashboard".to_owned(),
            Tab::Internal => "/dashboard#chat".to_owned(),
            Tab::Work => "/dashboard#chat/work".to_owned(),
            Tab::Assistant => "/modules/assistant/".to_owned(),
        };
        if let Some(url) = self.web(&path) {
            toast::open_url(&url);
        }
    }

    fn quit_confirmed(&self) -> bool {
        let owner = self.panel_window.as_ref().filter(|w| w.is_visible() && w.mode() != WindowMode::Minimized).map(|w| w.hwnd());
        dialogs::confirm(owner, "Thoát trợ lý?\n\nBạn sẽ không nhận thông báo và tin nhắn cho tới khi mở lại (trợ lý tự chạy khi bật máy).")
    }

    fn create_shortcut(&self) {
        let owner = self.panel_window.as_ref().filter(|w| w.is_visible() && w.mode() != WindowMode::Minimized).map(|w| w.hwnd());
        match installer::desktop_shortcut(false, true) {
            Ok(_) => dialogs::info(owner, "Đã tạo shortcut \"SVN ERP\" ngoài Desktop."),
            Err(error) => {
                log::warn(&format!("không tạo được shortcut Desktop: {error}"));
                dialogs::error(owner, "Không tạo được shortcut ngoài Desktop. Bạn có thể mở trợ lý từ Start Menu (SVN ERP Assistant).");
            }
        }
    }

    fn apply_update(&self, installer: &std::path::Path) -> bool {
        match std::process::Command::new(installer).args(installer_args()).creation_flags(CREATE_NO_WINDOW).spawn() {
            Ok(_) => true,
            Err(error) => {
                log::warn(&format!("không chạy được bộ cài bản mới: {error}"));
                false
            }
        }
    }

    // ------------------------------------------------------------ sự kiện

    fn on_ui(&mut self, target: &EventLoopWindowTarget<UserEvent>, command: UiCommand, control_flow: &mut ControlFlow) {
        let app = &self.core;
        match command {
            UiCommand::Ready => self.refresh(),
            UiCommand::Open(id) => app.send(Command::OpenNotice(id)),
            UiCommand::MarkRead(id) => app.send(Command::MarkRead(id)),
            UiCommand::MarkAll(category) => app.send(Command::MarkAll(category)),
            UiCommand::More(category) => app.send(Command::More(category)),
            UiCommand::SetAlert(category, enabled) => app.send(Command::SetAlert(category, enabled)),
            UiCommand::PauseMinutes(minutes) => app.send(Command::PauseSecs(minutes * 60)),
            UiCommand::PauseUntil(ts) => app.send(Command::PauseUntil(ts)),
            UiCommand::Resume => app.send(Command::Resume),
            UiCommand::SetAutostart(enabled) => app.send(Command::SetAutostart(enabled)),
            UiCommand::Link => match app.snapshot().link {
                // Đang chờ: mở lại trang xác nhận thay vì xin mã mới.
                LinkView::Waiting { verify_url, .. } => toast::open_url(&verify_url),
                _ => app.send(Command::Link),
            },
            UiCommand::CancelLink => app.send(Command::CancelLink),
            UiCommand::Unlink => app.send(Command::Unlink),
            UiCommand::OpenWeb => {
                if let Some(url) = self.web("/dashboard") {
                    toast::open_url(&url);
                }
            }
            // Nút Đóng (X): ẩn khung vào khay, app vẫn chạy (thoát hẳn chỉ ở menu "Thoát trợ lý").
            UiCommand::Collapse => self.panel_event(target, PanelEvent::Collapse),
            // Khu đã tách: đưa cửa sổ riêng lên thay vì đổi tab của khung.
            UiCommand::Tab(tab) if self.focus_pane_if_detached(target, tab) => {}
            UiCommand::Tab(tab) => self.panel_event(target, PanelEvent::SelectTab(tab)),
            UiCommand::Detach { tab, at } => self.detach(target, tab, at),
            UiCommand::Attach(tab) => self.attach(target, tab),
            UiCommand::Minimize => self.minimize_panel(),
            UiCommand::Pin(pinned) => {
                self.panel_event(target, PanelEvent::Pin(pinned));
                if let Some(window) = &self.panel_window {
                    window.set_pinned(pinned);
                }
                self.core.send(Command::SetPinned(pinned));
            }
            UiCommand::ToggleMaximize => self.toggle_maximize(),
            UiCommand::DragStart => {
                if let Some(window) = &self.panel_window {
                    window.drag();
                }
            }
            UiCommand::Settings(open) => self.panel_event(target, PanelEvent::Settings(open)),
            UiCommand::ChatRetry => {
                self.chat_error = None;
                let next = chat_path(&ChatTarget::tab(self.panel.tab.chat().unwrap_or(ChatTab::Internal)));
                self.core.send(Command::ChatSession { next });
                self.refresh();
            }
            UiCommand::InstallWebView => self.start_runtime_install(None),
            UiCommand::OpenInBrowser => self.open_tab_in_browser(),
            UiCommand::CreateShortcut => self.create_shortcut(),
            UiCommand::Quit => {
                if self.quit_confirmed() {
                    *control_flow = ControlFlow::Exit;
                }
            }
            UiCommand::CheckUpdate => self.core.send(Command::CheckUpdate),
            UiCommand::DismissUpdated => self.core.send(Command::DismissUpdated),
            UiCommand::CloseCase => self.panel_event(target, PanelEvent::CloseCase),
            UiCommand::SetShake(enabled) => self.core.send(Command::SetShake(enabled)),
            UiCommand::ConfirmSwitch(accept) => self.core.send(Command::ConfirmSwitch(accept)),
            UiCommand::Search(category, query) => self.core.send(Command::Search(category, query)),
            // Bấm phải một mục ở thanh điều hướng: menu chuột phải (Mở, Tách/Gộp, Mở trên trình duyệt, Đánh dấu đã đọc…).
            UiCommand::NavMenu { tab, at } => self.open_nav_menu(target, tab, at),
            // Chỉ có nghĩa với cửa sổ tách / trang menu (đi qua `on_pane_ui`, `on_menu_ui`).
            UiCommand::PaneMenu { .. } | UiCommand::MenuPick(_) | UiCommand::MenuClose => {}
        }
    }

    /// Tin/việc của trang xử lý hồ sơ (giai đoạn 2).
    fn on_case(&mut self, target: &EventLoopWindowTarget<UserEvent>, request: RemoteRequest) {
        match request {
            RemoteRequest::Message(json) => match parse_bridge(&json) {
                Some(BridgeMessage::Ready) => {
                    if let Some(window) = &mut self.panel_window {
                        window.mark_case_ready();
                    }
                    self.core.send(Command::CaseReady);
                    self.refresh();
                    let view = self.chat_view(&self.snapshot());
                    if let Some(window) = &self.panel_window {
                        window.focus_content(&self.panel, &view);
                    }
                }
                Some(message @ BridgeMessage::CaseDone { .. }) => {
                    self.core.send(Command::Bridge(message));
                    self.panel_event(target, PanelEvent::CloseCase);
                }
                Some(BridgeMessage::Back) => self.panel_event(target, PanelEvent::CloseCase),
                Some(BridgeMessage::SessionExpired) => {
                    if let Some(instance_id) = self.panel.case.clone() {
                        self.core.send(Command::ChatSession { next: instance_id.clone() });
                    }
                }
                Some(message @ BridgeMessage::OpenExternal(_)) => self.core.send(Command::Bridge(message)),
                Some(BridgeMessage::Meeting { code }) => self.open_meeting(target, &code),
                // Trang chi tiết công việc mở ở cửa sổ làm việc lớn (từ thông báo) kéo một tài liệu: chuyển cho cửa sổ tách/chat.
                Some(BridgeMessage::DocDrag { payload }) => self.relay_doc_drag(Remote::Case, payload),
                Some(BridgeMessage::Log { level, message }) => self.page_log(Remote::Case, level, &message),
                // `unread`/`active` chỉ có nghĩa với trang chat.
                _ => {}
            },
            RemoteRequest::Popup(url) => {
                if let Some(view) = self.panel_window.as_ref().and_then(|w| w.case_webview()) {
                    webview::popup_in_page(view, &url);
                }
            }
            RemoteRequest::Download(url) => {
                if let Some(view) = self.panel_window.as_ref().and_then(|w| w.case_webview()) {
                    webview::download_in_page(view, &url);
                }
            }
            RemoteRequest::External(url) => self.open_external(url),
            RemoteRequest::Meeting(code) => self.open_meeting(target, &code),
            RemoteRequest::SessionExpired => {
                if let Some(instance_id) = self.panel.case.clone() {
                    self.core.send(Command::ChatSession { next: instance_id.clone() });
                }
            }
        }
    }

    /// Tin/việc của khung chi tiết công việc (bên trái tab Chat công việc).
    fn on_detail(&mut self, target: &EventLoopWindowTarget<UserEvent>, request: RemoteRequest) {
        match request {
            RemoteRequest::Message(json) => match parse_bridge(&json) {
                Some(BridgeMessage::Ready) => {
                    if let Some(window) = &mut self.panel_window {
                        window.mark_detail_ready();
                    }
                    // Khung trái đã hiện từ lúc giao địa chỉ; chỉ vẽ lại.
                    self.refresh();
                }
                Some(BridgeMessage::SessionExpired) => self.detail_session_expired(),
                Some(message @ BridgeMessage::OpenExternal(_)) => self.core.send(Command::Bridge(message)),
                Some(BridgeMessage::Meeting { code }) => self.open_meeting(target, &code),
                // Kéo một tài liệu trong trang chi tiết sang ô soạn của trang chat.
                Some(BridgeMessage::DocDrag { payload }) => self.relay_doc_drag(Remote::Detail, payload),
                Some(BridgeMessage::Log { level, message }) => self.page_log(Remote::Detail, level, &message),
                // Nút X trên dải xanh của trang chi tiết: thu khung chi tiết như bấm lại biểu tượng ở dòng công việc, và báo trang chat để
                // biểu tượng đó tắt sáng (trang chat không gửi lại).
                Some(BridgeMessage::Back) => {
                    if self.panel.detail.is_some() {
                        if let Some(view) = self.panel_window.as_ref().and_then(|w| w.chat_webview()) {
                            webview::post_json(view, &work_detail_message(None));
                        }
                    }
                    self.panel_event(target, PanelEvent::SetDetail(None));
                }
                // Các tin khác chỉ có nghĩa với chat/hồ sơ.
                _ => {}
            },
            RemoteRequest::Popup(url) => {
                if let Some(view) = self.panel_window.as_ref().and_then(|w| w.detail_webview()) {
                    webview::popup_in_page(view, &url);
                }
            }
            RemoteRequest::Download(url) => {
                if let Some(view) = self.panel_window.as_ref().and_then(|w| w.detail_webview()) {
                    webview::download_in_page(view, &url);
                }
            }
            RemoteRequest::External(url) => self.open_external(url),
            RemoteRequest::Meeting(code) => self.open_meeting(target, &code),
            RemoteRequest::SessionExpired => self.detail_session_expired(),
        }
    }

    /// Chi tiết báo hết phiên: chat đăng nhập lại (chung hồ sơ), xong thì nạp lại chi tiết (xem `on_remote`).
    fn detail_session_expired(&mut self) {
        if let Some(window) = &mut self.panel_window {
            window.close_detail();
            window.mark_chat_loading();
        }
        let next = chat_path(&ChatTarget::tab(ChatTab::Work));
        self.core.send(Command::ChatSession { next });
        self.refresh();
    }

    fn on_remote(&mut self, target: &EventLoopWindowTarget<UserEvent>, kind: Remote, request: RemoteRequest) {
        if let Remote::Pane(tab) = kind {
            self.on_pane_remote(target, tab, request);
            return;
        }
        if kind == Remote::Meeting {
            self.on_meeting_remote(target, request);
            return;
        }
        if kind == Remote::Case {
            self.on_case(target, request);
            return;
        }
        if kind == Remote::Detail {
            self.on_detail(target, request);
            return;
        }
        match request {
            RemoteRequest::Message(json) => {
                let Some(message) = parse_bridge(&json) else { return };
                // Kéo một tập tin/tài liệu từ trang chat sang trang chi tiết: chỉ chuyển tin, không đưa vào lõi.
                if let BridgeMessage::DocDrag { payload } = message {
                    self.relay_doc_drag(Remote::Chat, payload);
                    return;
                }
                if let BridgeMessage::Log { level, message } = &message {
                    self.page_log(Remote::Chat, *level, message);
                    return;
                }
                match &message {
                    BridgeMessage::Ready | BridgeMessage::Unread { .. } => {
                        self.chat_error = None;
                        let mut just_ready = false;
                        if let Some(window) = &mut self.panel_window {
                            if !window.chat_ready() {
                                window.mark_chat_ready();
                                just_ready = true;
                            }
                        }
                        // Khung vừa đăng nhập lại: các cửa sổ tách và cửa sổ họp đang chờ phiên (chung cookie) nạp lại.
                        if just_ready {
                            self.reload_waiting_panes();
                            self.reload_waiting_meeting();
                        }
                        // Chat đăng nhập lại (hết phiên): nạp lại chi tiết công việc đang chọn nếu chưa sẵn sàng.
                        if just_ready && self.panel.detail_wanted() && self.panel_window.as_ref().is_some_and(|w| !w.detail_started()) {
                            if let Some(id) = self.panel.detail.clone() {
                                self.load_detail(&id);
                            }
                        }
                    }
                    // Trang chat báo tenant có phân hệ Trợ lý hay không: hiện/ẩn tab Trợ lý AI (mất quyền khi đang ở tab đó thì về Chat nội bộ).
                    BridgeMessage::Assistant { available } => {
                        let available = *available;
                        self.panel.assistant = available;
                        if !available && self.panel.tab == Tab::Assistant {
                            self.panel_event(target, PanelEvent::SelectTab(Tab::Internal));
                        }
                        self.on_assistant_available(target, available);
                        self.refresh();
                        return;
                    }
                    // Cuộc gọi trong trang chat: đổ chuông thì hiện khung chat lên, kể cả khi đang thu nhỏ hay ẩn vào khay (trang tự vẽ hộp thoại
                    // Nhận/Từ chối). Khung là cửa sổ thường nên đang gọi cũng không tự thu khi bấm sang ứng dụng khác.
                    BridgeMessage::Call { state, .. } => {
                        self.note_call(Remote::Chat, *state);
                        if matches!(state, CallBridgeState::Incoming) {
                            self.panel_event(target, PanelEvent::Show(None));
                        }
                        return;
                    }
                    // Trang xin mở cuộc họp trong CỬA SỔ HỌP RIÊNG (lựa chọn "Mở cửa sổ riêng"; mặc định web vào họp ngay trong khung).
                    BridgeMessage::Meeting { code } => {
                        let code = code.clone();
                        self.open_meeting(target, &code);
                        return;
                    }
                    // Chat công việc đang chọn công việc nào: mở/đóng khung chi tiết bên trái.
                    BridgeMessage::WorkDetail { work_item_id } => {
                        let id = work_item_id.clone();
                        self.panel_event(target, PanelEvent::SetDetail(id));
                        return;
                    }
                    BridgeMessage::SessionExpired => {
                        if let Some(window) = &mut self.panel_window {
                            window.mark_chat_loading();
                        }
                    }
                    _ => {}
                }
                self.core.send(Command::Bridge(message));
                self.refresh();
            }
            RemoteRequest::Popup(url) => {
                if let Some(view) = self.panel_window.as_ref().and_then(|w| w.chat_webview()) {
                    webview::popup_in_page(view, &url);
                }
            }
            RemoteRequest::Download(url) => {
                if let Some(view) = self.panel_window.as_ref().and_then(|w| w.chat_webview()) {
                    webview::download_in_page(view, &url);
                }
            }
            RemoteRequest::External(url) => self.open_external(url),
            // Link họp bấm trong khung chat mà trang không tự xử lý: cửa sổ họp riêng (không trình duyệt, không thay trang chat).
            RemoteRequest::Meeting(code) => self.open_meeting(target, &code),
            RemoteRequest::SessionExpired => {
                if let Some(window) = &mut self.panel_window {
                    window.mark_chat_loading();
                }
                self.core.send(Command::Bridge(BridgeMessage::SessionExpired));
                self.refresh();
            }
        }
    }

    fn on_menu(&mut self, target: &EventLoopWindowTarget<UserEvent>, id: MenuId, control_flow: &mut ControlFlow) {
        if let Some(index) = self.fallback.iter().position(|(item, _)| *item == id) {
            let (_, action) = self.fallback.swap_remove(index);
            match action {
                FallbackAction::Notice(notice) => self.core.send(Command::OpenNotice(notice)),
                FallbackAction::OpenChatInBrowser => {
                    if let Some(url) = self.web("/dashboard#chat") {
                        toast::open_url(&url);
                    }
                }
                FallbackAction::OpenWeb => {
                    if let Some(url) = self.web("/dashboard") {
                        toast::open_url(&url);
                    }
                }
                FallbackAction::Link => self.core.send(Command::Link),
                FallbackAction::InstallWebView => self.start_runtime_install(None),
                FallbackAction::Quit => {
                    if self.quit_confirmed() {
                        *control_flow = ControlFlow::Exit;
                    }
                }
            }
            return;
        }
        let (t, b) = (&self.tray_menus, &self.bubble_menus);
        if id == *t.quit.id() || id == *b.quit.id() {
            if self.quit_confirmed() {
                *control_flow = ControlFlow::Exit;
            }
        } else if id == *t.show.id() {
            // "Hiện trợ lý": đưa biểu tượng về mép phải giữa màn hình chính và sổ khung.
            self.keep_bubble_visible(true);
            self.panel_event(target, PanelEvent::Show(None));
        } else if id == *b.open.id() {
            self.panel_event(target, PanelEvent::Show(None));
        } else if id == *b.open_web.id() {
            if let Some(url) = self.web("/dashboard") {
                toast::open_url(&url);
            }
        } else if id == *b.settings.id() {
            self.panel_event(target, PanelEvent::Show(None));
            self.panel_event(target, PanelEvent::Settings(true));
        } else if id == *t.pause.id() {
            self.core.send(if self.snapshot().paused { Command::Resume } else { Command::PauseSecs(3600) });
        } else if id == *t.autostart.id() {
            self.core.send(Command::SetAutostart(t.autostart.is_checked()));
        } else if id == *t.shortcut.id() {
            self.create_shortcut();
        } else if id == *t.uninstall.id() {
            if dialogs::confirm(None, "Gỡ cài đặt trợ lý SVN ERP khỏi máy này? Shortcut, tự chạy, khoá liên kết và danh sách thông báo trên máy sẽ bị xoá.") {
                let _ = installer::uninstall();
                *control_flow = ControlFlow::Exit;
            }
        }
    }

    fn next_deadline(&self) -> Option<Instant> {
        if self.anim.is_some() {
            return Some(Instant::now() + ANIM_FRAME);
        }
        let chat = self.panel_window.as_ref().and_then(|w| w.chat_deadline);
        let case = self.panel_window.as_ref().and_then(|w| w.case_deadline);
        let detail = self.panel_window.as_ref().and_then(|w| w.detail_deadline);
        [self.save_size_at, self.keep_visible_at, chat, case, detail, self.pane_deadline(), self.meeting_deadline()].into_iter().flatten().min()
    }

    fn on_timers(&mut self, target: &EventLoopWindowTarget<UserEvent>) {
        self.step_anim();
        self.pane_timers();
        self.meeting_timers();
        let now = Instant::now();
        if self.panel_window.as_ref().and_then(|w| w.case_deadline).is_some_and(|at| at <= now) {
            self.case_failed(target);
        }
        // Chi tiết công việc chưa báo `ready`: chỉ ghi nhật ký (khung trái vẫn hiện trang, trang tự báo lỗi + "Thử lại").
        if self.panel_window.as_ref().and_then(|w| w.detail_deadline).is_some_and(|at| at <= now) {
            if let Some(window) = &mut self.panel_window {
                window.detail_deadline = None;
            }
            log::warn("trang chi tiết công việc không phản hồi sau khi mở");
        }
        let now = Instant::now();
        if self.save_size_at.is_some_and(|at| at <= now) {
            self.flush_size();
        }
        if self.keep_visible_at.is_some_and(|at| at <= now) {
            self.keep_visible_at = None;
            // Chỉ ở trạng thái thường: phóng to là kín vùng làm việc, thu nhỏ có toạ độ -32000 (kéo "vào màn hình" sẽ làm hỏng cả hai).
            if let Some(window) = self.panel_window.as_ref().filter(|w| w.is_visible() && w.mode().is_normal() && self.anim.is_none()) {
                let rect = window.rect();
                if let Some(target) = keep_panel_visible(rect, &self.monitors()) {
                    if target != rect {
                        self.placing = true;
                        window.place(target);
                        self.placing = false;
                    }
                }
            }
        }
        let expired = self.panel_window.as_ref().and_then(|w| w.chat_deadline).is_some_and(|at| at <= now);
        if expired {
            if let Some(window) = &mut self.panel_window {
                window.chat_deadline = None;
            }
            log::warn("trang chat không phản hồi sau khi mở");
            self.chat_error = Some("Không tải được trang chat. Kiểm tra mạng rồi bấm Thử lại.".into());
            self.refresh();
        }
    }
}

impl App {
    /// Cỡ vùng khách của khung đổi (người dùng kéo cạnh, nút/Windows phóng to - khôi phục - thu nhỏ, đổi DPI, hiệu ứng của app).
    fn on_panel_resized(&mut self) {
        // Trạng thái cửa sổ có thể vừa đổi: nhật ký, nhớ cờ phóng to, báo trang chat.
        self.panel_mode_changed();
        let Some(mode) = self.panel_window.as_ref().map(|w| w.mode()) else { return };
        // Thu nhỏ xuống thanh tác vụ: vùng khách cỡ 0, không dàn lại gì (dàn lại sẽ đóng nhầm khung chi tiết vì "quá hẹp"); mở lại thì có lần
        // Resized nữa với cỡ thật. Hiệu ứng đang chạy mà hệ điều hành đổi trạng thái giữa chừng thì bỏ hiệu ứng (không đặt cỡ lên cửa sổ đó).
        if !mode.is_normal() && self.anim.is_some() {
            self.cancel_anim();
        }
        if mode == WindowMode::Minimized {
            return;
        }
        // Khung hình của hiệu ứng mở/đóng chi tiết: app tự đặt vùng các WebView ở từng khung hình.
        if self.anim.is_some() {
            return;
        }
        // Cỡ do chính app vừa đặt (mở rộng/thu khung chi tiết, nới cho trang xử lý...) thì không phải người dùng kéo: không ghi nhớ. Giữ
        // mốc tới khi hết hạn (một lần đặt có thể sinh vài sự kiện Resized cùng cỡ); cỡ khác là người dùng kéo → bỏ mốc.
        let current = self.panel_window.as_ref().map(|w| w.size());
        let ours = match (self.expected_size, current) {
            (Some((expected, until)), Some(now_size)) => expected == now_size && Instant::now() <= until,
            _ => false,
        };
        if !ours {
            self.expected_size = None;
        }
        // Người dùng kéo đổi cỡ cửa sổ (hoặc phóng to/khôi phục) khi đang hai khung: giữ tỉ lệ hai khung (chi tiết vẫn nhận phần lớn).
        if !ours {
            let adjust = self.panel_window.as_ref().and_then(|w| {
                let monitor = winsys::monitor_of_window(w.hwnd())?;
                (w.detail_w() > 0).then(|| fit_detail(w.body_w(), w.ratio(), monitor.scale))
            });
            match adjust {
                Some(Some(detail_w)) => {
                    if let Some(w) = &mut self.panel_window {
                        w.set_detail_w(detail_w);
                    }
                }
                // Quá hẹp cho hai khung: đóng khung chi tiết (`refresh` → `sync_detail` mở lại nếu còn cần và đủ chỗ).
                Some(None) => {
                    if let Some(w) = &mut self.panel_window {
                        w.end_split();
                    }
                }
                None => {}
            }
        }
        self.refresh();
        if !ours && mode.is_normal() {
            self.save_size_at = Some(Instant::now() + Duration::from_millis(600));
        }
    }
}

pub fn run() {
    let mut args: Vec<String> = std::env::args().collect();
    let mut startup = deeplink::parse_startup(&args);
    let dir = toast::data_dir();
    let _ = std::fs::create_dir_all(&dir);
    log::init(dir.join("assistant.log"));
    // Một nhóm trên thanh tác vụ cho khung và các cửa sổ tách (cùng ID với shortcut Start Menu).
    winsys::set_app_id(APP_ID);
    let version = winsys::windows_version();
    log::info(&format!("khởi động {APP_VERSION} trên {}", version.label()));

    // Windows 7/8/8.1: báo rõ và thoát với mã riêng (không treo/không crash).
    if !version.supported() {
        log::warn("Windows này không được hỗ trợ");
        if !startup.silent {
            dialogs::error(None, "Trợ lý SVN ERP không hỗ trợ phiên bản Windows này.\n\nCần Windows 10 hoặc Windows 11.");
        }
        args.zeroize();
        std::process::exit(EXIT_UNSUPPORTED_WINDOWS);
    }

    if startup.action == StartupAction::Rejected {
        log::warn("bỏ qua tham số liên kết không hợp lệ");
        args.zeroize();
        if startup.install || startup.silent {
            std::process::exit(InstallError::BadArguments.exit_code());
        }
        return;
    }
    let (silent, first_run, background, update) = (startup.silent, startup.first_run, startup.background, startup.update);

    // Tệp đang chạy chưa nằm ở thư mục cài đặt: tự cài (hoặc cập nhật nếu mới hơn), rồi chạy bản đã cài kèm mã liên kết (nếu có).
    let local = installer::local_app_data();
    let exe = std::env::current_exe().map(|p| p.display().to_string()).unwrap_or_default();
    let decision = match &local {
        Some(local) => install::decide(&exe, local, installer::installed_present(local), installer::installed_version(local).as_deref(), APP_VERSION),
        None => install::Decision::RunHere,
    };
    if local.is_none() && startup.install {
        fail(&InstallError::NoProfile, silent);
    }
    if decision != install::Decision::RunHere {
        // Mã: tham số dòng lệnh hoặc đường dẫn `svnerp-assistant://` trước, rồi mới tới mã trong tên tệp.
        let code = startup.take_link_code().or_else(|| code_in_own_file_name().map(Secret::new));
        let result = (|| {
            let installed_now = decision == install::Decision::Install;
            if installed_now {
                installer::install_files(update)?;
            }
            installer::launch_installed(&install::launch_args(installed_now, code.as_ref().map(Secret::expose), silent))
        })();
        drop(code);
        args.zeroize();
        if let Err(error) = result {
            fail(&error, silent);
        }
        // Cài ngầm cho IT: báo riêng khi máy chưa có WebView2 và không tự cài được (app vẫn chạy ở chế độ rút gọn).
        if startup.install && !update && runtime::detect().is_none() {
            log::warn("máy chưa có WebView2 Runtime, đang thử cài");
            if let Err(reason) = runtime::install(&dir, None) {
                log::warn(&format!("không cài được WebView2 Runtime: {reason}"));
                std::process::exit(EXIT_WEBVIEW2_MISSING);
            }
        }
        return;
    }

    // Một bản duy nhất: bản chạy sau chuyển việc rồi thoát.
    let primary = match instance::acquire() {
        Role::Primary(primary) => primary,
        Role::Secondary => {
            // Tự chạy nền khi đăng nhập mà đã có bản đang chạy: không làm gì. Còn lại (shortcut, chạy lại) chuyển cho bản đang chạy.
            if !(background && startup.action == StartupAction::Normal) {
                instance::forward(&startup.action, &dir);
            }
            args.zeroize();
            return;
        }
    };
    // Từ đây mã chỉ còn nằm trong `pending_link` (bí mật, ghi đè khi dùng xong); xoá khỏi mọi nơi khác.
    let mut pending_link: Option<Secret> = startup.take_link_code();
    let has_link_code = pending_link.is_some();
    args.zeroize();
    let action = startup.action.clone();

    let base_url = std::env::var("ERP_ASSISTANT_BASE_URL").unwrap_or_else(|_| DEFAULT_BASE_URL.to_owned());
    let icon_path = toast::register();
    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let menu_proxy = Mutex::new(proxy.clone());
    let menu_handler: Arc<dyn Fn(MenuEvent) + Send + Sync> = Arc::new(move |event| {
        if let Ok(p) = menu_proxy.lock() {
            let _ = p.send_event(UserEvent::Menu(event));
        }
    });
    MenuEvent::set_event_handler(Some(menu_handler));
    let tray_proxy = Mutex::new(proxy.clone());
    TrayIconEvent::set_event_handler(Some(move |event| {
        if let Ok(p) = tray_proxy.lock() {
            let _ = p.send_event(UserEvent::Tray(event));
        }
    }));
    {
        let (forward, exit) = (Mutex::new(proxy.clone()), Mutex::new(proxy.clone()));
        primary.listen(
            dir.clone(),
            move |action| {
                if let Ok(p) = forward.lock() {
                    let _ = p.send_event(UserEvent::Forwarded(action));
                }
            },
            move || {
                if let Ok(p) = exit.lock() {
                    let _ = p.send_event(UserEvent::Exit);
                }
            },
        );
    }
    let _ = FOREGROUND_PROXY.set(Mutex::new(proxy.clone()));
    winsys::watch_network(proxy.clone());

    let platform = Arc::new(WinPlatform { base_url: base_url.clone(), icon: icon_path.clone(), proxy: Mutex::new(proxy.clone()) });
    let ui = Arc::new(WinUi { proxy: Mutex::new(proxy.clone()) });
    let core = Core::start(
        CoreConfig { base_url: base_url.clone(), dir: dir.clone(), device_name: device_name(), os: version.label(), update: UpdateTiming::default() },
        CoreDeps { tokens: Arc::new(CredentialStore), platform, ui },
    );
    // Giữ khoá tự chạy khớp với cài đặt của người dùng.
    let _ = autostart::set(core.snapshot().autostart);
    let pinned = core.settings().pinned;
    let core_panes = core.settings().panes;

    let tray_menu = Menu::new();
    let tray_menus = TrayMenus {
        show: MenuItem::new("Hiện trợ lý", true, None),
        pause: MenuItem::new("Tạm dừng báo 1 giờ", false, None),
        autostart: CheckMenuItem::new("Tự chạy khi bật máy", true, true, None),
        shortcut: MenuItem::new("Tạo lại shortcut ngoài Desktop", true, None),
        uninstall: MenuItem::new("Gỡ cài đặt…", true, None),
        quit: MenuItem::new("Thoát trợ lý", true, None),
    };
    tray_menu
        .append_items(&[
            &tray_menus.show,
            &PredefinedMenuItem::separator(),
            &tray_menus.pause,
            &tray_menus.autostart,
            &tray_menus.shortcut,
            &PredefinedMenuItem::separator(),
            &tray_menus.uninstall,
            &tray_menus.quit,
        ])
        .expect("không dựng được menu");
    let bubble_menu = Menu::new();
    let bubble_menus = BubbleMenus {
        open: MenuItem::new("Mở trợ lý", true, None),
        open_web: MenuItem::new("Mở SVN ERP trên trình duyệt", true, None),
        settings: MenuItem::new("Cài đặt", true, None),
        quit: MenuItem::new("Thoát trợ lý", true, None),
        menu: bubble_menu,
    };
    bubble_menus
        .menu
        .append_items(&[&bubble_menus.open, &bubble_menus.open_web, &bubble_menus.settings, &PredefinedMenuItem::separator(), &bubble_menus.quit])
        .expect("không dựng được menu");

    let runtime_state = match runtime::detect() {
        Some(version) => {
            log::info(&format!("WebView2 Runtime {version}"));
            RuntimeState::Ready(version)
        }
        None => RuntimeState::Missing("chưa cài".into()),
    };
    let mut panel = Panel::default();
    panel.pinned = pinned;
    let app = App {
        core,
        base_url,
        proxy: proxy.clone(),
        icon_path,
        tray: None,
        tray_menu,
        tray_menus,
        bubble_menus,
        fallback: Vec::new(),
        bubble: None,
        panel_window: None,
        panel,
        runtime: runtime_state,
        dot: false,
        was_linked: true,
        shake: ShakeGate::default(),
        last_quiet_seq: 0,
        chat_focused: false,
        chat_error: None,
        save_size_at: None,
        keep_visible_at: None,
        placing: false,
        expected_size: None,
        pointer: (0, 0),
        split_hover: false,
        split_drag: None,
        anim: None,
        doc_drag: DocDrag::default(),
        hook: HWINEVENTHOOK::default(),
        panes: Vec::new(),
        pane_layout: core_panes,
        panes_save_at: None,
        grew_for_case: None,
        panel_placed: false,
        menu: None,
        meeting: None,
        meeting_dying: Vec::new(),
        meeting_probe: erp_assistant::meeting::Probe::default(),
        meeting_probe_deadline: None,
        chat_calls: Vec::new(),
    };
    let _primary = primary; // giữ mutex tới khi thoát
    let mut app = Some(app);

    event_loop.run(move |event, target, control_flow| {
        let Some(state) = app.as_mut() else {
            *control_flow = ControlFlow::Exit;
            return;
        };
        *control_flow = match state.next_deadline() {
            Some(at) => ControlFlow::WaitUntil(at),
            None => ControlFlow::Wait,
        };
        match event {
            Event::NewEvents(StartCause::Init) => {
                state.tray = Some(
                    TrayIconBuilder::new()
                        .with_menu(Box::new(state.tray_menu.clone()))
                        .with_menu_on_left_click(false)
                        .with_tooltip("SVN ERP · trợ lý")
                        .with_icon(tray_icon_image(false))
                        .build()
                        .expect("không dựng được biểu tượng khay"),
                );
                state.create_bubble();
                state.hook = unsafe { SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, None, Some(on_foreground), 0, 0, WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS) };
                if matches!(state.runtime, RuntimeState::Missing(_)) {
                    // Thiếu WebView2 (Windows 10 cũ): tự cài nền; trong lúc đó biểu tượng + menu rút gọn vẫn chạy.
                    state.start_runtime_install(None);
                }
                if let Some(code) = pending_link.take() {
                    state.core.send(Command::LinkWithCode { code, quiet: silent });
                }
                if action == StartupAction::ShowWindow && !silent {
                    state.panel_event(target, PanelEvent::Show(None));
                }
                // Chạy lần đầu (vừa tự cài) mà chưa liên kết và không có mã: tự bắt đầu liên kết bằng luồng xin mã.
                if first_run && !silent && !has_link_code && action == StartupAction::Normal && !state.core.is_linked() {
                    state.core.send(Command::Link);
                    state.panel_event(target, PanelEvent::Show(Some(Tab::Notification)));
                }
                // Mở lại các cửa sổ tách đang mở ở lần chạy trước (nhớ cách bố trí, mục 5l).
                if matches!(state.runtime, RuntimeState::Ready(_)) && state.core.is_linked() {
                    state.restore_panes(target);
                }
                // Mở bằng `svnerp-assistant://meet?code=<mã>` (nút "Mở trong trợ lý" của trang họp): cửa sổ họp riêng.
                if let (StartupAction::Meeting { code }, false) = (&action, silent) {
                    state.open_meeting(target, code);
                }
                state.refresh();
            }
            Event::NewEvents(StartCause::ResumeTimeReached { .. }) => state.on_timers(target),
            Event::WindowEvent { window_id, event, .. } => {
                let is_panel = state.panel_window.as_ref().is_some_and(|w| w.id() == window_id);
                // Cửa sổ menu chuột phải: trang tự đóng khi mất focus / Esc; Alt+F4 thì đóng như Esc.
                if state.menu.as_ref().is_some_and(|m| m.id() == window_id) {
                    if matches!(event, WindowEvent::CloseRequested) {
                        state.on_menu_ui(target, UiCommand::MenuClose, control_flow);
                    }
                    return;
                }
                if state.meeting_of_window(window_id) {
                    state.on_meeting_window(event);
                    return;
                }
                if !is_panel {
                    if let Some(index) = state.pane_of_window(window_id) {
                        state.on_pane_window(index, event);
                    }
                    return;
                }
                match event {
                    // Nút X của thanh tác vụ / Alt+F4: như nút Đóng, ẩn khung vào khay (app vẫn chạy, không thoát).
                    WindowEvent::CloseRequested => state.panel_event(target, PanelEvent::Collapse),
                    WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => state.on_panel_resized(),
                    WindowEvent::Moved(_) => {
                        // Chỉ ở trạng thái thường: thu nhỏ báo toạ độ -32000, phóng to là góc vùng làm việc.
                        let normal = state.panel_window.as_ref().is_some_and(|w| w.mode().is_normal());
                        if !state.placing && normal {
                            state.keep_visible_at = Some(Instant::now() + Duration::from_millis(400));
                            state.save_size_at = Some(Instant::now() + Duration::from_millis(600));
                        }
                    }
                    WindowEvent::Focused(focused) => {
                        state.update_chat_focus();
                        state.lift_foreign_when_pinned();
                        if focused {
                            state.hide_settled_menu();
                        }
                    }
                    WindowEvent::CursorMoved { position, .. } => state.split_pointer(position.x as i32, position.y as i32),
                    WindowEvent::CursorLeft { .. } => {
                        if state.split_drag.is_none() && state.split_hover {
                            state.split_hover = false;
                            if let Some(window) = &state.panel_window {
                                window.set_split_cursor(false);
                            }
                        }
                    }
                    WindowEvent::MouseInput { state: ElementState::Pressed, button: PointerButton::Left, .. } => state.split_press(),
                    WindowEvent::MouseInput { state: ElementState::Released, button: PointerButton::Left, .. } => state.split_release(),
                    _ => {}
                }
            }
            Event::UserEvent(user) => match user {
                UserEvent::Changed => state.refresh(),
                UserEvent::ShowPanel(Some(tab)) if state.focus_pane_if_detached(target, tab) => {}
                UserEvent::ShowPanel(tab) => state.panel_event(target, PanelEvent::Show(tab)),
                // Khu chat đã tách: mở đúng đoạn ở cửa sổ riêng (mục 5l).
                UserEvent::OpenChat(chat_target) if state.open_chat_in_pane(target, &chat_target) => {}
                UserEvent::OpenChat(chat_target) => state.panel_event(target, PanelEvent::OpenChat(chat_target)),
                UserEvent::PaneUi(tab, command) => state.on_pane_ui(target, tab, command, control_flow),
                UserEvent::MenuUi(command) => state.on_menu_ui(target, command, control_flow),
                UserEvent::MeetingUi(command) => state.on_meeting_ui(command),
                UserEvent::MeetingBusy { token, busy } => state.on_meeting_busy(token, busy),
                UserEvent::OpenMeeting(code) => state.open_meeting(target, &code),
                UserEvent::Forwarded(forwarded) => match forwarded {
                    StartupAction::Link { code } => state.core.send(Command::LinkWithCode { code: Secret::new(code), quiet: false }),
                    // Bản chạy sau mang link họp (`svnerp-assistant://meet?...`): cửa sổ họp riêng.
                    StartupAction::Meeting { code } => state.open_meeting(target, &code),
                    // Chạy lại shortcut/tệp khi đang chạy: đưa biểu tượng về chỗ nhìn thấy và sổ khung.
                    _ => {
                        state.keep_bubble_visible(false);
                        state.panel_event(target, PanelEvent::Show(None));
                    }
                },
                UserEvent::Ui(command) => state.on_ui(target, command, control_flow),
                // Bấm biểu tượng nổi: như ứng dụng thường (sổ ra / mở lại / đưa lên / ẩn vào khay), xem `icon_clicked`.
                UserEvent::Bubble(BubbleEvent::Click) => state.icon_clicked(target, "biểu tượng nổi"),
                UserEvent::Bubble(BubbleEvent::Menu) => state.show_bubble_menu(),
                UserEvent::Bubble(BubbleEvent::Dropped) => {
                    if let Some(bubble) = &state.bubble {
                        if let Some(place) = place_of(bubble.rect(), &winsys::monitors()) {
                            state.core.send(Command::SaveBubble(place));
                        }
                    }
                }
                UserEvent::Bubble(BubbleEvent::Resumed) => state.core.send(Command::Reconnect { force: true }),
                UserEvent::NetworkChanged => state.core.send(Command::Reconnect { force: false }),
                UserEvent::Bubble(BubbleEvent::DisplayChanged) => {
                    state.keep_bubble_visible(false);
                    state.keep_visible_at = Some(Instant::now() + Duration::from_millis(400));
                }
                // Cửa sổ được chọn của Windows đổi. Khung là cửa sổ thường nên bấm sang ứng dụng khác KHÔNG thu khung; chỉ giữ biểu tượng nổi ở
                // trên cùng, đóng menu chuột phải, và (khi đang ghim) kéo cửa sổ phụ của WebView2 lên cùng tầng.
                UserEvent::Foreground => {
                    if let Some(bubble) = &state.bubble {
                        bubble.raise();
                    }
                    if let Some(menu) = &mut state.menu {
                        menu.hide();
                    }
                    state.lift_foreign_when_pinned();
                    state.update_chat_focus();
                }
                UserEvent::Remote(kind, request) => state.on_remote(target, kind, request),
                UserEvent::OpenCase(instance_id) => state.panel_event(target, PanelEvent::OpenCase(instance_id)),
                UserEvent::CaseLoad(url) => {
                    if let Some(window) = &mut state.panel_window {
                        window.case_load(url.expose());
                    }
                    drop(url);
                }
                UserEvent::CaseError(next) => {
                    log::warn(&format!("không xin được phiên cho {next}"));
                    state.case_failed(target);
                }
                UserEvent::ChatLoad(url) => {
                    if let Some(window) = &mut state.panel_window {
                        if window.has_chat() {
                            window.chat_load(url.expose());
                        }
                    }
                    drop(url);
                    state.refresh();
                }
                UserEvent::ChatReset => {
                    if let Some(window) = &mut state.panel_window {
                        window.chat_reset();
                    }
                    // Tài khoản đổi/gỡ: bỏ chi tiết công việc của tài khoản cũ (cửa sổ thu về một khung ở `refresh`).
                    state.panel.handle(PanelEvent::SetDetail(None));
                    state.reset_panes();
                    state.reset_meeting();
                    state.chat_error = None;
                    state.refresh();
                }
                UserEvent::ChatError(message) => {
                    let ready = state.panel_window.as_ref().is_some_and(|w| w.chat_ready());
                    if !ready {
                        state.chat_error = Some(message);
                        state.refresh();
                    }
                }
                UserEvent::Downloaded(path, ok) => match (path, ok) {
                    (Some(path), true) => toast::downloaded(state.icon_path.as_deref(), &path),
                    (_, false) => log::warn("tải tệp từ khung chat không thành công"),
                    _ => {}
                },
                UserEvent::RuntimeInstalled(result) => {
                    state.runtime = match result {
                        Ok(version) => RuntimeState::Ready(version),
                        Err(reason) => {
                            log::warn(&format!("không cài được WebView2 Runtime: {reason}"));
                            RuntimeState::Missing(reason)
                        }
                    };
                    state.refresh();
                }
                UserEvent::ApplyUpdate(installer) => {
                    if state.apply_update(&installer) {
                        *control_flow = ControlFlow::Exit;
                    }
                }
                UserEvent::Tray(TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) => {
                    state.icon_clicked(target, "biểu tượng khay");
                }
                UserEvent::Tray(_) => {}
                UserEvent::Menu(menu_event) => state.on_menu(target, menu_event.id, control_flow),
                UserEvent::Exit => *control_flow = ControlFlow::Exit,
            },
            _ => {}
        }
        if *control_flow == ControlFlow::Exit {
            if let Some(mut state) = app.take() {
                state.flush_size();
                if state.panes_save_at.is_some() {
                    state.save_panes();
                }
                state.panes.clear();
                state.meeting = None;
                state.meeting_dying.clear();
                state.menu = None;
                if !state.hook.is_invalid() {
                    unsafe {
                        let _ = UnhookWinEvent(state.hook);
                    }
                }
                state.panel_window = None;
                state.bubble = None;
                state.tray.take();
                state.core.shutdown();
            }
        }
    });
}

