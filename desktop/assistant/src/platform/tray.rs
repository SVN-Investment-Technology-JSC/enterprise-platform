use std::io::Cursor;

use tao::event::{Event, StartCause};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tray_icon::menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, TrayIconBuilder};

use super::{autostart, toast};
use crate::model::{Kind, Notice, DEFAULT_BASE_URL};

const ICON_PNG: &[u8] = include_bytes!("../../assets/icon.png");

fn tray_icon_image() -> Icon {
    let mut reader = png::Decoder::new(Cursor::new(ICON_PNG)).read_info().expect("biểu tượng hỏng");
    let mut buffer = vec![0; reader.output_buffer_size().unwrap_or(0)];
    let info = reader.next_frame(&mut buffer).expect("biểu tượng hỏng");
    buffer.truncate(info.buffer_size());
    let rgba = match info.color_type {
        png::ColorType::Rgba => buffer,
        png::ColorType::Rgb => buffer.chunks_exact(3).flat_map(|p| [p[0], p[1], p[2], 255]).collect(),
        other => panic!("biểu tượng phải là RGB hoặc RGBA, không phải {other:?}"),
    };
    Icon::from_rgba(rgba, info.width, info.height).expect("biểu tượng hỏng")
}

pub fn run() {
    let base_url = std::env::var("ERP_ASSISTANT_BASE_URL").unwrap_or_else(|_| DEFAULT_BASE_URL.to_string());
    let icon_path = toast::register();

    let menu = Menu::new();
    let open_item = MenuItem::new("Mở SVN ERP", true, None);
    let test_item = MenuItem::new("Gửi thông báo thử", true, None);
    let autostart_item = CheckMenuItem::new("Tự chạy khi bật máy", true, autostart::enabled(), None);
    let quit_item = MenuItem::new("Thoát", true, None);
    menu.append_items(&[&open_item, &test_item, &PredefinedMenuItem::separator(), &autostart_item, &PredefinedMenuItem::separator(), &quit_item])
        .expect("không dựng được menu");

    let event_loop = EventLoopBuilder::new().build();
    let mut tray = None;

    let (open_id, test_id, auto_id, quit_id) = (open_item.id().clone(), test_item.id().clone(), autostart_item.id().clone(), quit_item.id().clone());
    let menu_events = MenuEvent::receiver();

    event_loop.run(move |event, _, control_flow| {
        // Thức dậy định kỳ để đọc sự kiện menu (kênh của tray-icon).
        *control_flow = ControlFlow::WaitUntil(std::time::Instant::now() + std::time::Duration::from_millis(200));
        if let Event::NewEvents(StartCause::Init) = event {
            tray = Some(
                TrayIconBuilder::new()
                    .with_menu(Box::new(menu.clone()))
                    .with_tooltip("SVN ERP · trợ lý thông báo")
                    .with_icon(tray_icon_image())
                    .build()
                    .expect("không dựng được biểu tượng khay"),
            );
        }
        while let Ok(menu_event) = menu_events.try_recv() {
            if menu_event.id == quit_id {
                tray.take();
                *control_flow = ControlFlow::Exit;
            } else if menu_event.id == open_id {
                toast::open_link(&base_url, "/dashboard");
            } else if menu_event.id == test_id {
                let notice = Notice {
                    id: "thu".into(),
                    kind: Kind::Notification,
                    title: "SVN ERP · Hồ sơ chờ bạn duyệt".into(),
                    body: "Bấm vào đây để mở trang chủ SVN ERP.".into(),
                    link: "/dashboard".into(),
                };
                if let Err(error) = toast::show(&base_url, icon_path.as_deref(), &notice) {
                    eprintln!("không hiện được thông báo: {error}");
                }
            } else if menu_event.id == auto_id {
                let _ = autostart::set(autostart_item.is_checked());
            }
        }
    });
}
