//! Khung trợ lý (sổ ra từ biểu tượng nổi): trạng thái thu/mở, tab đang chọn, và bố cục hai WebView con (thanh tab + Thông báo là
//! trang nội bộ; hai tab chat là trang `/desktop/chat` từ xa). Thuần, kiểm thử được.
//!
//! Khung là cửa sổ ứng dụng bình thường: nút Đóng (X, Alt+F4) ẩn khung vào khay (app vẫn chạy), bấm sang ứng dụng khác KHÔNG làm gì,
//! Esc không thu khung. Thu nhỏ/phóng to/khôi phục là việc của hệ điều hành (`crate::winctl`), không phải của trạng thái này (khung đang
//! thu nhỏ xuống thanh tác vụ vẫn là `visible`). Biểu tượng nổi luôn hiện.

use serde::Serialize;

use crate::chat::{ChatTab, ChatTarget};
use crate::geometry::{scaled, Rect};

/// Chiều cao thanh tiêu đề do app vẽ (điểm ảnh logic). Trang nội bộ vẽ thanh tiêu đề đúng chiều cao này ở trên cùng.
pub const TAB_BAR_LOGICAL: f64 = 44.0;
/// Bề rộng thanh điều hướng trái (biểu tượng + nhãn: Thông báo / Chat nội bộ / Công việc / Trợ lý AI), luôn cao trọn cửa sổ.
pub const RAIL_LOGICAL: f64 = 72.0;
/// Người dùng kéo mép phải thanh điều hướng để đổi bề rộng trong khoảng này (logic). Hẹp hơn 70 thì thanh chỉ còn biểu tượng (giao diện tự ẩn nhãn).
pub const RAIL_MIN_LOGICAL: f64 = 56.0;
pub const RAIL_MAX_LOGICAL: f64 = 120.0;

/// Số mức cỡ biểu tượng / cỡ chữ của thanh điều hướng (0 = nhỏ, 1 = vừa = mặc định, 2 = lớn, 3 = rất lớn; giao diện đổi mức ra điểm ảnh).
pub const RAIL_LEVELS: u8 = 4;
pub const RAIL_LEVEL_DEFAULT: u8 = 1;

/// Mức cỡ hợp lệ: giá trị lạ / ngoài khoảng về trong khoảng, không có thì mặc định.
pub fn clamp_rail_level(level: Option<u8>) -> u8 {
    level.map_or(RAIL_LEVEL_DEFAULT, |l| l.min(RAIL_LEVELS - 1))
}

/// Bề rộng thanh điều hướng hợp lệ (logic): giá trị lạ / ngoài khoảng thì kéo về khoảng cho phép, không có thì mặc định.
pub fn clamp_rail(width: Option<f64>) -> f64 {
    match width {
        Some(w) if w.is_finite() => w.round().clamp(RAIL_MIN_LOGICAL, RAIL_MAX_LOGICAL),
        _ => RAIL_LOGICAL,
    }
}
/// Cột danh sách thông báo bên trái trang xử lý ở cửa sổ làm việc lớn (danh sách | nội dung).
pub const SIDE_LIST_LOGICAL: f64 = 340.0;
/// Cửa sổ rộng từ chừng này (logic) thì trang xử lý hiện cạnh cột danh sách; hẹp hơn thì trang phủ phần thân như trước.
pub const WORK_MIN_LOGICAL: f64 = 900.0;

/// Bề rộng cột danh sách (vật lý) bên trái trang xử lý: chỉ khi trang xử lý đang hiện và cửa sổ đủ rộng (`WORK_MIN_LOGICAL`).
pub fn side_width(client_w: i32, scale: f64, case_shown: bool) -> i32 {
    if case_shown && client_w >= scaled(WORK_MIN_LOGICAL, scale) {
        scaled(SIDE_LIST_LOGICAL, scale)
    } else {
        0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Tab {
    Notification,
    Internal,
    Work,
    /// Trợ lý AI (trang chat ở tab `assistant`), chỉ hiện khi trang chat báo tenant có phân hệ Trợ lý.
    Assistant,
    /// Tài liệu (Kho NAS kiểu Explorer, `ui/explorer.js`): trang riêng của app trong phần thân khung (bên phải thanh điều hướng), chỉ hiện khi người dùng có phân hệ.
    Documents,
    /// Họp bằng link (`ui/meetings.js`): tạo cuộc họp, danh sách cuộc họp của tôi; "Vào họp" mở cửa sổ họp riêng. Chỉ hiện khi công ty bật họp.
    Meetings,
    /// Lịch biểu của tôi (trang web nhúng `chat::CALENDAR_PAGE`): xem lịch tuần/tháng, lịch điều xe theo quyền, tạo sự kiện. Chỉ hiện khi người dùng có Lịch biểu.
    Calendar,
    /// Nhân sự (cả phân hệ web nhúng `chat::HRM_PAGE`: đơn từ, chấm công, nghỉ phép, duyệt đơn...). Khoá `requests` giữ như cũ để cài đặt đã lưu không hỏng. Chỉ hiện khi người dùng có phân hệ Nhân sự.
    Requests,
    /// Dự án & Công việc (trang web nhúng `chat::PROJECTS_PAGE`: cả phân hệ Dự án, có thanh tab chuyển màn). Chỉ hiện khi người dùng có phân hệ này.
    Projects,
    /// Quy trình (trang web nhúng `chat::PROCEDURES_PAGE`): hồ sơ, việc cần tôi xử lý, thiết kế quy trình theo quyền. Chỉ hiện khi người dùng có phân hệ này.
    Procedures,
    /// Mạng nội bộ (trang web nhúng `chat::SOCIAL_PAGE`): bảng tin, nhóm, bài viết. Chỉ hiện khi người dùng có phân hệ này.
    Social,
    /// Văn thư (trang web nhúng `chat::CORRESPONDENCE_PAGE`): công văn đến/đi, việc cần xử lý, kho lưu trữ. Chỉ hiện khi người dùng có phân hệ này.
    Correspondence,
    /// Kinh doanh (trang web nhúng `chat::CRM_PAGE`): khách hàng, cơ hội, báo giá, hợp đồng, đơn bán, công nợ, bảo hành theo quyền như web. Chỉ hiện khi người dùng có phân hệ này.
    Crm,
    /// Tài chính (trang web nhúng `chat::FINANCE_PAGE`): tổng quan, phiếu thu, phiếu chi, tài khoản, báo cáo theo quyền như web. Chỉ hiện khi người dùng có phân hệ này.
    Finance,
    /// Kho & Tài sản (trang web nhúng `chat::INVENTORY_PAGE`). Chỉ hiện khi người dùng có phân hệ này.
    Inventory,
    /// Bảo trì (trang web nhúng `chat::MAINTENANCE_PAGE`). Chỉ hiện khi người dùng có phân hệ này.
    Maintenance,
    /// Báo cáo (ứng dụng lõi `/reports` của web, trang nhúng `chat::REPORTS_PAGE`): báo cáo tuỳ biến của tôi và được chia sẻ. Chỉ hiện khi người dùng có quyền `report.*` (hoặc quản trị).
    Reports,
    /// Thư (ứng dụng lõi `/mail` của web, trang nhúng `chat::MAIL_PAGE`): hộp thư công ty qua IMAP/SMTP. Chỉ hiện khi người dùng có quyền `mail.*` (hoặc quản trị).
    Mail,
    /// Khách hàng (ứng dụng lõi `/customers` của web, ERP Connect, trang nhúng `chat::CUSTOMERS_PAGE`): trao đổi với khách ngoài. Chỉ hiện khi công ty bật
    /// Connect và người dùng xem được hộp thư khách hoặc chat với khách của mình (`capabilities.enabled && (canView || canChat)`).
    Customers,
}

/// Mọi khu theo thứ tự mặc định của thanh điều hướng trái (người dùng đổi được: `crate::nav`). Trợ lý AI LUÔN ở cuối (`crate::nav::resolve` ép lại).
pub const ALL_TABS: [Tab; 19] = [
    Tab::Notification,
    Tab::Internal,
    Tab::Work,
    Tab::Projects,
    Tab::Procedures,
    Tab::Calendar,
    Tab::Meetings,
    Tab::Requests,
    Tab::Documents,
    Tab::Correspondence,
    Tab::Crm,
    Tab::Finance,
    Tab::Inventory,
    Tab::Maintenance,
    Tab::Reports,
    Tab::Mail,
    Tab::Customers,
    Tab::Social,
    Tab::Assistant,
];

impl Tab {
    pub fn parse(text: &str) -> Option<Tab> {
        match text {
            "notification" => Some(Tab::Notification),
            "internal" => Some(Tab::Internal),
            "work" => Some(Tab::Work),
            "assistant" => Some(Tab::Assistant),
            "documents" => Some(Tab::Documents),
            "meetings" => Some(Tab::Meetings),
            "calendar" => Some(Tab::Calendar),
            "requests" => Some(Tab::Requests),
            "projects" => Some(Tab::Projects),
            "procedures" => Some(Tab::Procedures),
            "social" => Some(Tab::Social),
            "correspondence" => Some(Tab::Correspondence),
            "crm" => Some(Tab::Crm),
            "finance" => Some(Tab::Finance),
            "inventory" => Some(Tab::Inventory),
            "maintenance" => Some(Tab::Maintenance),
            "reports" => Some(Tab::Reports),
            "mail" => Some(Tab::Mail),
            "customers" => Some(Tab::Customers),
            _ => None,
        }
    }

    pub fn chat(self) -> Option<ChatTab> {
        match self {
            Tab::Notification => None,
            Tab::Internal => Some(ChatTab::Internal),
            Tab::Work => Some(ChatTab::Work),
            Tab::Assistant => Some(ChatTab::Assistant),
            Tab::Documents | Tab::Meetings | Tab::Calendar | Tab::Requests | Tab::Projects | Tab::Procedures | Tab::Social | Tab::Correspondence | Tab::Crm | Tab::Finance | Tab::Inventory | Tab::Maintenance | Tab::Reports | Tab::Mail | Tab::Customers => None,
        }
    }

    /// Khu có WebView riêng trong phần thân khung (không phải trang chat hay danh sách nội bộ): Tài liệu, Họp, Lịch, Đơn từ, Dự án, Quy trình, Mạng nội bộ, Văn thư.
    pub fn is_tool(self) -> bool {
        matches!(self, Tab::Documents | Tab::Meetings | Tab::Calendar | Tab::Requests | Tab::Projects | Tab::Procedures | Tab::Social | Tab::Correspondence | Tab::Crm | Tab::Finance | Tab::Inventory | Tab::Maintenance | Tab::Reports | Tab::Mail | Tab::Customers)
    }

    /// Khu là CẢ MỘT phân hệ của web mở nhúng (có thanh tab chuyển màn): Dự án, Quy trình, Mạng nội bộ, Văn thư. Đường dẫn ở `chat::module_page`.
    pub fn is_module(self) -> bool {
        matches!(self, Tab::Projects | Tab::Procedures | Tab::Social | Tab::Correspondence | Tab::Crm | Tab::Finance | Tab::Inventory | Tab::Maintenance | Tab::Reports | Tab::Mail | Tab::Customers | Tab::Requests)
    }

    pub fn of_chat(tab: ChatTab) -> Tab {
        match tab {
            ChatTab::Internal => Tab::Internal,
            ChatTab::Work => Tab::Work,
            ChatTab::Assistant => Tab::Assistant,
        }
    }
}

/// Khu cần tạo sẵn ở nền kế tiếp: duyệt theo thứ tự thanh điều hướng của người dùng, chỉ khu là WebView riêng mà người này CÓ; dừng (`None`) khi đã tạo đủ `max` khu
/// hoặc không còn khu nào chưa tạo. `has` cho biết khu đã có WebView chưa.
pub fn next_prewarm(order: &[Tab], panel: &Panel, has: impl Fn(Tab) -> bool, max: usize) -> Option<Tab> {
    let candidates: Vec<Tab> = order.iter().copied().filter(|tab| tab.is_tool() && panel.available(*tab)).collect();
    if candidates.iter().filter(|tab| has(**tab)).count() >= max {
        return None;
    }
    candidates.into_iter().find(|tab| !has(*tab))
}

/// Trạng thái phần chat của khung (để trang nội bộ hiện thẻ thay thế khi chưa hiện được trang chat).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", tag = "state")]
pub enum ChatView {
    /// Chưa liên kết tài khoản.
    Unlinked,
    /// Đang xin phiên/tải trang chat.
    Loading,
    /// Trang chat đã sẵn sàng (WebView chat đang hiện thay cho thẻ).
    Ready,
    /// Không tải được (mất mạng, server lỗi): có nút "Thử lại" và "Mở bằng trình duyệt".
    Failed { message: String },
    /// Máy chưa có WebView2 Runtime (hoặc không tạo được WebView chat): "Thử cài lại" và "Mở bằng trình duyệt".
    Unavailable { installing: bool, message: String },
}

/// Việc người dùng/hệ thống làm với khung.
#[derive(Debug, Clone, PartialEq)]
pub enum PanelEvent {
    /// Nút Đóng (X), Alt+F4, lệnh "collapse" của trang nội bộ, hoặc bấm biểu tượng khi khung đang nằm trên: ẩn khung vào khay.
    Collapse,
    /// Mở khung ở một tab (menu "Mở trợ lý", khay, chạy lại shortcut...). `None`: giữ tab đang chọn.
    Show(Option<Tab>),
    /// Bấm toast chat / dòng chat: mở khung ở tab chat, đúng đoạn.
    OpenChat(ChatTarget),
    SelectTab(Tab),
    Pin(bool),
    Settings(bool),
    /// Bấm toast/dòng chuông của hồ sơ quy trình: mở trang xử lý hồ sơ trong tab Thông báo (giai đoạn 2).
    OpenCase(String),
    /// Nút "Quay lại", tin `back`/`case-done` của trang hồ sơ, hoặc trang hồ sơ lỗi: về danh sách thông báo.
    CloseCase,
    /// Kéo khu từ thanh điều hướng thả vào vùng hiển thị (`crate::split`): chia thêm khung bên trái/phải của khung `index`, hoặc thay khung đó.
    SplitDrop { tab: Tab, index: usize, side: crate::split::Side },
    /// Nút đóng (X) trên tiêu đề khung `index`.
    SplitClose(usize),
    /// Chọn bố cục có sẵn; `candidates` là thứ tự thanh điều hướng (khu người dùng có) để lấp khung còn thiếu.
    SplitPreset { preset: crate::split::Preset, candidates: Vec<Tab> },
    /// Kéo thanh giữa hai khung: tỉ lệ mới. `commit` = thả chuột (lưu cài đặt).
    SplitWeights { weights: Vec<f64>, commit: bool },
}

/// Việc app cần làm sau một sự kiện.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PanelEffect {
    /// Hiện khung (đặt cạnh biểu tượng nếu vừa từ trạng thái thu).
    pub show: bool,
    /// Ẩn khung vào khay.
    pub hide: bool,
    /// Gửi `{type:'open', ...}` cho trang chat.
    pub open_chat: Option<ChatTarget>,
    /// Cần tạo WebView chat (lần đầu mở tab chat).
    pub need_chat: bool,
    /// Khu Tài liệu/Họp/Lịch/Đơn từ vừa được chọn: tạo WebView của khu đó nếu chưa có.
    pub need_tool: Option<Tab>,
    /// Bố cục đổi (tab/cài đặt) → đặt lại vùng của hai WebView.
    pub relayout: bool,
    /// Cần mở trang xử lý hồ sơ này (tạo WebView hồ sơ nếu chưa có, xin phiên).
    pub open_case: Option<String>,
    /// Đóng trang hồ sơ (về danh sách).
    pub close_case: bool,
    /// Các khu đang là khung chia (tạo WebView cho khu nào chưa có).
    pub need_panes: Vec<Tab>,
    /// Bố cục chia khung đổi: lưu vào cài đặt.
    pub save_split: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Panel {
    /// Khung đang hiện (kể cả đang thu nhỏ xuống thanh tác vụ); `false` = đã ẩn vào khay.
    pub visible: bool,
    /// Ghim: khung luôn nằm trên các cửa sổ khác.
    pub pinned: bool,
    pub tab: Tab,
    pub settings_open: bool,
    /// Hồ sơ quy trình đang mở trong tab Thông báo (giai đoạn 2).
    pub case: Option<String>,
    /// Đang có hộp xác nhận (chuyển tài khoản) trên trang nội bộ: các trang từ xa (chat, hồ sơ) phải nhường chỗ để hộp hiện được.
    pub modal: bool,
    /// Tenant có phân hệ Trợ lý (trang chat báo): hiện tab Trợ lý AI.
    pub assistant: bool,
    /// Tên Trợ lý AI do công ty đặt (trang chat báo, mặc định "ERP AI"); `None` khi trang cũ chưa gửi: trang nội bộ giữ nhãn "Trợ lý AI".
    pub assistant_name: Option<String>,
    /// Người này có phân hệ Tài liệu (trang chat báo): hiện mục "Tài liệu" (mở cửa sổ riêng, không phải một tab của khung).
    pub documents: bool,
    /// Họp bằng link dùng được (trang chat báo): hiện mục "Họp" (mở hộp Họp bằng link trong trang chat, đổi sang khu Chat nếu đang ở Thông báo).
    pub meetings: bool,
    /// Người này có Lịch biểu (script chèn báo): hiện khu "Lịch".
    pub calendar: bool,
    /// Người này có phân hệ Nhân sự (script chèn báo): hiện khu "Đơn từ".
    pub requests: bool,
    /// Người này có phân hệ Dự án & Công việc / Quy trình / Mạng nội bộ (script chèn báo): hiện khu tương ứng.
    pub projects: bool,
    pub procedures: bool,
    pub social: bool,
    /// Người này có phân hệ Văn thư (script chèn báo): hiện khu "Văn thư".
    pub correspondence: bool,
    /// Người này có phân hệ Kinh doanh (script chèn báo): hiện khu "Kinh doanh".
    pub crm: bool,
    /// Người này có phân hệ Tài chính (script chèn báo): hiện khu "Tài chính".
    pub finance: bool,
    /// Người này có phân hệ Kho & Tài sản / Bảo trì (script chèn báo).
    pub inventory: bool,
    pub maintenance: bool,
    /// Người này có ứng dụng Báo cáo (script chèn báo: quản trị hoặc một quyền `report.*`): hiện khu "Báo cáo".
    pub reports: bool,
    /// Người này có ứng dụng Mail (script chèn báo: quản trị hoặc một quyền `mail.*`): hiện khu "Thư".
    pub mail: bool,
    /// Người này dùng được Khách hàng (ERP Connect; script chèn báo theo `/api/platform/v1/connect/capabilities`): hiện khu "Khách hàng".
    pub customers: bool,
    /// Số hội thoại khách có tin CHƯA ĐỌC (huy hiệu của khu Khách hàng; script chèn hỏi `/api/platform/v1/connect/unread`). KHÔNG cộng vào huy hiệu của
    /// biểu tượng nổi: chat nội bộ (do trang chat báo) đã gồm tin khách của mình, cộng thêm sẽ đếm trùng.
    pub customers_unread: u32,
    /// Các khung đang chia của vùng hiển thị (`crate::split`).
    pub split: crate::split::Split,
}

impl Default for Panel {
    fn default() -> Self {
        Panel {
            visible: false,
            pinned: false,
            tab: Tab::Notification,
            settings_open: false,
            case: None,
            modal: false,
            assistant: false,
            assistant_name: None,
            documents: false,
            meetings: false,
            calendar: false,
            requests: false,
            projects: false,
            procedures: false,
            social: false,
            correspondence: false,
            crm: false,
            finance: false,
            inventory: false,
            maintenance: false,
            reports: false,
            mail: false,
            customers: false,
            customers_unread: 0,
            split: crate::split::Split::default(),
        }
    }
}

impl Panel {
    pub fn handle(&mut self, event: PanelEvent) -> PanelEffect {
        let mut effect = PanelEffect::default();
        match event {
            PanelEvent::Collapse => {
                if self.visible {
                    self.visible = false;
                    effect.hide = true;
                }
            }
            PanelEvent::Show(tab) => {
                if let Some(tab) = tab {
                    effect.relayout = self.tab != tab || self.settings_open;
                    self.tab = tab;
                    self.settings_open = false;
                    if let Some(chat) = tab.chat() {
                        effect.open_chat = Some(ChatTarget::tab(chat));
                    }
                }
                effect.show = true;
                effect.need_chat = self.tab.chat().is_some();
                effect.need_tool = Some(self.tab).filter(|tab| tab.is_tool());
                // Mở lại khung đang chia: mọi khung cần trang của nó.
                if self.split.active(self.tab) {
                    effect.need_panes = self.split.panes.clone();
                    effect.need_chat |= self.split.panes.iter().any(|pane| pane.chat().is_some());
                }
                self.visible = true;
            }
            PanelEvent::OpenChat(target) => {
                let tab = Tab::of_chat(target.tab);
                effect.relayout = self.tab != tab || self.settings_open;
                self.tab = tab;
                self.settings_open = false;
                self.visible = true;
                effect.show = true;
                effect.need_chat = true;
                effect.open_chat = Some(target);
            }
            PanelEvent::SelectTab(tab) => {
                // Bấm lại tab Thông báo khi đang xem hồ sơ: về danh sách.
                if tab == Tab::Notification && self.tab == Tab::Notification && self.case.take().is_some() {
                    effect.close_case = true;
                }
                // Đang chia khung: khu chưa có khung thì thay khung đang chọn (đã có thì chỉ chọn khung đó).
                let before = self.split.clone();
                self.split.select(self.tab, tab);
                effect.save_split = self.split != before;
                effect.relayout = self.tab != tab || self.settings_open || effect.close_case || effect.save_split;
                self.tab = tab;
                self.settings_open = false;
                if let Some(chat) = tab.chat() {
                    effect.need_chat = true;
                    effect.open_chat = Some(ChatTarget::tab(chat));
                }
                effect.need_tool = Some(tab).filter(|tab| tab.is_tool());
            }
            PanelEvent::Pin(pinned) => self.pinned = pinned,
            PanelEvent::Settings(open) => {
                effect.relayout = self.settings_open != open;
                self.settings_open = open;
            }
            PanelEvent::OpenCase(instance_id) => {
                self.tab = Tab::Notification;
                self.settings_open = false;
                self.case = Some(instance_id.clone());
                self.visible = true;
                effect.show = true;
                effect.relayout = true;
                effect.open_case = Some(instance_id);
            }
            PanelEvent::CloseCase => {
                if self.case.take().is_some() {
                    effect.close_case = true;
                    effect.relayout = true;
                }
            }
            PanelEvent::SplitDrop { tab, index, side } => {
                if !self.available(tab) {
                    return effect;
                }
                let before = self.split.clone();
                if let Some(focus) = self.split.drop(self.tab, tab, index, side) {
                    self.focus_pane(focus, &mut effect);
                    effect.save_split = self.split != before;
                }
            }
            PanelEvent::SplitClose(index) => {
                let closed = self.split.panes.get(index).copied();
                if let Some(next) = self.split.close(index) {
                    if closed == Some(self.tab) || !self.split.panes.is_empty() && !self.split.active(self.tab) {
                        self.focus_pane(next, &mut effect);
                    }
                    effect.relayout = true;
                    effect.save_split = true;
                }
            }
            PanelEvent::SplitPreset { preset, candidates } => {
                let candidates: Vec<Tab> = candidates.into_iter().filter(|tab| self.available(*tab)).collect();
                let before = self.split.clone();
                let focus = self.split.preset(self.tab, preset, &candidates);
                self.focus_pane(focus, &mut effect);
                effect.save_split = self.split != before;
                effect.relayout = true;
            }
            PanelEvent::SplitWeights { weights, commit } => {
                if self.split.set_weights(&weights) {
                    effect.relayout = true;
                }
                effect.save_split = commit;
            }
        }
        effect
    }

    /// Chọn khu `tab` sau một thao tác chia khung: đóng cài đặt, mở chat/tạo WebView cho mọi khung.
    fn focus_pane(&mut self, tab: Tab, effect: &mut PanelEffect) {
        effect.relayout = true;
        self.tab = tab;
        self.settings_open = false;
        effect.need_panes = self.split.panes.clone();
        if let Some(chat) = tab.chat() {
            effect.need_chat = true;
            effect.open_chat = Some(ChatTarget::tab(chat));
        }
        if let Some(chat) = self.split.panes.iter().find_map(|pane| pane.chat()) {
            effect.need_chat = true;
            if effect.open_chat.is_none() {
                effect.open_chat = Some(ChatTarget::tab(chat));
            }
        }
        effect.need_tool = Some(tab).filter(|tab| tab.is_tool());
    }

    /// Người dùng có khu này không (khu theo quyền/phân hệ do script chèn báo; Thông báo, Chat nội bộ, Trao đổi công việc luôn có).
    pub fn available(&self, tab: Tab) -> bool {
        match tab {
            Tab::Notification | Tab::Internal | Tab::Work => true,
            Tab::Assistant => self.assistant,
            Tab::Documents => self.documents,
            Tab::Meetings => self.meetings,
            Tab::Calendar => self.calendar,
            Tab::Requests => self.requests,
            Tab::Projects => self.projects,
            Tab::Procedures => self.procedures,
            Tab::Social => self.social,
            Tab::Correspondence => self.correspondence,
            Tab::Crm => self.crm,
            Tab::Finance => self.finance,
            Tab::Inventory => self.inventory,
            Tab::Maintenance => self.maintenance,
            Tab::Reports => self.reports,
            Tab::Mail => self.mail,
            Tab::Customers => self.customers,
        }
    }

    /// Trang chat có đang chiếm phần thân khung không (tab chat, không mở cài đặt, chat đã sẵn sàng).
    pub fn chat_shown(&self, chat: &ChatView) -> bool {
        self.tab.chat().is_some() && !self.settings_open && !self.modal && *chat == ChatView::Ready
    }

    /// Khu Tài liệu/Họp/Lịch/Đơn từ có đang chiếm phần thân khung không (đúng tab, không mở cài đặt, người dùng có khu đó, trang chat đã chạy vì nó là nơi báo quyền).
    pub fn tool_shown(&self, chat: &ChatView) -> bool {
        self.tab.is_tool() && self.pane_shown(self.tab, chat)
    }

    /// Đang chia khung và hiện được (khu đang chọn là một khung, không mở cài đặt/hộp xác nhận).
    pub fn split_shown(&self) -> bool {
        self.split.active(self.tab) && !self.settings_open && !self.modal
    }

    /// Trang của khu `tab` hiện được trong một khung không (chat: trang chat đã sẵn sàng; phân hệ: người dùng có khu đó và trang chat đã chạy
    /// vì nó là nơi báo quyền). Không xét khu nào đang được chọn.
    pub fn pane_shown(&self, tab: Tab, chat: &ChatView) -> bool {
        if self.settings_open || self.modal || *chat != ChatView::Ready {
            return false;
        }
        if tab.chat().is_some() {
            return tab != Tab::Assistant || self.assistant;
        }
        let allowed = match tab {
            Tab::Documents => self.documents,
            Tab::Meetings => self.meetings,
            Tab::Calendar => self.calendar,
            Tab::Requests => self.requests,
            Tab::Projects => self.projects,
            Tab::Procedures => self.procedures,
            Tab::Social => self.social,
            Tab::Correspondence => self.correspondence,
            Tab::Crm => self.crm,
            Tab::Finance => self.finance,
            Tab::Inventory => self.inventory,
            Tab::Maintenance => self.maintenance,
            Tab::Reports => self.reports,
            Tab::Mail => self.mail,
            Tab::Customers => self.customers,
            _ => false,
        };
        allowed
    }

    /// Trang xử lý hồ sơ có đang chiếm phần thân khung không (tab Thông báo, đang mở hồ sơ, trang đã sẵn sàng).
    pub fn case_shown(&self, case_ready: bool) -> bool {
        self.tab == Tab::Notification && self.case.is_some() && !self.settings_open && !self.modal && case_ready
    }
}

/// Vùng của các WebView trong vùng khách của khung (vật lý). `top_inset`: dải trên cùng để chừa cho viền kéo đổi cỡ.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Layout {
    /// Thanh điều hướng trái (trang nội bộ thứ hai), cao trọn cửa sổ; ở cửa sổ làm việc lớn gồm cả cột danh sách (`side_w`).
    pub rail: Rect,
    /// Trang nội bộ chính: thanh tiêu đề (và phần thân Thông báo/Cài đặt/thẻ khi không có trang từ xa).
    pub internal: Rect,
    /// `None`: ẩn WebView chat.
    pub chat: Option<Rect>,
}

/// `body_shown`: một trang từ xa chiếm phần thân (thanh tab 44px ở trên, trải suốt chiều ngang). Chi tiết công việc KHÔNG còn khung chia đôi
/// trong cửa sổ này: mỗi công việc có cửa sổ riêng (`workwin`).
///
/// Thanh điều hướng (`rail`, rộng `RAIL_LOGICAL` + `side_w`) luôn ở mép trái, cao trọn cửa sổ; mọi thứ còn lại nằm bên phải nó.
/// `side_w` > 0: cửa sổ làm việc lớn, cột danh sách thông báo nằm ngay sau thanh điều hướng (trong cùng trang nội bộ đó).
pub fn layout(client: (i32, i32), scale: f64, top_inset: i32, body_shown: bool, side_w: i32) -> Layout {
    layout_with_rail(client, scale, top_inset, body_shown, side_w, RAIL_LOGICAL)
}

/// Như `layout` nhưng thanh điều hướng rộng `rail_logical` (người dùng kéo đổi bề rộng; xem `clamp_rail`).
pub fn layout_with_rail(client: (i32, i32), scale: f64, top_inset: i32, body_shown: bool, side_w: i32, rail_logical: f64) -> Layout {
    let (w, h) = (client.0.max(1), client.1.max(1));
    let top = top_inset.clamp(0, h - 1);
    let full_h = h - top;
    // Thanh điều hướng không bao giờ chiếm quá nửa cửa sổ (cửa sổ bé bất thường vẫn còn chỗ cho phần chính).
    let rail_w = (scaled(clamp_rail(Some(rail_logical)), scale) + side_w.max(0)).min(w / 2);
    let rail = Rect::new(0, top, rail_w, full_h);
    let (x0, rest) = (rail_w, (w - rail_w).max(1));
    let bar = scaled(TAB_BAR_LOGICAL, scale).min(full_h);
    if !body_shown {
        return Layout { rail, internal: Rect::new(x0, top, rest, full_h), chat: None };
    }
    let body_h = (full_h - bar).max(1);
    Layout { rail, internal: Rect::new(x0, top, rest, bar), chat: Some(Rect::new(x0, top + bar, rest, body_h)) }
}

/// Phần thêm vào ảnh chụp trạng thái gửi trang nội bộ: `panel = {tab, pinned, maximized, settingsOpen, chatShown, chat, version}`.
/// `maximized`: cửa sổ đang phóng to (nút giữa của bộ ba hiện "Khôi phục").
pub fn ui_payload(mut snapshot: serde_json::Value, panel: &Panel, maximized: bool, chat: &ChatView, case_ready: bool, version: &str) -> serde_json::Value {
    if let Some(object) = snapshot.as_object_mut() {
        object.insert(
            "panel".into(),
            serde_json::json!({
                "tab": panel.tab,
                "pinned": panel.pinned,
                "maximized": maximized,
                "settingsOpen": panel.settings_open,
                "chatShown": panel.chat_shown(chat) || panel.tool_shown(chat),
                "chat": chat,
                // Hồ sơ đang mở trong khung: trang nội bộ hiện nút "Quay lại" trên thanh tab và thẻ "Đang mở hồ sơ…" khi chưa sẵn sàng.
                // `instanceId` giữ tên cũ cho trang nội bộ nhưng là đường dẫn trang xử lý (`route`); `kind` là nhãn loại để hiện tiêu đề.
                "case": panel.case.as_ref().map(|id| serde_json::json!({
                    "instanceId": id,
                    "shown": panel.case_shown(case_ready),
                    "kind": crate::route::kind_of(&crate::route::browser_link(id)).1,
                })),
                // Chia khung (`crate::split`): các khung trái → phải, tỉ lệ, đang hiện chia không. Vùng từng khung (để vẽ tiêu đề + nút đóng)
                // do app thêm ở `splitView`.
                "split": { "panes": panel.split.panes, "weights": panel.split.weights, "active": panel.split_shown() },
                "assistant": panel.assistant,
                "assistantName": panel.assistant_name,
                "documents": panel.documents,
                "meetings": panel.meetings,
                "calendar": panel.calendar,
                "requests": panel.requests,
                "projects": panel.projects,
                "procedures": panel.procedures,
                "social": panel.social,
                "correspondence": panel.correspondence,
                "crm": panel.crm,
                "finance": panel.finance,
                "inventory": panel.inventory,
                "maintenance": panel.maintenance,
                "reports": panel.reports,
                "mail": panel.mail,
                "customers": panel.customers,
                "customersUnread": if panel.customers { panel.customers_unread } else { 0 },
                "version": version,
            }),
        );
    }
    snapshot
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn khu_tai_lieu_va_hop_chi_hien_khi_co_quyen_va_chat_san_sang() {
        let mut panel = Panel::default();
        let effect = panel.handle(PanelEvent::SelectTab(Tab::Documents));
        assert_eq!(effect.need_tool, Some(Tab::Documents));
        assert!(effect.relayout && effect.open_chat.is_none());
        assert!(!panel.tool_shown(&ChatView::Ready), "chưa có quyền (trang chat chưa báo)");
        panel.documents = true;
        assert!(panel.tool_shown(&ChatView::Ready));
        assert!(!panel.tool_shown(&ChatView::Loading), "chat chưa sẵn sàng thì chưa hiện");
        panel.settings_open = true;
        assert!(!panel.tool_shown(&ChatView::Ready), "cài đặt chiếm cả khung");
        panel.settings_open = false;
        let effect = panel.handle(PanelEvent::SelectTab(Tab::Meetings));
        assert_eq!(effect.need_tool, Some(Tab::Meetings));
        assert!(!panel.tool_shown(&ChatView::Ready), "chưa bật họp");
        panel.meetings = true;
        assert!(panel.tool_shown(&ChatView::Ready));
        assert_eq!(panel.handle(PanelEvent::SelectTab(Tab::Internal)).need_tool, None);
        assert_eq!(Tab::parse("documents"), Some(Tab::Documents));
        assert_eq!(Tab::parse("meetings"), Some(Tab::Meetings));
        assert!(Tab::Documents.is_tool() && !Tab::Work.is_tool() && Tab::Meetings.chat().is_none());
    }

    #[test]
    fn dong_an_khung_vao_khay_va_mo_lai() {
        let mut panel = Panel::default();
        let e = panel.handle(PanelEvent::Show(None));
        assert!(e.show && panel.visible && !e.need_chat, "tab Thông báo không cần WebView chat");
        let e = panel.handle(PanelEvent::Collapse);
        assert!(e.hide && !panel.visible);
        // Đã ẩn rồi thì đóng lần nữa không làm gì.
        assert_eq!(panel.handle(PanelEvent::Collapse), PanelEffect::default());
        // Ghim (luôn nằm trên) không đổi chuyện đóng: X vẫn ẩn vào khay.
        panel.handle(PanelEvent::Show(None));
        panel.handle(PanelEvent::Pin(true));
        assert!(panel.handle(PanelEvent::Collapse).hide && !panel.visible && panel.pinned);
    }

    #[test]
    fn toast_chat_mo_dung_tab_dung_doan() {
        let mut panel = Panel::default();
        let target = ChatTarget { tab: ChatTab::Work, conversation: None, work: Some("w-1".into()) };
        let e = panel.handle(PanelEvent::OpenChat(target.clone()));
        assert!(e.show && e.need_chat && e.relayout);
        assert_eq!(e.open_chat, Some(target));
        assert_eq!(panel.tab, Tab::Work);
        assert!(panel.visible);
    }

    #[test]
    fn tao_san_khu_theo_thu_tu_thanh_dieu_huong_chi_khu_co_quyen_va_co_tran() {
        let mut panel = Panel::default();
        panel.calendar = true;
        panel.projects = true;
        panel.requests = true;
        panel.documents = true;
        panel.meetings = true;
        let order = [Tab::Notification, Tab::Projects, Tab::Procedures, Tab::Calendar, Tab::Meetings, Tab::Requests, Tab::Documents, Tab::Assistant];
        let mut made: Vec<Tab> = Vec::new();
        while let Some(tab) = next_prewarm(&order, &panel, |t| made.contains(&t), 4) {
            made.push(tab);
        }
        // Thông báo, Quy trình (không có quyền) và Trợ lý AI (không phải khu WebView riêng) bị bỏ qua; dừng ở 4 khu.
        assert_eq!(made, vec![Tab::Projects, Tab::Calendar, Tab::Meetings, Tab::Requests]);
        // Khu đã tạo sẵn (người dùng bấm trước) tính vào trần, không tạo lại.
        assert_eq!(next_prewarm(&order, &panel, |t| t == Tab::Projects, 4), Some(Tab::Calendar));
        assert_eq!(next_prewarm(&order, &Panel::default(), |_| false, 4), None, "chưa có quyền khu nào");
    }

    #[test]
    fn khu_du_an_quy_trinh_mang_noi_bo_hien_theo_quyen_va_la_khu_web() {
        let mut panel = Panel::default();
        for tab in [Tab::Projects, Tab::Procedures, Tab::Social, Tab::Correspondence, Tab::Crm, Tab::Finance, Tab::Inventory, Tab::Maintenance, Tab::Reports, Tab::Mail, Tab::Customers, Tab::Requests] {
            assert!(tab.is_tool() && tab.is_module() && tab.chat().is_none(), "{tab:?}");
            let effect = panel.handle(PanelEvent::SelectTab(tab));
            assert_eq!(effect.need_tool, Some(tab), "{tab:?}: cần tạo WebView khu");
            assert!(!panel.tool_shown(&ChatView::Ready) && !panel.available(tab), "{tab:?}: chưa có quyền");
        }
        panel.procedures = true;
        assert!(panel.available(Tab::Procedures) && !panel.available(Tab::Projects) && !panel.available(Tab::Social));
        panel.handle(PanelEvent::SelectTab(Tab::Procedures));
        assert!(panel.tool_shown(&ChatView::Ready) && !panel.tool_shown(&ChatView::Loading));
        panel.handle(PanelEvent::SelectTab(Tab::Projects));
        assert!(!panel.tool_shown(&ChatView::Ready), "Dự án không dùng chung cờ với Quy trình");
        panel.projects = true;
        panel.social = true;
        panel.correspondence = true;
        panel.crm = true;
        panel.finance = true;
        let value = ui_payload(serde_json::json!({}), &panel, false, &ChatView::Ready, false, "1");
        assert_eq!((&value["panel"]["projects"], &value["panel"]["procedures"], &value["panel"]["social"], &value["panel"]["correspondence"], &value["panel"]["crm"], &value["panel"]["finance"]), (&true.into(), &true.into(), &true.into(), &true.into(), &true.into(), &true.into()));
        for key in ["projects", "procedures", "social", "correspondence", "crm", "finance", "inventory", "maintenance", "reports", "mail", "customers"] {
            assert!(Tab::parse(key).is_some_and(|tab| tab.is_module()), "{key}");
        }
        assert!(!Tab::Calendar.is_module() && !Tab::Assistant.is_module());
        assert_eq!(*crate::panel::ALL_TABS.last().unwrap(), Tab::Assistant, "Trợ lý AI luôn cuối mặc định");
    }

    #[test]
    fn khu_khach_hang_hien_theo_kha_nang_connect_va_co_so_chua_doc_rieng() {
        let mut panel = Panel::default();
        assert!(Tab::Customers.is_tool() && Tab::Customers.is_module() && Tab::Customers.chat().is_none());
        assert_eq!(Tab::parse("customers"), Some(Tab::Customers));
        assert_eq!(crate::settings::tab_key(Tab::Customers), "customers");
        assert!(!panel.available(Tab::Customers), "mặc định ẩn tới khi script chèn báo");
        panel.customers_unread = 3;
        let value = ui_payload(serde_json::json!({}), &panel, false, &ChatView::Ready, false, "1");
        assert_eq!((&value["panel"]["customers"], &value["panel"]["customersUnread"]), (&false.into(), &0.into()), "không có khu thì không hiện số");
        panel.customers = true;
        assert!(panel.available(Tab::Customers));
        panel.handle(PanelEvent::SelectTab(Tab::Customers));
        assert!(panel.tool_shown(&ChatView::Ready));
        let value = ui_payload(serde_json::json!({}), &panel, false, &ChatView::Ready, false, "1");
        assert_eq!((&value["panel"]["customers"], &value["panel"]["customersUnread"]), (&true.into(), &3.into()));
        // Khu Khách hàng đứng ngay sau Thư trong thứ tự mặc định.
        let at = |tab: Tab| ALL_TABS.iter().position(|t| *t == tab).unwrap();
        assert_eq!(at(Tab::Customers), at(Tab::Mail) + 1);
    }

    #[test]
    fn khu_lich_va_don_tu_hien_theo_quyen_nhu_tai_lieu_va_hop() {
        let mut panel = Panel::default();
        for tab in [Tab::Calendar, Tab::Requests] {
            assert!(tab.is_tool() && tab.chat().is_none());
            let effect = panel.handle(PanelEvent::SelectTab(tab));
            assert_eq!(effect.need_tool, Some(tab));
            assert!(effect.relayout && effect.open_chat.is_none() && !effect.need_chat);
            assert!(!panel.tool_shown(&ChatView::Ready), "{tab:?}: chưa có quyền (script chèn chưa báo)");
            assert!(!panel.available(tab));
        }
        panel.calendar = true;
        assert!(panel.available(Tab::Calendar) && !panel.available(Tab::Requests));
        panel.handle(PanelEvent::SelectTab(Tab::Calendar));
        assert!(panel.tool_shown(&ChatView::Ready) && !panel.tool_shown(&ChatView::Loading));
        panel.handle(PanelEvent::SelectTab(Tab::Requests));
        assert!(!panel.tool_shown(&ChatView::Ready), "Đơn từ cần phân hệ Nhân sự riêng, không dùng chung cờ với Lịch");
        panel.requests = true;
        assert!(panel.tool_shown(&ChatView::Ready));
        panel.settings_open = true;
        assert!(!panel.tool_shown(&ChatView::Ready), "cài đặt chiếm cả khung");
        assert_eq!(Tab::parse("calendar"), Some(Tab::Calendar));
        assert_eq!(Tab::parse("requests"), Some(Tab::Requests));
        let value = ui_payload(serde_json::json!({}), &panel, false, &ChatView::Ready, false, "1");
        assert_eq!(value["panel"]["calendar"], true);
        assert_eq!(value["panel"]["requests"], true);
        for tab in [Tab::Notification, Tab::Internal, Tab::Work] {
            assert!(Panel::default().available(tab), "{tab:?} luôn có");
        }
    }

    #[test]
    fn doi_tab_va_cai_dat() {
        let mut panel = Panel::default();
        panel.handle(PanelEvent::Show(None));
        let e = panel.handle(PanelEvent::SelectTab(Tab::Internal));
        assert!(e.need_chat && e.relayout && e.open_chat == Some(ChatTarget::tab(ChatTab::Internal)));
        assert!(panel.chat_shown(&ChatView::Ready));
        assert!(!panel.chat_shown(&ChatView::Loading), "chưa sẵn sàng: hiện thẻ của trang nội bộ");
        assert!(panel.handle(PanelEvent::Settings(true)).relayout);
        assert!(!panel.chat_shown(&ChatView::Ready), "mở cài đặt: trang nội bộ chiếm cả khung");
        let e = panel.handle(PanelEvent::SelectTab(Tab::Notification));
        assert!(e.relayout && !panel.settings_open && !e.need_chat);
        assert!(!panel.chat_shown(&ChatView::Ready));
        // Mở lại từ thu: giữ tab đang chọn.
        panel.handle(PanelEvent::SelectTab(Tab::Work));
        panel.handle(PanelEvent::Collapse);
        let e = panel.handle(PanelEvent::Show(None));
        assert!(e.show && e.need_chat && panel.tab == Tab::Work);
    }

    #[test]
    fn mo_ho_so_trong_tab_thong_bao_va_quay_lai() {
        let mut panel = Panel::default();
        panel.handle(PanelEvent::SelectTab(Tab::Work));
        let e = panel.handle(PanelEvent::OpenCase("PI-1".into()));
        assert!(e.show && e.relayout && e.open_case.as_deref() == Some("PI-1"));
        assert_eq!(panel.tab, Tab::Notification, "hồ sơ mở ở tab Thông báo");
        assert!(panel.case_shown(true) && !panel.case_shown(false));
        assert!(!panel.chat_shown(&ChatView::Ready));
        // Sang tab chat rồi quay lại: hồ sơ vẫn mở.
        panel.handle(PanelEvent::SelectTab(Tab::Internal));
        assert!(!panel.case_shown(true));
        let e = panel.handle(PanelEvent::SelectTab(Tab::Notification));
        assert!(!e.close_case && panel.case_shown(true));
        // Bấm lại tab Thông báo: về danh sách.
        let e = panel.handle(PanelEvent::SelectTab(Tab::Notification));
        assert!(e.close_case && panel.case.is_none());
        panel.handle(PanelEvent::OpenCase("PI-2".into()));
        let e = panel.handle(PanelEvent::CloseCase);
        assert!(e.close_case && e.relayout && panel.case.is_none());
        assert_eq!(panel.handle(PanelEvent::CloseCase), PanelEffect::default());
        let v = ui_payload(serde_json::json!({}), &{ let mut p = Panel::default(); p.case = Some("PI-3".into()); p }, false, &ChatView::Loading, false, "1");
        assert_eq!(v["panel"]["case"], serde_json::json!({"instanceId": "PI-3", "shown": false, "kind": "Khác"}));
    }

    #[test]
    fn hop_xac_nhan_che_trang_tu_xa() {
        let mut panel = Panel::default();
        panel.handle(PanelEvent::SelectTab(Tab::Internal));
        assert!(panel.chat_shown(&ChatView::Ready));
        panel.modal = true;
        assert!(!panel.chat_shown(&ChatView::Ready), "hộp xác nhận hiện được: trang chat nhường chỗ");
        panel.handle(PanelEvent::OpenCase("PI-1".into()));
        assert!(!panel.case_shown(true));
        panel.modal = false;
        assert!(panel.case_shown(true));
    }

    #[test]
    fn bo_cuc_thanh_dieu_huong_va_phan_chinh() {
        let l = layout((630, 960), 1.5, 6, true, 0);
        assert_eq!(l.rail, Rect::new(0, 6, 108, 954));
        assert_eq!(l.internal, Rect::new(108, 6, 522, 66));
        assert_eq!(l.chat, Some(Rect::new(108, 72, 522, 888)));
        let l = layout((420, 640), 1.0, 4, false, 0);
        assert_eq!(l.internal, Rect::new(72, 4, 348, 636));
        assert_eq!(l.chat, None);
        // Khung bé bất thường: không âm, không panic; điều hướng không quá nửa cửa sổ.
        let l = layout((0, 0), 1.0, 10, true, 0);
        assert!(l.internal.w >= 1 && l.internal.h >= 0);
        // Thanh kéo rộng / hẹp: phần chính lùi theo; giá trị lạ về khoảng cho phép.
        let wide = layout_with_rail((420, 640), 1.0, 0, true, 0, 110.0);
        assert_eq!((wide.rail.w, wide.internal.x, wide.internal.w), (110, 110, 310));
        assert_eq!(layout_with_rail((420, 640), 2.0, 0, false, 0, 10.0).rail.w, 112, "dưới tối thiểu 56 → 56 logic × 2");
        assert_eq!(clamp_rail(Some(f64::NAN)), RAIL_LOGICAL);
        assert_eq!(clamp_rail(Some(500.0)), RAIL_MAX_LOGICAL);
        assert_eq!(clamp_rail(None), RAIL_LOGICAL);
        assert_eq!((clamp_rail_level(None), clamp_rail_level(Some(2)), clamp_rail_level(Some(9))), (RAIL_LEVEL_DEFAULT, 2, RAIL_LEVELS - 1));
        let l = layout((100, 300), 1.0, 0, true, 340);
        assert_eq!(l.rail.w, 50);
    }

    #[test]
    fn cua_so_lam_viec_lon_danh_sach_noi_dung() {
        // Đủ rộng và đang mở trang xử lý: cột danh sách 340 logic bên trái trang.
        assert_eq!(side_width(1200, 1.0, true), 340);
        assert_eq!(side_width(1200, 1.0, false), 0, "không mở trang xử lý: không có cột danh sách");
        assert_eq!(side_width(899, 1.0, true), 0, "cửa sổ hẹp: trang phủ phần thân như trước");
        assert_eq!(side_width(1350, 1.5, true), 510);
        let l = layout((1200, 800), 1.0, 5, true, 340);
        assert_eq!(l.rail, Rect::new(0, 5, 412, 795), "điều hướng + cột danh sách cao trọn cửa sổ");
        assert_eq!(l.internal, Rect::new(412, 5, 788, 44), "thanh tiêu đề trên trang xử lý");
        assert_eq!(l.chat, Some(Rect::new(412, 49, 788, 751)), "trang xử lý");
    }

    #[test]
    fn them_trang_thai_khung_vao_anh_chup() {
        let mut panel = Panel::default();
        panel.handle(PanelEvent::SelectTab(Tab::Internal));
        let v = ui_payload(serde_json::json!({"linked": true}), &panel, true, &ChatView::Ready, false, "0.3.7");
        assert!(v["panel"]["case"].is_null());
        assert_eq!(v["linked"], true);
        assert_eq!(v["panel"]["tab"], "internal");
        assert_eq!(v["panel"]["chatShown"], true);
        assert_eq!(v["panel"]["maximized"], true);
        assert!(v["panel"]["large"].is_null());
        assert_eq!(v["panel"]["chat"]["state"], "ready");
        assert_eq!(v["panel"]["version"], "0.3.7");
        assert!(v["panel"]["assistantName"].is_null(), "trang cũ chưa báo tên: giao diện giữ nhãn mặc định");
        panel.assistant_name = Some("Posotec AI".into());
        let v = ui_payload(serde_json::json!({}), &panel, false, &ChatView::Ready, false, "1");
        assert_eq!(v["panel"]["assistantName"], "Posotec AI");
    }

    #[test]
    fn ten_tab_va_trang_thai_chat_cho_giao_dien() {
        assert_eq!(Tab::parse("work"), Some(Tab::Work));
        assert_eq!(Tab::parse("x"), None);
        assert_eq!(serde_json::to_value(Tab::Notification).unwrap(), "notification");
        let v = serde_json::to_value(ChatView::Unavailable { installing: true, message: "x".into() }).unwrap();
        assert_eq!(v, serde_json::json!({"state": "unavailable", "installing": true, "message": "x"}));
    }
    #[test]
    fn chia_khung_tha_dong_va_bo_cuc() {
        use crate::split::{Preset, Side};
        let mut panel = Panel { visible: true, tab: Tab::Internal, projects: true, inventory: true, ..Panel::default() };
        let effect = panel.handle(PanelEvent::SplitDrop { tab: Tab::Projects, index: 0, side: Side::Right });
        assert_eq!(panel.split.panes, vec![Tab::Internal, Tab::Projects]);
        assert_eq!(panel.tab, Tab::Projects);
        assert!(effect.relayout && effect.save_split);
        assert_eq!(effect.need_tool, Some(Tab::Projects));
        assert_eq!(effect.need_panes, vec![Tab::Internal, Tab::Projects]);
        assert!(effect.need_chat, "khung chat cần trang chat");
        assert!(panel.split_shown());

        // Khu người dùng không có: không làm gì.
        let effect = panel.handle(PanelEvent::SplitDrop { tab: Tab::Finance, index: 0, side: Side::Left });
        assert!(!effect.relayout && panel.split.panes.len() == 2);

        // Bấm khu khác trên thanh trái: thay khung đang chọn.
        let effect = panel.handle(PanelEvent::SelectTab(Tab::Inventory));
        assert_eq!(panel.split.panes, vec![Tab::Internal, Tab::Inventory]);
        assert!(effect.save_split);
        // Thông báo: tạm hiện cả vùng, giữ các khung.
        panel.handle(PanelEvent::SelectTab(Tab::Notification));
        assert!(!panel.split_shown() && panel.split.panes.len() == 2);
        panel.handle(PanelEvent::SelectTab(Tab::Internal));
        assert!(panel.split_shown());

        // Đóng khung đang chọn: chọn khung còn lại, hết chia.
        let effect = panel.handle(PanelEvent::SplitClose(0));
        assert_eq!(panel.tab, Tab::Inventory);
        assert!(panel.split.panes.is_empty() && effect.save_split);

        // Bố cục có sẵn từ một khung.
        panel.handle(PanelEvent::SplitPreset { preset: Preset::WideLeft, candidates: vec![Tab::Notification, Tab::Internal, Tab::Finance, Tab::Projects] });
        assert_eq!(panel.split.panes, vec![Tab::Inventory, Tab::Internal], "bỏ khu người dùng không có");
        assert_eq!(panel.split.weights, vec![0.6667, 0.3333]);
        let effect = panel.handle(PanelEvent::SplitWeights { weights: vec![1.0, 1.0], commit: false });
        assert!(effect.relayout && !effect.save_split);
        let effect = panel.handle(PanelEvent::SplitWeights { weights: vec![1.0, 1.0], commit: true });
        assert!(!effect.relayout && effect.save_split);
        // Mở cài đặt: không hiện chia.
        panel.handle(PanelEvent::Settings(true));
        assert!(!panel.split_shown());
    }

    #[test]
    fn khung_hien_duoc_theo_quyen_va_trang_chat() {
        let panel = Panel { projects: true, ..Panel::default() };
        assert!(panel.pane_shown(Tab::Projects, &ChatView::Ready));
        assert!(!panel.pane_shown(Tab::Finance, &ChatView::Ready));
        assert!(panel.pane_shown(Tab::Internal, &ChatView::Ready));
        assert!(!panel.pane_shown(Tab::Assistant, &ChatView::Ready), "Trợ lý AI chỉ khi tenant có");
        assert!(!panel.pane_shown(Tab::Projects, &ChatView::Loading));
    }

}
