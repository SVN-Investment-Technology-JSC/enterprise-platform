//! Nối cửa sổ công việc riêng (`workwin.rs`, mục 5k) vào vòng lặp chính: mở / đưa lên / đóng cửa sổ của từng công việc, giới hạn số cửa sổ,
//! nhớ chỗ/cỡ, hết phiên thì nạp lại, báo cho trang chat biết công việc nào đang có cửa sổ (biểu tượng ở dòng cuộc chat sáng/tắt). Tách khỏi
//! `tray.rs` như `tray_meeting.rs`; quyết định thuần nằm ở `erp_assistant::workwin`.
//!
//! Luồng: trang chat của khung gửi `{type:'work-detail', workItemId}` khi người dùng bấm "Xem chi tiết công việc" → `open_work_window`.
//! KHÔNG đổi cỡ khung chat. Công việc mở từ THÔNG BÁO (chuông, toast, liên kết ERP) vẫn đi `route.rs` → trang xử lý nhúng trong cửa sổ làm việc
//! của khung (mục 6), không qua đây.

use std::time::{Duration, Instant};

use erp_assistant::chat::{chat_path, detail_path, parse_bridge, visibility_message, BridgeMessage, ChatTab, ChatTarget, DragPeer};
use erp_assistant::engine::Command;
use erp_assistant::geometry::monitor_at;
use erp_assistant::ipc::UiCommand;
use erp_assistant::log;
use erp_assistant::winctl::{zoom_to_remember, ModeChange, WindowMode, ZoomAction};
use erp_assistant::workwin::{self, DetailState, OpenPlan};
use erp_assistant::zorder::{self, Raise};
use windows::Win32::Foundation::HWND;
use tao::event::WindowEvent;
use tao::event_loop::EventLoopWindowTarget;
use tao::window::WindowId;

use super::App;
use crate::platform::workwin::{Move, WorkWindow};
use crate::platform::{webview, winsys, Remote, RemoteRequest, UserEvent};

impl App {
    /// Số hiệu cửa sổ công việc của một cửa sổ Windows (nếu là cửa sổ công việc đang mở).
    pub(super) fn work_of_window(&self, id: WindowId) -> Option<u32> {
        self.works.iter().find(|window| window.id() == id).map(|window| window.serial)
    }

    pub(super) fn work_index(&self, serial: u32) -> Option<usize> {
        self.works.iter().position(|window| window.serial == serial)
    }

    /// Đưa cửa sổ top-level `hwnd` lên trước và chọn nó (khôi phục nếu đang thu nhỏ), rồi kiểm lại vài lần (`zorder::raise_step`): khung chính hoặc
    /// WebView2 vừa nhận chuột có thể giành lại foreground ngay sau lần gọi đầu, làm cửa sổ vừa mở/đưa lên vẫn nằm dưới.
    pub(super) fn front(&mut self, hwnd: HWND) {
        winsys::bring_to_front(hwnd);
        self.raise = Some((hwnd.0 as isize, 0, Instant::now() + Duration::from_millis(zorder::RETRY_MS)));
    }

    pub(super) fn raise_timer(&mut self) {
        let Some((target, attempts, at)) = self.raise else { return };
        if at > Instant::now() {
            return;
        }
        let foreground = Some(winsys::foreground_root().0 as isize);
        match zorder::raise_step(foreground, target, attempts) {
            Raise::Done | Raise::GiveUp => self.raise = None,
            Raise::Retry => {
                winsys::bring_to_front(HWND(target as *mut _));
                self.raise = Some((target, attempts + 1, Instant::now() + Duration::from_millis(zorder::RETRY_MS)));
            }
        }
    }

    /// Khoá (đường dẫn trang) của các cửa sổ đang mở, theo thứ tự dùng lâu nhất trước.
    fn work_keys(&self) -> Vec<String> {
        self.works.iter().map(|window| window.key.clone()).collect()
    }

    /// Các CÔNG VIỆC đang có cửa sổ chi tiết (cho tin `work-windows` gửi trang chat).
    fn work_ids(&self) -> Vec<String> {
        self.works.iter().filter_map(|window| window.work_item_id.clone()).collect()
    }

    /// Mở cửa sổ riêng của công việc `raw_id` (nút "Xem chi tiết công việc" của trang chat): tạo mới, hoặc đưa lên nếu đã mở (không mở trùng).
    pub(super) fn open_work_window(&mut self, target: &EventLoopWindowTarget<UserEvent>, raw_id: &str) {
        if !workwin::valid_id(raw_id) {
            log::warn("bỏ qua yêu cầu mở cửa sổ công việc có id không hợp lệ");
            return;
        }
        self.open_keyed_window(target, &detail_path(raw_id));
    }

    /// Mở TRANG xử lý của một thông báo (đường dẫn đã định tuyến `route::NoticeRoute::Page`: hồ sơ quy trình, đơn/phiếu/công văn, công việc, lịch...) trong
    /// MỘT CỬA SỔ RIÊNG của bản ghi đó: mỗi thông báo (bản ghi) bấm vào một cửa sổ, không thay nội dung cửa sổ cũ, không nhúng trong khung chính; bấm lại
    /// bản ghi đang mở thì đưa cửa sổ đó lên trước. Không mở được (chưa liên kết, thiếu WebView2, đường dẫn lạ) thì mở bằng trình duyệt như cũ.
    pub(super) fn open_page_window(&mut self, target: &EventLoopWindowTarget<UserEvent>, path: &str) {
        let usable = self.core.is_linked() && matches!(self.runtime, erp_assistant::system::RuntimeState::Ready(_)) && workwin::page_url(&self.base_url, path).is_some();
        if !usable {
            log::info(&workwin::log_line("không dùng được cửa sổ riêng cho trang xử lý: mở bằng trình duyệt", path));
            self.case_in_browser(path);
            return;
        }
        // Liên kết Kho NAS: vào thẳng Explorer của cửa sổ Tài liệu (đúng thư mục chia sẻ, đúng đường dẫn, bôi sáng tệp). Trang web Kho NAS chỉ còn là đường dự phòng
        // (đường dẫn không giải mã được / cửa sổ Tài liệu không dùng được thì rơi xuống mở trang web nhúng bên dưới).
        if let Some(nas) = erp_assistant::route::nas_target(path) {
            if self.open_nas_in_explorer(target, &nas) {
                return;
            }
            log::warn(&workwin::log_line("không mở được Explorer cho liên kết Kho NAS: mở trang web Kho NAS", path));
        }
        self.open_keyed_window(target, path);
    }

    /// Mở (hoặc đưa lên) cửa sổ Tài liệu rồi bảo Explorer vào đích Kho NAS. Cửa sổ đã sẵn sàng thì gửi tin ngay; vừa mở/đang nạp lại thì giữ tin đến khi Explorer báo
    /// `ready` (`on_work_remote`). `false` khi không dựng được cửa sổ để dùng đường dự phòng.
    fn open_nas_in_explorer(&mut self, target: &EventLoopWindowTarget<UserEvent>, nas: &erp_assistant::route::NasTarget) -> bool {
        self.open_keyed_window(target, workwin::DOCUMENTS_PAGE);
        let Some(index) = self.works.iter().position(|window| window.key == workwin::DOCUMENTS_PAGE) else { return false };
        let message = workwin::nas_open_message(nas);
        if self.works[index].is_ready() {
            webview::post_json(self.works[index].content(), &message);
            self.nas_pending = None;
        } else {
            self.nas_pending = Some(message);
        }
        log::info(&workwin::log_line("liên kết Kho NAS: mở trong Explorer của cửa sổ Tài liệu", workwin::DOCUMENTS_PAGE));
        true
    }

    fn open_keyed_window(&mut self, target: &EventLoopWindowTarget<UserEvent>, key: &str) {
        if workwin::page_url(&self.base_url, key).is_none() {
            log::warn("bỏ qua yêu cầu mở cửa sổ có đường dẫn không hợp lệ");
            return;
        }
        if !self.core.is_linked() || !matches!(self.runtime, erp_assistant::system::RuntimeState::Ready(_)) {
            log::warn(&workwin::log_line("chưa dùng được cửa sổ riêng (chưa liên kết hoặc thiếu WebView2)", key));
            return;
        }
        match workwin::plan_open(&self.work_keys(), key) {
            OpenPlan::Raise(index) => {
                // Dùng gần nhất: chuyển xuống cuối danh sách (cửa sổ dùng lâu nhất nằm đầu).
                let window = self.works.remove(index);
                log::info(&workwin::log_line("đã mở sẵn: đưa cửa sổ lên", key));
                window.show();
                window.focus_content();
                let hwnd = window.hwnd();
                self.works.push(window);
                self.front(hwnd);
            }
            OpenPlan::Create { evict } => {
                if let Some(index) = evict {
                    let serial = self.works[index].serial;
                    self.close_work_window(serial, &format!("quá {} cửa sổ riêng: đóng cửa sổ dùng lâu nhất", workwin::MAX_WINDOWS));
                }
                self.create_work_window(target, key);
            }
        }
    }

    fn create_work_window(&mut self, target: &EventLoopWindowTarget<UserEvent>, key: &str) {
        // Dùng chung hồ sơ đăng nhập WebView với khung: khung phải có trước (tạo ẩn nếu chưa sổ lần nào).
        if !self.ensure_panel(target) {
            return;
        }
        let monitors = self.monitors();
        let Some(base_rect) = self.layout.work_rect(&monitors) else { return };
        let slot = self.works.len();
        let rect = match monitor_at(&monitors, base_rect.center().0, base_rect.center().1) {
            Some(monitor) => workwin::cascade(base_rect, slot, monitor.scale, monitor.work),
            None => base_rect,
        };
        self.work_serial = self.work_serial.wrapping_add(1).max(1);
        let serial = self.work_serial;
        let (base, proxy) = (self.base_url.clone(), self.proxy.clone());
        // Cửa sổ Tài liệu nạp địa chỉ của giao diện Explorer (script của app), không phải một trang web.
        let Some(url) = workwin::page_url(&base, workwin::load_path(key)) else { return };
        let Some(panel) = self.panel_window.as_mut() else { return };
        let mut window = match WorkWindow::create(target, panel.context_mut(), proxy, &base, serial, key, url, slot, rect) {
            Ok(window) => window,
            Err(error) => {
                log::warn(&workwin::log_line(&format!("không tạo được cửa sổ ({error})"), key));
                return;
            }
        };
        window.show();
        window.load();
        window.focus_content();
        let hwnd = window.hwnd();
        log::info(&workwin::log_line(&format!("mở cửa sổ (vùng {}, đang mở {})", super::rect_label(window.rect()), self.works.len() + 1), key));
        self.works.push(window);
        self.front(hwnd);
        self.push_work_windows();
    }

    /// Đóng hẳn cửa sổ công việc `serial`: nhớ chỗ/cỡ, ẩn ngay và đưa trang về trống, huỷ sau `workwin::LINGER_MS`; báo trang chat tắt biểu tượng.
    pub(super) fn close_work_window(&mut self, serial: u32, what: &str) {
        let Some(index) = self.work_index(serial) else { return };
        let window = self.works.remove(index);
        if window.key == workwin::DOCUMENTS_PAGE {
            self.nas_pending = None;
        }
        // Cửa sổ đang là nguồn của lượt kéo tài liệu: báo các trang khác thôi chỉ báo "Thả để đính kèm".
        self.end_doc_drag(Some(DragPeer::Work(serial)));
        if window.mode().is_normal() {
            self.remember_work_rect(&window);
            self.save_layout();
        }
        log::info(&workwin::log_line(&format!("{what} (đang {}, vùng {})", window.mode().label(), super::rect_label(window.rect())), &window.key));
        window.hide_and_blank();
        self.work_dying.push((window, Instant::now() + Duration::from_millis(workwin::LINGER_MS)));
        self.push_work_windows();
    }

    /// Nhớ chỗ + cỡ (đã bỏ phần dịch xếp chồng) theo màn hình/DPI hiện tại; chỉ gọi khi cửa sổ ở trạng thái thường.
    fn remember_work_rect(&mut self, window: &WorkWindow) {
        let rect = workwin::uncascade(window.rect(), window.slot, window.scale());
        self.layout.remember_work(rect, &self.monitors());
    }

    /// Báo cho trang chat của khung (nếu đã sẵn sàng) tập công việc đang có cửa sổ: biểu tượng ở dòng cuộc chat sáng/tắt đúng.
    /// Gọi khi tập đổi và khi trang chat vừa báo `ready` (trang mở sau không được biết trước).
    pub(super) fn push_work_windows(&self) {
        let message = workwin::windows_message(&self.work_ids());
        if let Some(view) = self.panel_window.as_ref().filter(|w| w.chat_ready()).and_then(|w| w.chat_webview()) {
            webview::post_json(view, &message);
        }
    }

    /// Lệnh từ thanh tiêu đề của cửa sổ công việc `serial`.
    pub(super) fn on_work_ui(&mut self, serial: u32, command: UiCommand) {
        let Some(index) = self.work_index(serial) else { return };
        let window = &self.works[index];
        match command {
            UiCommand::Ready => self.push_work_state(serial),
            UiCommand::DragStart => window.drag(),
            UiCommand::Minimize => {
                log::info(&workwin::log_line("thu nhỏ xuống thanh tác vụ", &window.key));
                window.minimize();
            }
            UiCommand::ToggleMaximize => {
                let action = window.toggle_maximized();
                log::info(&workwin::log_line(if action == ZoomAction::Maximize { "yêu cầu phóng to" } else { "yêu cầu khôi phục" }, &window.key));
            }
            UiCommand::Pin(pinned) => {
                window.set_pinned(pinned);
                self.push_work_state(serial);
            }
            UiCommand::Collapse => self.close_work_window(serial, "đóng cửa sổ"),
            // Nút "← Quay lại" của thanh tiêu đề (cùng lệnh với nút quay lại của khung): về trang trước trong cửa sổ này.
            UiCommand::CloseCase => self.work_go_back(serial, "nút Quay lại"),
            _ => {}
        }
    }

    fn push_work_state(&self, serial: u32) {
        if let Some(window) = self.work_index(serial).map(|index| &self.works[index]) {
            // `canBack` + `backTitle`: nút "← Quay lại" hiện khi cửa sổ đã chuyển tiếp sang trang khác; `backTitle` là tên trang sẽ về (Công việc / Dự án...).
            let back = window.back_path().map(|path| workwin::titles(path).0);
            let json = serde_json::json!({ "work": {
                "title": window.titles.0, "sub": window.titles.1, "maximized": window.mode() == WindowMode::Maximized, "pinned": window.is_pinned(),
                "canBack": back.is_some(), "backTitle": back,
            } });
            window.push(&json.to_string());
        }
    }

    /// Sự kiện cửa sổ của cửa sổ công việc `serial`.
    pub(super) fn on_work_window(&mut self, serial: u32, event: WindowEvent<'_>) {
        match event {
            // Nút Đóng của thanh tác vụ / Alt+F4: như nút Đóng của thanh tiêu đề.
            WindowEvent::CloseRequested => self.close_work_window(serial, "đóng cửa sổ"),
            WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                if let Some(index) = self.work_index(serial) {
                    self.works[index].relayout();
                }
                self.work_mode_changed(serial);
                self.remember_work(serial);
            }
            WindowEvent::Moved(_) => self.remember_work(serial),
            _ => {}
        }
    }

    /// Người dùng bấm chọn một tab ở thanh điều hướng của khung: theo cài đặt `work_windows_on_tab_switch` mà thu nhỏ xuống thanh tác vụ các cửa sổ
    /// chi tiết (công việc, trang xử lý mở từ thông báo) đang mở, trừ cửa sổ đang ghim ("Luôn nằm trên") và cửa sổ đã thu nhỏ. Cửa sổ vẫn còn đó
    /// (không đóng, trang không nạp lại): mở lại bằng nút ↗ ở dòng chat, bấm lại thông báo hoặc nút trên thanh tác vụ (`winsys::bring_to_front`
    /// khôi phục cửa sổ đang thu nhỏ).
    pub(super) fn minimize_work_windows_on_tab_switch(&mut self, tab: erp_assistant::panel::Tab) {
        // Cài riêng của khu vừa bấm (Thông báo, Chat nội bộ, Công việc, Họp, Tài liệu, Trợ lý AI); chưa cài riêng thì giá trị chung.
        let setting = self.core.settings().on_tab_switch_for(tab);
        let states: Vec<DetailState> = self
            .works
            .iter()
            .enumerate()
            .map(|(index, window)| DetailState { index, visible: window.is_visible(), minimized: window.mode() == WindowMode::Minimized, pinned: window.is_pinned() })
            .collect();
        for index in workwin::windows_to_minimize(setting, &states) {
            let window = &self.works[index];
            log::info(&workwin::log_line("bấm tab ở khung: tự thu nhỏ cửa sổ chi tiết", &window.key));
            window.minimize();
        }
    }

    /// Trạng thái cửa sổ đổi (nút của app hoặc Windows: thanh tác vụ, Win+↑): nhật ký, đẩy trạng thái cho nút giữa.
    fn work_mode_changed(&mut self, serial: u32) {
        let Some(index) = self.work_index(serial) else { return };
        let window = &self.works[index];
        let Some(change) = window.mode_changed() else { return };
        log::info(&workwin::log_line(&format!("{} (vùng {})", change.label(), super::rect_label(window.rect())), &window.key));
        // Cờ phóng to không nhớ cho cửa sổ công việc (chỉ nhớ chỗ + cỡ thường); `zoom_to_remember` chỉ để cùng cách phân loại với các cửa sổ khác.
        let _ = zoom_to_remember(change);
        // Thu nhỏ / mở lại: báo trang "không thấy / thấy" (trang dùng để không đánh dấu đã đọc khi không ai nhìn).
        if matches!(change, ModeChange::Minimized | ModeChange::Unminimized) {
            webview::post_json(window.content(), &visibility_message(window.page_visible()));
        }
        if matches!(change, ModeChange::Maximized | ModeChange::Restored) {
            self.push_work_state(serial);
        }
    }

    fn remember_work(&mut self, serial: u32) {
        let Some(index) = self.work_index(serial) else { return };
        // Chỗ/cỡ chỉ nhớ ở trạng thái thường (phóng to là cả vùng làm việc, thu nhỏ có toạ độ -32000).
        if !self.works[index].mode().is_normal() {
            return;
        }
        let rect = workwin::uncascade(self.works[index].rect(), self.works[index].slot, self.works[index].scale());
        self.layout.remember_work(rect, &self.monitors());
        self.schedule_save_layout();
    }

    /// Tin/việc của trang chi tiết trong cửa sổ công việc `serial`.
    pub(super) fn on_work_remote(&mut self, target: &EventLoopWindowTarget<UserEvent>, kind: Remote, serial: u32, request: RemoteRequest) {
        let Some(index) = self.work_index(serial) else { return };
        // Tin của thân CŨ (cửa sổ đã chuyển sang loại trang khác, thân được tạo lại): bỏ, không để trang cũ ảnh hưởng trang đang xem.
        if self.works[index].kind != kind {
            log::info(&workwin::log_line("bỏ tin của trang đã rời khỏi cửa sổ", &self.works[index].key));
            return;
        }
        match request {
            RemoteRequest::Message(json) => match parse_bridge(&json) {
                Some(BridgeMessage::Ready) => {
                    self.works[index].mark_ready();
                    // Explorer của cửa sổ Tài liệu sẵn sàng: gửi tin `nas-open` đang chờ (liên kết Kho NAS bấm lúc cửa sổ chưa mở xong).
                    if self.works[index].key == workwin::DOCUMENTS_PAGE {
                        if let Some(message) = self.nas_pending.take() {
                            webview::post_json(self.works[index].content(), &message);
                        }
                    }
                    // Trang xử lý của thông báo mở được: bộ điều phối thôi tính lần lỗi xin phiên (như trang xử lý ở khung trước đây).
                    if kind == Remote::Page(serial) {
                        self.core.send(Command::CaseReady);
                    }
                }
                // Trang xử lý hồ sơ đã xử lý xong (duyệt/từ chối/trả về...): đánh dấu đã đọc các thông báo của hồ sơ, rồi đóng cửa sổ này.
                Some(message @ BridgeMessage::CaseDone { .. }) => {
                    self.core.send(Command::Bridge(message));
                    self.close_work_window(serial, "xử lý xong: đóng cửa sổ");
                }
                Some(BridgeMessage::SessionExpired) => self.work_session_expired(serial),
                Some(BridgeMessage::OpenExternal(url)) => self.open_external(url),
                Some(BridgeMessage::Meeting { code }) => self.open_meeting(target, &code),
                // Kéo một tài liệu trong trang chi tiết sang ô soạn của trang chat của khung, và ngược lại.
                Some(BridgeMessage::DocDrag { payload }) => self.relay_doc_drag(Remote::Work(serial), payload),
                Some(BridgeMessage::Log { level, message }) => self.page_log(Remote::Work(serial), level, &message),
                // Nút cắt ảnh ở ô soạn tin của trang (chat công việc): lớp cắt màn hình của app, ảnh gửi lại đúng trang này.
                Some(BridgeMessage::Screenshot { id }) => self.start_screenshot(Some(crate::platform::shot::ShotOrigin { remote: kind, id })),
                // Trang chi tiết xin chuyển tiếp ngay trong cửa sổ này (bấm mã dự án ở breadcrumb): kiểm địa chỉ rồi nạp, có đường quay lại.
                Some(BridgeMessage::OpenInWindow { url }) => self.navigate_work_window(serial, &url),
                // Nút X của trang: đã chuyển tiếp sang trang khác thì về trang trước, còn lại đóng cửa sổ này.
                Some(BridgeMessage::Back) if self.works[index].can_back() => self.work_go_back(serial, "nút quay lại của trang"),
                Some(BridgeMessage::Back) => self.close_work_window(serial, "đóng cửa sổ (nút X của trang)"),
                // Các tin khác chỉ có nghĩa với trang chat/hồ sơ.
                _ => {}
            },
            RemoteRequest::Popup(url) => webview::popup_in_page(self.works[index].content(), &url),
            RemoteRequest::Download(url) => webview::download_in_page(self.works[index].content(), &url),
            RemoteRequest::External(url) => self.open_external(url),
            RemoteRequest::Meeting(code) => self.open_meeting(target, &code),
            RemoteRequest::SessionExpired => self.work_session_expired(serial),
        }
    }

    /// Trang chi tiết xin chuyển tiếp sang trang `raw` (tin `open-in-window`) NGAY TRONG cửa sổ `serial`. Chỉ nhận đường dẫn `/modules/...` nhúng
    /// được (`workwin::in_window_page`); địa chỉ luôn do app dựng lại trên gốc ERP. Cửa sổ giữ nguyên chỗ, cỡ, ghim, khoá (bấm lại ↗ của công việc đó vẫn
    /// đưa chính cửa sổ này lên) và nhớ trang cũ để "Quay lại". Sai địa chỉ thì bỏ và ghi nhật ký.
    fn navigate_work_window(&mut self, serial: u32, raw: &str) {
        let Some(index) = self.work_index(serial) else { return };
        let key = self.works[index].key.clone();
        let Some(path) = workwin::in_window_page(raw) else {
            log::warn(&workwin::log_line(&format!("bỏ tin open-in-window: địa chỉ không hợp lệ ({})", erp_assistant::chat::redact_url(raw)), &key));
            return;
        };
        let Some(url) = workwin::page_url(&self.base_url, &path) else {
            log::warn(&workwin::log_line("bỏ tin open-in-window: không dựng được địa chỉ", &key));
            return;
        };
        if self.works[index].current_path() == path {
            log::info(&workwin::log_line("open-in-window: đang ở đúng trang này", &key));
            return;
        }
        self.show_in_work_window(serial, &path, url, Move::Forward, "chuyển tiếp trong cửa sổ");
    }

    /// Về trang trước trong cửa sổ `serial` (nút "← Quay lại", nút quay lại của trang). Trang trước (thường là chi tiết công việc) tải lại từ đầu.
    fn work_go_back(&mut self, serial: u32, why: &str) {
        let Some(index) = self.work_index(serial) else { return };
        let Some(path) = self.works[index].back_path().map(str::to_owned) else { return };
        let Some(url) = workwin::page_url(&self.base_url, &path) else { return };
        self.show_in_work_window(serial, &path, url, Move::Back, &format!("quay lại ({why})"));
    }

    fn show_in_work_window(&mut self, serial: u32, path: &str, url: String, how: Move, what: &str) {
        let Some(index) = self.work_index(serial) else { return };
        let (base, proxy) = (self.base_url.clone(), self.proxy.clone());
        let key = self.works[index].key.clone();
        let Some(panel) = self.panel_window.as_mut() else { return };
        match self.works[index].show_page(panel.context_mut(), proxy, &base, path, url, how) {
            Ok(()) => {
                log::info(&workwin::log_line(&format!("{what}: {}", erp_assistant::chat::redact_url(&format!("{base}{path}"))), &key));
                self.push_work_state(serial);
            }
            Err(error) => log::warn(&workwin::log_line(&format!("không chuyển trang được ({error})"), &key)),
        }
    }

    /// Trang chi tiết hết phiên: khung đăng nhập lại (chung cookie), xong thì nạp lại các cửa sổ đang chờ (`reload_waiting_works`).
    fn work_session_expired(&mut self, serial: u32) {
        let Some(index) = self.work_index(serial) else { return };
        log::info(&workwin::log_line("hết phiên: xin phiên mới rồi nạp lại", &self.works[index].key));
        self.works[index].needs_reload = true;
        if let Some(panel) = &mut self.panel_window {
            panel.ensure_chat();
            panel.mark_chat_loading();
        }
        let next = chat_path(&ChatTarget::tab(ChatTab::Work));
        self.core.send(Command::ChatSession { next });
    }

    /// Khung đăng nhập lại xong: nạp lại các cửa sổ công việc đang chờ phiên.
    pub(super) fn reload_waiting_works(&mut self) {
        for window in self.works.iter_mut().filter(|window| window.needs_reload) {
            window.load();
        }
    }

    /// Tài khoản đổi/gỡ: đóng mọi cửa sổ công việc của tài khoản cũ.
    pub(super) fn reset_works(&mut self) {
        let serials: Vec<u32> = self.works.iter().map(|window| window.serial).collect();
        for serial in serials {
            self.close_work_window(serial, "tài khoản đổi/gỡ: đóng cửa sổ công việc");
        }
    }

    /// Hẹn giờ của các cửa sổ công việc: hạn chờ `ready`, và huỷ hẳn cửa sổ đã đóng.
    pub(super) fn work_deadline(&self) -> Option<Instant> {
        self.works.iter().filter_map(|window| window.deadline).chain(self.work_dying.iter().map(|(_, at)| *at)).min()
    }

    pub(super) fn work_timers(&mut self) {
        let now = Instant::now();
        let mut failed: Vec<(u32, String)> = Vec::new();
        let mut in_browser: Vec<String> = Vec::new();
        for window in &mut self.works {
            if window.deadline.is_some_and(|at| at <= now) {
                window.deadline = None;
                log::warn(&workwin::log_line("trang không phản hồi sau khi mở", &window.key));
                // Trang xử lý của thông báo không mở được: mở bằng trình duyệt như cũ (trang chi tiết công việc tự hiện lỗi + "Thử lại").
                if window.work_item_id.is_none() {
                    failed.push((window.serial, window.key.clone()));
                } else if window.kind == Remote::Page(window.serial) {
                    // Trang chuyển tiếp từ chi tiết công việc (dự án...) không mở được: mở trang đó bằng trình duyệt, giữ cửa sổ (còn nút Quay lại).
                    in_browser.push(window.current_path().to_owned());
                }
            }
        }
        for path in in_browser {
            self.case_in_browser(&path);
        }
        for (serial, key) in failed {
            self.case_in_browser(&key);
            self.close_work_window(serial, "trang xử lý không mở được: đóng cửa sổ, mở bằng trình duyệt");
        }
        self.work_dying.retain(|(_, at)| *at > now);
    }

    /// Các trang chi tiết đã sẵn sàng (cho `doc-drag`).
    pub(super) fn work_drag_peers(&self) -> Vec<(DragPeer, &wry::WebView)> {
        self.works.iter().filter(|window| window.is_ready()).map(|window| (DragPeer::Work(window.serial), window.content())).collect()
    }

    /// Cửa sổ công việc nào đang "Luôn nằm trên" / đang được chọn (cho thứ tự chồng, `lift_foreign_when_pinned`).
    pub(super) fn work_any_pinned(&self) -> bool {
        self.works.iter().any(|window| window.is_pinned())
    }

    pub(super) fn work_is_foreground(&self, foreground: windows::Win32::Foundation::HWND) -> bool {
        self.works.iter().any(|window| window.hwnd() == foreground)
    }
}
