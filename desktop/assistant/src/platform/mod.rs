//! Phần chỉ có trên Windows: biểu tượng nổi, khung trợ lý (WebView2), khay hệ thống, thông báo, kho khoá, một bản duy nhất, tự cài
//! đặt và tự cập nhật. Mỏng: mọi quyết định nằm ở các module thuần của thư viện (`engine`, `chat`, `panel`, `geometry`, `install`...).

mod autostart;
mod bubble;
mod credential;
mod dialogs;
mod downloads;
mod installer;
mod instance;
mod meeting;
mod menu;
mod panel;
mod runtime;
mod shortcut;
mod shot;
mod toast;
mod tray;
mod webview;
mod winsys;
mod workwin;

use std::path::PathBuf;

use erp_assistant::chat::ChatTarget;
use erp_assistant::deeplink::StartupAction;
use erp_assistant::ipc::UiCommand;
use erp_assistant::panel::Tab;
use erp_assistant::secret::Secret;
use tray_icon::menu::MenuEvent;
use tray_icon::TrayIconEvent;

pub use tray::run;

/// Mã định danh ứng dụng (AppUserModelID) để Windows gắn thông báo với "SVN ERP" thay vì PowerShell.
pub const APP_ID: &str = "vn.svndts.erp.assistant";
pub const APP_NAME: &str = "SVN ERP";

/// Trang từ xa nào gửi việc (khung chat; trang xử lý hồ sơ; trang chi tiết của một cửa sổ công việc riêng).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Remote {
    Chat,
    Case,
    /// Trang chi tiết công việc của cửa sổ công việc riêng số hiệu `n` (`workwin`, mục 5k; số hiệu tăng dần, không dùng lại trong một lần chạy).
    Work(u32),
    /// Trang xử lý mở từ THÔNG BÁO (duyệt đơn/phiếu/công văn, hồ sơ quy trình, lịch...) trong cửa sổ riêng số hiệu `n` (cùng bộ cửa sổ với `Work`;
    /// trang ở chế độ nhúng `data-ep-desktop`, luật điều hướng của trang xử lý `route::page_navigation`).
    Page(u32),
    /// Trang họp `/meet/<mã>` của cửa sổ họp riêng (mục 5n).
    Meeting,
    /// Khu Tài liệu của khung (Explorer do `ui/explorer.js` dựng).
    Docs,
    /// Khu Họp của khung (tạo cuộc họp + danh sách do `ui/meetings.js` dựng).
    Meet,
    /// Khu Lịch của khung: trang web nhúng `chat::CALENDAR_PAGE` (trang ở chế độ nhúng `data-ep-desktop`, luật điều hướng `route::page_navigation`).
    Calendar,
    /// Khu Nhân sự của khung: cả phân hệ web nhúng `chat::HRM_PAGE`.
    Requests,
    /// Khu Dự án / Quy trình / Mạng nội bộ của khung: cả phân hệ web nhúng (`chat::PROJECTS_PAGE`, `PROCEDURES_PAGE`, `SOCIAL_PAGE`).
    Projects,
    Procedures,
    Social,
    /// Khu Văn thư của khung: cả phân hệ web nhúng `chat::CORRESPONDENCE_PAGE`.
    Correspondence,
    /// Khu Kinh doanh của khung: cả phân hệ web nhúng `chat::CRM_PAGE`.
    Crm,
    /// Khu Kho & Tài sản / Bảo trì của khung: `chat::INVENTORY_PAGE`, `MAINTENANCE_PAGE`.
    Inventory,
    Maintenance,
    /// Khu Báo cáo của khung: ứng dụng lõi `/reports` nhúng (`chat::REPORTS_PAGE`).
    Reports,
    /// Khu Thư của khung: ứng dụng lõi `/mail` nhúng (`chat::MAIL_PAGE`).
    Mail,
    /// Khu Khách hàng của khung: ứng dụng lõi `/customers` (ERP Connect) nhúng (`chat::CUSTOMERS_PAGE`).
    Customers,
    /// Khu Tài chính của khung: cả phân hệ web nhúng `chat::FINANCE_PAGE`.
    Finance,
}

impl Remote {
    /// Khu của khung là TRANG WEB nhúng cùng gốc ERP (không phải trang của app): Lịch, Đơn từ, Dự án, Quy trình, Mạng nội bộ, Văn thư. Hết phiên thì xin phiên mới như khung chat.
    pub fn is_web_tool(self) -> bool {
        matches!(self, Remote::Calendar | Remote::Requests | Remote::Projects | Remote::Procedures | Remote::Social | Remote::Correspondence | Remote::Crm | Remote::Finance | Remote::Inventory | Remote::Maintenance | Remote::Reports | Remote::Mail | Remote::Customers)
    }
}

/// Việc trang từ xa xin mà app phải làm (đã qua luật trong `erp_assistant::chat`).
#[derive(Debug, Clone)]
pub enum RemoteRequest {
    /// Xem tệp cùng gốc ERP trong cửa sổ xem của app.
    Popup(String),
    /// Tải tệp cùng gốc ngay trong trang.
    Download(String),
    /// Mở bằng trình duyệt mặc định.
    External(String),
    /// Trang đăng nhập/hết phiên: xin phiên mới.
    SessionExpired,
    /// Tin cầu nối (JSON thô, chưa kiểm dạng).
    Message(String),
    /// Link họp `/meet/<mã>` cùng gốc ERP (mã chuẩn): mở cửa sổ họp riêng của trợ lý thay vì trình duyệt/thay trang.
    Meeting(String),
}

/// Sự kiện chuyển vào vòng lặp của cửa sổ/khay từ các luồng khác.
#[derive(Debug)]
pub enum UserEvent {
    Menu(MenuEvent),
    Tray(TrayIconEvent),
    /// Trạng thái của bộ điều phối đã đổi.
    Changed,
    /// Sổ khung ra (ở tab, hoặc giữ tab đang chọn).
    ShowPanel(Option<Tab>),
    /// Sổ khung ra ở tab chat, đúng đoạn (toast chat, dòng chat).
    OpenChat(ChatTarget),
    /// Sổ khung ra ở trang xử lý hồ sơ quy trình (toast/dòng chuông của hồ sơ).
    OpenCase(String),
    /// Địa chỉ đổi phiên cho trang hồ sơ (chứa mã dùng một lần).
    CaseLoad(Secret),
    /// Không xin được phiên cho trang hồ sơ: mở hồ sơ bằng trình duyệt.
    CaseError(String),
    /// Bản chạy sau chuyển việc sang bản đang chạy.
    Forwarded(StartupAction),
    /// Lệnh từ trang nội bộ (thanh tab + Thông báo).
    Ui(UiCommand),
    /// Lệnh từ thanh tiêu đề của cửa sổ họp riêng.
    MeetingUi(UiCommand),
    /// Lệnh từ thanh tiêu đề của cửa sổ công việc riêng số hiệu `n`.
    WorkUi(u32, UiCommand),
    /// Trang họp trả lời "đang họp không?" (`meeting::BUSY_PROBE_JS`) cho lượt hỏi số `token`.
    MeetingBusy { token: u64, busy: erp_assistant::meeting::Busy },
    /// Trang họp vào/thoát toàn màn hình (nút toàn màn hình của trang, Fullscreen API): cửa sổ họp phủ kín màn hình / về như cũ.
    MeetingFullscreen(bool),
    /// Mở cửa sổ họp riêng cho mã họp (toast họp, thông báo, liên kết ERP).
    OpenMeeting(String),
    /// Lệnh từ trang của cửa sổ menu chuột phải (`ready`, chọn mục, đóng).
    MenuUi(UiCommand),
    Bubble(bubble::BubbleEvent),
    /// Cửa sổ được chọn của Windows đổi (giữ biểu tượng nổi ở trên cùng, đóng menu chuột phải; KHÔNG thu khung).
    Foreground,
    /// Địa chỉ mạng của máy đổi (có mạng lại): nối lại realtime nếu đang mất kết nối.
    NetworkChanged,
    Remote(Remote, RemoteRequest),
    /// Địa chỉ đổi phiên web cho WebView chat (chứa mã dùng một lần: `Secret`).
    ChatLoad(Secret),
    ChatReset,
    ChatError(String),
    /// Có lượt tải đang chờ hỏi nơi lưu (`downloads::process`).
    DownloadPrompt,
    /// Tải tệp xong (đường dẫn, thành công).
    Downloaded(Option<PathBuf>, bool),
    /// Phím tắt cắt màn hình (`WM_HOTKEY`, mục 5o).
    Hotkey,
    /// Luồng chụp màn hình xong (khung ảnh BMP hoặc lỗi).
    ShotCaptured(Box<shot::Captured>),
    /// Lệnh của trang lớp cắt màn hình (sẵn sàng, huỷ, nhật ký).
    ShotUi(erp_assistant::shot::ShotCommand),
    /// Trang lớp cắt màn hình gửi ảnh PNG đã cắt cho một việc (chép / gửi vào chat / lưu), kèm vùng cắt trang báo.
    ShotAction(erp_assistant::shot::ShotAction, Option<(i64, i64, i64, i64)>, Vec<u8>),
    /// Cài WebView2 Runtime xong (phiên bản) hoặc lỗi (lý do).
    RuntimeInstalled(Result<String, String>),
    /// Bộ cài bản mới đã kiểm: chạy rồi thoát.
    ApplyUpdate(PathBuf),
    Exit,
}
