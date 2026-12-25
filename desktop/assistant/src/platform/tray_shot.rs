//! Nối vào vòng lặp chính: cắt màn hình kiểu Lightshot/Zalo (mục 5o). Phím tắt toàn cục (đăng ký lại khi cài đặt đổi), nút cắt ảnh ở ô soạn tin của trang chat
//! (tin `screenshot`), mục "Cắt màn hình" ở khay và Cài đặt → giấu tạm cửa sổ của app, chụp cả màn hình ảo, lớp phủ kéo chọn + chú thích → chép / gửi vào
//! chat / lưu. Phần thuần: `erp_assistant::shot`; phần Windows: `platform::shot`.

use std::time::Instant;

use erp_assistant::engine::Snapshot;
use erp_assistant::log;
use erp_assistant::shot::{self as pure, Hotkey, ShotAction, ShotCommand, ShotOutcome};
use erp_assistant::system::RuntimeState;
use tao::dpi::PhysicalSize;
use tao::event::WindowEvent;
use tao::event_loop::EventLoopWindowTarget;
use tao::window::WindowId;
use windows::Win32::Foundation::HWND;

use super::App;
use crate::platform::shot::{self, Captured, Overlay, Session, ShotOrigin, READY_TIMEOUT};
use crate::platform::{dialogs, toast, webview, winsys, Remote, UserEvent};

/// Phím tắt cắt màn hình: phím đang đăng ký, lần đăng ký gần nhất (phím, bật, đang tạm nhả), lỗi để Cài đặt hiện.
#[derive(Debug, Default)]
pub(super) struct HotkeyState {
    registered: Option<Hotkey>,
    applied: Option<(Hotkey, bool, bool)>,
    error: Option<String>,
    /// Ô bắt phím trong Cài đặt đang mở: tạm nhả phím tắt để bấm lại được chính tổ hợp đó.
    pub suspended: bool,
}

impl App {
    /// Đăng ký / nhả phím tắt toàn cục theo cài đặt (chỉ khi có thay đổi, để lỗi không lặp lại mỗi lần làm mới).
    pub(super) fn sync_hotkey(&mut self, snapshot: &Snapshot) {
        let hotkey = pure::hotkey_or_default(&snapshot.screenshot_hotkey);
        let wanted = (hotkey, snapshot.screenshot_hotkey_enabled, self.hotkey.suspended);
        if self.hotkey.applied == Some(wanted) {
            return;
        }
        self.hotkey.applied = Some(wanted);
        if self.hotkey.registered.take().is_some() {
            shot::unregister_hotkey();
        }
        self.hotkey.error = None;
        if wanted.1 && !wanted.2 {
            match shot::register_hotkey(hotkey) {
                Ok(()) => {
                    log::info(&format!("cắt màn hình: đăng ký phím tắt {}", hotkey.label()));
                    self.hotkey.registered = Some(hotkey);
                }
                Err(message) => {
                    log::warn(&format!("cắt màn hình: {message}"));
                    self.hotkey.error = Some(message);
                }
            }
        }
        // Mục "Cắt màn hình" ở khay ghi kèm phím tắt đang dùng (đang tạm nhả lúc bắt phím thì giữ nhãn cũ).
        if !wanted.2 {
            self.tray_menus.screenshot.set_text(match self.hotkey.registered {
                Some(hotkey) => format!("Cắt màn hình ({})", hotkey.label()),
                None => "Cắt màn hình".to_owned(),
            });
        }
    }

    /// Trạng thái phím tắt cho trang Cài đặt (`screenshotHotkeyStatus`).
    pub(super) fn hotkey_status(&self, snapshot: &Snapshot) -> serde_json::Value {
        let hotkey = pure::hotkey_or_default(&snapshot.screenshot_hotkey);
        serde_json::json!({
            "registered": self.hotkey.registered.is_some(),
            "error": self.hotkey.error,
            "conflict": hotkey.known_conflict(),
            "default": pure::DEFAULT_HOTKEY,
        })
    }

    /// Người dùng lưu phím tắt ở Cài đặt: đăng ký lại kể cả khi trùng tổ hợp cũ (thử lại sau khi đã tắt ứng dụng đang giữ phím đó).
    pub(super) fn set_screenshot_hotkey(&mut self, combo: Option<String>, enabled: bool) {
        self.hotkey.applied = None;
        self.core.send(erp_assistant::engine::Command::SetScreenshotHotkey { combo, enabled });
    }

    pub(super) fn set_hotkey_capture(&mut self, active: bool) {
        if self.hotkey.suspended != active {
            self.hotkey.suspended = active;
            self.refresh();
        }
    }

    /// Cửa sổ của app chứa trang `remote` (để giấu tạm khi trang đó xin cắt màn hình).
    fn remote_hwnd(&self, remote: Remote) -> Option<HWND> {
        match remote {
            Remote::Work(serial) | Remote::Page(serial) => self.work_index(serial).map(|index| self.works[index].hwnd()),
            Remote::Meeting => self.meeting.as_ref().map(|window| window.hwnd()),
            _ => self.panel_window.as_ref().map(|window| window.hwnd()),
        }
    }

    fn remote_view(&self, remote: Remote) -> Option<&wry::WebView> {
        match remote {
            Remote::Chat => self.panel_window.as_ref().and_then(|window| window.chat_webview()),
            Remote::Work(serial) | Remote::Page(serial) => self.work_index(serial).map(|index| self.works[index].content()),
            Remote::Meeting => self.meeting.as_ref().map(|window| window.content()),
            Remote::Case => self.panel_window.as_ref().and_then(|window| window.case_webview()),
            other => self.panel_window.as_ref().and_then(|window| window.tool_webview(other)),
        }
    }

    fn reply_shot(&self, origin: &ShotOrigin, outcome: &ShotOutcome) {
        match self.remote_view(origin.remote) {
            Some(view) => webview::post_json(view, &pure::result_message(&origin.id, outcome)),
            None => log::warn("cắt màn hình: trang xin chụp đã đóng, bỏ kết quả"),
        }
    }

    /// Bắt đầu một lượt: phím tắt / khay / Cài đặt (`origin` vắng) hoặc nút cắt ảnh của một trang (`origin`: trả kết quả về trang đó, có nút "Gửi vào chat").
    pub(super) fn start_screenshot(&mut self, origin: Option<ShotOrigin>) {
        if self.shot.is_some() || self.shot_pending.is_some() {
            // Đang có một lượt: đưa lớp phủ lên lại; trang vừa bấm nhận "huỷ" để nút của nó mở khoá.
            if let Some(origin) = &origin {
                self.reply_shot(origin, &ShotOutcome::Cancelled);
            }
            if let Some(overlay) = self.shot.as_mut().filter(|o| o.shown) {
                overlay.show();
            }
            return;
        }
        if !matches!(self.runtime, RuntimeState::Ready(_)) {
            self.shot_failed(origin, "Máy này chưa có WebView2 nên chưa cắt màn hình được.");
            return;
        }
        let Some(layout) = pure::layout(&winsys::monitors(), winsys::cursor()) else {
            self.shot_failed(origin, "Không đọc được màn hình (hoặc màn hình quá lớn để cắt).");
            return;
        };
        log::info(&format!("cắt màn hình: bắt đầu ({}), màn hình ảo {:?}, {} màn", if origin.is_some() { "từ ô soạn tin" } else { "phím tắt/khay" }, layout.screen, layout.monitors.len()));
        let mut session = Session { origin, cloaked: Vec::new() };
        // Giấu biểu tượng nổi (lúc nào cũng che một góc) và cửa sổ đang chứa trang xin chụp; menu chuột phải thì đóng.
        let mut hide: Vec<HWND> = self.bubble.as_ref().map(|b| b.hwnd()).into_iter().collect();
        if let Some(hwnd) = session.origin.as_ref().and_then(|o| self.remote_hwnd(o.remote)) {
            hide.push(hwnd);
        }
        for hwnd in hide {
            shot::cloak(hwnd, true);
            session.cloaked.push(hwnd.0 as isize);
        }
        if let Some(menu) = &mut self.menu {
            menu.hide();
        }
        self.shot_pending = Some(session);
        self.shot_deadline = Some(Instant::now() + READY_TIMEOUT);
        shot::capture_async(self.proxy.clone(), layout);
    }

    fn shot_failed(&self, origin: Option<ShotOrigin>, message: &str) {
        log::warn(&format!("cắt màn hình: {message}"));
        match origin {
            Some(origin) => self.reply_shot(&origin, &ShotOutcome::Failed(message.to_owned())),
            None => toast::notice(self.icon_path.as_deref(), "Chưa cắt được màn hình", message),
        }
    }

    /// Luồng chụp xong: mở lớp phủ (ẩn tới khi trang vẽ xong khung ảnh và báo `ready`).
    pub(super) fn on_shot_captured(&mut self, target: &EventLoopWindowTarget<UserEvent>, captured: Captured) {
        let Some(session) = self.shot_pending.take() else { return };
        let origin = session.origin.clone();
        let bmp = match captured.bmp {
            Ok(bmp) => bmp,
            Err(error) => {
                drop(session);
                self.shot_deadline = None;
                self.shot_failed(origin, &format!("Không chụp được màn hình ({error})."));
                return;
            }
        };
        if !self.ensure_panel(target) {
            drop(session);
            self.shot_deadline = None;
            self.shot_failed(origin, "Không mở được lớp cắt màn hình.");
            return;
        }
        let snapshot = self.snapshot();
        let hotkey = snapshot.screenshot_hotkey_enabled.then(|| pure::hotkey_or_default(&snapshot.screenshot_hotkey).label());
        let proxy = self.proxy.clone();
        let Some(panel) = self.panel_window.as_mut() else { return };
        match Overlay::create(target, panel.context_mut(), proxy, captured.layout, bmp, session, hotkey) {
            Ok(overlay) => {
                self.shot = Some(overlay);
                self.shot_deadline = Some(Instant::now() + READY_TIMEOUT);
            }
            Err(error) => {
                self.shot_deadline = None;
                self.shot_failed(origin, &format!("Không mở được lớp cắt màn hình ({error})."));
            }
        }
    }

    pub(super) fn is_shot_window(&self, id: WindowId) -> bool {
        self.shot.as_ref().is_some_and(|o| o.id() == id)
    }

    /// Sự kiện cửa sổ của lớp phủ: Alt+F4 = huỷ; Windows đổi cỡ (đổi DPI khi cửa sổ trải nhiều màn hình) thì giữ đúng cỡ màn hình ảo.
    pub(super) fn on_shot_window(&mut self, event: WindowEvent<'_>) {
        match event {
            WindowEvent::CloseRequested => self.close_shot(ShotOutcome::Cancelled),
            WindowEvent::ScaleFactorChanged { new_inner_size, .. } => {
                if let Some(overlay) = &self.shot {
                    *new_inner_size = PhysicalSize::new(overlay.layout.screen.w as u32, overlay.layout.screen.h as u32);
                }
            }
            WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                if let Some(overlay) = &mut self.shot {
                    overlay.keep_in_place();
                }
            }
            _ => {}
        }
    }

    pub(super) fn on_shot_ui(&mut self, command: ShotCommand) {
        match command {
            ShotCommand::Ready { css_w, css_h, dpr } => {
                let Some(overlay) = self.shot.as_mut() else { return };
                let screen = overlay.layout.screen;
                // Chẩn đoán: trang phải thấy đúng cỡ màn hình ảo (cỡ CSS × tỉ lệ điểm ảnh = cỡ khung); lệch thì toạ độ vẫn đúng (trang tính theo tỉ lệ khung/CSS) nhưng ghi lại.
                let (px_w, px_h) = ((css_w * dpr).round() as i32, (css_h * dpr).round() as i32);
                if (px_w - screen.w).abs() > 2 || (px_h - screen.h).abs() > 2 {
                    log::warn(&format!("cắt màn hình: trang thấy {css_w}x{css_h} CSS @{dpr} ≠ khung {}x{}", screen.w, screen.h));
                }
                if !overlay.shown {
                    overlay.show();
                    log::info(&format!("cắt màn hình: hiện lớp phủ sau {} ms", overlay.created.elapsed().as_millis()));
                }
                self.shot_deadline = None;
            }
            ShotCommand::Cancel => self.close_shot(ShotOutcome::Cancelled),
            ShotCommand::Log(message) => log::info(&format!("trang cắt màn hình: {message}")),
        }
    }

    pub(super) fn on_shot_action(&mut self, action: ShotAction, crop: Option<(i64, i64, i64, i64)>, png: Vec<u8>) {
        let Some(overlay) = self.shot.as_ref() else { return };
        let rect = match shot::check_image(&overlay.layout, crop, &png) {
            Ok(rect) => rect,
            Err(error) => {
                log::warn(&format!("cắt màn hình: bỏ ảnh của trang ({error})"));
                overlay.fail("Ảnh cắt không hợp lệ, vui lòng chọn lại vùng.");
                return;
            }
        };
        log::info(&format!("cắt màn hình: {} vùng {}x{} tại {:?}, {} KB", shot::action_label(action), rect.w, rect.h, overlay.layout.to_screen(rect), png.len() / 1024));
        match action {
            ShotAction::Copy => match shot::copy_png(overlay.hwnd(), &png) {
                Ok(()) => {
                    self.close_shot(ShotOutcome::Copied);
                    toast::notice(self.icon_path.as_deref(), "Đã chép ảnh", "Bấm Ctrl+V để dán vào Zalo, Word, email…");
                }
                Err(error) => {
                    log::warn(&format!("cắt màn hình: không chép được ({error})"));
                    overlay.fail("Không chép được ảnh vào bộ nhớ đệm, vui lòng thử lại.");
                }
            },
            ShotAction::Send => {
                if overlay.session.origin.is_none() {
                    overlay.fail("Chỉ gửi được khi mở từ ô soạn tin của chat.");
                    return;
                }
                let outcome = ShotOutcome::Sent { name: shot::file_name_now(), data: pure::base64(&png) };
                self.close_shot(outcome);
            }
            ShotAction::Save => {
                overlay.set_visible(false);
                let folder = winsys::pictures_dir().or_else(winsys::desktop_dir).unwrap_or_default();
                let chosen = dialogs::save_as_titled(None, &folder.join(shot::file_name_now()), "Lưu ảnh cắt màn hình");
                let Some(mut path) = chosen else {
                    overlay.set_visible(true);
                    overlay.resume();
                    return;
                };
                if !path.extension().is_some_and(|e| e.eq_ignore_ascii_case("png")) {
                    path.as_mut_os_string().push(".png");
                }
                match std::fs::write(&path, &png) {
                    Ok(()) => {
                        self.close_shot(ShotOutcome::Saved);
                        toast::downloaded(self.icon_path.as_deref(), &erp_assistant::download::Summary::One(path));
                    }
                    Err(error) => {
                        log::warn(&format!("cắt màn hình: không lưu được tệp ({error})"));
                        overlay.set_visible(true);
                        overlay.fail("Không lưu được tệp ở chỗ đã chọn.");
                    }
                }
            }
        }
    }

    /// Đóng lớp phủ (hiện lại cửa sổ đã giấu) và báo kết quả cho trang đã xin chụp. Gửi vào chat thì đưa cửa sổ của trang đó lên trước.
    pub(super) fn close_shot(&mut self, outcome: ShotOutcome) {
        self.shot_deadline = None;
        let Some(overlay) = self.shot.take() else { return };
        let origin = overlay.session.origin.clone();
        drop(overlay);
        let Some(origin) = origin else { return };
        self.reply_shot(&origin, &outcome);
        if matches!(outcome, ShotOutcome::Sent { .. }) {
            if let Some(hwnd) = self.remote_hwnd(origin.remote) {
                winsys::bring_to_front(hwnd);
            }
            if origin.remote == Remote::Chat {
                if let Some(window) = &self.panel_window {
                    window.focus();
                }
            }
        }
    }

    pub(super) fn shot_deadline_passed(&mut self) {
        if !self.shot_deadline.is_some_and(|at| at <= Instant::now()) {
            return;
        }
        self.shot_deadline = None;
        if let Some(session) = self.shot_pending.take() {
            let origin = session.origin.clone();
            drop(session);
            self.shot_failed(origin, "Chụp màn hình quá lâu, vui lòng thử lại.");
            return;
        }
        if self.shot.as_ref().is_some_and(|o| !o.shown) {
            log::warn("cắt màn hình: trang lớp phủ không báo sẵn sàng, đóng");
            self.close_shot(ShotOutcome::Failed("Không mở được lớp cắt màn hình.".into()));
        }
    }
}
