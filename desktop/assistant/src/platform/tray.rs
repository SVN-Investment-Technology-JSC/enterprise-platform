use std::io::Cursor;
use std::sync::{Arc, Mutex};

use erp_assistant::badge::with_unread_dot;
use erp_assistant::deeplink::{self, StartupAction};
use erp_assistant::engine::{Command, Core, CoreConfig, CoreDeps, LinkView};
use erp_assistant::ipc::UiCommand;
use erp_assistant::log;
use erp_assistant::model::DEFAULT_BASE_URL;
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tray_icon::menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use windows::core::HSTRING;
use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, IDYES, MB_ICONERROR, MB_ICONQUESTION, MB_OK, MB_YESNO};

use super::credential::CredentialStore;
use super::instance::{self, Role};
use super::toast::{self, WinPlatform, WinUi};
use super::window::ListWindow;
use super::{autostart, installer, UserEvent};

const ICON_PNG: &[u8] = include_bytes!("../../assets/icon.png");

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

fn tray_icon_image(unread: bool) -> Icon {
    let (rgba, w, h) = decode_icon();
    let rgba = if unread { with_unread_dot(&rgba, w, h) } else { rgba };
    Icon::from_rgba(rgba, w, h).expect("biểu tượng hỏng")
}

fn message_box(text: &str, ask: bool) -> bool {
    let style = if ask { MB_YESNO | MB_ICONQUESTION } else { MB_OK | MB_ICONERROR };
    unsafe { MessageBoxW(None, &HSTRING::from(text), &HSTRING::from("SVN ERP"), style) == IDYES }
}

fn device_name() -> String {
    std::env::var("COMPUTERNAME").ok().filter(|name| !name.trim().is_empty()).unwrap_or_else(|| "Máy Windows".to_owned())
}

struct Menus {
    open_list: MenuItem,
    link: MenuItem,
    unlink: MenuItem,
    pause: MenuItem,
    open_web: MenuItem,
    autostart: CheckMenuItem,
    uninstall: MenuItem,
    quit: MenuItem,
}

/// Cập nhật khay (chấm đỏ, gợi ý, chữ trên menu) và cửa sổ danh sách theo trạng thái mới.
fn refresh(core: &Core, tray: &Option<TrayIcon>, menus: &Menus, window: &Option<ListWindow>, dot: &mut bool) {
    let snapshot = core.snapshot();
    let unread = snapshot.unread_total;
    if let Some(tray) = tray {
        let _ = tray.set_tooltip(Some(if unread > 0 { format!("SVN ERP · {unread} thông báo chưa đọc") } else { "SVN ERP · trợ lý thông báo".to_owned() }));
        if *dot != (unread > 0) {
            *dot = unread > 0;
            let _ = tray.set_icon(Some(tray_icon_image(*dot)));
        }
    }
    menus.open_list.set_text(if unread > 0 { format!("Mở danh sách thông báo ({unread} chưa đọc)") } else { "Mở danh sách thông báo".to_owned() });
    menus.link.set_enabled(!snapshot.linked);
    menus.unlink.set_enabled(snapshot.linked);
    menus.pause.set_enabled(snapshot.linked);
    menus.pause.set_text(if snapshot.paused { "Báo lại thông báo" } else { "Tạm dừng báo 1 giờ" });
    menus.autostart.set_checked(snapshot.autostart);
    if let Some(window) = window {
        if let Ok(json) = serde_json::to_string(&snapshot) {
            window.push(&json);
        }
    }
}

fn open_window(window: &mut Option<ListWindow>, target: &EventLoopWindowTarget<UserEvent>, proxy: &EventLoopProxy<UserEvent>, base_url: &str) {
    if let Some(existing) = window {
        existing.focus();
        return;
    }
    match ListWindow::open(target, proxy.clone(), &toast::data_dir()) {
        Ok(opened) => *window = Some(opened),
        Err(error) => {
            // Máy chưa có WebView2: mở trang thông báo trên web thay thế, không panic.
            log::warn(&format!("không mở được cửa sổ danh sách: {error}"));
            toast::open_url(&format!("{}/dashboard", base_url.trim_end_matches('/')));
        }
    }
}

pub fn run() {
    let args: Vec<String> = std::env::args().collect();
    let action = deeplink::parse_args(&args);
    let first_run = deeplink::is_first_run(&args);
    let dir = toast::data_dir();
    let _ = std::fs::create_dir_all(&dir);
    log::init(dir.join("assistant.log"));

    if action == StartupAction::Rejected {
        log::warn("bỏ qua đường dẫn svnerp-assistant:// không hợp lệ");
        return;
    }

    // Tệp đang chạy chưa nằm ở thư mục cài đặt: tự cài rồi chạy bản đã cài.
    if installer::needs_install() {
        let link_arg: Vec<String> = args.iter().skip(1).filter(|a| a.to_ascii_lowercase().trim_matches('"').starts_with("svnerp-assistant:")).cloned().collect();
        if let Err(error) = installer::install_and_relaunch(&link_arg) {
            log::warn(&format!("cài đặt thất bại: {error}"));
            message_box(&format!("Không cài đặt được trợ lý SVN ERP.\n\n{error}"), false);
        }
        return;
    }

    // Một bản duy nhất: bản chạy sau chuyển việc rồi thoát.
    let primary = match instance::acquire() {
        Role::Primary(primary) => primary,
        Role::Secondary => {
            // Tự chạy nền khi đăng nhập mà đã có bản đang chạy: không làm gì (đừng bật cửa sổ). Còn lại chuyển việc cho bản đang chạy.
            let background = args.iter().skip(1).any(|a| a.eq_ignore_ascii_case("--background"));
            if !(background && action == StartupAction::Normal) {
                instance::forward(&action, &dir);
            }
            return;
        }
    };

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

    let platform = Arc::new(WinPlatform { base_url: base_url.clone(), icon: icon_path, proxy: Mutex::new(proxy.clone()) });
    let ui = Arc::new(WinUi { proxy: Mutex::new(proxy.clone()) });
    let core = Core::start(
        CoreConfig { base_url: base_url.clone(), dir: dir.clone(), device_name: device_name() },
        CoreDeps { tokens: Arc::new(CredentialStore), platform, ui },
    );
    // Giữ khoá tự chạy khớp với cài đặt của người dùng.
    let _ = autostart::set(core.snapshot().autostart);

    let menu = Menu::new();
    let menus = Menus {
        open_list: MenuItem::new("Mở danh sách thông báo", true, None),
        link: MenuItem::new("Liên kết tài khoản…", true, None),
        unlink: MenuItem::new("Gỡ liên kết", false, None),
        pause: MenuItem::new("Tạm dừng báo 1 giờ", false, None),
        open_web: MenuItem::new("Mở SVN ERP", true, None),
        autostart: CheckMenuItem::new("Tự chạy khi bật máy", true, true, None),
        uninstall: MenuItem::new("Gỡ cài đặt…", true, None),
        quit: MenuItem::new("Thoát", true, None),
    };
    menu.append_items(&[
        &menus.open_list,
        &PredefinedMenuItem::separator(),
        &menus.link,
        &menus.unlink,
        &menus.pause,
        &PredefinedMenuItem::separator(),
        &menus.open_web,
        &menus.autostart,
        &PredefinedMenuItem::separator(),
        &menus.uninstall,
        &menus.quit,
    ])
    .expect("không dựng được menu");

    let mut core = Some(core);
    let mut tray: Option<TrayIcon> = None;
    let mut window: Option<ListWindow> = None;
    let mut dot = false;
    let _primary = primary; // giữ mutex tới khi thoát

    event_loop.run(move |event, target, control_flow| {
        *control_flow = ControlFlow::Wait;
        let Some(app) = core.as_ref() else {
            *control_flow = ControlFlow::Exit;
            return;
        };
        match event {
            Event::NewEvents(StartCause::Init) => {
                tray = Some(
                    TrayIconBuilder::new()
                        .with_menu(Box::new(menu.clone()))
                        .with_menu_on_left_click(false)
                        .with_tooltip("SVN ERP · trợ lý thông báo")
                        .with_icon(tray_icon_image(false))
                        .build()
                        .expect("không dựng được biểu tượng khay"),
                );
                match &action {
                    StartupAction::Link { code } => app.send(Command::LinkWithCode(code.clone())),
                    StartupAction::ShowWindow => open_window(&mut window, target, &proxy, &base_url),
                    _ => {}
                }
                // Chạy lần đầu (vừa tự cài) mà chưa liên kết: tự bắt đầu liên kết bằng luồng xin mã.
                if first_run && action == StartupAction::Normal && !app.is_linked() {
                    app.send(Command::Link);
                    open_window(&mut window, target, &proxy, &base_url);
                }
                refresh(app, &tray, &menus, &window, &mut dot);
            }
            Event::WindowEvent { window_id, event: WindowEvent::CloseRequested, .. } => {
                if window.as_ref().is_some_and(|w| w.id() == window_id) {
                    window = None;
                    // Đóng cửa sổ: lần mở sau danh sách về 30 mục mới nhất.
                    if let Some(app) = core.as_ref() {
                        app.send(Command::ResetWindows);
                    }
                }
            }
            Event::UserEvent(UserEvent::Changed) => refresh(app, &tray, &menus, &window, &mut dot),
            Event::UserEvent(UserEvent::ShowWindow) => {
                open_window(&mut window, target, &proxy, &base_url);
                refresh(app, &tray, &menus, &window, &mut dot);
            }
            Event::UserEvent(UserEvent::Forwarded(forwarded)) => match forwarded {
                StartupAction::Link { code } => app.send(Command::LinkWithCode(code)),
                _ => {
                    open_window(&mut window, target, &proxy, &base_url);
                    refresh(app, &tray, &menus, &window, &mut dot);
                }
            },
            Event::UserEvent(UserEvent::Tray(TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. })) => {
                open_window(&mut window, target, &proxy, &base_url);
                refresh(app, &tray, &menus, &window, &mut dot);
            }
            Event::UserEvent(UserEvent::Ui(command)) => match command {
                UiCommand::Ready => refresh(app, &tray, &menus, &window, &mut dot),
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
                UiCommand::OpenWeb => toast::open_url(&format!("{}/dashboard", base_url.trim_end_matches('/'))),
                UiCommand::Close => {
                    window = None;
                    app.send(Command::ResetWindows);
                }
            },
            Event::UserEvent(UserEvent::Menu(menu_event)) => {
                let id = menu_event.id;
                if id == *menus.quit.id() {
                    *control_flow = ControlFlow::Exit;
                } else if id == *menus.open_list.id() {
                    open_window(&mut window, target, &proxy, &base_url);
                    refresh(app, &tray, &menus, &window, &mut dot);
                } else if id == *menus.link.id() {
                    match app.snapshot().link {
                        LinkView::Waiting { verify_url, .. } => toast::open_url(&verify_url),
                        _ => app.send(Command::Link),
                    }
                    open_window(&mut window, target, &proxy, &base_url);
                } else if id == *menus.unlink.id() {
                    if message_box("Gỡ liên kết máy này? Danh sách thông báo trên máy sẽ bị xoá và bạn không còn nhận thông báo ở đây.", true) {
                        app.send(Command::Unlink);
                    }
                } else if id == *menus.pause.id() {
                    app.send(if app.snapshot().paused { Command::Resume } else { Command::PauseSecs(3600) });
                } else if id == *menus.open_web.id() {
                    toast::open_url(&format!("{}/dashboard", base_url.trim_end_matches('/')));
                } else if id == *menus.autostart.id() {
                    app.send(Command::SetAutostart(menus.autostart.is_checked()));
                } else if id == *menus.uninstall.id() {
                    if message_box("Gỡ cài đặt trợ lý SVN ERP khỏi máy này? Lối tắt, tự chạy, khoá liên kết và danh sách thông báo trên máy sẽ bị xoá.", true) {
                        let _ = installer::uninstall();
                        *control_flow = ControlFlow::Exit;
                    }
                }
            }
            Event::UserEvent(UserEvent::Exit) => *control_flow = ControlFlow::Exit,
            _ => {}
        }
        if *control_flow == ControlFlow::Exit {
            window = None;
            tray.take();
            if let Some(core) = core.take() {
                core.shutdown();
            }
        }
    });
}
