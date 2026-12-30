//! Vòng lặp chính trên Windows: khởi động (tự cài/cập nhật, một bản duy nhất), biểu tượng nổi (kênh chính, luôn hiện), khung trợ
//! lý, khay hệ thống (đường dự phòng), thông báo, tự cập nhật, WebView2 Runtime (tự cài, hạ cấp mềm khi thiếu).

use std::io::Cursor;
use std::os::windows::process::CommandExt;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use erp_assistant::badge::with_unread_dot;
use erp_assistant::chat::{
    chat_path, doc_drag_targets, parse_bridge, BridgeMessage, ChatTab, ChatTarget, DocDrag, DragPeer, PageLogLevel,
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
use erp_assistant::anim::{ease_out, tween_rect, ANIM_MS};
use erp_assistant::system::{RuntimeState, EXIT_UNSUPPORTED_WINDOWS, EXIT_WEBVIEW2_MISSING};
use erp_assistant::update::{installer_args, UpdateTiming};
use erp_assistant::winctl::{icon_click, is_on_top, sample_points, zoom_to_remember, IconClick, WindowMode, ZoomAction};
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tao::platform::windows::EventLoopBuilderExtWindows;
use tray_icon::menu::{CheckMenuItem, ContextMenu, Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows::Win32::UI::WindowsAndMessaging::{EVENT_SYSTEM_FOREGROUND, WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS};
use zeroize::Zeroize;

// Nhớ chỗ/cỡ các cửa sổ riêng (công việc/thông báo, họp).
#[path = "tray_layout.rs"]
mod layout_glue;
// Cửa sổ họp riêng (mục 5n): mở/đưa lên/đóng có xác nhận.
#[path = "tray_meeting.rs"]
mod meeting_glue;
// Cửa sổ công việc riêng (mục 5k): mỗi công việc một cửa sổ, mở từ nút "Xem chi tiết công việc" của trang chat.
#[path = "tray_work.rs"]
mod work_glue;
// Menu chuột phải của thanh điều hướng, và kéo cửa sổ phụ của WebView2 lên khi có cửa sổ đang ghim.
#[path = "tray_menu.rs"]
mod context_menu;
// Cắt màn hình kiểu Lightshot/Zalo (mục 5o): phím tắt toàn cục, nút cắt ảnh của trang chat, lớp phủ kéo chọn + chú thích.
#[path = "tray_shot.rs"]
mod shot_glue;
// Cuộc gọi trong trang chat (mục 5m): mở sẵn trang chat ở nền, đổ chuông nổi trên cùng ở đúng trang chat, giữ máy thức khi gọi, tự thử lại / nối lại.
#[path = "tray_call.rs"]
mod call_glue;

use super::bubble::{Bubble, BubbleEvent};
use super::credential::CredentialStore;
use super::instance::{self, Role};
use super::meeting::MeetingWindow;
use super::workwin::WorkWindow;
use super::panel::PanelWindow;
use super::toast::{self, WinPlatform, WinUi};
use super::{autostart, dialogs, downloads, installer, runtime, webview, winsys, Remote, RemoteRequest, UserEvent, APP_ID};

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

/// Mã liên kết trong tệp đang chạy: ưu tiên mã gắn ở CUỐI nội dung tệp (tệp tải từ web luôn tên `SVN-ERP-Assistant.exe`), rồi mới tới mã trong
/// tên tệp (`SVN-ERP-Assistant-<mã>.exe`, tệp do bản web cũ hoặc bên khác tạo).
fn code_in_own_file_name() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    deeplink::code_from_file_trailer(&exe).or_else(|| deeplink::code_from_exe_name(&exe.file_name()?.to_string_lossy()))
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
    screenshot: MenuItem,
    pause: MenuItem,
    compose_mail: MenuItem,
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
    /// Lần thử dựng lại biểu tượng khay kế tiếp (lúc đăng nhập Explorer có thể chưa sẵn sàng) và số lần đã thử.
    tray_retry_at: Option<Instant>,
    tray_attempts: u32,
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
    /// Icon phân hệ của web cho thanh điều hướng (đã lọc, `brand_icons::clean`); gửi kèm ảnh chụp trạng thái cho trang nội bộ.
    brand_icons: Option<serde_json::Value>,
    /// Quyết định rung biểu tượng khi số chưa đọc tăng.
    shake: ShakeGate,
    last_quiet_seq: u64,
    chat_focused: bool,
    /// Khung đang hiện + được chọn + đang hiện khu Khách hàng (báo bộ điều phối khi đổi).
    customers_focused: bool,
    /// Hội thoại khách đang mở ở khu Khách hàng (trang khu báo `active`): nạp lại khu sau khi đăng nhập lại thì mở lại đúng hội thoại này.
    customers_conversation: Option<String>,
    /// Đã có trang chat chạy được thì giữ thẻ "ready"; lỗi gần nhất khi xin phiên.
    chat_error: Option<String>,
    /// Hẹn giờ: lưu cỡ khung sau khi kéo đổi cỡ; kiểm khung nằm trong màn hình sau khi kéo đi.
    save_size_at: Option<Instant>,
    /// Hẹn giờ tạo sẵn khu tiếp theo (`prewarm_step`).
    prewarm_at: Option<Instant>,
    keep_visible_at: Option<Instant>,
    /// Đang tự đặt chỗ/cỡ khung (bỏ qua sự kiện Resized/Moved do chính app gây ra).
    placing: bool,
    /// Cỡ vừa tự đặt: sự kiện Resized tới sau (tao gom lại) với đúng cỡ này không phải do người dùng kéo, nên không ghi nhớ cỡ.
    expected_size: Option<((i32, i32), Instant)>,
    /// Hiệu ứng nới/thu cửa sổ khi mở/đóng trang xử lý (mục 4c) đang chạy.
    anim: Option<PanelAnim>,
    /// Lượt kéo tài liệu Workspace đang diễn ra giữa các trang (chat | chi tiết công việc | trang xử lý); app chỉ chuyển tin, trang tự nhận.
    doc_drag: DocDrag,
    hook: HWINEVENTHOOK,
    /// Chỗ/cỡ đã nhớ của cửa sổ công việc/thông báo và cửa sổ họp; ghi xuống cài đặt sau khi kéo/đổi cỡ một lúc.
    layout: erp_assistant::layout::WindowLayout,
    layout_save_at: Option<Instant>,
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
    /// Trang chat của khung đang báo có cuộc gọi hoặc họp diễn ra (`call: active`): link họp từ ngoài không mở cửa sổ họp thứ hai.
    chat_calls: Vec<Remote>,
    /// Cuộc gọi của trang chat (đổ chuông / đang gọi / rảnh), `erp_assistant::call`.
    call: erp_assistant::call::CallWatch,
    /// Hẹn giờ mở sẵn trang chat ở nền (sau khi app chạy / vừa liên kết) để cuộc gọi đến luôn đổ chuông ở trợ lý, kể cả khi người dùng chưa mở chat.
    chat_boot_at: Option<Instant>,
    /// Trang chat không tải được: hẹn giờ tự thử lại và số lần đã thử (`call::retry_delay`).
    chat_retry_at: Option<Instant>,
    chat_retry_attempt: u32,
    /// Lần gần nhất bảo trang chat nối lại realtime (máy thức dậy / đổi mạng).
    last_wake: Option<Instant>,
    /// Trang chat sẵn sàng lúc khung CHƯA từng hiện (mở sẵn ở nền): hoãn tạo sẵn các khu tới lần khung hiện đầu tiên (đỡ tốn RAM khi chỉ cần nghe chuông).
    prewarm_deferred: bool,
    /// Người dùng bấm Đóng lúc đang gọi (khung chỉ thu nhỏ): gọi xong thì ẩn khung vào khay.
    hide_after_call: bool,
    /// Cửa sổ vừa được app đưa lên trước: (cửa sổ, số lần đã đưa lại, giờ kiểm tra tiếp), xem `zorder`.
    raise: Option<(isize, u8, Instant)>,
    /// Cửa sổ công việc riêng đang mở (mục 5k), theo thứ tự dùng lâu nhất trước; số hiệu đã cấp; cửa sổ vừa đóng còn giữ ẩn cho trang rời êm.
    works: Vec<WorkWindow>,
    work_serial: u32,
    work_dying: Vec<(WorkWindow, Instant)>,
    /// Tin `nas-open` chờ cửa sổ Tài liệu (Explorer) báo `ready` rồi mới gửi (cửa sổ vừa mở/nạp lại chưa nghe được tin); `None` khi không có.
    nas_pending: Option<String>,
    /// Cắt màn hình (mục 5o): phím tắt toàn cục, lớp phủ đang mở, lượt đang chụp (cửa sổ đã giấu tạm), hạn chờ trang lớp phủ sẵn sàng.
    hotkey: shot_glue::HotkeyState,
    shot: Option<super::shot::Overlay>,
    shot_pending: Option<super::shot::Session>,
    shot_deadline: Option<Instant>,
    /// Đang kéo một khu từ thanh điều hướng vào vùng hiển thị (`crate::split`): khu và vùng thả đang trỏ.
    split_drag: Option<(Tab, Option<(usize, erp_assistant::split::Side)>)>,
    /// Đang kéo thanh giữa hai khung (chỉ số khung bên phải thanh); toạ độ con trỏ gần nhất trong vùng khách của khung.
    splitter_drag: Option<usize>,
    panel_cursor: (i32, i32),
    splitter_hover: bool,
}

/// Trang từ xa → vai trò trong lượt kéo tài liệu.
fn drag_peer_of(remote: Remote) -> DragPeer {
    match remote {
        Remote::Chat => DragPeer::Chat,
        Remote::Work(serial) | Remote::Page(serial) => DragPeer::Work(serial),
        Remote::Case => DragPeer::Case,
        // Trang họp không bao giờ là nguồn/đích kéo tài liệu (`on_meeting_remote` bỏ tin `doc-drag`); giá trị này không dùng tới.
        Remote::Meeting => DragPeer::Chat,
        Remote::Docs => DragPeer::Docs,
        Remote::Meet => DragPeer::Meet,
        // Lịch và Đơn từ không phải nguồn/đích kéo tài liệu (`on_tool_remote` bỏ tin `doc-drag` của hai khu này); giá trị này không dùng tới.
        Remote::Calendar | Remote::Requests | Remote::Projects | Remote::Procedures | Remote::Social | Remote::Correspondence | Remote::Crm | Remote::Finance | Remote::Inventory | Remote::Maintenance | Remote::Reports | Remote::Mail | Remote::Customers => DragPeer::Chat,
    }
}

/// Hiệu ứng nới/thu cửa sổ khung (mục 4c): đi từ `from` tới `to` trong `ANIM_MS`, đặt chỗ + cỡ bằng một `SetWindowPos` mỗi khung hình.
#[derive(Debug, Clone, Copy)]
struct PanelAnim {
    from: Rect,
    to: Rect,
    start: Instant,
}

/// Khoảng giữa hai khung hình của hiệu ứng (~60 hình/giây; bộ hẹn giờ của Windows có thể thưa hơn, hiệu ứng tính theo thời gian thật).
const ANIM_FRAME: Duration = Duration::from_millis(15);
/// Tạo sẵn các khu (Lịch, Họp, Dự án...) ở nền để bấm vào là hiện ngay thay vì chờ tạo WebView + nạp trang: lần đầu sau khi khung đăng nhập xong chờ chừng này,
/// rồi mỗi khu cách nhau (khung đang ẩn vào khay: nhanh; khung đang hiện: thưa hơn để không giật lúc người dùng thao tác).
const PREWARM_FIRST: Duration = Duration::from_secs(3);
const PREWARM_HIDDEN_GAP: Duration = Duration::from_secs(2);
const PREWARM_VISIBLE_GAP: Duration = Duration::from_secs(8);
/// Tối đa số khu tạo sẵn (theo thứ tự thanh điều hướng của người dùng, khu hay dùng ở trên): mỗi khu thêm một tiến trình vẽ chừng 60–120 MB, nên không tạo hết;
/// khu còn lại tạo khi bấm lần đầu như cũ.
const PREWARM_MAX: usize = 4;
/// Đang gọi thì hoãn tạo sẵn khu, kiểm lại sau chừng này.
const PREWARM_DURING_CALL: Duration = Duration::from_secs(30);
/// Thử dựng lại biểu tượng khay khi lần đầu lỗi: cách nhau bấy nhiêu, tối đa bấy nhiêu lần (khoảng 1 phút).
const TRAY_RETRY_GAP: Duration = Duration::from_secs(3);
const TRAY_RETRY_MAX: u32 = 20;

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
        self.sync_hotkey(&snapshot);
        // Vừa liên kết xong mà WebView chat đã có: đăng nhập khung chat theo tài khoản mới (mục 5b).
        if snapshot.linked && !self.was_linked {
            if self.panel_window.as_ref().is_some_and(|w| w.has_chat()) {
                let next = chat_path(&ChatTarget::tab(self.panel.tab.chat().unwrap_or(ChatTab::Internal)));
                self.core.send(Command::ChatSession { next });
            } else if self.chat_boot_at.is_none() {
                // Vừa liên kết mà chưa có trang chat: mở sẵn ở nền để nghe được cuộc gọi.
                self.chat_boot_at = Some(Instant::now() + erp_assistant::call::CHAT_BOOT_DELAY);
            }
        }
        self.was_linked = snapshot.linked;
        let total = snapshot.badge_total;
        if let Some(bubble) = &self.bubble {
            bubble.set_unread(total as u64);
            // Cài đặt "luôn nằm trên" của biểu tượng nổi đổi: có hiệu lực ngay.
            bubble.set_topmost(snapshot.bubble_always_on_top);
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
        // "Thư mới" chỉ bấm được khi đã liên kết và người dùng có quyền Mail (trang chat đã báo `mail` qua `panel.mail`).
        self.tray_menus.compose_mail.set_enabled(snapshot.linked && self.panel.mail);
        self.tray_menus.pause.set_text(if snapshot.paused { "Báo lại thông báo" } else { "Tạm dừng báo 1 giờ" });
        self.tray_menus.autostart.set_checked(snapshot.autostart);
        // Hộp xác nhận chuyển tài khoản: các trang từ xa nhường chỗ; app KHÔNG tự đổi gì cho tới khi người dùng chọn.
        self.panel.modal = snapshot.switch_request.is_some();
        let view = self.chat_view(&snapshot);
        if let Some(window) = &self.panel_window {
            window.set_rail_logical(snapshot.rail_width);
            window.relayout(&self.panel, &view);
            if let Ok(value) = serde_json::to_value(&snapshot) {
                let maximized = window.mode() == WindowMode::Maximized;
                let mut payload = ui_payload(value, &self.panel, maximized, &view, window.case_ready(), APP_VERSION);
                if let (Some(icons), Some(object)) = (&self.brand_icons, payload.as_object_mut()) {
                    object.insert("brandIcons".into(), icons.clone());
                }
                if let Some(object) = payload.as_object_mut() {
                    object.insert("screenshotHotkeyStatus".into(), self.hotkey_status(&snapshot));
                    object.insert("splitView".into(), window.split_view(&self.panel, self.split_drag));
                }
                let json = payload.to_string();
                window.push(&json);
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
        };
        if focused != self.chat_focused {
            self.chat_focused = focused;
            self.core.send(Command::ChatFocus(focused));
        }
        // Khu Khách hàng đang hiện (khu được chọn, hoặc một khung khi đang chia) trong khung đang được chọn: tin của khách đang xem không toast trùng.
        let customers = match &self.panel_window {
            Some(window) => {
                let shown = self.panel.pane_shown(Tab::Customers, &view)
                    && ((self.panel.tab == Tab::Customers && !self.panel.split_shown()) || (self.panel.split_shown() && self.panel.split.panes.contains(&Tab::Customers)));
                window.is_visible() && shown && winsys::foreground_root() == window.hwnd()
            }
            None => false,
        };
        if customers != self.customers_focused {
            self.customers_focused = customers;
            self.core.send(Command::CustomersFocus(customers));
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

    /// Các trang từ xa đang có (đã tạo) có thể nhận tin `doc-drag`: chat, trang chi tiết của mọi cửa sổ công việc và trang xử lý của khung.
    fn drag_peers(&self) -> Vec<(DragPeer, &wry::WebView)> {
        let mut peers = Vec::new();
        if let Some(window) = &self.panel_window {
            if let Some(view) = window.chat_webview() {
                peers.push((DragPeer::Chat, view));
            }
            if let Some(view) = window.case_webview().filter(|_| window.case_ready()) {
                peers.push((DragPeer::Case, view));
            }
            // Khu Họp (chat trong phòng họp) nhận tệp kéo từ Tài liệu; khu Tài liệu chỉ là nguồn nên không nhận.
            if let Some(view) = window.tool_webview(Remote::Meet) {
                peers.push((DragPeer::Meet, view));
            }
        }
        peers.extend(self.work_drag_peers());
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

    /// Một trang báo đang kéo/thôi kéo tài liệu Workspace: chuyển cho MỌI trang khác (chat, chi tiết, trang xử lý; trang nguồn
    /// tự có dữ liệu kéo của chính nó). Cần khi WebView2 không đưa dữ liệu kéo qua ranh giới hai WebView riêng (hai trang, hai cửa sổ); nếu
    /// nó đưa qua được thì tin này chỉ thừa, vô hại. Tin tới trong handler `WebMessageReceived` trên luồng giao diện của app rồi đi qua
    /// `EventLoopProxy`: vòng lặp kéo thả (OLE `DoDragDrop`) chạy trong tiến trình trình duyệt của WebView2, không chặn vòng lặp của app.
    fn relay_doc_drag(&mut self, from: Remote, payload: Option<String>) {
        let peer = drag_peer_of(from);
        let Some(message) = self.doc_drag.update(peer, payload) else { return };
        self.post_doc_drag(Some(peer), &message);
    }

    /// Một trang/cửa sổ bị ẩn giữa lượt kéo: báo kết thúc cho mọi trang (khung ẩn: luôn; một cửa sổ công việc ẩn: chỉ khi nó là nguồn).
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

    fn start_anim(&mut self, anim: PanelAnim) {
        self.anim = Some(anim);
        self.step_anim();
    }

    /// Một khung hình: đặt chỗ + cỡ cửa sổ trong một lần gọi, rồi đặt lại vùng các WebView.
    fn step_anim(&mut self) {
        let Some(anim) = self.anim else { return };
        // Windows vừa thu nhỏ/phóng to cửa sổ giữa chừng (thanh tác vụ, Win+↑): bỏ hiệu ứng, không đặt cỡ lên cửa sổ đó.
        if self.panel_window.as_ref().is_some_and(|w| !w.mode().is_normal()) {
            self.cancel_anim();
            return;
        }
        let t = anim.start.elapsed().as_secs_f64() * 1000.0 / ANIM_MS as f64;
        if t >= 1.0 {
            self.finish_anim();
            return;
        }
        let rect = tween_rect(anim.from, anim.to, ease_out(t));
        let view = self.chat_view(&self.snapshot());
        self.placing = true;
        if let Some(window) = &self.panel_window {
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
        if let Some(window) = &self.panel_window {
            window.place_frame(anim.to);
            window.relayout(&self.panel, &view);
        }
        self.placing = false;
    }

    /// Bỏ hiệu ứng đang chạy (khung bị thu/ẩn): không đặt cỡ gì thêm.
    fn cancel_anim(&mut self) {
        self.anim = None;
    }

    // ------------------------------------------------------------ biểu tượng nổi

    fn create_bubble(&mut self) {
        let monitors = self.monitors();
        let settings = self.core.settings();
        let rect = restore(settings.bubble.as_ref(), &monitors).unwrap_or(Rect::new(100, 100, 56, 56));
        let scale = erp_assistant::geometry::monitor_at(&monitors, rect.center().0, rect.center().1).map(|m| m.scale).unwrap_or(1.0);
        match Bubble::create(self.proxy.clone(), rect, scale, settings.bubble_always_on_top) {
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
        let mut attempt = 0;
        loop {
            match PanelWindow::create(target, self.proxy.clone(), &self.base_url, &toast::data_dir()) {
                Ok(window) => {
                    self.panel_window = Some(window);
                    return true;
                }
                // Trình duyệt WebView2 của bản cũ (cờ khác, vừa tự cập nhật) chưa tắt hẳn: chờ chút rồi thử lại, không coi là thiếu WebView2.
                Err(error) if erp_assistant::call::env_mismatch(&error) && attempt < erp_assistant::call::ENV_RETRIES => {
                    attempt += 1;
                    log::warn(&format!("tạo khung: trình duyệt WebView2 cũ còn chạy với cờ khác, thử lại lần {attempt}"));
                    std::thread::sleep(erp_assistant::call::ENV_RETRY_GAP);
                }
                Err(error) => {
                    log::warn(&format!("không tạo được khung trợ lý: {error}"));
                    self.runtime = RuntimeState::Missing(error);
                    return false;
                }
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
        // Khu Tài liệu / Họp: tạo WebView của khu (lần đầu) và nới khung cho đủ chỗ.
        if let Some(tab) = effect.need_tool {
            let monitors = self.monitors();
            if let Some(window) = self.panel_window.as_mut() {
                if window.ensure_tool(tab) {
                    let rect = window.rect();
                    if let Some(monitor) = erp_assistant::geometry::monitor_at(&monitors, rect.center().0, rect.center().1) {
                        window.widen_for_tools(monitor.work);
                    }
                }
            }
        }
        // Chia khung: tạo WebView cho mọi khung chưa có (chat đã lo ở trên qua `need_chat`).
        for tab in effect.need_panes.iter().copied().filter(|tab| tab.is_tool() && Some(*tab) != effect.need_tool) {
            if let Some(window) = self.panel_window.as_mut() {
                window.ensure_tool(tab);
            }
        }
        if effect.save_split {
            self.core.send(Command::SetSplit(self.panel.split.clone()));
        }
        if effect.close_case {
            if let Some(window) = &mut self.panel_window {
                window.close_case();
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
                self.cancel_anim();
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
            // Trang chat đã mở sẵn ở nền từ trước: giờ khung mới hiện lần đầu thì mới tạo sẵn các khu.
            if std::mem::take(&mut self.prewarm_deferred) && self.prewarm_at.is_none() {
                self.prewarm_at = Some(Instant::now() + PREWARM_FIRST);
            }
        }
        if effect.hide {
            // Ẩn vào khay (nút Đóng, Alt+F4): app vẫn chạy. Ghi chỗ + cỡ: cửa sổ giữ chỗ cho lần sổ sau. Cửa sổ công việc riêng (mục 5k) là cửa
            // sổ độc lập, vẫn mở.
            self.cancel_anim();
            self.flush_size();
            // Khung ẩn giữa lúc đang kéo tài liệu: báo hết kéo cho các trang, không để chỉ báo "Thả để đính kèm" treo.
            self.end_doc_drag(None);
            if let Some(window) = &self.panel_window {
                log::info(&format!("khung: đóng, ẩn vào khay, app vẫn chạy (đang {}, vùng {})", window.mode().label(), rect_label(window.rect())));
                window.hide();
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
        // Đang đổ chuông / đang gọi: Đóng (X, Alt+F4, bấm biểu tượng) chỉ THU NHỎ xuống thanh tác vụ, không ẩn vào khay: cuộc gọi vẫn chạy trong trang
        // chat nên người dùng phải luôn thấy đường quay lại (ẩn hẳn thì tưởng đã cúp máy mà micro vẫn mở).
        if event == PanelEvent::Collapse && self.call.busy() {
            if let Some(window) = self.panel_window.as_ref().filter(|w| w.is_visible()) {
                log::info(&format!("khung: đóng khi {} → chỉ thu nhỏ (cuộc gọi vẫn tiếp tục)", self.call.phase().label()));
                window.minimize();
                self.hide_after_call = true;
                return;
            }
        }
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

    /// Kéo một khu từ thanh điều hướng vào vùng hiển thị: bắt đầu thì trang nội bộ phủ vùng hiển thị và vẽ vùng thả; con trỏ di chuyển thì
    /// đổi vùng đang trỏ; thả thì chia/thay khung (`crate::split`), thả ngoài vùng thì thôi.
    fn on_split_drag(&mut self, target: &EventLoopWindowTarget<UserEvent>, tab: Tab, phase: erp_assistant::ipc::DragPhase, at: (i32, i32)) {
        use erp_assistant::ipc::DragPhase;
        let Some(window) = &self.panel_window else { return };
        let hover = window.client_point(at).and_then(|(x, y)| erp_assistant::split::drop_zone(&window.drop_rects(), x, y));
        match phase {
            DragPhase::Start | DragPhase::Move => {
                let changed = window.set_dragging(true) || self.split_drag.map(|(_, h)| h) != Some(hover);
                self.split_drag = Some((tab, hover));
                if changed {
                    self.refresh();
                }
            }
            DragPhase::End | DragPhase::Cancel => {
                window.set_dragging(false);
                self.split_drag = None;
                // Vùng thả đánh số theo khung đang hiện; đổi sang chỉ số trong danh sách khung.
                let (_, visible) = window.pane_rects();
                let hover = hover.map(|(index, side)| (visible.get(index).copied().unwrap_or(index), side));
                match (phase, hover) {
                    (DragPhase::End, Some((index, side))) => {
                        log::info(&format!("chia khung: thả {tab:?} vào khung {index} ({side:?})"));
                        self.panel_event(target, PanelEvent::SplitDrop { tab, index, side });
                    }
                    _ => self.refresh(),
                }
            }
        }
    }

    /// Chuột trong vùng khách của khung (phần không có WebView, tức thanh kéo giữa hai khung): đổi con trỏ, kéo để đổi tỉ lệ hai khung kề.
    fn on_panel_cursor(&mut self, target: &EventLoopWindowTarget<UserEvent>, x: i32, y: i32) {
        self.panel_cursor = (x, y);
        let Some(window) = &self.panel_window else { return };
        if let Some(index) = self.splitter_drag {
            let (rects, visible) = window.pane_rects();
            let all = &self.panel.split.weights;
            let weights: Vec<f64> = visible.iter().map(|i| all.get(*i).copied().unwrap_or(1.0)).collect();
            let mins: Vec<f64> = visible.iter().map(|i| self.panel.split.panes.get(*i).map_or(erp_assistant::split::PANE_MIN_LOGICAL, |t| erp_assistant::split::min_logical(*t))).collect();
            if let Some(next) = erp_assistant::split::drag_weights(&rects, &weights, &mins, index, x, window.scale()) {
                // Chỉ hai khung kề thanh đổi: giữ tổng tỉ lệ của cặp trong danh sách đầy đủ.
                let (a, b) = (visible[index - 1], visible[index]);
                let pair = all[a] + all[b];
                let sub = next[index - 1] + next[index];
                let mut full = all.clone();
                if sub > 0.0 {
                    full[a] = pair * next[index - 1] / sub;
                    full[b] = pair * next[index] / sub;
                }
                self.panel_event(target, PanelEvent::SplitWeights { weights: full, commit: false });
            }
            return;
        }
        let hover = window.splitter_at(x, y).is_some();
        if hover != self.splitter_hover {
            self.splitter_hover = hover;
            window.set_cursor_resize(hover);
        }
    }

    fn on_panel_mouse(&mut self, target: &EventLoopWindowTarget<UserEvent>, pressed: bool) {
        let Some(window) = &self.panel_window else { return };
        if pressed {
            self.splitter_drag = window.splitter_at(self.panel_cursor.0, self.panel_cursor.1);
        } else if self.splitter_drag.take().is_some() {
            let weights = self.panel.split.weights.clone();
            self.panel_event(target, PanelEvent::SplitWeights { weights, commit: true });
        }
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
        let size = remember_panel(window.size(), window.rect(), &monitor, false);
        if self.core.settings().panel_sizes.get(&key) != Some(&size) {
            self.core.send(Command::SavePanelSize { key, size });
        }
    }

    /// Đi tới `to` bằng hiệu ứng ngắn (một `SetWindowPos` mỗi khung hình); Windows tắt hiệu ứng thì đặt thẳng. Chỉ ở trạng thái thường.
    fn animate_to(&mut self, from: Rect, to: Rect) {
        self.save_size_at = None;
        if winsys::animations_enabled() && from != to {
            self.start_anim(PanelAnim { from, to, start: Instant::now() });
        } else {
            self.place_panel(to);
        }
    }

    /// Mở trang xử lý khi khung đang nhỏ: nới ra đủ chỗ cho danh sách | nội dung (mục 4c). Không đụng vào khung đang phóng to, đang thu nhỏ
    /// hoặc đã đủ lớn.
    fn grow_for_case(&mut self) {
        self.finish_anim();
        let Some(window) = &self.panel_window else { return };
        if !window.is_visible() || !window.mode().is_normal() {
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
        if !window.is_visible() || !window.mode().is_normal() {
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
        let path = erp_assistant::menu::browser_path(self.panel.tab).to_owned();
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
            UiCommand::SetMailAlert(enabled) => app.send(Command::SetMailAlert(enabled)),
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
            // Trang Tài khoản của tôi (email cá nhân, đổi mật khẩu) trên trình duyệt; đường dẫn cố định, trang không chọn được.
            UiCommand::OpenAccount => {
                if let Some(url) = self.web("/account") {
                    toast::open_url(&url);
                }
            }
            // Nút Đóng (X): ẩn khung vào khay, app vẫn chạy (thoát hẳn chỉ ở menu "Thoát trợ lý").
            UiCommand::Collapse => self.panel_event(target, PanelEvent::Collapse),
            // Bấm chọn một tab của khung (kể cả tab đang chọn): đổi tab, rồi (theo cài đặt) thu nhỏ các cửa sổ chi tiết công việc/thông báo đang mở.
            // Kéo icon Tài liệu / Họp ra khỏi thanh điều hướng: tách thành CỬA SỔ RIÊNG (bấm lại là đưa cửa sổ đang mở lên; khu trong khung vẫn dùng được).
            // Chỉ khi người này có khu đó (trang chat đã báo).
            UiCommand::DetachTool(tab) => {
                let key = match tab {
                    Tab::Documents if self.panel.documents => Some(erp_assistant::workwin::DOCUMENTS_PAGE),
                    Tab::Meetings if self.panel.meetings => Some(erp_assistant::workwin::MEETINGS_PAGE),
                    // Lịch / Đơn từ: khoá cửa sổ là đường dẫn trang web nhúng (cửa sổ riêng nạp thẳng trang đó).
                    Tab::Calendar if self.panel.calendar => Some(erp_assistant::chat::CALENDAR_PAGE),
                    Tab::Requests if self.panel.requests => erp_assistant::chat::module_page(tab),
                    // Dự án / Quy trình / Mạng nội bộ / Văn thư: cả phân hệ web nhúng (có dải tab chuyển màn) trong cửa sổ riêng.
                    Tab::Projects if self.panel.projects => erp_assistant::chat::module_page(tab),
                    Tab::Procedures if self.panel.procedures => erp_assistant::chat::module_page(tab),
                    Tab::Social if self.panel.social => erp_assistant::chat::module_page(tab),
                    Tab::Correspondence if self.panel.correspondence => erp_assistant::chat::module_page(tab),
                    Tab::Crm if self.panel.crm => erp_assistant::chat::module_page(tab),
                    Tab::Finance if self.panel.finance => erp_assistant::chat::module_page(tab),
                    Tab::Inventory if self.panel.inventory => erp_assistant::chat::module_page(tab),
                    Tab::Maintenance if self.panel.maintenance => erp_assistant::chat::module_page(tab),
                    Tab::Reports if self.panel.reports => erp_assistant::chat::module_page(tab),
                    Tab::Mail if self.panel.mail => erp_assistant::chat::module_page(tab),
                    Tab::Customers if self.panel.customers => erp_assistant::chat::module_page(tab),
                    _ => None,
                };
                if let Some(key) = key {
                    self.open_page_window(target, key);
                }
            }
            // Nút "Tùy chọn nhận thông báo": trang tùy chọn trong cửa sổ riêng (bấm lại thì đưa cửa sổ đang mở lên, không mở trùng).
            UiCommand::OpenNoticePrefs => self.open_page_window(target, erp_assistant::chat::NOTICE_PREFS_PAGE),
            // Mục "Lịch sử hoạt động": trang nhật ký của chính người dùng trong cửa sổ riêng.
            UiCommand::OpenActivity => self.open_page_window(target, erp_assistant::chat::ACTIVITY_PAGE),
            UiCommand::Tab(tab) => {
                self.panel_event(target, PanelEvent::SelectTab(tab));
                self.minimize_work_windows_on_tab_switch(tab);
            }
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
            UiCommand::SetWorkWindowsOnTabSwitch(value) => self.core.send(Command::SetWorkWindowsOnTabSwitch(value)),
            UiCommand::SetWorkWindowsForTab(tab, value) => self.core.send(Command::SetWorkWindowsForTab(tab, value)),
            UiCommand::SetNav { order, hidden } => self.core.send(Command::SetNav { order, hidden }),
            UiCommand::SetBubbleAlwaysOnTop(enabled) => self.core.send(Command::SetBubbleAlwaysOnTop(enabled)),
            // Kéo mép phải thanh điều hướng: dàn lại khung ngay theo bề rộng mới; thả chuột thì lưu cài đặt.
            UiCommand::RailLook { icon, font } => self.core.send(Command::SetRailLook { icon, font }),
            UiCommand::RailWidth { width, commit } => {
                let view = self.chat_view(&self.snapshot());
                if let Some(window) = &self.panel_window {
                    if window.set_rail_logical(f64::from(width)) {
                        window.relayout(&self.panel, &view);
                    }
                }
                if commit {
                    self.core.send(Command::SetRailWidth(f64::from(width)));
                }
            }
            UiCommand::ConfirmSwitch(accept) => self.core.send(Command::ConfirmSwitch(accept)),
            UiCommand::Search(category, query) => self.core.send(Command::Search(category, query)),
            // Bấm phải một mục ở thanh điều hướng: menu chuột phải (Mở, Mở trên trình duyệt, Đánh dấu đã đọc).
            UiCommand::NavMenu { tab, at } => self.open_nav_menu(target, tab, at),
            // Chỉ có nghĩa với trang menu (đi qua `on_menu_ui`).
            UiCommand::MenuPick(_) | UiCommand::MenuClose => {}
            UiCommand::SetScreenshotHotkey { combo, enabled } => self.set_screenshot_hotkey(combo, enabled),
            UiCommand::HotkeyCapture(active) => self.set_hotkey_capture(active),
            UiCommand::Screenshot => self.start_screenshot(None),
            UiCommand::SplitDrag { tab, phase, at } => self.on_split_drag(target, tab, phase, at),
            UiCommand::SplitClose(index) => self.panel_event(target, PanelEvent::SplitClose(index)),
            UiCommand::SplitPreset(preset) => {
                let settings = self.core.settings();
                let candidates = erp_assistant::nav::resolve(&settings.nav_order, &settings.nav_hidden).order;
                self.panel_event(target, PanelEvent::SplitPreset { preset, candidates });
            }
            UiCommand::SplitWeights { weights, commit } => {
                let weights = weights.iter().map(|w| f64::from(*w) / 10_000.0).collect();
                self.panel_event(target, PanelEvent::SplitWeights { weights, commit });
            }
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
                // Trang chi tiết công việc mở ở cửa sổ làm việc lớn (từ thông báo) kéo một tài liệu: chuyển cho chat.
                Some(BridgeMessage::DocDrag { payload }) => self.relay_doc_drag(Remote::Case, payload),
                Some(BridgeMessage::Log { level, message }) => self.page_log(Remote::Case, level, &message),
                Some(BridgeMessage::Screenshot { id }) => self.start_screenshot(Some(super::shot::ShotOrigin { remote: Remote::Case, id })),
                Some(BridgeMessage::OpenInWindow { .. }) => log::warn("bỏ tin open-in-window: không phải từ cửa sổ chi tiết"),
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

    /// Tin/việc của khu Tài liệu hoặc Họp trong khung (trang do app tự dựng): "Vào họp" mở cửa sổ họp riêng, liên kết ngoài ra trình duyệt, tệp xem/tải
    /// ngay trong trang; các tin khác (`ready`, `session-expired`...) chỉ ghi nhận.
    fn on_tool_remote(&mut self, target: &EventLoopWindowTarget<UserEvent>, kind: Remote, request: RemoteRequest) {
        let view = self.panel_window.as_ref().and_then(|window| window.tool_webview(kind));
        match request {
            RemoteRequest::Message(json) => match parse_bridge(&json) {
                // Lịch / Đơn từ là trang web: hết phiên thì cùng đường xin phiên mới của khung chat (xong thì nạp lại hai trang, `reload_web_tools`).
                Some(BridgeMessage::SessionExpired) if kind.is_web_tool() => self.on_tool_session_expired(),
                Some(BridgeMessage::Meeting { code }) => self.open_meeting(target, &code),
                Some(message @ BridgeMessage::OpenExternal(_)) => self.core.send(Command::Bridge(message)),
                // Kéo một tệp Kho NAS ra khỏi Explorer: chuyển cho chat, họp, chat công việc để thả vào ô soạn.
                Some(BridgeMessage::DocDrag { payload }) => self.relay_doc_drag(kind, payload),
                Some(BridgeMessage::Log { level, message }) => self.page_log(kind, level, &message),
                Some(BridgeMessage::Screenshot { id }) => self.start_screenshot(Some(super::shot::ShotOrigin { remote: kind, id })),
                // Khu Khách hàng báo hội thoại khách đang mở (chỉ tab Chat nội bộ có nghĩa): không toast trùng tin của khách đó, nạp lại thì mở lại đúng chỗ.
                Some(BridgeMessage::Active { target, visible }) if kind == Remote::Customers => {
                    let conversation = if target.tab == ChatTab::Internal { target.conversation } else { None };
                    self.customers_conversation = conversation.clone();
                    self.core.send(Command::CustomersActive { conversation, visible });
                }
                _ => {}
            },
            RemoteRequest::Popup(url) => {
                if let Some(view) = view {
                    webview::popup_in_page(view, &url);
                }
            }
            RemoteRequest::Download(url) => {
                if let Some(view) = view {
                    webview::download_in_page(view, &url);
                }
            }
            RemoteRequest::External(url) => self.open_external(url),
            RemoteRequest::Meeting(code) => self.open_meeting(target, &code),
            RemoteRequest::SessionExpired => {
                if kind.is_web_tool() {
                    self.on_tool_session_expired();
                }
            }
        }
    }

    /// Trang web nhúng của khu Lịch / Đơn từ bị đẩy ra màn đăng nhập (hết phiên): xin phiên mới như khung chat; khung chat báo sẵn sàng thì nạp lại hai trang.
    fn on_tool_session_expired(&mut self) {
        if let Some(window) = &mut self.panel_window {
            window.mark_chat_loading();
        }
        self.core.send(Command::Bridge(BridgeMessage::SessionExpired));
        self.refresh();
    }

    fn on_remote(&mut self, target: &EventLoopWindowTarget<UserEvent>, kind: Remote, request: RemoteRequest) {
        if kind == Remote::Meeting {
            self.on_meeting_remote(target, request);
            return;
        }
        if kind == Remote::Case {
            self.on_case(target, request);
            return;
        }
        if let Remote::Work(serial) | Remote::Page(serial) = kind {
            self.on_work_remote(target, kind, serial, request);
            return;
        }
        if matches!(kind, Remote::Docs | Remote::Meet) || kind.is_web_tool() {
            self.on_tool_remote(target, kind, request);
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
                        self.chat_retry_at = None;
                        self.chat_retry_attempt = 0;
                        let mut just_ready = false;
                        if let Some(window) = &mut self.panel_window {
                            if !window.chat_ready() {
                                window.mark_chat_ready();
                                just_ready = true;
                            }
                        }
                        // Khung vừa đăng nhập lại: cửa sổ họp và cửa sổ công việc/thông báo đang chờ phiên (chung cookie) nạp lại; trang chat
                        // mới sẵn sàng được báo công việc nào đang có cửa sổ riêng (biểu tượng ở dòng cuộc chat).
                        if just_ready {
                            if let Some(window) = &self.panel_window {
                                window.reload_web_tools(self.customers_conversation.as_deref());
                            }
                            self.reload_waiting_meeting();
                            self.reload_waiting_works();
                            self.push_work_windows();
                            // Khung đã đăng nhập xong: tạo sẵn các khu ở nền (khu theo quyền do script chèn báo sau đó, nên mỗi bước kiểm lại).
                            // Trang chat chỉ vừa được mở sẵn ở nền (khung chưa hiện lần nào): hoãn tới lần khung hiện đầu tiên.
                            if self.panel.visible || self.panel_placed {
                                self.prewarm_at = Some(Instant::now() + PREWARM_FIRST);
                            } else {
                                self.prewarm_deferred = true;
                            }
                            log::info("khung chat: trang chat sẵn sàng (nhận được cuộc gọi đến)");
                        }
                    }
                    // Trang chat báo tenant có phân hệ Trợ lý hay không: hiện/ẩn tab Trợ lý AI (mất quyền khi đang ở tab đó thì về Chat nội bộ).
                    BridgeMessage::Assistant { available, name } => {
                        let available = *available;
                        self.panel.assistant = available;
                        self.panel.assistant_name = name.clone();
                        if !available && self.panel.tab == Tab::Assistant {
                            self.panel_event(target, PanelEvent::SelectTab(Tab::Internal));
                        }
                        self.refresh();
                        return;
                    }
                    // Báo người này có phân hệ Tài liệu hay không: hiện/ẩn khu "Tài liệu" (đang ở khu đó mà mất quyền thì về Chat nội bộ).
                    BridgeMessage::Documents { available } => {
                        let available = *available;
                        self.panel.documents = available;
                        if !available && self.panel.tab == Tab::Documents {
                            self.panel_event(target, PanelEvent::SelectTab(Tab::Internal));
                        }
                        self.refresh();
                        return;
                    }
                    // Họp bằng link dùng được hay không: hiện/ẩn khu "Họp".
                    BridgeMessage::Meetings { available } => {
                        let available = *available;
                        self.panel.meetings = available;
                        if !available && self.panel.tab == Tab::Meetings {
                            self.panel_event(target, PanelEvent::SelectTab(Tab::Internal));
                        }
                        self.refresh();
                        return;
                    }
                    // Người này có Lịch biểu / phân hệ Nhân sự hay không: hiện/ẩn khu "Lịch" / "Đơn từ" (mất quyền khi đang ở khu đó thì về Chat nội bộ).
                    BridgeMessage::Calendar { available } => {
                        let available = *available;
                        self.panel.calendar = available;
                        if !available && self.panel.tab == Tab::Calendar {
                            self.panel_event(target, PanelEvent::SelectTab(Tab::Internal));
                        }
                        self.refresh();
                        return;
                    }
                    // Dự án & Công việc / Quy trình / Mạng nội bộ / Văn thư: người này có phân hệ hay không (mất quyền khi đang ở khu đó thì về Chat nội bộ).
                    BridgeMessage::Module { tab, available } => {
                        let (tab, available) = (*tab, *available);
                        match tab {
                            Tab::Projects => self.panel.projects = available,
                            Tab::Procedures => self.panel.procedures = available,
                            Tab::Correspondence => self.panel.correspondence = available,
                            Tab::Crm => self.panel.crm = available,
                            Tab::Finance => self.panel.finance = available,
                            Tab::Inventory => self.panel.inventory = available,
                            Tab::Maintenance => self.panel.maintenance = available,
                            Tab::Reports => self.panel.reports = available,
                            Tab::Mail => self.panel.mail = available,
                            Tab::Customers => self.panel.customers = available,
                            _ => self.panel.social = available,
                        }
                        if !available && self.panel.tab == tab {
                            self.panel_event(target, PanelEvent::SelectTab(Tab::Internal));
                        }
                        self.refresh();
                        return;
                    }
                    // Số hội thoại khách có tin chưa đọc (huy hiệu khu Khách hàng ở thanh điều hướng; không cộng vào biểu tượng nổi).
                    BridgeMessage::CustomersUnread { count } => {
                        if self.panel.customers_unread != *count {
                            self.panel.customers_unread = *count;
                            self.refresh();
                        }
                        return;
                    }
                    // Icon phân hệ của web (đã lọc): đổi thì vẽ lại thanh điều hướng.
                    BridgeMessage::BrandIcons(icons) => {
                        if self.brand_icons.as_ref() != Some(icons) {
                            self.brand_icons = Some(icons.clone());
                            self.refresh();
                        }
                        return;
                    }
                    BridgeMessage::Requests { available } => {
                        let available = *available;
                        self.panel.requests = available;
                        if !available && self.panel.tab == Tab::Requests {
                            self.panel_event(target, PanelEvent::SelectTab(Tab::Internal));
                        }
                        self.refresh();
                        return;
                    }
                    // Cuộc gọi trong trang chat: đổ chuông thì hiện khung ĐÚNG Ở TRANG CHAT (trang tự vẽ hộp thoại Nhận/Từ chối), kể cả khi đang thu nhỏ,
                    // ẩn vào khay hay đang ở khu khác; nổi trên cùng tới khi hết chuông. Khung là cửa sổ thường nên đang gọi cũng không tự thu khi bấm
                    // sang ứng dụng khác (`on_call_change`).
                    BridgeMessage::Call { state, .. } => {
                        let state = *state;
                        self.note_call(Remote::Chat, state);
                        let change = self.call.observe(state);
                        self.on_call_change(target, change);
                        return;
                    }
                    // Trang xin mở cuộc họp trong CỬA SỔ HỌP RIÊNG (lựa chọn "Mở cửa sổ riêng"; mặc định web vào họp ngay trong khung).
                    BridgeMessage::Meeting { code } => {
                        let code = code.clone();
                        self.open_meeting(target, &code);
                        return;
                    }
                    // Nút cắt ảnh ở ô soạn tin: lớp cắt màn hình của app (không hộp chọn màn hình của `getDisplayMedia`); ảnh gửi lại trang chat.
                    BridgeMessage::Screenshot { id } => {
                        let id = id.clone();
                        self.start_screenshot(Some(super::shot::ShotOrigin { remote: Remote::Chat, id }));
                        return;
                    }
                    // Người dùng bấm "Xem chi tiết công việc": cửa sổ RIÊNG của công việc đó (mở hoặc đưa lên). Khung chat không đổi cỡ.
                    // `null` (bản trang cũ báo bỏ chọn) bỏ qua: cửa sổ công việc tự đóng bằng nút của nó.
                    BridgeMessage::WorkDetail { work_item_id } => {
                        if let Some(id) = work_item_id.clone() {
                            self.open_work_window(target, &id);
                        }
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
        } else if id == *t.compose_mail.id() {
            self.open_page_window(target, erp_assistant::chat::MAIL_COMPOSE_PATH);
        } else if id == *t.screenshot.id() {
            self.start_screenshot(None);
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

    /// Dựng biểu tượng khay. Lỗi (Explorer chưa sẵn sàng lúc đăng nhập, phiên từ xa...) KHÔNG làm app thoát: ghi nhật ký rồi thử lại sau
    /// `TRAY_RETRY_GAP`, tối đa `TRAY_RETRY_MAX` lần; biểu tượng nổi và thông báo vẫn chạy trong lúc đó.
    fn create_tray(&mut self) {
        self.tray_retry_at = None;
        self.tray_attempts += 1;
        let built = TrayIconBuilder::new()
            .with_menu(Box::new(self.tray_menu.clone()))
            .with_menu_on_left_click(false)
            .with_tooltip("SVN ERP · trợ lý")
            .with_icon(tray_icon_image(false))
            .build();
        match built {
            Ok(tray) => {
                if self.tray_attempts > 1 {
                    log::info(&format!("khay: dựng được biểu tượng ở lần thử {}", self.tray_attempts));
                }
                self.tray = Some(tray);
                self.dot = false;
            }
            Err(error) => {
                log::warn(&format!("khay: không dựng được biểu tượng (lần {}): {error}", self.tray_attempts));
                if self.tray_attempts < TRAY_RETRY_MAX {
                    self.tray_retry_at = Some(Instant::now() + TRAY_RETRY_GAP);
                }
            }
        }
    }

    fn next_deadline(&self) -> Option<Instant> {
        if self.anim.is_some() {
            return Some(Instant::now() + ANIM_FRAME);
        }
        let chat = self.panel_window.as_ref().and_then(|w| w.chat_deadline);
        let case = self.panel_window.as_ref().and_then(|w| w.case_deadline);
        [
            self.tray_retry_at,
            self.save_size_at,
            self.prewarm_at,
            self.keep_visible_at,
            chat,
            case,
            self.layout_deadline(),
            self.meeting_deadline(),
            self.work_deadline(),
            self.raise.map(|(_, _, at)| at),
            self.shot_deadline,
            self.chat_boot_at,
            self.chat_retry_at,
        ]
        .into_iter()
        .flatten()
        .min()
    }

    /// Tạo sẵn MỘT khu (WebView + nạp trang, ở nền, không hiện) rồi hẹn bước kế. Chỉ các khu người dùng CÓ (đã được báo quyền), theo thứ tự thanh điều hướng, tối đa
    /// `PREWARM_MAX` khu đã tạo. Chưa liên kết / chưa có WebView2 / khung chat chưa sẵn sàng thì thôi (lần sẵn sàng sau sẽ hẹn lại).
    fn prewarm_step(&mut self) {
        self.prewarm_at = None;
        if !self.core.is_linked() || !matches!(self.runtime, erp_assistant::system::RuntimeState::Ready(_)) {
            return;
        }
        // Đang đổ chuông / đang gọi: không tạo WebView mới (tốn CPU lúc đó làm tiếng giật trên máy yếu); để sau.
        if self.call.busy() {
            self.prewarm_at = Some(Instant::now() + PREWARM_DURING_CALL);
            return;
        }
        let snapshot = self.snapshot();
        let order: Vec<Tab> = snapshot.nav_order.iter().filter_map(|key| Tab::parse(key)).collect();
        let visible = self.panel_window.as_ref().is_some_and(|w| w.is_visible());
        let Some(window) = self.panel_window.as_mut() else { return };
        let Some(tab) = erp_assistant::panel::next_prewarm(&order, &self.panel, |tab| window.has_tool(tab), PREWARM_MAX) else { return };
        if window.ensure_tool(tab) {
            log::info(&format!("khung: tạo sẵn khu {tab:?} ở nền"));
            // Khu vừa tạo không phải khu đang chọn thì phải ẩn ngay (dàn lại), kẻo chồng lên khu đang xem.
            self.refresh();
        }
        let gap = if visible { PREWARM_VISIBLE_GAP } else { PREWARM_HIDDEN_GAP };
        self.prewarm_at = Some(Instant::now() + gap);
    }

    fn on_timers(&mut self, target: &EventLoopWindowTarget<UserEvent>) {
        self.step_anim();
        if self.tray_retry_at.is_some_and(|at| at <= Instant::now()) {
            self.create_tray();
        }
        self.layout_timers();
        self.meeting_timers();
        self.work_timers();
        self.raise_timer();
        self.shot_deadline_passed();
        let now = Instant::now();
        if self.panel_window.as_ref().and_then(|w| w.case_deadline).is_some_and(|at| at <= now) {
            self.case_failed(target);
        }
        let now = Instant::now();
        if self.save_size_at.is_some_and(|at| at <= now) {
            self.flush_size();
        }
        if self.prewarm_at.is_some_and(|at| at <= now) {
            self.prewarm_step();
        }
        if self.chat_boot_at.is_some_and(|at| at <= now) {
            self.chat_boot_step(target);
        }
        if self.chat_retry_at.is_some_and(|at| at <= now) {
            self.chat_retry_step();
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
            // Trang chat là nơi nhận cuộc gọi đến: tự thử lại, không chờ người dùng bấm "Thử lại".
            self.schedule_chat_retry();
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
        // Thu nhỏ xuống thanh tác vụ: vùng khách cỡ 0, không dàn lại gì; mở lại thì có lần
        // Resized nữa với cỡ thật. Hiệu ứng đang chạy mà hệ điều hành đổi trạng thái giữa chừng thì bỏ hiệu ứng (không đặt cỡ lên cửa sổ đó).
        if !mode.is_normal() && self.anim.is_some() {
            self.cancel_anim();
        }
        if mode == WindowMode::Minimized {
            return;
        }
        // Khung hình của hiệu ứng nới/thu: app tự đặt vùng các WebView ở từng khung hình.
        if self.anim.is_some() {
            return;
        }
        // Cỡ do chính app vừa đặt (nới cho trang xử lý...) thì không phải người dùng kéo: không ghi nhớ. Giữ
        // mốc tới khi hết hạn (một lần đặt có thể sinh vài sự kiện Resized cùng cỡ); cỡ khác là người dùng kéo → bỏ mốc.
        let current = self.panel_window.as_ref().map(|w| w.size());
        let ours = match (self.expected_size, current) {
            (Some((expected, until)), Some(now_size)) => expected == now_size && Instant::now() <= until,
            _ => false,
        };
        if !ours {
            self.expected_size = None;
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
    // Một nhóm trên thanh tác vụ cho khung và các cửa sổ công việc/họp (cùng ID với shortcut Start Menu).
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
    // Phím tắt cắt màn hình đăng ký cho LUỒNG giao diện (`RegisterHotKey` không cửa sổ): `WM_HOTKEY` tới hàng đợi của luồng, tao không chuyển cho cửa sổ nào,
    // nên bắt ở `msg_hook` trước khi tao xử lý thông điệp.
    let mut builder = EventLoopBuilder::<UserEvent>::with_user_event();
    builder.with_msg_hook(super::shot::on_thread_message);
    let event_loop = builder.build();
    let proxy = event_loop.create_proxy();
    super::shot::set_hotkey_proxy(proxy.clone());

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
    let core_layout = core.settings().windows;

    let tray_menu = Menu::new();
    let tray_menus = TrayMenus {
        show: MenuItem::new("Hiện trợ lý", true, None),
        screenshot: MenuItem::new("Cắt màn hình", true, None),
        pause: MenuItem::new("Tạm dừng báo 1 giờ", false, None),
        compose_mail: MenuItem::new("Thư mới", false, None),
        autostart: CheckMenuItem::new("Tự chạy khi bật máy", true, true, None),
        shortcut: MenuItem::new("Tạo lại shortcut ngoài Desktop", true, None),
        uninstall: MenuItem::new("Gỡ cài đặt…", true, None),
        quit: MenuItem::new("Thoát trợ lý", true, None),
    };
    tray_menu
        .append_items(&[
            &tray_menus.show,
            &tray_menus.compose_mail,
            &tray_menus.screenshot,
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
    // Bố cục chia khung đã lưu (làm sạch lại; khu người dùng không có thì không hiện cho tới khi trang chat báo quyền).
    panel.split = core.settings().split;
    panel.split.sanitize(|_| true);
    let app = App {
        core,
        base_url,
        proxy: proxy.clone(),
        icon_path,
        tray: None,
        tray_retry_at: None,
        tray_attempts: 0,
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
        brand_icons: None,
        shake: ShakeGate::default(),
        last_quiet_seq: 0,
        chat_focused: false,
        customers_focused: false,
        customers_conversation: None,
        chat_error: None,
        save_size_at: None,
        prewarm_at: None,
        keep_visible_at: None,
        placing: false,
        expected_size: None,
        anim: None,
        doc_drag: DocDrag::default(),
        hook: HWINEVENTHOOK::default(),
        layout: core_layout,
        layout_save_at: None,
        grew_for_case: None,
        panel_placed: false,
        menu: None,
        meeting: None,
        meeting_dying: Vec::new(),
        meeting_probe: erp_assistant::meeting::Probe::default(),
        meeting_probe_deadline: None,
        chat_calls: Vec::new(),
        call: erp_assistant::call::CallWatch::default(),
        chat_boot_at: None,
        chat_retry_at: None,
        chat_retry_attempt: 0,
        last_wake: None,
        prewarm_deferred: false,
        hide_after_call: false,
        raise: None,
        works: Vec::new(),
        work_serial: 0,
        work_dying: Vec::new(),
        nas_pending: None,
        hotkey: shot_glue::HotkeyState::default(),
        shot: None,
        shot_pending: None,
        shot_deadline: None,
        split_drag: None,
        splitter_drag: None,
        panel_cursor: (0, 0),
        splitter_hover: false,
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
                state.create_tray();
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
                // Mở bằng `svnerp-assistant://meet?code=<mã>` (nút "Mở trong trợ lý" của trang họp): cửa sổ họp riêng.
                if let (StartupAction::Meeting { code }, false) = (&action, silent) {
                    state.open_meeting(target, code);
                }
                // Mở sẵn trang chat ở nền (đã liên kết): cuộc gọi đến đổ chuông ở trợ lý ngay cả khi người dùng chưa mở khu chat lần nào.
                state.chat_boot_at = Some(Instant::now() + erp_assistant::call::CHAT_BOOT_DELAY);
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
                if state.is_shot_window(window_id) {
                    state.on_shot_window(event);
                    return;
                }
                if state.meeting_of_window(window_id) {
                    state.on_meeting_window(event);
                    return;
                }
                if let Some(serial) = state.work_of_window(window_id) {
                    state.on_work_window(serial, event);
                    return;
                }
                if !is_panel {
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
                    WindowEvent::CursorMoved { position, .. } => state.on_panel_cursor(target, position.x.round() as i32, position.y.round() as i32),
                    WindowEvent::MouseInput { state: button_state, button: tao::event::MouseButton::Left, .. } => {
                        state.on_panel_mouse(target, button_state == tao::event::ElementState::Pressed)
                    }
                    WindowEvent::Focused(focused) => {
                        state.update_chat_focus();
                        state.lift_foreign_when_pinned();
                        if focused {
                            state.hide_settled_menu();
                        }
                    }
                    _ => {}
                }
            }
            Event::UserEvent(user) => match user {
                UserEvent::Changed => state.refresh(),
                UserEvent::ShowPanel(tab) => state.panel_event(target, PanelEvent::Show(tab)),
                UserEvent::OpenChat(chat_target) => state.panel_event(target, PanelEvent::OpenChat(chat_target)),
                UserEvent::MenuUi(command) => state.on_menu_ui(target, command, control_flow),
                UserEvent::MeetingUi(command) => state.on_meeting_ui(command),
                UserEvent::WorkUi(serial, command) => state.on_work_ui(serial, command),
                UserEvent::MeetingBusy { token, busy } => state.on_meeting_busy(token, busy),
                UserEvent::MeetingFullscreen(on) => state.on_meeting_fullscreen(on),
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
                UserEvent::Bubble(BubbleEvent::Resumed) => {
                    state.core.send(Command::Reconnect { force: true });
                    // Socket của trang chat (nơi nhận cuộc gọi) sau khi máy ngủ thường "treo" tới ~45 giây: bảo trang nối lại ngay.
                    state.wake_chat(erp_assistant::call::WakeReason::Resume);
                }
                UserEvent::NetworkChanged => {
                    state.core.send(Command::Reconnect { force: false });
                    state.wake_chat(erp_assistant::call::WakeReason::Network);
                }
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
                // Thông báo/toast/liên kết ERP đã định tuyến thành TRANG xử lý: mỗi bản ghi một CỬA SỔ RIÊNG (mục 6), không nhúng trong khung chính.
                UserEvent::OpenCase(path) => state.open_page_window(target, &path),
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
                    let mut loaded = false;
                    if let Some(window) = &mut state.panel_window {
                        if window.has_chat() {
                            window.chat_load(url.expose());
                            loaded = true;
                        }
                    }
                    drop(url);
                    // Trang chat nạp lại từ đầu: cuộc gọi của trang cũ (nếu có) đã mất, trang mới tự báo lại.
                    if loaded {
                        state.reset_call(target);
                    }
                    state.refresh();
                }
                UserEvent::ChatReset => {
                    if let Some(window) = &mut state.panel_window {
                        window.chat_reset();
                    }
                    // Tài khoản đổi/gỡ: quên hội thoại khách đang mở của tài khoản cũ (khu Khách hàng tạo lại từ đầu).
                    state.customers_conversation = None;
                    state.reset_call(target);
                    state.chat_retry_at = None;
                    state.chat_retry_attempt = 0;
                    state.reset_meeting();
                    // Tài khoản đổi/gỡ: đóng cửa sổ công việc của tài khoản cũ.
                    state.reset_works();
                    state.chat_error = None;
                    state.refresh();
                }
                UserEvent::ChatError(message) => {
                    let ready = state.panel_window.as_ref().is_some_and(|w| w.chat_ready());
                    if !ready {
                        state.chat_error = Some(message);
                        // Không xin được phiên cho trang chat (mất mạng lúc bật máy...): tự thử lại để không lỡ cuộc gọi.
                        state.schedule_chat_retry();
                        state.refresh();
                    }
                }
                // Lượt tải của mọi WebView từ xa: hỏi nơi lưu lần lượt (Deferral của WebView2), gộp cả loạt thành một thông báo.
                UserEvent::DownloadPrompt => {
                    if let Some(summary) = downloads::process() {
                        toast::downloaded(state.icon_path.as_deref(), &summary);
                    }
                }
                UserEvent::Downloaded(path, ok) => {
                    if let Some(summary) = downloads::finished(path, ok) {
                        toast::downloaded(state.icon_path.as_deref(), &summary);
                    }
                }
                UserEvent::RuntimeInstalled(result) => {
                    state.runtime = match result {
                        Ok(version) => RuntimeState::Ready(version),
                        Err(reason) => {
                            log::warn(&format!("không cài được WebView2 Runtime: {reason}"));
                            RuntimeState::Missing(reason)
                        }
                    };
                    // Vừa có WebView2: mở sẵn trang chat ở nền như lúc app chạy.
                    if matches!(state.runtime, RuntimeState::Ready(_)) && state.chat_boot_at.is_none() {
                        state.chat_boot_at = Some(Instant::now() + erp_assistant::call::CHAT_BOOT_DELAY);
                    }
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
                UserEvent::Hotkey => state.start_screenshot(None),
                UserEvent::ShotCaptured(captured) => state.on_shot_captured(target, *captured),
                UserEvent::ShotUi(command) => state.on_shot_ui(command),
                UserEvent::ShotAction(action, crop, png) => state.on_shot_action(action, crop, png),
                UserEvent::Exit => *control_flow = ControlFlow::Exit,
            },
            _ => {}
        }
        if *control_flow == ControlFlow::Exit {
            if let Some(mut state) = app.take() {
                state.flush_size();
                if state.layout_save_at.is_some() {
                    state.save_layout();
                }
                state.meeting = None;
                state.meeting_dying.clear();
                state.works.clear();
                state.work_dying.clear();
                state.menu = None;
                state.shot = None;
                state.shot_pending = None;
                super::shot::unregister_hotkey();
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

