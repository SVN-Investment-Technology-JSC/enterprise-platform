//! Bộ điều phối của trợ lý: liên kết tài khoản → kết nối realtime → nhận thông báo → ghi vào danh sách → báo (nếu cần) → bù
//! thông báo bỏ lỡ. Không phụ thuộc hệ điều hành: phần của Windows (thông báo, mở trình duyệt, kho khoá, tự chạy) đi qua các giao
//! diện `Platform`, `TokenStore`, `UiSink`, nên chạy và kiểm thử được trên mọi máy.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tokio::sync::{mpsc, watch, Notify};
use tokio::task::JoinHandle;

use crate::account::{self, CodeOwner, CurrentAccount, SwitchDecision, SwitchRequest};
use crate::api::{self, Api, ApiError, NoticePage, PollResult};
use crate::chat::{self, BridgeMessage, ChatTab, ChatTarget};
use crate::clock;
use crate::geometry::{BubblePlace, PanelSize};
use crate::log;
use crate::panel::Tab;
use crate::model::{link_url, verify_target, Category, Notice, APP_VERSION};
use crate::policy::{self, Plan, ToastPlanner};
use crate::realtime::{self, Backoff, Connection, Event, SessionEnd};
use crate::route::{self, NoticeRoute};
use crate::search;
use crate::secret::Secret;
use crate::settings::Settings;
use crate::store::{NoticeStore, MAX_IN_MEMORY, MAX_PER_CATEGORY};
use crate::update::{self, UpdateTiming};

/// Một "cửa sổ" hiển thị mặc định 30 mục mới nhất; cuộn xuống nới thêm mỗi lần bấy nhiêu mục.
pub const PAGE: usize = 30;

/// Kho khoá thiết bị (Windows: Credential Manager). Khoá không bao giờ ghi vào tệp thường.
pub trait TokenStore: Send + Sync {
    fn load(&self) -> Option<String>;
    fn save(&self, token: &str) -> Result<(), String>;
    fn clear(&self);
}

#[derive(Default)]
pub struct MemoryTokenStore(Mutex<Option<String>>);

impl TokenStore for MemoryTokenStore {
    fn load(&self) -> Option<String> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
    fn save(&self, token: &str) -> Result<(), String> {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(token.to_owned());
        Ok(())
    }
    fn clear(&self) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

/// Bấm vào thông báo Windows thì làm gì.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ToastTarget {
    /// Mở đường dẫn tương đối của ERP.
    Link(String),
    /// Sổ khung trợ lý ra (tab Thông báo).
    List,
    /// Sổ khung ra ở tab chat, đúng đoạn chat (không mở trình duyệt).
    Chat(ChatTarget),
    /// Sổ khung ra ở trang xử lý hồ sơ quy trình (giai đoạn 2).
    Case(String),
    /// Mở cửa sổ họp riêng của trợ lý (link `/meet/<mã>`, mục 5n); mã đã chuẩn hoá.
    Meeting(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToastSpec {
    pub title: String,
    pub body: String,
    pub target: ToastTarget,
}

/// Việc của hệ điều hành.
pub trait Platform: Send + Sync {
    fn toast(&self, spec: ToastSpec);
    fn open_url(&self, url: &str);
    fn set_autostart(&self, enabled: bool);
    /// Sổ khung ra ở tab chat, đúng đoạn (bấm dòng chat trong danh sách).
    fn open_chat(&self, _target: ChatTarget) {}
    /// Cho WebView chat mở địa chỉ đổi phiên (mục 5b). Địa chỉ chứa mã dùng một lần: KHÔNG ghi nhật ký.
    fn chat_load(&self, _url: &str) {}
    /// Tài khoản bị gỡ/đổi: xoá cookie phiên web của WebView chat, về trang trống.
    fn chat_reset(&self) {}
    /// Không xin được phiên chat (mạng/server lỗi; app tự thử lại): để khung hiện thẻ "không tải được".
    fn chat_error(&self, _message: &str) {}
    /// Sổ khung ra (tab Thông báo) để người dùng thấy hộp xác nhận chuyển tài khoản.
    fn request_panel(&self) {}
    /// Sổ khung ra ở trang xử lý hồ sơ quy trình `instance_id` (bấm dòng chuông/toast của hồ sơ).
    fn open_case(&self, _instance_id: &str) {}
    /// Mở cửa sổ họp riêng của trợ lý cho link `/meet/<mã>` (bấm dòng thông báo họp, liên kết ERP từ trang chat); `code` đã chuẩn hoá.
    fn open_meeting(&self, _code: &str) {}
    /// Địa chỉ đổi phiên cho WebView xử lý hồ sơ (chứa mã dùng một lần: KHÔNG ghi nhật ký).
    fn case_load(&self, _url: &str) {}
    /// Không mở được trang xử lý hồ sơ (`next` là trang đã xin): app mở hồ sơ bằng trình duyệt như cũ.
    fn case_error(&self, _next: &str) {}
    /// Số giây người dùng không đụng bàn phím/chuột (để chỉ tự cập nhật khi rảnh).
    fn idle_secs(&self) -> u64 {
        u64::MAX
    }
    /// Chạy bộ cài mới đã kiểm (`--install --silent --update`) rồi thoát app.
    fn apply_update(&self, _installer: &Path) {}
}

/// Báo cho giao diện biết trạng thái đã đổi (giao diện tự lấy `Core::snapshot`).
pub trait UiSink: Send + Sync {
    fn changed(&self);
}

pub struct CoreConfig {
    pub base_url: String,
    /// Thư mục dữ liệu (`notices.json`, `settings.json`).
    pub dir: PathBuf,
    pub device_name: String,
    /// Hệ điều hành gửi server khi liên kết (vd `windows 11 (23H2, build 22631)`).
    pub os: String,
    /// Lịch tự cập nhật (mục 5e).
    pub update: UpdateTiming,
}

pub struct CoreDeps {
    pub tokens: Arc<dyn TokenStore>,
    pub platform: Arc<dyn Platform>,
    pub ui: Arc<dyn UiSink>,
}

/// Lệnh gửi cho bộ điều phối.
#[derive(Debug)]
pub enum Command {
    /// Liên kết bằng cách xin mã rồi chờ người dùng đồng ý trên web (mục 1a).
    Link,
    /// Liên kết bằng mã đã duyệt sẵn từ web (mục 1b). `quiet`: không hiện thông báo "đã sẵn sàng" (triển khai hàng loạt).
    LinkWithCode { code: Secret, quiet: bool },
    CancelLink,
    Unlink,
    OpenNotice(String),
    MarkRead(String),
    MarkAll(Category),
    SetAlert(Category, bool),
    SetMailAlert(bool),
    PauseSecs(u64),
    PauseUntil(u64),
    Resume,
    SetAutostart(bool),
    /// Từ các tác vụ nền (nội bộ).
    Realtime(Event),
    Connection(bool),
    Revoked(String),
    Linked { token: Secret, user_name: String, user_id: Option<String>, quiet: bool },
    /// Mã đã mô tả xong (nội bộ): hỏi người dùng hay đổi ngay.
    CodeDescribed { owner: Option<CodeOwner>, seq: u64 },
    /// Đã chờ mô tả mã đủ lâu (~250ms): hiện hộp hỏi ngay với "tài khoản mới", tên cập nhật sau (nội bộ).
    ShowSwitch { seq: u64 },
    /// Nối lại realtime ngay (máy thức dậy, có mạng lại). `force`: bỏ cả kết nối đang có (sau khi ngủ, socket thường đã chết).
    Reconnect { force: bool },
    /// Người dùng trả lời hộp "Chuyển trợ lý sang tài khoản mới?": `true` = Chuyển, `false` = Giữ như cũ.
    ConfirmSwitch(bool),
    Missed(Vec<Notice>),
    CatchUpDone { ok: bool },
    /// Trạng thái server của các mục máy đang giữ (nội bộ, sau lần bù thông báo): đánh dấu đã đọc và gỡ mục server không còn.
    ServerState { read: Vec<String>, removed: Vec<String> },
    /// Cuộn gần cuối danh sách của một mục: nới cửa sổ thêm `PAGE` mục, và lấy trang cũ hơn từ server nếu máy hết mục.
    More(Category),
    /// Ô tìm/bộ lọc của danh sách một mục (mục 4b): tìm cục bộ trong kho của máy; điều kiện rỗng = bỏ lọc.
    Search(Category, search::Query),
    /// Chỗ/cỡ các cửa sổ công việc/thông báo và cửa sổ họp (theo màn hình) để nhớ sang lần chạy sau.
    SaveLayout(crate::layout::WindowLayout),
    /// Đóng cửa sổ danh sách: lần mở sau về 30 mục.
    ResetWindows,
    /// Kết quả lấy trang cũ hơn (nội bộ).
    Older { category: Category, result: Result<NoticePage, ApiError> },
    /// Tin từ trang chat (cầu nối 5a, đã kiểm dạng).
    Bridge(BridgeMessage),
    /// Khung đang hiện, đang được chọn và đang hiện trang chat (để không bắn toast cho đoạn người dùng đang đọc).
    ChatFocus(bool),
    /// Khu Khách hàng báo hội thoại khách đang mở (`None`: đang ở danh sách) và trang khu có đang hiện không.
    CustomersActive { conversation: Option<String>, visible: bool },
    /// Khung đang hiện, đang được chọn và đang hiện khu Khách hàng.
    CustomersFocus(bool),
    /// Xin phiên web mới cho WebView chat rồi mở `next` (đường dẫn `/desktop/...`).
    ChatSession { next: String },
    /// Kết quả xin phiên (nội bộ).
    ChatSessionDone { next: String, result: Result<Secret, ApiError> },
    /// Trang xử lý hồ sơ đã chạy được (thôi đếm lần xin phiên thất bại của trang hồ sơ).
    CaseReady,
    SetPinned(bool),
    /// Cài đặt "Rung khi có tin mới".
    SetShake(bool),
    /// Cài đặt "Khi chuyển tab ở trợ lý, cửa sổ chi tiết đang mở": giữ nguyên / tự thu nhỏ.
    SetWorkWindowsOnTabSwitch(crate::workwin::OnTabSwitch),
    /// Như trên nhưng cho MỘT khu: bấm khu đó thì cửa sổ chi tiết giữ nguyên hay tự thu nhỏ.
    SetWorkWindowsForTab(Tab, crate::workwin::OnTabSwitch),
    /// Cài đặt "Menu bên trái": thứ tự và khu ẩn ở thanh điều hướng (`nav::resolve` làm sạch trước khi lưu).
    SetNav { order: Vec<Tab>, hidden: Vec<Tab> },
    /// Cài đặt "Biểu tượng nổi luôn nằm trên các cửa sổ khác".
    SetBubbleAlwaysOnTop(bool),
    /// Lưu bề rộng thanh điều hướng trái (logic, đã kẹp khoảng) khi người dùng thả chuột.
    SetRailWidth(f64),
    /// Lưu bố cục chia khung (đã làm sạch).
    SetSplit(crate::split::Split),
    /// Lưu cỡ biểu tượng và cỡ chữ của thanh điều hướng (mức đã kẹp).
    SetRailLook { icon: u8, font: u8 },
    /// Cài đặt "Phím tắt cắt màn hình": tổ hợp mới (đã kiểm bằng `shot::Hotkey::parse`; vắng = giữ phím cũ) và bật/tắt.
    SetScreenshotHotkey { combo: Option<String>, enabled: bool },
    SaveBubble(BubblePlace),
    SavePanelSize { key: String, size: PanelSize },
    /// Nút "Kiểm tra bản mới" (kiểm ngay, kể cả bản đã thử cài trước đó).
    CheckUpdate,
    /// Đóng dòng "Đã cập nhật trợ lý lên bản X".
    DismissUpdated,
    /// Trạng thái tự cập nhật (nội bộ).
    UpdateProgress(UpdateView),
    Shutdown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", tag = "state")]
pub enum LinkView {
    Idle,
    Waiting { user_code: String, verify_url: String },
    Failed { message: String },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemView {
    pub id: String,
    pub title: String,
    pub body: String,
    pub occurred_at: String,
    pub read: bool,
    /// Loại theo phân hệ (`route::kind_of`): mã và nhãn, để hiện nhãn loại và lọc.
    pub kind: &'static str,
    pub kind_label: &'static str,
}

/// Một loại có trong danh sách (để giao diện dựng bộ lọc loại chỉ với loại đang có).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KindView {
    pub id: &'static str,
    pub label: &'static str,
    pub count: usize,
}

/// Điều kiện tìm đang áp cho một mục và số kết quả (trên toàn bộ kho của máy).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchView {
    pub query: search::Query,
    pub matches: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryView {
    pub id: &'static str,
    pub label: &'static str,
    pub unread: usize,
    pub alert: bool,
    /// Chỉ phần "cửa sổ" (mới → cũ), mặc định 30 mục; `unread` ở trên vẫn tính trên TOÀN BỘ kho.
    pub items: Vec<ItemView>,
    /// Còn mục chưa hiện: trên máy hoặc có thể còn trên server.
    pub has_more: bool,
    /// Đang lấy trang cũ hơn từ server.
    pub loading_more: bool,
    /// Đang tìm/lọc (vắng: danh sách thường). Khi có, `items`/`hasMore` là của KẾT QUẢ tìm.
    pub search: Option<SearchView>,
    /// Các loại có trong kho của mục này (bộ lọc loại).
    pub kinds: Vec<KindView>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateView {
    /// `idle` | `checking` | `downloading` | `waiting` (không còn dùng: bản mới cài ngay) | `installing` | `upToDate` | `failed`.
    pub state: &'static str,
    /// Bản mới nhất server báo (nếu đã hỏi được).
    pub latest: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub current: &'static str,
    #[serde(flatten)]
    pub view: UpdateView,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatUnreadView {
    pub internal: usize,
    pub work: usize,
    /// Số do trang chat báo (true) hay đếm tạm theo thông báo chat trên máy (false).
    pub live: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub linked: bool,
    pub connected: bool,
    pub account_name: Option<String>,
    pub link: LinkView,
    pub unread_total: usize,
    pub categories: Vec<CategoryView>,
    pub paused_until: Option<u64>,
    pub paused: bool,
    pub autostart: bool,
    /// Cài đặt "Rung khi có tin mới".
    pub shake: bool,
    /// Cài đặt "Thông báo Mail" của máy này (toast thư mới).
    pub mail_alert: bool,
    /// Số thông báo thư mới CHƯA ĐỌC (huy hiệu của khu Thư). Đếm thông báo `core.mail.received` còn chưa đọc trên máy, không phải tổng thư chưa đọc của hộp thư.
    pub mail_unread: usize,
    /// Cài đặt "Khi chuyển tab ở trợ lý, cửa sổ chi tiết đang mở": `"keep"` | `"minimize"`.
    pub work_windows_on_tab_switch: crate::workwin::OnTabSwitch,
    /// Cài đặt như trên nhưng THEO TỪNG KHU (đủ sáu khu, khu chưa cài riêng mang giá trị chung): `{notification:'keep', internal:'minimize', ...}`.
    pub work_windows_by_tab: BTreeMap<String, crate::workwin::OnTabSwitch>,
    /// Thứ tự đầy đủ của các khu ở thanh điều hướng trái (mã khu) theo lựa chọn của người dùng; mặc định là thứ tự của `panel::ALL_TABS`.
    pub nav_order: Vec<String>,
    /// Các khu người dùng ẩn khỏi thanh điều hướng (mã khu); luôn còn ít nhất một khu hiện.
    pub nav_hidden: Vec<String>,
    /// Bề rộng thanh điều hướng trái (logic) đã kẹp khoảng: trang dùng để vẽ thanh đúng cỡ (nhãn ẩn khi hẹp).
    pub rail_width: f64,
    /// Mức cỡ biểu tượng / cỡ chữ của thanh điều hướng (0–3, mặc định 1): trang đổi ra điểm ảnh.
    pub rail_icon_level: u8,
    pub rail_font_level: u8,
    /// Cài đặt "Biểu tượng nổi luôn nằm trên các cửa sổ khác" (mặc định bật).
    pub bubble_always_on_top: bool,
    /// Phím tắt cắt màn hình (chuỗi chuẩn, ví dụ `Ctrl+Alt+A`) và có bật không. Đăng ký được hay không do app báo riêng (`screenshotHotkeyStatus`).
    pub screenshot_hotkey: String,
    pub screenshot_hotkey_enabled: bool,
    pub now_secs: u64,
    /// Chưa đọc của chat: số do trang chat báo (cùng nguồn với web); trang chưa báo thì đếm theo thông báo chat trên máy.
    pub chat_unread: ChatUnreadView,
    /// Huy hiệu của biểu tượng nổi: Thông báo + Chat nội bộ + Chat công việc.
    pub badge_total: usize,
    /// Đổi mỗi khi số chưa đọc thay đổi vì phần bù lặng lẽ (lần đầu, mục cũ/đã đọc): biểu tượng không rung cho thay đổi đó.
    #[serde(skip)]
    pub quiet_seq: u64,
    /// Đang chuyển tài khoản (từ lúc bấm "Chuyển" tới khi nối được realtime bằng khoá mới).
    pub switching: bool,
    /// `connected` | `connecting` (vừa liên kết/mở app/nối lại, chưa nối được lần nào) | `offline` (đã nối rồi mất) | `idle` (chưa liên kết).
    pub connection: &'static str,
    /// Đang chờ người dùng xác nhận chuyển sang tài khoản khác (mã liên kết từ web khi máy đã gắn tài khoản khác).
    pub switch_request: Option<SwitchRequest>,
    /// Phiên bản đang chạy, bản mới nhất, trạng thái tự cập nhật.
    pub update: UpdateStatus,
    /// Vừa tự cập nhật lên bản này (hiện một dòng trong tab Thông báo tới khi người dùng đóng).
    pub updated_to: Option<String>,
}

enum LinkState {
    Idle,
    Waiting { user_code: String, verify_url: String },
    Failed(String),
}

struct State {
    store: NoticeStore,
    settings: Settings,
    planner: ToastPlanner,
    linked: bool,
    connected: bool,
    link: LinkState,
    /// Số thông báo bỏ lỡ (mới, mục đang bật) gom trong lúc bù, để báo một lần khi xong.
    missed_new: usize,
    catching_up: bool,
    /// Lượt bù hiện tại là lần đồng bộ ĐẦU (máy chưa có con trỏ: vừa liên kết/chuyển tài khoản): chỉ cập nhật số, không toast tóm tắt.
    first_sync: bool,
    /// Tăng mỗi khi số chưa đọc đổi vì phần bù "lặng lẽ" (lần đầu, mục cũ, mục đã đọc): giao diện không rung cho thay đổi đó.
    quiet_seq: u64,
    /// Cửa sổ hiển thị của từng mục (mặc định `PAGE`).
    windows: HashMap<Category, usize>,
    /// Điều kiện tìm đang áp cho từng mục (vắng = danh sách thường).
    searches: HashMap<Category, search::Query>,
    /// Server đã báo còn mục cũ hơn hay không, ở lần hỏi gần nhất (chưa hỏi lần nào thì không có).
    server_more: HashMap<Category, bool>,
    /// Các mục đang lấy trang cũ hơn (chống gọi trùng).
    loading_more: HashSet<Category>,
    /// Số chưa đọc trang chat báo (nội bộ, công việc); `None` khi trang chưa báo.
    chat_unread: Option<(u32, u32)>,
    /// Tin chat (nội bộ, công việc) MỚI tới qua socket trong lần chạy này khi trang chat chưa báo số: cộng vào số trang chat báo lần trước.
    chat_new_since_start: (u32, u32),
    /// Đoạn chat đang mở trong trang chat và trang có đang hiện không (tin `active`).
    chat_active: Option<ChatTarget>,
    chat_page_visible: bool,
    /// Khung đang hiện + được chọn + đang hiện trang chat.
    chat_focused: bool,
    /// Hội thoại KHÁCH đang mở ở khu "Khách hàng" (trang `/customers` nhúng báo `active`), trang khu có đang hiện không, và khung đang hiện + được chọn
    /// + đang hiện khu Khách hàng: để không toast trùng tin của khách người dùng đang xem ở khu này.
    customers_active: Option<String>,
    customers_visible: bool,
    customers_focused: bool,
    /// Đang xin phiên web.
    /// Đang xin phiên: [khung chat, trang hồ sơ].
    session_busy: [bool; 2],
    /// Số lần xin phiên liên tiếp chưa thấy trang chat chạy được (chặn vòng lặp hết hạn → xin lại).
    session_failures: [u32; 2],
    update: UpdateView,
    updated_to: Option<String>,
    /// Mã liên kết chờ người dùng xác nhận chuyển tài khoản (bí mật; ghi đè bằng 0 khi bỏ) và câu hỏi hiện trên giao diện.
    pending_switch: Option<PendingSwitch>,
    /// Số thứ tự lần nhận mã liên kết gần nhất: kết quả mô tả của mã cũ đến muộn thì bỏ (mã mới nhất thắng).
    switch_seq: u64,
    /// Đang chuyển tài khoản (từ lúc bấm "Chuyển"): đo thời gian từng bước để ghi nhật ký.
    switch_started: Option<std::time::Instant>,
    /// Phiên realtime hiện tại đã từng nối được chưa (chưa: "đang kết nối"; rồi mà mất: "mất kết nối").
    session_ready_once: bool,
}

/// Mã liên kết đang chờ người dùng xác nhận chuyển tài khoản.
struct PendingSwitch {
    code: Secret,
    quiet: bool,
    seq: u64,
    /// Hộp hỏi đã hiện trên giao diện chưa.
    shown: bool,
    request: SwitchRequest,
}

impl State {
    fn new(store: NoticeStore, settings: Settings, linked: bool) -> State {
        State {
            store,
            settings,
            planner: ToastPlanner::default(),
            linked,
            connected: false,
            link: LinkState::Idle,
            missed_new: 0,
            catching_up: false,
            first_sync: false,
            quiet_seq: 0,
            windows: HashMap::new(),
            searches: HashMap::new(),
            server_more: HashMap::new(),
            loading_more: HashSet::new(),
            chat_unread: None,
            chat_new_since_start: (0, 0),
            chat_active: None,
            chat_page_visible: false,
            chat_focused: false,
            customers_active: None,
            customers_visible: false,
            customers_focused: false,
            session_busy: [false; 2],
            session_failures: [0; 2],
            update: UpdateView { state: "idle", latest: None, message: None },
            updated_to: None,
            pending_switch: None,
            switch_seq: 0,
            switch_started: None,
            session_ready_once: false,
        }
    }

    fn chat_unread_view(&self) -> ChatUnreadView {
        match self.chat_unread {
            Some((internal, work)) => ChatUnreadView { internal: internal as usize, work: work as usize, live: true },
            // Trang chat của lần chạy này chưa báo số: dùng số trang chat báo lần trước (0 nếu chưa từng), KHÔNG đếm kho cục bộ.
            None => {
                let (internal, work) = self.settings.chat_unread_last.unwrap_or((0, 0));
                ChatUnreadView { internal: (internal + self.chat_new_since_start.0) as usize, work: (work + self.chat_new_since_start.1) as usize, live: false }
            }
        }
    }

    fn window(&self, category: Category) -> usize {
        self.windows.get(&category).copied().unwrap_or(PAGE)
    }

    /// Chặn cửa sổ phình vô hạn khi cuộn mãi mà không còn dữ liệu: tối đa số mục đang có cộng một trang.
    fn clamp_window(&mut self, category: Category) {
        let cap = self.store.count(category) + PAGE;
        let window = self.window(category).min(cap);
        self.windows.insert(category, window);
    }

    /// Server có thể còn mục cũ hơn không. Chưa hỏi lần nào thì coi là CÓ THỂ còn nếu kho máy đã đạt trần ghi đĩa (200); hết chỗ
    /// trong bộ nhớ thì thôi (không lấy thêm vì mục cũ nhất sẽ bị bỏ ngay).
    fn server_may_have_more(&self, category: Category) -> bool {
        if self.store.count(category) >= MAX_IN_MEMORY {
            return false;
        }
        match self.server_more.get(&category) {
            Some(known) => *known,
            None => self.store.count(category) >= MAX_PER_CATEGORY,
        }
    }

    /// Còn mục chưa hiện: trên máy hoặc có thể còn trên server.
    fn has_more(&self, category: Category) -> bool {
        self.window(category) < self.store.count(category) || self.server_may_have_more(category)
    }

    /// Có mục mới chen vào đầu: tăng cửa sổ 1 để giao diện không mất mục đang xem ở cuối.
    fn grow_window(&mut self, category: Category, by: usize) {
        let window = self.window(category) + by;
        self.windows.insert(category, window);
        self.clamp_window(category);
    }
}

struct Inner {
    cfg: CoreConfig,
    deps: CoreDeps,
    api: Api,
    state: Mutex<State>,
    tx: mpsc::UnboundedSender<Command>,
    /// Đánh thức bộ tự cập nhật (nút "Kiểm tra bản mới").
    update_now: Notify,
}

impl Inner {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn notices_path(&self) -> PathBuf {
        self.cfg.dir.join("notices.json")
    }

    fn settings_path(&self) -> PathBuf {
        self.cfg.dir.join("settings.json")
    }

    fn persist(&self, state: &State) {
        if let Err(error) = state.store.save(&self.notices_path()) {
            log::warn(&format!("không lưu được danh sách thông báo: {error}"));
        }
        if let Err(error) = state.settings.save(&self.settings_path()) {
            log::warn(&format!("không lưu được cài đặt: {error}"));
        }
    }

    fn send(&self, command: Command) {
        let _ = self.tx.send(command);
    }

    fn changed(&self) {
        self.deps.ui.changed();
    }
}

/// Tay cầm điều khiển bộ điều phối từ luồng giao diện.
pub struct Core {
    inner: Arc<Inner>,
    thread: Option<std::thread::JoinHandle<()>>,
}

struct SessionHandle {
    stop: watch::Sender<bool>,
    join: JoinHandle<()>,
}

impl SessionHandle {
    fn stop(self) {
        let _ = self.stop.send(true);
        // Phiên tự thoát khi nhận tín hiệu dừng; huỷ thêm để chắc chắn không treo.
        self.join.abort();
    }
}

impl Core {
    pub fn start(cfg: CoreConfig, deps: CoreDeps) -> Core {
        let (tx, rx) = mpsc::unbounded_channel();
        let settings = Settings::load(&cfg.dir.join("settings.json"));
        let store = NoticeStore::load(&cfg.dir.join("notices.json"));
        let linked = deps.tokens.load().is_some();
        let mut state = State::new(store, settings, linked);
        // Vừa tự cập nhật (bản chạy lần trước cũ hơn bản này): hiện "Đã cập nhật trợ lý lên bản X" một lần.
        if state.settings.last_run_version.as_deref().is_some_and(|previous| crate::install::is_newer(APP_VERSION, previous)) {
            state.updated_to = Some(APP_VERSION.to_owned());
        }
        state.settings.last_run_version = Some(APP_VERSION.to_owned());
        // Đã chạy được bản bằng/mới hơn bản từng thử cài: thôi nhớ.
        if state.settings.update_attempted.as_deref().is_some_and(|attempted| !crate::install::is_newer(attempted, APP_VERSION)) {
            state.settings.update_attempted = None;
        }
        let _ = state.settings.save(&cfg.dir.join("settings.json"));
        let inner = Arc::new(Inner {
            api: Api::new(&cfg.base_url).with_os(&cfg.os),
            state: Mutex::new(state),
            cfg,
            deps,
            tx,
            update_now: Notify::new(),
        });
        let runner = inner.clone();
        let thread = std::thread::Builder::new()
            .name("assistant-core".into())
            .spawn(move || {
                let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("không dựng được bộ chạy nền");
                runtime.block_on(run(runner, rx));
            })
            .expect("không tạo được luồng nền");
        Core { inner, thread: Some(thread) }
    }

    pub fn send(&self, command: Command) {
        self.inner.send(command);
    }

    pub fn snapshot(&self) -> Snapshot {
        snapshot(&self.inner.lock())
    }

    pub fn unread_total(&self) -> usize {
        self.inner.lock().store.unread_total()
    }

    pub fn is_linked(&self) -> bool {
        self.inner.lock().linked
    }

    /// Cài đặt hiện tại (vị trí biểu tượng, cỡ khung, ghim...).
    pub fn settings(&self) -> Settings {
        self.inner.lock().settings.clone()
    }

    /// Đường dẫn ERP tuyệt đối của một thông báo (để giao diện mở).
    pub fn url_of(&self, id: &str) -> Option<String> {
        let state = self.inner.lock();
        let item = state.store.get(id)?;
        link_url(&self.inner.cfg.base_url, &item.notice.link)
    }

    /// Dừng và chờ luồng nền kết thúc.
    pub fn shutdown(mut self) {
        self.inner.send(Command::Shutdown);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn item_view(item: &crate::store::StoredNotice) -> ItemView {
    let (kind, kind_label) = route::kind_of(&item.notice.link);
    ItemView {
        id: item.notice.id.clone(),
        title: item.notice.title.clone(),
        body: item.notice.body.clone(),
        occurred_at: item.notice.occurred_at.clone(),
        read: item.read,
        kind,
        kind_label,
    }
}

/// Ảnh chụp một mục: danh sách thường (cửa sổ tải dần, có thể hỏi server thêm) hoặc kết quả tìm cục bộ.
fn category_view(state: &State, category: Category) -> CategoryView {
    let all = state.store.list(category);
    let mut kinds: Vec<KindView> = Vec::new();
    for item in &all {
        let (id, label) = route::kind_of(&item.notice.link);
        match kinds.iter_mut().find(|k| k.id == id) {
            Some(kind) => kind.count += 1,
            None => kinds.push(KindView { id, label, count: 1 }),
        }
    }
    kinds.sort_by_key(|k| route::KINDS.iter().position(|(id, _)| *id == k.id).unwrap_or(usize::MAX));
    let window = state.window(category);
    let (items, has_more, search) = match state.searches.get(&category) {
        Some(query) => {
            let matched: Vec<_> = all.into_iter().filter(|item| query.matches(&item.notice.title, &item.notice.body, &item.notice.link, item.read)).collect();
            let total = matched.len();
            (matched.into_iter().take(window).map(item_view).collect(), total > window, Some(SearchView { query: query.clone(), matches: total }))
        }
        None => (all.into_iter().take(window).map(item_view).collect(), state.has_more(category), None),
    };
    CategoryView {
        id: category.as_str(),
        label: category.label(),
        unread: state.store.unread(category),
        alert: state.settings.alert_enabled(category),
        has_more,
        loading_more: search.is_none() && state.loading_more.contains(&category),
        items,
        search,
        kinds,
    }
}

fn snapshot(state: &State) -> Snapshot {
    let now = clock::now_secs();
    let categories = Category::ALL.iter().map(|category| category_view(state, *category)).collect();
    Snapshot {
        linked: state.linked,
        connected: state.connected,
        account_name: state.settings.account_name.clone(),
        link: match &state.link {
            LinkState::Idle => LinkView::Idle,
            LinkState::Waiting { user_code, verify_url } => LinkView::Waiting { user_code: user_code.clone(), verify_url: verify_url.clone() },
            LinkState::Failed(message) => LinkView::Failed { message: message.clone() },
        },
        unread_total: state.store.unread_total(),
        categories,
        paused_until: state.settings.paused_until,
        paused: state.settings.is_paused(now),
        autostart: state.settings.autostart,
        shake: state.settings.shake,
        mail_alert: state.settings.mail_alerts,
        mail_unread: state.store.unread_where(|notice| crate::route::is_mail_link(&notice.link)),
        work_windows_on_tab_switch: state.settings.work_windows_on_tab_switch,
        work_windows_by_tab: crate::panel::ALL_TABS
            .into_iter()
            .map(|tab| (crate::settings::tab_key(tab).to_owned(), state.settings.on_tab_switch_for(tab)))
            .collect(),
        nav_order: state.settings.nav().order_keys(),
        nav_hidden: state.settings.nav().hidden_keys(),
        rail_width: crate::panel::clamp_rail(state.settings.rail_width),
        rail_icon_level: crate::panel::clamp_rail_level(state.settings.rail_icon_level),
        rail_font_level: crate::panel::clamp_rail_level(state.settings.rail_font_level),
        bubble_always_on_top: state.settings.bubble_always_on_top,
        screenshot_hotkey: state.settings.screenshot_hotkey().label(),
        screenshot_hotkey_enabled: state.settings.screenshot_hotkey_enabled,
        now_secs: now,
        chat_unread: state.chat_unread_view(),
        badge_total: {
            let chat = state.chat_unread_view();
            state.store.unread(Category::Notification) + chat.internal + chat.work
        },
        switch_request: state.pending_switch.as_ref().filter(|p| p.shown).map(|p| p.request.clone()),
        switching: state.switch_started.is_some(),
        connection: if state.connected {
            "connected"
        } else if !state.linked {
            "idle"
        } else if state.session_ready_once {
            "offline"
        } else {
            "connecting"
        },
        quiet_seq: state.quiet_seq,
        update: UpdateStatus { current: APP_VERSION, view: state.update.clone() },
        updated_to: state.updated_to.clone(),
    }
}

async fn run(inner: Arc<Inner>, mut rx: mpsc::UnboundedReceiver<Command>) {
    let mut session: Option<SessionHandle> = None;
    let mut link_task: Option<JoinHandle<()>> = None;

    if let Some(token) = inner.deps.tokens.load() {
        session = Some(start_session(&inner, token));
    }
    if inner.cfg.update.enabled {
        tokio::spawn(updater(inner.clone()));
    }
    inner.changed();

    let mut tick = tokio::time::interval(Duration::from_secs(1));
    let mut last_wall = clock::now_secs();
    loop {
        tokio::select! {
            command = rx.recv() => {
                let Some(command) = command else { break };
                match command {
                    Command::Shutdown => break,
                    Command::Link => {
                        if inner.lock().linked || link_task.as_ref().is_some_and(|task| !task.is_finished()) {
                            continue;
                        }
                        link_task = Some(tokio::spawn(link_flow(inner.clone(), None, false)));
                    }
                    Command::LinkWithCode { code, quiet } => {
                        // Máy chưa liên kết, hoặc IT cài ngầm (`quiet`): đổi mã ngay. Đã liên kết: hỏi server mã này thuộc tài khoản nào
                        // (không tiêu thụ mã, tối đa 3 giây). Cùng tài khoản thì liên kết lại im lặng; khác/không rõ thì hỏi. Hộp hỏi hiện
                        // ngay sau ~250ms với "tài khoản mới" nếu mô tả chưa về, tên cập nhật khi về.
                        let (linked, seq, current) = {
                            let mut state = inner.lock();
                            state.switch_seq += 1;
                            (state.linked, state.switch_seq, current_account(&state))
                        };
                        if !linked || quiet {
                            inner.lock().pending_switch = None;
                            begin_link(&inner, &mut session, &mut link_task, code, quiet);
                            continue;
                        }
                        let secret = code.clone();
                        inner.lock().pending_switch =
                            Some(PendingSwitch { code, quiet, seq, shown: false, request: account::switch_request(&current, None) });
                        let (api, tx) = (inner.api.clone(), inner.tx.clone());
                        tokio::spawn(async move {
                            let describe = tokio::task::spawn_blocking(move || api.describe_code(secret.expose()));
                            let owner = match tokio::time::timeout(SWITCH_DESCRIBE_TIMEOUT, describe).await {
                                Ok(Ok(owner)) => owner,
                                _ => None,
                            };
                            let _ = tx.send(Command::CodeDescribed { owner, seq });
                        });
                        let tx = inner.tx.clone();
                        tokio::spawn(async move {
                            tokio::time::sleep(SWITCH_PROMPT_DELAY).await;
                            let _ = tx.send(Command::ShowSwitch { seq });
                        });
                    }
                    Command::ShowSwitch { seq } => {
                        let show = match inner.lock().pending_switch.as_mut() {
                            Some(pending) if pending.seq == seq && !pending.shown => {
                                pending.shown = true;
                                true
                            }
                            _ => false,
                        };
                        if show {
                            inner.deps.platform.request_panel();
                            inner.changed();
                        }
                    }
                    Command::CodeDescribed { owner, seq } => {
                        let (linked, current) = {
                            let state = inner.lock();
                            (state.linked, current_account(&state))
                        };
                        let mut state = inner.lock();
                        // Mã cũ (đã có mã mới hơn) hoặc người dùng đã trả lời: bỏ.
                        let Some(pending) = state.pending_switch.as_mut().filter(|p| p.seq == seq) else { continue };
                        match account::decide(linked, pending.quiet, &current, owner.as_ref()) {
                            SwitchDecision::Proceed => {
                                let pending = state.pending_switch.take().expect("vừa kiểm");
                                drop(state);
                                begin_link(&inner, &mut session, &mut link_task, pending.code, pending.quiet);
                                inner.changed();
                            }
                            SwitchDecision::Ask { to } => {
                                pending.request = account::switch_request(&current, to.as_deref());
                                let newly = !pending.shown;
                                pending.shown = true;
                                drop(state);
                                if newly {
                                    inner.deps.platform.request_panel();
                                }
                                inner.changed();
                            }
                        }
                    }
                    Command::ConfirmSwitch(accept) => {
                        let pending = inner.lock().pending_switch.take().filter(|p| p.shown);
                        if let (true, Some(pending)) = (accept, pending) {
                            log::info("chuyển tài khoản: bắt đầu");
                            inner.lock().switch_started = Some(std::time::Instant::now());
                            begin_link(&inner, &mut session, &mut link_task, pending.code, pending.quiet);
                        }
                        // "Huỷ": bỏ mã (`Secret` tự ghi đè bằng 0), không đổi gì.
                        inner.changed();
                    }
                    Command::Reconnect { force } => {
                        let (linked, connected) = {
                            let state = inner.lock();
                            (state.linked, state.connected)
                        };
                        if linked && (force || !connected) {
                            if let Some(token) = inner.deps.tokens.load() {
                                log::info(if force { "nối lại realtime (máy thức dậy)" } else { "nối lại realtime (có mạng lại)" });
                                if let Some(handle) = session.take() {
                                    handle.stop();
                                }
                                session = Some(start_session(&inner, token));
                            }
                        }
                    }
                    Command::CancelLink => {
                        if let Some(task) = link_task.take() {
                            task.abort();
                        }
                        let mut state = inner.lock();
                        if matches!(state.link, LinkState::Waiting { .. }) {
                            state.link = LinkState::Idle;
                        }
                        drop(state);
                        inner.changed();
                    }
                    Command::Linked { token, user_name, user_id, quiet } => {
                        link_task = None;
                        if let Some(handle) = session.take() {
                            handle.stop();
                        }
                        {
                            let mut state = inner.lock();
                            state.linked = true;
                            state.link = LinkState::Idle;
                            state.settings.account_name = (!user_name.is_empty()).then_some(user_name);
                            state.settings.account_id = user_id;
                            state.pending_switch = None;
                            inner.persist(&state);
                        }
                        session = Some(start_session(&inner, token.expose().to_owned()));
                        if !quiet {
                            inner.deps.platform.toast(ToastSpec {
                                title: "Trợ lý SVN ERP đã sẵn sàng".into(),
                                body: "Thông báo mới sẽ hiện ở đây khi bạn không mở web.".into(),
                                target: ToastTarget::List,
                            });
                        }
                        match inner.lock().switch_started {
                            Some(started) => log::info(&format!("chuyển tài khoản: đổi mã xong sau {} ms", started.elapsed().as_millis())),
                            None => log::info("đã liên kết tài khoản"),
                        }
                        inner.changed();
                    }
                    Command::Unlink => {
                        if let Some(task) = link_task.take() {
                            task.abort();
                        }
                        if let Some(handle) = session.take() {
                            handle.stop();
                        }
                        // "Gỡ liên kết máy này": báo server gỡ máy (nền, tối đa ~5 giây, lỗi gì cũng vẫn xoá cục bộ ngay).
                        if let Some(old) = inner.deps.tokens.load() {
                            revoke_in_background(&inner, old);
                        }
                        forget_account(&inner, None);
                    }
                    Command::Revoked(reason) => {
                        if let Some(handle) = session.take() {
                            handle.stop();
                        }
                        log::warn(&format!("máy bị gỡ liên kết: {reason}"));
                        forget_account(&inner, Some("Máy này đã được gỡ liên kết khỏi tài khoản. Hãy liên kết lại nếu muốn tiếp tục nhận thông báo."));
                        inner.deps.platform.toast(ToastSpec {
                            title: "SVN ERP · Đã gỡ liên kết".into(),
                            body: "Máy này không còn nhận thông báo. Bấm để xem.".into(),
                            target: ToastTarget::List,
                        });
                    }
                    other => handle(&inner, other),
                }
            }
            _ = tick.tick() => {
                // Đồng hồ thật nhảy xa so với nhịp 1 giây: máy vừa ngủ dậy → socket cũ thường đã chết, nối lại ngay.
                let now = clock::now_secs();
                if woke_up(last_wall, now) {
                    inner.send(Command::Reconnect { force: true });
                }
                last_wall = now;
                let summary = inner.lock().planner.take_summary(clock::now_millis());
                if let Some(count) = summary {
                    inner.deps.platform.toast(ToastSpec { title: "SVN ERP".into(), body: policy::summary_text(count), target: ToastTarget::List });
                }
            }
        }
    }
    if let Some(handle) = session.take() {
        handle.stop();
    }
    if let Some(task) = link_task.take() {
        task.abort();
    }
}

/// Báo server gỡ máy bằng khoá cũ (`DELETE …/devices/self`). Chạy nền, không chặn bộ điều phối hay giao diện;
/// quá 5 giây, lỗi mạng hay 401 (khoá đã bị gỡ) đều bỏ qua. Khoá không bao giờ vào nhật ký.
fn revoke_in_background(inner: &Arc<Inner>, token: String) {
    let api = inner.api.clone();
    tokio::spawn(async move {
        let call = tokio::task::spawn_blocking(move || api.revoke_self(&token));
        match tokio::time::timeout(Duration::from_secs(6), call).await {
            Ok(Ok(Ok(()))) => log::info("đã báo server gỡ máy khỏi tài khoản cũ"),
            Ok(Ok(Err(ApiError::Unauthorized))) => log::info("khoá cũ đã bị server gỡ từ trước"),
            Ok(Ok(Err(error))) => log::warn(&format!("không báo được server gỡ máy (đã xoá cục bộ): {error}")),
            _ => log::warn("báo server gỡ máy quá thời gian (đã xoá cục bộ)"),
        }
    });
}

fn current_account(state: &State) -> CurrentAccount {
    CurrentAccount { user_id: state.settings.account_id.clone(), user_name: state.settings.account_name.clone() }
}

/// Bắt đầu đổi mã lấy khoá: bỏ lượt liên kết đang chờ; nếu đang liên kết thì dừng phiên realtime, gỡ máy khỏi tài khoản cũ bằng khoá cũ
/// (nền, không chặn), xoá khoá/danh sách/phiên web của tài khoản cũ (đĩa + bộ nhớ + cookie WebView), rồi đổi mã.
fn begin_link(inner: &Arc<Inner>, session: &mut Option<SessionHandle>, link_task: &mut Option<JoinHandle<()>>, code: Secret, quiet: bool) {
    if let Some(task) = link_task.take() {
        task.abort();
    }
    if inner.lock().linked {
        if let Some(handle) = session.take() {
            handle.stop();
        }
        if let Some(old) = inner.deps.tokens.load() {
            revoke_in_background(inner, old);
        }
        forget_account(inner, None);
    }
    *link_task = Some(tokio::spawn(link_flow(inner.clone(), Some(code), quiet)));
}

/// Quên tài khoản: xoá khoá, danh sách và tên tài khoản. `message` là lý do hiện cho người dùng (nếu có).
fn forget_account(inner: &Inner, message: Option<&str>) {
    inner.deps.tokens.clear();
    let mut state = inner.lock();
    state.linked = false;
    state.connected = false;
    state.catching_up = false;
    state.missed_new = 0;
    state.windows.clear();
    state.server_more.clear();
    state.loading_more.clear();
    state.store.clear();
    state.settings.account_name = None;
    state.settings.account_id = None;
    state.settings.chat_unread_last = None;
    state.pending_switch = None;
    state.chat_unread = None;
    state.chat_new_since_start = (0, 0);
    state.chat_active = None;
    state.chat_page_visible = false;
    state.customers_active = None;
    state.customers_visible = false;
    state.session_failures = [0; 2];
    state.link = match message {
        Some(text) => LinkState::Failed(text.to_owned()),
        None => LinkState::Idle,
    };
    inner.persist(&state);
    drop(state);
    // Cookie phiên web trong WebView chat thuộc tài khoản cũ: xoá ngay.
    inner.deps.platform.chat_reset();
    inner.changed();
}

/// Tóm tắt "Bạn có N thông báo mới" sau khi bù chỉ đếm mục chưa đọc phát sinh trong chừng này (giây).
pub const MISSED_SUMMARY_WINDOW_SECS: u64 = 24 * 3600;

/// Chờ mô tả mã tối đa chừng này (không chặn người dùng: hộp hỏi đã hiện sau `SWITCH_PROMPT_DELAY`).
pub const SWITCH_DESCRIBE_TIMEOUT: Duration = Duration::from_secs(3);
/// Chưa có mô tả mã sau chừng này thì hiện hộp hỏi ngay với "tài khoản mới".
pub const SWITCH_PROMPT_DELAY: Duration = Duration::from_millis(250);

/// Máy vừa ngủ dậy (hoặc tiến trình bị treo lâu): giữa hai nhịp 1 giây, đồng hồ thật nhảy quá 20 giây.
pub fn woke_up(last_wall_secs: u64, now_wall_secs: u64) -> bool {
    now_wall_secs > last_wall_secs.saturating_add(20)
}

/// Chờ trước lần xin phiên chat thứ `failures` (0: ngay). Giới hạn của server: 30 lần/10 phút/khoá.
pub fn chat_session_delay(failures: u32) -> Duration {
    match failures {
        0 => Duration::ZERO,
        1 => Duration::from_secs(3),
        2 => Duration::from_secs(15),
        3 => Duration::from_secs(60),
        _ => Duration::from_secs(300),
    }
}

/// Phiên cho trang xử lý (ô 1: hồ sơ, công việc, trang phân hệ nhúng) hay khung chat (ô 0).
fn session_slot(next: &str) -> usize {
    usize::from(route::is_page(next))
}

/// Xin phiên web cho khung chat/trang hồ sơ (mục 5b), mỗi loại một lượt tại một thời điểm, chờ tăng dần khi thất bại liên tiếp.
fn request_chat_session(inner: &Arc<Inner>, next: String) {
    let slot = session_slot(&next);
    let (token, delay) = {
        let mut state = inner.lock();
        if state.session_busy[slot] {
            return;
        }
        let Some(token) = inner.deps.tokens.load().filter(|_| state.linked) else {
            drop(state);
            inner.deps.platform.chat_reset();
            return;
        };
        state.session_busy[slot] = true;
        (token, chat_session_delay(state.session_failures[slot]))
    };
    // `next` từ ngoài: chỉ nhận trang của trợ lý (`/desktop/...`), còn lại về trang chat mặc định.
    let allowed = (chat::is_assistant_page(&next) || route::is_page(&next)) && crate::model::valid_link(&next);
    let next = if allowed { next } else { chat::chat_path(&ChatTarget::tab(ChatTab::Internal)) };
    let api = inner.api.clone();
    let tx = inner.tx.clone();
    tokio::spawn(async move {
        tokio::time::sleep(delay).await;
        let query = next.clone();
        let result = match tokio::task::spawn_blocking(move || api.web_session(&token, &query)).await {
            Ok(result) => result,
            Err(error) => Err(ApiError::Network(error.to_string())),
        };
        let _ = tx.send(Command::ChatSessionDone { next, result });
    });
}

fn update_progress(inner: &Inner, state: &'static str, latest: Option<&str>, message: Option<String>) {
    inner.send(Command::UpdateProgress(UpdateView { state, latest: latest.map(str::to_owned), message }));
}

/// Có bản mới hơn bản đang chạy mà chưa cài xong (cập nhật bắt buộc): khung bị chặn dùng, không mở chat/hồ sơ/họp, các khung nhúng bị bỏ.
/// Không chặn khi chưa biết có bản mới (chưa hỏi được máy chủ, máy chủ chưa có bản phát hành) hoặc đã mới nhất.
pub fn update_blocking(view: &UpdateView) -> bool {
    view.latest.as_deref().is_some_and(|latest| crate::install::is_newer(latest, APP_VERSION)) && !matches!(view.state, "upToDate" | "idle")
}

/// Tự cập nhật (mục 5e): kiểm sau `first_delay` rồi mỗi `interval` (hoặc ngay khi bấm "Kiểm tra bản mới"); có bản mới thì tải, kiểm
/// SHA-256 rồi cài NGAY (bản mới là bắt buộc, giao diện chặn dùng trong lúc cập nhật). Không cập nhật nếu bản mới không lớn hơn bản đang chạy; bản đã thử cài mà vẫn chạy bản cũ thì
/// không tự thử lại bản đó (chống vòng lặp tải → cài → chạy lại → tải), chỉ thử khi người dùng bấm kiểm tra.
async fn updater(inner: Arc<Inner>) {
    let timing = inner.cfg.update;
    let mut manual = tokio::select! {
        _ = tokio::time::sleep(timing.first_delay) => false,
        _ = inner.update_now.notified() => true,
    };
    loop {
        match check_update(&inner, manual).await {
            Ok(Some((installer, version))) => {
                // Bản mới là BẮT BUỘC: cài ngay khi đã tải và kiểm xong, không chờ người dùng rảnh tay (giao diện chặn dùng trong lúc cập nhật).
                if !manual {
                    inner.deps.platform.toast(update_toast(&version));
                }
                update_progress(&inner, "installing", Some(&version), None);
                {
                    let mut state = inner.lock();
                    state.settings.update_attempted = Some(version.clone());
                    inner.persist(&state);
                }
                log::info(&format!("cài bản cập nhật {version}"));
                inner.deps.platform.apply_update(&installer);
                return;
            }
            Ok(None) => {}
            Err(error) => {
                log::warn(&format!("chưa cập nhật được: {error}"));
                let latest = inner.lock().update.latest.clone();
                update_progress(&inner, "failed", latest.as_deref(), Some(error));
            }
        }
        manual = tokio::select! {
            _ = tokio::time::sleep(timing.interval) => false,
            _ = inner.update_now.notified() => true,
        };
    }
}

/// Thông báo "có bản mới": cập nhật là bắt buộc, trợ lý tự cài và mở lại ngay.
pub fn update_toast(version: &str) -> ToastSpec {
    ToastSpec {
        title: format!("Trợ lý SVN ERP đang cập nhật lên bản {version}"),
        body: "Bản mới là bắt buộc. Trợ lý tự cài và mở lại sau vài giây.".to_owned(),
        target: ToastTarget::List,
    }
}

/// Kiểm và tải bản mới (nếu có). `Ok(Some((tệp, phiên bản)))`: bộ cài đã kiểm, sẵn sàng cài.
async fn check_update(inner: &Arc<Inner>, manual: bool) -> Result<Option<(PathBuf, String)>, String> {
    let path = inner.cfg.dir.join(update::UPDATE_FILE);
    // Tệp của lần trước (đã cài xong hoặc bị bỏ): dọn.
    let _ = std::fs::remove_file(&path);
    update_progress(inner, "checking", inner.lock().update.latest.as_deref(), None);
    let api = inner.api.clone();
    // Máy chủ ERP giữ `latest.json` 10 phút; đọc thêm thẳng từ GitHub và lấy bản MỚI HƠN (GitHub lỗi/chậm thì dùng của máy chủ).
    let direct_api = inner.api.clone();
    let direct = tokio::task::spawn_blocking(move || direct_api.latest_direct()).await.ok().and_then(Result::ok);
    let latest = match tokio::task::spawn_blocking(move || api.latest()).await.map_err(|e| e.to_string())? {
        Ok(latest) => latest,
        // Máy chủ chưa có nhưng GitHub có: dùng của GitHub.
        Err(ApiError::Server(503)) if direct.is_some() => direct.clone().unwrap_or_else(|| unreachable!()),
        // Server chưa có bản phát hành.
        Err(ApiError::Server(503)) => {
            update_progress(inner, "upToDate", None, Some("Máy chủ chưa có bản phát hành.".into()));
            return Ok(None);
        }
        Err(error) => return Err(error.to_string()),
    };
    // Chọn nguồn: GitHub mới hơn máy chủ thì lấy cả thông tin lẫn bộ cài từ GitHub (SHA-256 kiểm theo đúng `latest.json` đã chọn).
    let (latest, from_github) = match direct {
        Some(direct) if crate::install::is_newer(&direct.version, &latest.version) => (direct, true),
        _ => (latest, false),
    };
    if !update::should_update(APP_VERSION, &latest) {
        update_progress(inner, "upToDate", Some(&latest.version), None);
        return Ok(None);
    }
    let attempted = inner.lock().settings.update_attempted.clone();
    if !manual && attempted.as_deref() == Some(latest.version.as_str()) {
        log::warn(&format!("đã thử cài bản {} nhưng vẫn chạy {APP_VERSION}: không tự thử lại", latest.version));
        update_progress(inner, "failed", Some(&latest.version), Some(format!("Chưa cài được bản {}. Bấm \"Kiểm tra bản mới\" để thử lại.", latest.version)));
        return Ok(None);
    }
    log::info(&format!("có bản mới {} (đang chạy {APP_VERSION}), đang tải", latest.version));
    update_progress(inner, "downloading", Some(&latest.version), None);
    let api = inner.api.clone();
    let bytes = tokio::task::spawn_blocking(move || if from_github { api.installer_direct(update::MAX_INSTALLER) } else { api.installer(update::MAX_INSTALLER) })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    update::verify(&bytes, &latest).map_err(|e| format!("bỏ bản tải về: {e}"))?;
    crate::fsutil::write_atomic(&path, &bytes).map_err(|e| format!("không ghi được bộ cài: {e}"))?;
    Ok(Some((path, latest.version)))
}

/// Các lệnh đổi trạng thái đơn giản (không cần giữ tác vụ nền).
fn handle(inner: &Arc<Inner>, command: Command) {
    let now = clock::now_secs();
    let mut toasts: Vec<ToastSpec> = Vec::new();
    let mut open: Option<String> = None;
    let mut open_chat: Option<ChatTarget> = None;
    let mut chat_load: Option<Secret> = None;
    let mut chat_error: Option<String> = None;
    let mut case_load: Option<Secret> = None;
    let mut case_error: Option<String> = None;
    let mut open_case: Option<String> = None;
    let mut open_meeting: Option<String> = None;
    let mut reset_remote = false;
    let mut autostart: Option<bool> = None;
    let mut revoke = false;
    // Báo server các mục vừa đọc (ids) hoặc cả một mục (category) để lần mở sau và máy khác thấy đã đọc.
    let mut read_sync: Option<(Vec<String>, Option<Category>)> = None;
    {
        let mut state = inner.lock();
        match command {
            Command::OpenNotice(id) => {
                if let Some(item) = state.store.get(&id) {
                    // Mọi thông báo xử lý ngay trong trợ lý (mục 6): tab chat đúng đoạn, hoặc trang xử lý trong khung; chỉ loại không nhúng
                    // được mới mở trình duyệt.
                    match route::route(&item.notice.link) {
                        NoticeRoute::Chat(target) => open_chat = Some(target),
                        NoticeRoute::Page(page) => open_case = Some(page),
                        NoticeRoute::Meeting(code) => open_meeting = Some(code),
                        NoticeRoute::Browser => open = link_url(&inner.cfg.base_url, &item.notice.link),
                    }
                }
                if state.store.mark_read(&id) {
                    read_sync = Some((vec![id], None));
                }
            }
            Command::MarkRead(id) => {
                if state.store.mark_read(&id) {
                    read_sync = Some((vec![id], None));
                }
            }
            Command::MarkAll(category) => {
                if state.store.mark_all_read(category) > 0 {
                    read_sync = Some((Vec::new(), Some(category)));
                }
            }
            Command::ServerState { read, removed } => {
                for id in &read {
                    state.store.mark_read(id);
                }
                if !removed.is_empty() {
                    state.store.remove(&removed);
                }
            }
            Command::SetAlert(category, enabled) => state.settings.set_alert(category, enabled),
            Command::SetMailAlert(enabled) => state.settings.set_mail_alert(enabled),
            Command::PauseSecs(secs) => state.settings.pause_for(now, secs.min(14 * 86_400)),
            Command::PauseUntil(ts) => {
                if ts > now && ts <= now + 14 * 86_400 {
                    state.settings.paused_until = Some(ts);
                }
            }
            Command::Resume => state.settings.paused_until = None,
            Command::SetAutostart(enabled) => {
                state.settings.autostart = enabled;
                autostart = Some(enabled);
            }
            Command::Connection(connected) => state.connected = connected,
            Command::ResetWindows => state.windows.clear(),
            Command::Search(category, query) => {
                if query.is_empty() {
                    state.searches.remove(&category);
                } else {
                    state.searches.insert(category, query);
                }
                state.windows.insert(category, PAGE);
            }
            // Đang tìm: chỉ nới cửa sổ trên kết quả cục bộ (không hỏi server trang cũ hơn).
            Command::More(category) if state.searches.contains_key(&category) => {
                let widened = state.window(category) + PAGE;
                state.windows.insert(category, widened);
            }
            Command::More(category) => {
                let count = state.store.count(category);
                let widened = (state.window(category) + PAGE).min(count + PAGE);
                state.windows.insert(category, widened);
                // Máy không đủ mục để lấp cửa sổ mới mà server có thể còn: lấy trang cũ hơn (một lượt tại một thời điểm).
                if widened > count && count > 0 && state.server_may_have_more(category) && !state.loading_more.contains(&category) {
                    state.loading_more.insert(category);
                    let before = state.store.oldest_id(category).map(str::to_owned);
                    drop(state);
                    spawn_older(inner.clone(), category, before);
                    inner.changed();
                    return;
                }
            }
            Command::Older { category, result } => {
                state.loading_more.remove(&category);
                match result {
                    Ok(page) => {
                        for notice in page.items {
                            // Mục cũ chỉ vào kho (không đổi con trỏ bù, không đổi cửa sổ, không báo); `read` của server được áp dụng.
                            state.store.insert(notice, now);
                        }
                        state.quiet_seq += 1;
                        state.server_more.insert(category, page.has_more);
                        state.clamp_window(category);
                    }
                    Err(ApiError::Unauthorized) => revoke = true,
                    // Lỗi mạng: không đổi dữ liệu, cho phép thử lại ở lần cuộn sau.
                    Err(error) => log::warn(&format!("không lấy được trang cũ hơn: {error}")),
                }
            }
            Command::Realtime(Event::Ready) => {
                state.connected = true;
                state.session_ready_once = true;
                if let Some(started) = state.switch_started.take() {
                    log::info(&format!("chuyển tài khoản: đã kết nối realtime sau {} ms", started.elapsed().as_millis()));
                }
                if !state.catching_up {
                    state.catching_up = true;
                    let after = state.store.cursor().map(str::to_owned);
                    state.first_sync = after.is_none();
                    drop(state);
                    spawn_catch_up(inner.clone(), after);
                    inner.changed();
                    return;
                }
            }
            // Việc đã xong ở nơi khác (duyệt, hoàn thành...): máy chủ gỡ thông báo "cần xử lý" tương ứng, kho cục bộ gỡ theo để khỏi nhầm lẫn/trùng.
            Command::Realtime(Event::NoticesRemoved(ids)) => {
                let removed = state.store.remove(&ids);
                if removed > 0 {
                    log::info(&format!("đã gỡ {removed} thông báo vì việc đã xong"));
                }
            }
            Command::Realtime(Event::Notice(notice)) => {
                let is_new = state.store.insert(notice.clone(), now);
                if is_new {
                    state.store.set_cursor(&notice.id);
                    state.grow_window(notice.category, 1);
                    match notice.category {
                        Category::Chat => state.chat_new_since_start.0 += 1,
                        Category::WorkChat => state.chat_new_since_start.1 += 1,
                        Category::Notification => {}
                    }
                }
                let chat_target = ChatTab::of_category(notice.category).and_then(|_| chat::target_from_link(&notice.link));
                // Người dùng đang đọc đúng đoạn chat này trong khung (khung hiện + được chọn): không báo trùng.
                let reading = chat_target.is_some()
                    && (chat::reading_now(state.chat_active.as_ref(), state.chat_page_visible, state.chat_focused, &notice.link)
                        || chat::reading_customer(state.customers_active.as_deref(), state.customers_visible, state.customers_focused, &notice.link));
                // Chẩn đoán "có tin chat mà không thấy toast": ghi lý do (không ghi nội dung) cho tin chat nội bộ / chat công việc bị bỏ toast.
                let block = if reading { Some("người dùng đang đọc đúng đoạn chat này trong khung") } else { policy::alert_block_reason(&notice, is_new, &state.settings, now) };
                if let (Some(reason), Category::Chat | Category::WorkChat) = (block, notice.category) {
                    log::info(&format!("không toast tin {}: {reason}", notice.category.as_str()));
                }
                let planned = if block.is_none() { Some(state.planner.offer(clock::now_millis())) } else { None };
                if planned == Some(Plan::Hold) && matches!(notice.category, Category::Chat | Category::WorkChat) {
                    log::info("tin chat được gộp vào thông báo tóm tắt (quá 3 toast trong 10 giây)");
                }
                if planned == Some(Plan::Show) {
                    let target = match route::route(&notice.link) {
                        NoticeRoute::Chat(target) => ToastTarget::Chat(target),
                        NoticeRoute::Page(page) => ToastTarget::Case(page),
                        NoticeRoute::Meeting(code) => ToastTarget::Meeting(code),
                        NoticeRoute::Browser => ToastTarget::Link(notice.link.clone()),
                    };
                    toasts.push(ToastSpec { title: notice.title.clone(), body: notice.body.clone(), target });
                }
            }
            Command::Missed(items) => {
                // Bù thông báo (kể cả chuông CŨ trước khi liên kết, hợp đồng 3b): mục `read` vào kho là đã đọc; mục đã có mà server
                // báo đã đọc thì đánh dấu đã đọc. Tóm tắt "N thông báo mới" chỉ đếm mục chưa đọc trong 24 giờ, và không đếm ở lần
                // đồng bộ đầu (vừa liên kết/chuyển tài khoản).
                let mut notable = false;
                for notice in items {
                    let enabled = state.settings.alert_enabled(notice.category);
                    let last_id = notice.id.clone();
                    let category = notice.category;
                    let worth_summary = !notice.read && now.saturating_sub(notice.occurred_secs()) <= MISSED_SUMMARY_WINDOW_SECS;
                    if state.store.insert(notice, now) {
                        state.grow_window(category, 1);
                        if enabled && worth_summary && !state.first_sync {
                            state.missed_new += 1;
                            notable = true;
                        }
                    }
                    state.store.set_cursor(&last_id);
                }
                if !notable {
                    state.quiet_seq += 1;
                }
            }
            Command::CatchUpDone { ok: _ } => {
                state.catching_up = false;
                state.first_sync = false;
                let count = std::mem::take(&mut state.missed_new);
                if count > 0 && !state.settings.is_paused(now) {
                    toasts.push(ToastSpec {
                        title: "SVN ERP".into(),
                        body: format!("Bạn có {count} thông báo mới"),
                        target: ToastTarget::List,
                    });
                }
            }
            Command::Bridge(message) => match message {
                BridgeMessage::Unread { internal, work } => {
                    state.chat_unread = Some((internal, work));
                    state.chat_new_since_start = (0, 0);
                    state.settings.chat_unread_last = Some((internal, work));
                    // Trang chat đã đăng nhập và chạy được: thôi đếm lần xin phiên thất bại.
                    state.session_failures[0] = 0;
                }
                BridgeMessage::Active { target, visible } => {
                    state.chat_active = Some(target);
                    state.chat_page_visible = visible;
                }
                // Liên kết ERP từ trang (chat, trang xử lý): mở NGAY TRONG TRỢ LÝ nếu định tuyến được (đoạn chat, trang xử lý), còn lại
                // trình duyệt.
                BridgeMessage::OpenExternal(url) => match route::relative_to(&inner.cfg.base_url, &url).map(|link| route::route_link(&link)) {
                    Some(NoticeRoute::Chat(target)) => open_chat = Some(target),
                    Some(NoticeRoute::Page(page)) => open_case = Some(page),
                    Some(NoticeRoute::Meeting(code)) => open_meeting = Some(code),
                    _ => match chat::external_url(&inner.cfg.base_url, &url) {
                        Some(url) => open = Some(url),
                        None => log::warn("bỏ qua yêu cầu mở địa chỉ không hợp lệ từ trang chat"),
                    },
                },
                BridgeMessage::SessionExpired => {
                    let target = state.chat_active.clone().unwrap_or_else(|| ChatTarget::tab(ChatTab::Internal));
                    drop(state);
                    request_chat_session(inner, chat::chat_path(&target));
                    inner.changed();
                    return;
                }
                // `work-detail` (mở cửa sổ công việc riêng) do app (platform) xử lý, không đổi dữ liệu của bộ điều phối.
                // `doc-drag` chỉ được app (khung) chuyển giữa hai trang, không bao giờ vào bộ điều phối.
                // `assistant` (tab Trợ lý AI có hay không) chỉ đổi giao diện của khung.
                // `log` do app ghi thẳng vào nhật ký.
                BridgeMessage::Ready
                | BridgeMessage::Back
                | BridgeMessage::WorkDetail { .. }
                | BridgeMessage::DocDrag { .. }
                | BridgeMessage::Assistant { .. }
                | BridgeMessage::Documents { .. }
                | BridgeMessage::Meetings { .. }
                | BridgeMessage::Calendar { .. }
                | BridgeMessage::Requests { .. }
                | BridgeMessage::BrandIcons(_)
                | BridgeMessage::Module { .. }
                // Số chưa đọc của khu Khách hàng chỉ là huy hiệu ở thanh điều hướng (platform giữ trong `Panel`), không vào bộ điều phối.
                | BridgeMessage::CustomersUnread { .. }
                | BridgeMessage::Call { .. }
                // `meeting` (trang xin mở cửa sổ họp riêng) do app (platform) xử lý, không vào bộ điều phối.
                | BridgeMessage::Meeting { .. }
                | BridgeMessage::Screenshot { .. }
                | BridgeMessage::Log { .. } => {}
                // `open-in-window` chỉ có nghĩa với trang chi tiết ở cửa sổ riêng (platform xử lý); từ trang chat thì bỏ và ghi nhật ký.
                BridgeMessage::OpenInWindow { .. } => log::warn("bỏ tin open-in-window: không phải từ cửa sổ chi tiết"),
                // Xử lý xong bước của hồ sơ: các thông báo của hồ sơ đó coi như đã đọc.
                BridgeMessage::CaseDone { instance_id, action } => {
                    let ids: Vec<String> = state
                        .store
                        .list_window(Category::Notification, usize::MAX)
                        .into_iter()
                        .filter(|item| match route::route(&item.notice.link) {
                            NoticeRoute::Page(page) => route::case_of_page(&page).as_deref() == Some(instance_id.as_str()),
                            _ => false,
                        })
                        .map(|item| item.notice.id.clone())
                        .collect();
                    let mut changed = Vec::new();
                    for id in ids {
                        if state.store.mark_read(&id) {
                            changed.push(id);
                        }
                    }
                    if !changed.is_empty() {
                        read_sync = Some((changed, None));
                    }
                    log::info(&format!("đã xử lý hồ sơ trong khung ({})", action.unwrap_or_default()));
                }
            },
            Command::ChatFocus(focused) => state.chat_focused = focused,
            Command::CustomersActive { conversation, visible } => {
                state.customers_active = conversation;
                state.customers_visible = visible;
            }
            Command::CustomersFocus(focused) => state.customers_focused = focused,
            Command::ChatSession { next } => {
                drop(state);
                request_chat_session(inner, next);
                inner.changed();
                return;
            }
            Command::CaseReady => state.session_failures[1] = 0,
            Command::ChatSessionDone { next, result } if session_slot(&next) == 1 => {
                state.session_busy[1] = false;
                match result {
                    Ok(url) if state.linked => {
                        state.session_failures[1] = state.session_failures[1].saturating_add(1);
                        case_load = Some(url);
                    }
                    Ok(_) => {}
                    Err(ApiError::Unauthorized) => revoke = true,
                    Err(error) => {
                        // Trang hồ sơ không mở được: không tự thử lại, mở hồ sơ trên trình duyệt như cũ.
                        log::warn(&format!("không xin được phiên cho trang hồ sơ: {error}"));
                        case_error = Some(next);
                    }
                }
            }
            Command::ChatSessionDone { next, result } => {
                state.session_busy[0] = false;
                match result {
                    Ok(url) if state.linked => {
                        // Đếm tới khi trang chat báo `unread` (đã đăng nhập được), để phiên hỏng liên tục không bị xin dồn dập.
                        state.session_failures[0] = state.session_failures[0].saturating_add(1);
                        chat_load = Some(url);
                        log::info("phiên chat mới đã sẵn sàng");
                    }
                    Ok(_) => {}
                    Err(ApiError::Unauthorized) => revoke = true,
                    Err(error) => {
                        log::warn(&format!("không xin được phiên chat: {error}"));
                        chat_error = Some(match error {
                            ApiError::Network(_) => "Không kết nối được máy chủ. Trợ lý sẽ tự thử lại.".to_owned(),
                            _ => "Máy chủ chưa mở được chat. Trợ lý sẽ tự thử lại.".to_owned(),
                        });
                        state.session_failures[0] = state.session_failures[0].saturating_add(1);
                        if state.linked {
                            // Mạng/server lỗi: tự thử lại theo thời gian chờ tăng dần.
                            drop(state);
                            if let Some(message) = chat_error.take() {
                                inner.deps.platform.chat_error(&message);
                            }
                            request_chat_session(inner, next);
                            inner.changed();
                            return;
                        }
                    }
                }
            }
            Command::SetPinned(pinned) => state.settings.pinned = pinned,
            Command::SetShake(enabled) => state.settings.shake = enabled,
            Command::SaveBubble(place) => state.settings.bubble = Some(place),
            Command::SavePanelSize { key, size } => state.settings.remember_panel_size(&key, size),
            Command::SaveLayout(layout) => state.settings.windows = layout,
            Command::SetWorkWindowsOnTabSwitch(value) => state.settings.work_windows_on_tab_switch = value,
            Command::SetWorkWindowsForTab(tab, value) => {
                state.settings.work_windows_by_tab.insert(crate::settings::tab_key(tab).to_owned(), value);
            }
            Command::SetNav { order, hidden } => {
                let keys = |tabs: &[Tab]| tabs.iter().map(|tab| crate::settings::tab_key(*tab).to_owned()).collect::<Vec<_>>();
                state.settings.set_nav(&keys(&order), &keys(&hidden));
            }
            Command::SetBubbleAlwaysOnTop(enabled) => state.settings.bubble_always_on_top = enabled,
            Command::SetRailWidth(width) => state.settings.rail_width = Some(crate::panel::clamp_rail(Some(width))),
            Command::SetSplit(mut split) => {
                split.sanitize(|_| true);
                state.settings.split = split;
            }
            Command::SetScreenshotHotkey { combo, enabled } => {
                if let Err(error) = state.settings.set_screenshot_hotkey(combo.as_deref(), enabled) {
                    crate::log::warn(&format!("bỏ phím tắt cắt màn hình không hợp lệ: {}", error.message()));
                }
            }
            Command::SetRailLook { icon, font } => {
                state.settings.rail_icon_level = Some(crate::panel::clamp_rail_level(Some(icon)));
                state.settings.rail_font_level = Some(crate::panel::clamp_rail_level(Some(font)));
            }
            Command::CheckUpdate => {
                if inner.cfg.update.enabled && !matches!(state.update.state, "checking" | "downloading" | "installing") {
                    state.update.state = "checking";
                    state.update.message = None;
                    inner.update_now.notify_one();
                }
            }
            Command::DismissUpdated => state.updated_to = None,
            Command::UpdateProgress(view) => {
                let was_blocking = update_blocking(&state.update);
                state.update = view;
                // Vừa phát hiện bản mới bắt buộc: bỏ các khung nhúng đang mở (chat, hồ sơ, tài liệu, họp...) để lớp phủ cập nhật không bị che.
                reset_remote = !was_blocking && update_blocking(&state.update);
            }
            _ => {}
        }
        inner.persist(&state);
    }
    if revoke {
        inner.send(Command::Revoked("khoá thiết bị không còn hiệu lực".into()));
    }
    if let Some((ids, category)) = read_sync {
        spawn_mark_read(inner.clone(), ids, category);
    }
    if let Some(enabled) = autostart {
        inner.deps.platform.set_autostart(enabled);
    }
    if let Some(url) = open {
        inner.deps.platform.open_url(&url);
    }
    // Cập nhật bắt buộc đang chờ: không mở thêm khung nhúng nào (chat, hồ sơ, họp), kể cả từ thông báo hay bấm tab.
    let blocked = update_blocking(&inner.lock().update);
    if blocked {
        open_chat = None;
        chat_load = None;
        case_load = None;
        open_case = None;
        open_meeting = None;
    }
    if reset_remote {
        inner.deps.platform.chat_reset();
    }
    if let Some(target) = open_chat {
        inner.deps.platform.open_chat(target);
    }
    if let Some(url) = chat_load {
        inner.deps.platform.chat_load(url.expose());
    }
    if let Some(message) = chat_error {
        inner.deps.platform.chat_error(&message);
    }
    if let Some(url) = case_load {
        inner.deps.platform.case_load(url.expose());
    }
    if let Some(next) = case_error {
        inner.deps.platform.case_error(&next);
    }
    if let Some(instance_id) = open_case {
        inner.deps.platform.open_case(&instance_id);
    }
    if let Some(code) = open_meeting {
        inner.deps.platform.open_meeting(&code);
    }
    for toast in toasts {
        inner.deps.platform.toast(toast);
    }
    inner.changed();
}

fn start_session(inner: &Arc<Inner>, token: String) -> SessionHandle {
    {
        let mut state = inner.lock();
        state.session_ready_once = false;
        state.connected = false;
    }
    inner.changed();
    let (stop_tx, stop_rx) = watch::channel(false);
    let join = tokio::spawn(supervise(inner.clone(), token, stop_rx));
    SessionHandle { stop: stop_tx, join }
}

/// Giữ kết nối realtime: nối lại khi đứt, dừng khi máy bị gỡ.
async fn supervise(inner: Arc<Inner>, token: String, mut stop: watch::Receiver<bool>) {
    let mut backoff = Backoff::default();
    loop {
        if *stop.borrow() {
            return;
        }
        let conn = Connection { base_url: inner.cfg.base_url.clone(), token: token.clone(), app_version: APP_VERSION.to_owned() };
        let tx = inner.tx.clone();
        let mut on_event = move |event: Event| {
            let _ = tx.send(Command::Realtime(event));
        };
        let end = realtime::run_session(&conn, &mut on_event, &mut stop).await;
        inner.send(Command::Connection(false));
        match end {
            SessionEnd::Stopped => return,
            SessionEnd::Revoked(reason) => {
                inner.send(Command::Revoked(reason));
                return;
            }
            SessionEnd::Rejected(reason) => {
                inner.send(Command::Revoked(reason));
                return;
            }
            SessionEnd::Closed { ready, why } => {
                log::info(&format!("mất kết nối: {why}"));
                if ready {
                    backoff.reset();
                } else {
                    // Chưa xác thực xong: có thể token đã bị thu hồi mà server chỉ đóng kết nối. Hỏi nhanh bằng HTTP.
                    let api = inner.api.clone();
                    let probe_token = token.clone();
                    let result = tokio::task::spawn_blocking(move || api.notices(&probe_token, None, 1)).await;
                    if matches!(result, Ok(Err(ApiError::Unauthorized))) {
                        inner.send(Command::Revoked("khoá thiết bị không còn hiệu lực".into()));
                        return;
                    }
                }
                let delay = backoff.next_delay_ms(fastrand::f64());
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_millis(delay)) => {}
                    _ = stop.changed() => {}
                }
            }
        }
    }
}

/// Lấy thông báo bỏ lỡ từ server (tối đa 10 trang x 100 mục), gửi từng trang về bộ điều phối.
fn spawn_catch_up(inner: Arc<Inner>, mut after: Option<String>) {
    tokio::spawn(async move {
        let Some(token) = inner.deps.tokens.load() else {
            inner.send(Command::CatchUpDone { ok: false });
            return;
        };
        let mut ok = true;
        for _ in 0..10 {
            let api = inner.api.clone();
            let (page_token, page_after) = (token.clone(), after.clone());
            let result = tokio::task::spawn_blocking(move || api.notices(&page_token, page_after.as_deref(), 100)).await;
            match result {
                Ok(Ok(page)) => {
                    let last = page.items.last().map(|n| n.id.clone());
                    let empty = page.items.is_empty();
                    inner.send(Command::Missed(page.items));
                    if empty || !page.has_more {
                        break;
                    }
                    match last {
                        Some(id) => after = Some(id),
                        None => break,
                    }
                }
                Ok(Err(ApiError::Unauthorized)) => {
                    inner.send(Command::Revoked("khoá thiết bị không còn hiệu lực".into()));
                    ok = false;
                    break;
                }
                Ok(Err(error)) => {
                    log::warn(&format!("không bù được thông báo bỏ lỡ: {error}"));
                    ok = false;
                    break;
                }
                Err(_) => {
                    ok = false;
                    break;
                }
            }
        }
        inner.send(Command::CatchUpDone { ok });
        if ok {
            sync_state(&inner, &token).await;
        }
    });
}

/// Báo server các mục vừa đọc trong trợ lý. Lỗi (mất mạng, server cũ chưa có đường này) chỉ ghi nhật ký: lần đồng bộ sau
/// `sync_state` sẽ báo bù những mục đã đọc cục bộ mà server chưa biết.
fn spawn_mark_read(inner: Arc<Inner>, ids: Vec<String>, category: Option<Category>) {
    tokio::spawn(async move {
        let Some(token) = inner.deps.tokens.load() else { return };
        let batches: Vec<Vec<String>> = if category.is_some() { vec![Vec::new()] } else { ids.chunks(api::STATE_BATCH).map(<[String]>::to_vec).collect() };
        for batch in batches {
            let api = inner.api.clone();
            let page_token = token.clone();
            match tokio::task::spawn_blocking(move || api.mark_read(&page_token, &batch, category)).await {
                Ok(Ok(())) => {}
                Ok(Err(ApiError::Unauthorized)) => {
                    inner.send(Command::Revoked("khoá thiết bị không còn hiệu lực".into()));
                    return;
                }
                Ok(Err(error)) => {
                    log::warn(&format!("không báo được trạng thái đã đọc: {error}"));
                    return;
                }
                Err(_) => return,
            }
        }
    });
}

/// Đồng bộ trạng thái đã đọc/đã gỡ với server sau mỗi lần bù thông báo (khởi động, nối lại mạng): hỏi từng lô 200 mục đang giữ;
/// mục server báo đã đọc (đọc trên web) thì đánh dấu đã đọc, mục server không còn thì gỡ; mục đã đọc cục bộ mà server chưa biết thì báo lên.
async fn sync_state(inner: &Arc<Inner>, token: &str) {
    let local: Vec<(String, bool)> = inner.lock().store.ids_with_read();
    for chunk in local.chunks(api::STATE_BATCH) {
        let ids: Vec<String> = chunk.iter().map(|(id, _)| id.clone()).collect();
        let api = inner.api.clone();
        let page_token = token.to_owned();
        let state = match tokio::task::spawn_blocking(move || api.notices_state(&page_token, &ids)).await {
            Ok(Ok(state)) => state,
            Ok(Err(ApiError::Unauthorized)) => {
                inner.send(Command::Revoked("khoá thiết bị không còn hiệu lực".into()));
                return;
            }
            Ok(Err(error)) => {
                log::warn(&format!("không đồng bộ được trạng thái đã đọc: {error}"));
                return;
            }
            Err(_) => return,
        };
        // Đã đọc ở máy nhưng server chưa biết (lần trước mất mạng): báo lên.
        let behind: Vec<String> = chunk.iter().filter(|(id, read)| *read && !state.read.contains(id) && !state.removed.contains(id)).map(|(id, _)| id.clone()).collect();
        if !behind.is_empty() {
            let api = inner.api.clone();
            let page_token = token.to_owned();
            let _ = tokio::task::spawn_blocking(move || api.mark_read(&page_token, &behind, None)).await;
        }
        if !state.read.is_empty() || !state.removed.is_empty() {
            inner.send(Command::ServerState { read: state.read, removed: state.removed });
        }
    }
}

/// Lấy một trang mục cũ hơn từ server rồi gửi kết quả về bộ điều phối (kể cả khi lỗi, để gỡ cờ "đang tải").
fn spawn_older(inner: Arc<Inner>, category: Category, before: Option<String>) {
    tokio::spawn(async move {
        let result = match inner.deps.tokens.load() {
            None => Err(ApiError::Network("máy chưa liên kết".into())),
            Some(token) => {
                let api = inner.api.clone();
                match tokio::task::spawn_blocking(move || api.notices_older(&token, before.as_deref(), category, PAGE as u32)).await {
                    Ok(result) => result,
                    Err(error) => Err(ApiError::Network(error.to_string())),
                }
            }
        };
        inner.send(Command::Older { category, result });
    });
}

/// Luồng liên kết: (xin mã nếu chưa có) → mở trang xác nhận → hỏi kết quả tới khi xong.
async fn link_flow(inner: Arc<Inner>, preapproved: Option<Secret>, quiet: bool) {
    let preapproved_now = preapproved.is_some();
    let fail = |message: &str| {
        let mut state = inner.lock();
        state.switch_started = None;
        state.link = LinkState::Failed(message.to_owned());
        drop(state);
        inner.changed();
    };

    // Mã thiết bị là bí mật dùng một lần: giữ trong `Secret` (ghi đè bằng 0 khi `link_flow` kết thúc, dù thành công hay lỗi).
    let (device_code, interval, expires_in) = match preapproved {
        Some(code) => (code, 2, 900),
        None => {
            let api = inner.api.clone();
            let name = inner.cfg.device_name.clone();
            match tokio::task::spawn_blocking(move || api.request_link(&name)).await {
                Ok(Ok(request)) => {
                    let Some(url) = verify_target(&inner.cfg.base_url, &request.verify, &request.user_code) else {
                        fail("Máy chủ trả mã liên kết không hợp lệ.");
                        return;
                    };
                    {
                        let mut state = inner.lock();
                        state.link = LinkState::Waiting { user_code: request.user_code.clone(), verify_url: url.clone() };
                    }
                    inner.changed();
                    inner.deps.platform.open_url(&url);
                    inner.deps.platform.toast(ToastSpec {
                        title: "Liên kết SVN ERP".into(),
                        body: format!("Mã xác nhận của bạn: {}. Kiểm tra mã trên trang web rồi bấm Đồng ý.", request.user_code),
                        target: ToastTarget::List,
                    });
                    (Secret::new(request.device_code), request.interval, request.expires_in)
                }
                Ok(Err(error)) => {
                    log::warn(&format!("không xin được mã liên kết: {error}"));
                    fail("Không kết nối được máy chủ để liên kết. Kiểm tra mạng rồi thử lại.");
                    return;
                }
                Err(_) => {
                    fail("Không liên kết được. Hãy thử lại.");
                    return;
                }
            }
        }
    };

    let deadline = tokio::time::Instant::now() + Duration::from_secs(expires_in);
    // Mã duyệt sẵn (chuyển tài khoản, tệp có mã): đổi ngay, không chờ nhịp hỏi đầu tiên.
    let mut wait = !preapproved_now;
    loop {
        if wait {
            tokio::time::sleep(Duration::from_secs(interval)).await;
        }
        wait = true;
        if tokio::time::Instant::now() >= deadline {
            fail("Mã liên kết đã hết hạn. Hãy thử lại.");
            return;
        }
        let api = inner.api.clone();
        let (code, name) = (device_code.clone(), inner.cfg.device_name.clone());
        match tokio::task::spawn_blocking(move || api.poll_link(code.expose(), &name)).await {
            Ok(Ok(PollResult::Pending)) => {}
            Ok(Ok(PollResult::Approved { device_token, user_name, user_id })) => {
                // Liên kết lại khi còn khoá cũ (luồng xin mã): gỡ máy khỏi tài khoản cũ sau khi đã lưu khoá mới.
                let previous = inner.deps.tokens.load().filter(|old| *old != device_token);
                if let Err(error) = inner.deps.tokens.save(&device_token) {
                    log::warn(&format!("không lưu được khoá liên kết: {error}"));
                    fail("Không lưu được khoá liên kết vào Windows. Hãy thử lại.");
                    return;
                }
                if let Some(old) = previous {
                    revoke_in_background(&inner, old);
                }
                inner.send(Command::Linked { token: Secret::new(device_token), user_name, user_id, quiet });
                return;
            }
            Ok(Ok(PollResult::Denied)) => {
                fail("Yêu cầu liên kết đã bị từ chối.");
                return;
            }
            Ok(Ok(PollResult::Expired)) => {
                fail("Mã liên kết đã hết hạn. Hãy thử lại.");
                return;
            }
            Ok(Err(ApiError::Unauthorized)) => {
                fail("Mã liên kết không còn hiệu lực. Hãy thử lại từ trang web.");
                return;
            }
            // Mạng chập chờn: thử tiếp tới khi hết hạn.
            Ok(Err(error)) => log::warn(&format!("chưa hỏi được kết quả liên kết: {error}")),
            Err(_) => {}
        }
    }
}

/// Đếm mục bỏ lỡ có mục đang bật (dùng cho kiểm thử/tóm tắt).
pub fn missed_count(items: &[Notice], settings: &Settings) -> usize {
    api::count_enabled(items, |category| settings.alert_enabled(category))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Tên trường JSON phải khớp với `ui/index.html` (trang đọc `userCode`, `unreadTotal`, `occurredAt`...).
    #[test]
    fn snapshot_co_dung_ten_truong_cho_giao_dien() {
        let waiting = serde_json::to_value(LinkView::Waiting { user_code: "WXYZ-2345".into(), verify_url: "u".into() }).unwrap();
        assert_eq!(waiting["state"], "waiting");
        assert_eq!(waiting["userCode"], "WXYZ-2345");
        assert_eq!(waiting["verifyUrl"], "u");
        assert_eq!(serde_json::to_value(LinkView::Idle).unwrap()["state"], "idle");
        assert_eq!(serde_json::to_value(LinkView::Failed { message: "m".into() }).unwrap()["message"], "m");

        let state = State::new(NoticeStore::new(), Settings::default(), true);
        let value = serde_json::to_value(snapshot(&state)).unwrap();
        for key in ["linked", "connected", "accountName", "link", "unreadTotal", "categories", "pausedUntil", "paused", "autostart", "nowSecs"] {
            assert!(value.get(key).is_some(), "thiếu {key}");
        }
        // Cài đặt "Cắt màn hình" (mục 5o): trang Cài đặt đọc đúng hai tên này.
        assert_eq!((value["screenshotHotkey"].as_str(), value["screenshotHotkeyEnabled"].as_bool()), (Some(crate::shot::DEFAULT_HOTKEY), Some(true)));
        let category = &value["categories"][2];
        assert_eq!((category["id"].as_str(), category["label"].as_str()), (Some("work_chat"), Some("Chat công việc")));
        for key in ["unread", "alert", "items"] {
            assert!(category.get(key).is_some(), "thiếu {key}");
        }
    }

    fn seeded(counts: &[(Category, u64)]) -> State {
        let mut store = NoticeStore::new();
        for (category, count) in counts {
            for i in 0..*count {
                let notice = Notice {
                    id: format!("{}-{i}", category.as_str()),
                    category: *category,
                    title: "T".into(),
                    body: String::new(),
                    link: "/x".into(),
                    occurred_at: clock::iso_from_secs(1_790_000_000 + i),
                    alert: false,
                    read: false,
                };
                store.insert(notice, 1);
            }
        }
        State::new(store, Settings::default(), true)
    }

    #[test]
    fn tim_kiem_cuc_bo_tren_toan_kho_va_loc_loai_trang_thai() {
        let mut state = seeded(&[(Category::Notification, 70)]);
        // Đổi vài mục thành đơn nhân sự có tên riêng; mục cũ nhất (ngoài cửa sổ 30) cũng phải tìm được.
        for (i, title) in [(0u64, "Đơn nghỉ phép của Nguyễn Văn Đức"), (65, "Phiếu chi tạm ứng của Đức"), (69, "Hợp đồng sắp hết hạn")] {
            let id = format!("notification-{i}");
            let link = if i == 65 { "/modules/finance/payments/1" } else { "/modules/hrm/requests?request=1" };
            let notice = Notice { id: id.clone(), category: Category::Notification, title: title.into(), body: String::new(), link: link.into(), occurred_at: clock::iso_from_secs(1_790_000_000 + i), alert: false, read: false };
            state.store.clear_id_for_test(&id);
            state.store.insert(notice, 1);
        }
        state.store.mark_read("notification-0");
        let query = |text: &str, kind: Option<&str>, read: search::ReadFilter| search::Query { text: text.into(), kind: kind.map(str::to_owned), read };
        state.searches.insert(Category::Notification, query("duc", None, search::ReadFilter::All));
        let view = category_view(&state, Category::Notification);
        assert_eq!(view.items.iter().map(|i| i.title.as_str()).collect::<Vec<_>>(), vec!["Phiếu chi tạm ứng của Đức", "Đơn nghỉ phép của Nguyễn Văn Đức"]);
        assert_eq!(view.search.as_ref().map(|s| s.matches), Some(2));
        assert!(!view.has_more);
        assert_eq!(view.unread, 69, "số chưa đọc vẫn tính trên toàn kho");
        state.searches.insert(Category::Notification, query("duc", Some("hrm"), search::ReadFilter::All));
        assert_eq!(category_view(&state, Category::Notification).items.len(), 1);
        state.searches.insert(Category::Notification, query("duc", None, search::ReadFilter::Unread));
        assert_eq!(category_view(&state, Category::Notification).items[0].kind, "finance");
        // Bộ lọc loại chỉ có loại đang có trong kho.
        let kinds: Vec<_> = category_view(&state, Category::Notification).kinds.iter().map(|k| (k.id, k.count)).collect();
        assert_eq!(kinds, vec![("hrm", 2), ("finance", 1), ("other", 67)]);
        // Kết quả nhiều: cửa sổ 30, nới thêm khi cuộn; bỏ lọc thì về danh sách thường.
        state.searches.insert(Category::Notification, query("", Some("other"), search::ReadFilter::All));
        let view = category_view(&state, Category::Notification);
        assert_eq!((view.items.len(), view.has_more), (30, true));
        state.searches.clear();
        assert!(category_view(&state, Category::Notification).search.is_none());
    }

    #[test]
    fn has_more_theo_cua_so_va_server() {
        // Máy ít mục, chưa hỏi server: hết (không đạt trần 200).
        let mut state = seeded(&[(Category::Chat, 10)]);
        assert!(!state.has_more(Category::Chat), "10 mục trong cửa sổ 30");
        // Đạt trần 200, chưa hỏi server: có thể còn.
        let mut full = seeded(&[(Category::Chat, 200)]);
        assert!(full.has_more(Category::Chat));
        // Server báo hết và cửa sổ đã phủ hết kho máy: hết.
        full.server_more.insert(Category::Chat, false);
        assert!(full.has_more(Category::Chat), "cửa sổ 30 < 200: còn mục chưa hiện trên máy");
        full.windows.insert(Category::Chat, 200);
        assert!(!full.has_more(Category::Chat));
        // Server báo còn: còn dù cửa sổ phủ hết.
        full.server_more.insert(Category::Chat, true);
        assert!(full.has_more(Category::Chat));
        // Mục khác không bị ảnh hưởng.
        assert!(!full.has_more(Category::Notification));
        state.windows.insert(Category::Chat, 5);
        assert!(state.has_more(Category::Chat), "cửa sổ 5 < 10 mục: còn mục chưa hiện");
    }

    #[test]
    fn het_cho_trong_bo_nho_thi_khong_lay_them() {
        let mut state = seeded(&[(Category::Chat, MAX_IN_MEMORY as u64)]);
        state.windows.insert(Category::Chat, MAX_IN_MEMORY);
        state.server_more.insert(Category::Chat, true);
        assert!(!state.server_may_have_more(Category::Chat), "đã đầy bộ nhớ: lấy thêm cũng bị bỏ ngay");
        assert!(!state.has_more(Category::Chat));
    }

    #[test]
    fn cua_so_khong_phinh_vo_han_va_tang_1_khi_co_muc_moi() {
        let mut state = seeded(&[(Category::Chat, 5)]);
        for _ in 0..50 {
            let widened = state.window(Category::Chat) + PAGE;
            state.windows.insert(Category::Chat, widened);
            state.clamp_window(Category::Chat);
        }
        assert_eq!(state.window(Category::Chat), 5 + PAGE, "tối đa số mục đang có + một trang");
        let mut fresh = seeded(&[(Category::Chat, 100)]);
        fresh.grow_window(Category::Chat, 1);
        assert_eq!(fresh.window(Category::Chat), PAGE + 1);
    }

    #[test]
    fn snapshot_chi_gom_cua_so_con_unread_tinh_toan_kho() {
        let mut state = seeded(&[(Category::Chat, 100)]);
        let snap = snapshot(&state);
        let chat = &snap.categories[1];
        assert_eq!(chat.items.len(), PAGE);
        assert_eq!(chat.items[0].id, "chat-99", "mới nhất ở đầu");
        assert_eq!(chat.unread, 100, "chưa đọc tính trên toàn kho");
        assert!(chat.has_more && !chat.loading_more);
        state.windows.insert(Category::Chat, 100);
        state.loading_more.insert(Category::Chat);
        let snap = snapshot(&state);
        assert_eq!(snap.categories[1].items.len(), 100);
        assert!(snap.categories[1].loading_more);
        let json = serde_json::to_value(&snap).unwrap();
        for key in ["hasMore", "loadingMore", "items", "unread"] {
            assert!(json["categories"][1].get(key).is_some(), "thiếu {key}");
        }
    }
}

#[cfg(test)]
mod wake_tests {
    use super::*;

    #[test]
    fn nhan_ra_may_vua_thuc_day() {
        assert!(!woke_up(1_000, 1_001));
        assert!(!woke_up(1_000, 1_020));
        assert!(woke_up(1_000, 1_021));
        assert!(woke_up(1_000, 9_000));
        assert!(!woke_up(1_000, 900), "đồng hồ lùi (chỉnh giờ) không tính");
    }

    #[test]
    fn cap_nhat_bat_buoc_chi_chan_khi_biet_co_ban_moi_hon_chua_cai_xong() {
        let view = |state: &'static str, latest: Option<&str>| UpdateView { state, latest: latest.map(str::to_owned), message: None };
        assert!(update_blocking(&view("downloading", Some("999.0.0"))));
        assert!(update_blocking(&view("installing", Some("999.0.0"))));
        assert!(update_blocking(&view("failed", Some("999.0.0"))));
        assert!(!update_blocking(&view("upToDate", Some("999.0.0"))));
        assert!(!update_blocking(&view("idle", Some("999.0.0"))));
        assert!(!update_blocking(&view("failed", None)), "chưa biết có bản mới thì không chặn");
        assert!(!update_blocking(&view("downloading", Some(APP_VERSION))), "cùng bản đang chạy thì không chặn");
        assert!(!update_blocking(&view("downloading", Some("0.0.1"))), "bản cũ hơn thì không chặn");
    }
}
