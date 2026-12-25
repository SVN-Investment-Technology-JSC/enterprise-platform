//! Tải tệp của mọi WebView từ xa (khung chính, cửa sổ công việc / trang xử lý, cửa sổ họp): bắt `DownloadStarting` của WebView2 thay cho
//! handler của wry.
//!
//! Vì sao không dùng `with_download_started_handler` của wry: wry gọi handler NGAY TRONG sự kiện `DownloadStarting` (không Deferral), nên hộp
//! "Lưu thành" (hộp modal, có vòng tin riêng) chạy lồng trong sự kiện của WebView2 — tài liệu WebView2 cấm (tái nhập), và khi tải nhiều tệp
//! liền ("Tải xuống tất cả") sự kiện của tệp sau đến lúc hộp của tệp trước còn mở → hộp chồng hộp. Ở đây:
//!
//! 1. Trong sự kiện: ẩn giao diện tải mặc định (`Handled`), xin `Deferral`, đưa lượt tải vào hàng chờ (luồng giao diện), báo vòng sự kiện
//!    (`UserEvent::DownloadPrompt`). Ghi nhật ký loại nội dung + `Content-Disposition` (biết vì sao một lần XEM thành TẢI).
//! 2. Vòng sự kiện gọi [`process`]: lần lượt từng lượt, theo `download::Planner` (hỏi hộp Lưu mặc định thư mục Downloads, hoặc lưu thẳng vào
//!    thư mục vừa chọn nếu cùng loạt), đặt đường dẫn / huỷ, `Complete` deferral.
//! 3. Lượt tải kết thúc → `UserEvent::Downloaded` → [`finished`] gộp cả loạt thành MỘT thông báo (`download::Batch`).

use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::time::Instant;

use erp_assistant::chat::redact_url;
use erp_assistant::download::{describe_start, meant_for_view, viewer_failed, Batch, Plan, Planner, Summary};
use erp_assistant::log;
use tao::event_loop::EventLoopProxy;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2Deferral, ICoreWebView2DownloadOperation, ICoreWebView2DownloadStartingEventArgs, ICoreWebView2_4, COREWEBVIEW2_DOWNLOAD_STATE,
    COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED, COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS,
};
use webview2_com::{take_pwstr, DownloadStartingEventHandler, StateChangedEventHandler};
use windows::core::{Interface, HSTRING, PWSTR};
use windows::Win32::Foundation::HWND;
use wry::{WebView, WebViewExtWindows};

use super::{dialogs, Remote, UserEvent};

/// Một lượt tải đang chờ quyết nơi lưu.
struct Pending {
    args: ICoreWebView2DownloadStartingEventArgs,
    deferral: ICoreWebView2Deferral,
    kind: Remote,
    owner: isize,
    url: String,
    suggested: PathBuf,
    proxy: EventLoopProxy<UserEvent>,
}

thread_local! {
    static QUEUE: RefCell<VecDeque<Pending>> = const { RefCell::new(VecDeque::new()) };
    static PLANNER: RefCell<Planner> = RefCell::new(Planner::new());
    static BATCH: RefCell<Batch> = RefCell::new(Batch::new());
    /// Đang trong [`process`] (hộp Lưu đang mở): lượt gọi lồng (vòng tin của hộp modal chuyển `DownloadPrompt` vào) chỉ để hàng chờ cho vòng ngoài.
    static BUSY: Cell<bool> = const { Cell::new(false) };
}

fn text(read: impl FnOnce(*mut PWSTR) -> windows::core::Result<()>) -> String {
    let mut value = PWSTR::null();
    if read(&mut value).is_err() {
        return String::new();
    }
    take_pwstr(value)
}

/// Gắn xử lý tải tệp cho một WebView từ xa. `owner`: cửa sổ gốc chứa WebView (chủ của hộp Lưu).
pub fn attach(webview: &WebView, owner: HWND, kind: Remote, proxy: EventLoopProxy<UserEvent>) {
    let core: ICoreWebView2 = webview.webview();
    let Ok(core4) = core.cast::<ICoreWebView2_4>() else {
        log::warn("WebView2 quá cũ, không bắt được sự kiện tải tệp (cần WebView2 Runtime mới hơn)");
        return;
    };
    let owner = owner.0 as isize;
    let handler = DownloadStartingEventHandler::create(Box::new(move |_, args: Option<ICoreWebView2DownloadStartingEventArgs>| {
        let Some(args) = args else { return Ok(()) };
        let operation = unsafe { args.DownloadOperation()? };
        let url = text(|p| unsafe { operation.Uri(p) });
        let mime = text(|p| unsafe { operation.MimeType(p) });
        let disposition = text(|p| unsafe { operation.ContentDisposition(p) });
        let suggested = PathBuf::from(text(|p| unsafe { args.ResultFilePath(p) }));
        let line = describe_start(&url, &mime, &disposition);
        if viewer_failed(&url, &mime, &disposition) {
            log::warn(&format!("tải tệp ({kind:?}) từ khung XEM TRƯỚC: {line} — trình xem của WebView2 không hiện được tệp này (trình xem PDF bị tắt?), chuyển thành tải về"));
        } else if meant_for_view(&url) {
            log::warn(&format!("tải tệp ({kind:?}) từ URL xem trước: {line} — máy chủ trả loại/disposition trình duyệt không hiện được"));
        } else {
            log::info(&format!("tải tệp ({kind:?}): {line}"));
        }
        // Ẩn hộp tải mặc định của WebView2 (tự lưu vào Downloads không hỏi): app tự hỏi nơi lưu và tự báo khi xong.
        unsafe { args.SetHandled(true)? };
        let deferral = unsafe { args.GetDeferral()? };
        QUEUE.with(|queue| queue.borrow_mut().push_back(Pending { args, deferral, kind, owner, url, suggested, proxy: proxy.clone() }));
        let _ = proxy.send_event(UserEvent::DownloadPrompt);
        Ok(())
    }));
    let mut token = 0i64;
    if let Err(error) = unsafe { core4.add_DownloadStarting(&handler, &mut token) } {
        log::warn(&format!("không gắn được xử lý tải tệp: {error}"));
    }
}

/// Quyết nơi lưu cho mọi lượt tải đang chờ, lần lượt từng lượt (gọi trên luồng giao diện khi nhận `UserEvent::DownloadPrompt`).
/// Trả thông báo cần hiện nếu người dùng huỷ lượt cuối mà các lượt trước của loạt đã xong.
pub fn process() -> Option<Summary> {
    if BUSY.with(|busy| busy.replace(true)) {
        return None;
    }
    let mut queued = false;
    loop {
        // Không giữ mượn hàng chờ trong lúc hộp Lưu mở (sự kiện tải mới vẫn đẩy vào hàng).
        let Some(pending) = QUEUE.with(|queue| queue.borrow_mut().pop_front()) else { break };
        let now = Instant::now();
        let downloads = dialogs::downloads_dir();
        let plan = PLANNER.with(|planner| planner.borrow().plan(&pending.suggested, downloads.as_deref(), now, queued, Path::exists));
        let chosen = match plan {
            Plan::Auto(path) => {
                log::info(&format!("tải tệp ({:?}): {} → lưu thẳng cùng thư mục của loạt", pending.kind, redact_url(&pending.url)));
                Some(path)
            }
            Plan::Ask { folder, name } => {
                let owner = HWND(pending.owner as *mut _);
                let chosen = dialogs::save_as(Some(owner), &folder, &name);
                log::info(&format!(
                    "tải tệp ({:?}): {} → {}",
                    pending.kind,
                    redact_url(&pending.url),
                    if chosen.is_some() { "đã chọn nơi lưu" } else { "người dùng huỷ hộp Lưu" }
                ));
                chosen
            }
        };
        match chosen {
            Some(path) => {
                PLANNER.with(|planner| planner.borrow_mut().chose(&path, Instant::now()));
                accept(&pending, &path);
            }
            None => {
                PLANNER.with(|planner| planner.borrow_mut().cancelled());
                unsafe {
                    let _ = pending.args.SetCancel(true);
                }
            }
        }
        unsafe {
            let _ = pending.deferral.Complete();
        }
        // Lượt nào còn lại trong hàng lúc này đã chờ trong khi hộp Lưu mở: cùng loạt.
        queued = true;
    }
    BUSY.with(|busy| busy.set(false));
    BATCH.with(|batch| batch.borrow_mut().idle())
}

/// Đặt nơi lưu, theo dõi tới khi xong.
fn accept(pending: &Pending, path: &Path) {
    let simplified = path.to_string_lossy().trim_start_matches(r"\\?\").to_owned();
    if let Err(error) = unsafe { pending.args.SetResultFilePath(&HSTRING::from(simplified)) } {
        log::warn(&format!("không đặt được nơi lưu tệp tải về: {error}"));
    }
    let Ok(operation) = (unsafe { pending.args.DownloadOperation() }) else { return };
    BATCH.with(|batch| batch.borrow_mut().started());
    let (kind, proxy) = (pending.kind, pending.proxy.clone());
    let watcher = StateChangedEventHandler::create(Box::new(move |operation: Option<ICoreWebView2DownloadOperation>, _| {
        let Some(operation) = operation else { return Ok(()) };
        let mut state = COREWEBVIEW2_DOWNLOAD_STATE::default();
        unsafe { operation.State(&mut state)? };
        if state == COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS {
            return Ok(());
        }
        let ok = state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED;
        let path = ok.then(|| PathBuf::from(text(|p| unsafe { operation.ResultFilePath(p) })));
        if !ok {
            let mut reason = Default::default();
            let _ = unsafe { operation.InterruptReason(&mut reason) };
            log::warn(&format!("tải tệp ({kind:?}) không thành công (mã {})", reason.0));
        } else {
            log::info(&format!("tải tệp xong ({kind:?})"));
        }
        let _ = proxy.send_event(UserEvent::Downloaded(path, ok));
        Ok(())
    }));
    let mut token = 0i64;
    if let Err(error) = unsafe { operation.add_StateChanged(&watcher, &mut token) } {
        log::warn(&format!("không theo dõi được lượt tải: {error}"));
    }
}

/// Một lượt tải kết thúc: thông báo cần hiện khi cả loạt xong (không còn lượt chạy hay chờ hỏi nơi lưu).
pub fn finished(path: Option<PathBuf>, ok: bool) -> Option<Summary> {
    let waiting = QUEUE.with(|queue| !queue.borrow().is_empty()) || BUSY.with(Cell::get);
    BATCH.with(|batch| batch.borrow_mut().finished(path, ok, waiting))
}
