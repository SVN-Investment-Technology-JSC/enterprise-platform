//! Khung trợ lý (sổ ra từ biểu tượng nổi): trạng thái thu/mở, tab đang chọn, và bố cục hai WebView con (thanh tab + Thông báo là
//! trang nội bộ; hai tab chat là trang `/desktop/chat` từ xa). Thuần, kiểm thử được.
//!
//! "Đóng khung và thu khung là một": nút X, Esc, bấm ra ngoài (khi không ghim), bấm lại biểu tượng đều THU khung về biểu tượng nổi.
//! Biểu tượng nổi luôn hiện; không có trạng thái "ẩn xuống khay".

use serde::Serialize;

use crate::chat::{ChatTab, ChatTarget};
use crate::geometry::{scaled, Rect};
use crate::split::split_gap;

/// Chiều cao thanh tiêu đề do app vẽ (điểm ảnh logic). Trang nội bộ vẽ thanh tiêu đề đúng chiều cao này ở trên cùng.
pub const TAB_BAR_LOGICAL: f64 = 44.0;
/// Bề rộng thanh điều hướng trái (biểu tượng + nhãn: Thông báo / Chat nội bộ / Công việc / Trợ lý AI), luôn cao trọn cửa sổ.
pub const RAIL_LOGICAL: f64 = 72.0;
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
}

impl Tab {
    pub fn parse(text: &str) -> Option<Tab> {
        match text {
            "notification" => Some(Tab::Notification),
            "internal" => Some(Tab::Internal),
            "work" => Some(Tab::Work),
            "assistant" => Some(Tab::Assistant),
            _ => None,
        }
    }

    pub fn chat(self) -> Option<ChatTab> {
        match self {
            Tab::Notification => None,
            Tab::Internal => Some(ChatTab::Internal),
            Tab::Work => Some(ChatTab::Work),
            Tab::Assistant => Some(ChatTab::Assistant),
        }
    }

    pub fn of_chat(tab: ChatTab) -> Tab {
        match tab {
            ChatTab::Internal => Tab::Internal,
            ChatTab::Work => Tab::Work,
            ChatTab::Assistant => Tab::Assistant,
        }
    }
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
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PanelEvent {
    /// Bấm (không kéo) biểu tượng nổi.
    BubbleClick,
    /// Cửa sổ khác của hệ thống được chọn (bấm ra ngoài khung).
    ClickOutside,
    /// Nút X / Esc / lệnh "collapse" của trang nội bộ.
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
    /// Trang chat công việc báo đang chọn cuộc chat của công việc này (`None`: bỏ chọn).
    SetDetail(Option<String>),
}

/// Việc app cần làm sau một sự kiện.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PanelEffect {
    /// Hiện khung (đặt cạnh biểu tượng nếu vừa từ trạng thái thu).
    pub show: bool,
    /// Thu khung.
    pub hide: bool,
    /// Gửi `{type:'open', ...}` cho trang chat.
    pub open_chat: Option<ChatTarget>,
    /// Cần tạo WebView chat (lần đầu mở tab chat).
    pub need_chat: bool,
    /// Bố cục đổi (tab/cài đặt) → đặt lại vùng của hai WebView.
    pub relayout: bool,
    /// Cần nạp trang chi tiết của công việc này (tạo WebView chi tiết nếu chưa có).
    pub open_detail: Option<String>,
    /// Bỏ chọn công việc: dọn trang chi tiết.
    pub close_detail: bool,
    /// Cần mở trang xử lý hồ sơ này (tạo WebView hồ sơ nếu chưa có, xin phiên).
    pub open_case: Option<String>,
    /// Đóng trang hồ sơ (về danh sách).
    pub close_case: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Panel {
    pub visible: bool,
    pub pinned: bool,
    pub tab: Tab,
    pub settings_open: bool,
    /// Hồ sơ quy trình đang mở trong tab Thông báo (giai đoạn 2).
    pub case: Option<String>,
    /// Công việc mà người dùng đang xem chi tiết ở khung bên trái (do trang chat báo bằng `work-detail`, sau khi người dùng bấm nút "Xem
    /// chi tiết công việc"). KHÔNG nhớ giữa các lần mở khung: luôn bắt đầu đóng; chỉ có ở tab Chat công việc.
    pub detail: Option<String>,
    /// Đang có hộp xác nhận (chuyển tài khoản) trên trang nội bộ: các trang từ xa (chat, hồ sơ) phải nhường chỗ để hộp hiện được.
    pub modal: bool,
    /// Tenant có phân hệ Trợ lý (trang chat báo): hiện tab Trợ lý AI.
    pub assistant: bool,
}

impl Default for Panel {
    fn default() -> Self {
        Panel { visible: false, pinned: false, tab: Tab::Notification, settings_open: false, case: None, detail: None, modal: false, assistant: false }
    }
}

impl Panel {
    /// Đóng khung chi tiết (nếu đang chọn công việc nào): ghi vào `effect` để app thu cửa sổ và dọn trang.
    fn drop_detail(&mut self, effect: &mut PanelEffect) {
        if self.detail.take().is_some() {
            effect.close_detail = true;
            effect.relayout = true;
        }
    }

    pub fn handle(&mut self, event: PanelEvent) -> PanelEffect {
        let mut effect = PanelEffect::default();
        match event {
            PanelEvent::BubbleClick => {
                if self.visible {
                    self.visible = false;
                    effect.hide = true;
                    self.drop_detail(&mut effect);
                } else {
                    self.visible = true;
                    effect.show = true;
                    effect.need_chat = self.tab.chat().is_some();
                }
            }
            PanelEvent::ClickOutside => {
                if self.visible && !self.pinned {
                    self.visible = false;
                    effect.hide = true;
                    self.drop_detail(&mut effect);
                }
            }
            PanelEvent::Collapse => {
                if self.visible {
                    self.visible = false;
                    effect.hide = true;
                    self.drop_detail(&mut effect);
                }
            }
            PanelEvent::Show(tab) => {
                if let Some(tab) = tab {
                    effect.relayout = self.tab != tab || self.settings_open;
                    if tab != Tab::Work {
                        self.drop_detail(&mut effect);
                    }
                    self.tab = tab;
                    self.settings_open = false;
                    if let Some(chat) = tab.chat() {
                        effect.open_chat = Some(ChatTarget::tab(chat));
                    }
                }
                effect.show = true;
                effect.need_chat = self.tab.chat().is_some();
                self.visible = true;
            }
            PanelEvent::OpenChat(target) => {
                let tab = Tab::of_chat(target.tab);
                effect.relayout = self.tab != tab || self.settings_open;
                if tab != Tab::Work {
                    self.drop_detail(&mut effect);
                }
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
                effect.relayout = self.tab != tab || self.settings_open || effect.close_case;
                // Sang tab khác (Nội bộ/Thông báo): khung chi tiết đóng, panel thu về chiều hẹp.
                if tab != Tab::Work {
                    self.drop_detail(&mut effect);
                }
                self.tab = tab;
                self.settings_open = false;
                if let Some(chat) = tab.chat() {
                    effect.need_chat = true;
                    effect.open_chat = Some(ChatTarget::tab(chat));
                }
            }
            PanelEvent::Pin(pinned) => self.pinned = pinned,
            PanelEvent::Settings(open) => {
                effect.relayout = self.settings_open != open;
                self.settings_open = open;
            }
            PanelEvent::OpenCase(instance_id) => {
                self.drop_detail(&mut effect);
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
            PanelEvent::SetDetail(id) => match id {
                // Chỉ mở khi người dùng đang ở tab Chat công việc và khung đang hiện (tin đến muộn sau khi đổi tab/thu khung thì bỏ).
                Some(id) if self.tab == Tab::Work && self.visible => {
                    if self.detail.as_deref() != Some(id.as_str()) {
                        self.detail = Some(id.clone());
                        effect.relayout = true;
                        effect.open_detail = Some(id);
                    }
                }
                Some(_) => {}
                None => self.drop_detail(&mut effect),
            },
        }
        effect
    }

    /// Trang chat có đang chiếm phần thân khung không (tab chat, không mở cài đặt, chat đã sẵn sàng).
    pub fn chat_shown(&self, chat: &ChatView) -> bool {
        self.tab.chat().is_some() && !self.settings_open && !self.modal && *chat == ChatView::Ready
    }

    /// Có cần khung chi tiết bên trái không: đang ở tab Chat công việc và người dùng đã bấm xem chi tiết một công việc.
    /// (Cửa sổ mở rộng ngay khi app giao địa chỉ trang chi tiết: xem `detail_open`.)
    pub fn detail_wanted(&self) -> bool {
        self.tab == Tab::Work && self.detail.is_some()
    }

    /// Cửa sổ ở dạng hai khung: cần khung chi tiết và app đã giao địa chỉ trang chi tiết (`detail_started`). KHÔNG chờ trang báo
    /// `ready`: bấm nút là khung mở ngay, trang tự hiện "Đang mở công việc…"/lỗi + "Thử lại" (trước đây chờ `ready`, trang lỗi hay
    /// chậm thì bấm nút không thấy gì).
    pub fn detail_open(&self, detail_started: bool) -> bool {
        self.detail_wanted() && detail_started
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
    /// Khung chi tiết công việc bên trái (`None`: ẩn). Chỉ có khi khung chat/hồ sơ chiếm phần thân và `detail_w > 0`.
    pub detail: Option<Rect>,
    /// Thanh chia giữa chi tiết và chat (lộ nền cửa sổ; nắm kéo để đổi bề rộng hai khung). Có khi và chỉ khi có `detail`.
    pub splitter: Option<Rect>,
}

/// `body_shown`: một trang từ xa chiếm phần thân (thanh tab 44px ở trên, trải suốt chiều ngang); `detail_w` > 0: cửa sổ đang ở dạng hai
/// khung: bên trái là khung chi tiết CAO TRỌN cửa sổ (`detail_w`), rồi thanh chia cũng cao trọn, bên phải là cột chat gồm thanh tab (trang
/// nội bộ chỉ còn rộng bằng cột này) và trang chat bên dưới. Thanh tab không nằm trên khung chi tiết.
///
/// Thanh điều hướng (`rail`, rộng `RAIL_LOGICAL` + `side_w`) luôn ở mép trái, cao trọn cửa sổ; mọi thứ còn lại nằm bên phải nó.
/// `side_w` > 0: cửa sổ làm việc lớn, cột danh sách thông báo nằm ngay sau thanh điều hướng (trong cùng trang nội bộ đó).
pub fn layout(client: (i32, i32), scale: f64, top_inset: i32, body_shown: bool, detail_w: i32, side_w: i32) -> Layout {
    let (w, h) = (client.0.max(1), client.1.max(1));
    let top = top_inset.clamp(0, h - 1);
    let full_h = h - top;
    // Thanh điều hướng không bao giờ chiếm quá nửa cửa sổ (cửa sổ bé bất thường vẫn còn chỗ cho phần chính).
    let rail_w = (scaled(RAIL_LOGICAL, scale) + side_w.max(0)).min(w / 2);
    let rail = Rect::new(0, top, rail_w, full_h);
    let (x0, rest) = (rail_w, (w - rail_w).max(1));
    let bar = scaled(TAB_BAR_LOGICAL, scale).min(full_h);
    if !body_shown {
        return Layout { rail, internal: Rect::new(x0, top, rest, full_h), chat: None, detail: None, splitter: None };
    }
    let body_h = (full_h - bar).max(1);
    let gap = split_gap(scale);
    if detail_w > 0 && detail_w + gap < rest {
        let (x, cw) = (x0 + detail_w + gap, rest - detail_w - gap);
        Layout {
            rail,
            internal: Rect::new(x, top, cw, bar),
            chat: Some(Rect::new(x, top + bar, cw, body_h)),
            detail: Some(Rect::new(x0, top, detail_w, full_h)),
            splitter: Some(Rect::new(x0 + detail_w, top, gap, full_h)),
        }
    } else {
        Layout { rail, internal: Rect::new(x0, top, rest, bar), chat: Some(Rect::new(x0, top + bar, rest, body_h)), detail: None, splitter: None }
    }
}

/// Phần thêm vào ảnh chụp trạng thái gửi trang nội bộ: `panel = {tab, pinned, large, settingsOpen, chatShown, chat, version}`.
pub fn ui_payload(mut snapshot: serde_json::Value, panel: &Panel, large: bool, chat: &ChatView, case_ready: bool, detail_started: bool, version: &str) -> serde_json::Value {
    if let Some(object) = snapshot.as_object_mut() {
        object.insert(
            "panel".into(),
            serde_json::json!({
                "tab": panel.tab,
                "pinned": panel.pinned,
                "large": large,
                "settingsOpen": panel.settings_open,
                "chatShown": panel.chat_shown(chat),
                "chat": chat,
                // Hồ sơ đang mở trong khung: trang nội bộ hiện nút "Quay lại" trên thanh tab và thẻ "Đang mở hồ sơ…" khi chưa sẵn sàng.
                // `instanceId` giữ tên cũ cho trang nội bộ nhưng là đường dẫn trang xử lý (`route`); `kind` là nhãn loại để hiện tiêu đề.
                "case": panel.case.as_ref().map(|id| serde_json::json!({
                    "instanceId": id,
                    "shown": panel.case_shown(case_ready),
                    "kind": crate::route::kind_of(&crate::route::browser_link(id)).1,
                })),
                // Khung chi tiết công việc (do trang chat điều khiển): `null` khi đóng; `open` = đang hiện bên trái.
                "detail": (panel.tab == Tab::Work && panel.detail.is_some()).then(|| serde_json::json!({
                    "workItemId": panel.detail,
                    "open": panel.detail_open(detail_started),
                })),
                "assistant": panel.assistant,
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
    fn bam_bieu_tuong_bat_tat_khung() {
        let mut panel = Panel::default();
        let e = panel.handle(PanelEvent::BubbleClick);
        assert!(e.show && panel.visible && !e.need_chat, "tab Thông báo không cần WebView chat");
        let e = panel.handle(PanelEvent::BubbleClick);
        assert!(e.hide && !panel.visible);
    }

    #[test]
    fn dong_va_thu_la_mot_bam_ra_ngoai_thu_tru_khi_ghim() {
        let mut panel = Panel::default();
        panel.handle(PanelEvent::Show(None));
        assert!(panel.handle(PanelEvent::ClickOutside).hide);
        panel.handle(PanelEvent::Show(None));
        panel.handle(PanelEvent::Pin(true));
        assert!(!panel.handle(PanelEvent::ClickOutside).hide && panel.visible, "đang ghim: bấm ra ngoài không thu");
        assert!(panel.handle(PanelEvent::Collapse).hide && !panel.visible, "X/Esc vẫn thu khi ghim");
        panel.handle(PanelEvent::Show(None));
        assert!(panel.handle(PanelEvent::BubbleClick).hide, "bấm lại biểu tượng thu cả khi ghim");
        // Đã thu rồi thì bấm ra ngoài/Esc không làm gì.
        assert_eq!(panel.handle(PanelEvent::ClickOutside), PanelEffect::default());
        assert_eq!(panel.handle(PanelEvent::Collapse), PanelEffect::default());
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
        let e = panel.handle(PanelEvent::BubbleClick);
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
        let v = ui_payload(serde_json::json!({}), &{ let mut p = Panel::default(); p.case = Some("PI-3".into()); p }, false, &ChatView::Loading, false, false, "1");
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
    fn khung_chi_tiet_chi_mo_khi_trang_chat_bao_va_luon_bat_dau_dong() {
        let mut panel = Panel::default();
        panel.handle(PanelEvent::Show(Some(Tab::Work)));
        assert!(!panel.detail_wanted(), "chọn cuộc chat chưa bấm nút: giữ nguyên chiều hẹp");
        // Người dùng bấm nút "Xem chi tiết công việc": trang chat gửi work-detail.
        let e = panel.handle(PanelEvent::SetDetail(Some("WI-1".into())));
        assert!(e.open_detail.as_deref() == Some("WI-1") && e.relayout && !e.close_detail);
        assert!(panel.detail_wanted() && !panel.detail_open(false) && panel.detail_open(true), "mở rộng ngay khi app đã giao địa chỉ trang chi tiết");
        // Báo lại cùng công việc: không nạp lại.
        assert_eq!(panel.handle(PanelEvent::SetDetail(Some("WI-1".into()))), PanelEffect::default());
        // Đổi sang cuộc chat công việc khác khi đang mở: trang chat gửi id mới, app chỉ điều hướng khung trái.
        let e = panel.handle(PanelEvent::SetDetail(Some("WI-2".into())));
        assert_eq!(e.open_detail.as_deref(), Some("WI-2"));
        assert!(!e.close_detail);
        // Tắt bằng nút (null): đóng khung, thu panel.
        let e = panel.handle(PanelEvent::SetDetail(None));
        assert!(e.close_detail && !panel.detail_wanted());
        // Đóng khi đã đóng: không việc gì.
        assert_eq!(panel.handle(PanelEvent::SetDetail(None)), PanelEffect::default());
    }

    #[test]
    fn doi_tab_hoac_thu_khung_thi_dong_chi_tiet_va_khong_nho() {
        for leave in [
            PanelEvent::SelectTab(Tab::Internal),
            PanelEvent::SelectTab(Tab::Notification),
            PanelEvent::Show(Some(Tab::Internal)),
            PanelEvent::OpenChat(ChatTarget::tab(ChatTab::Internal)),
            PanelEvent::OpenCase("PI-1".into()),
            PanelEvent::BubbleClick,
            PanelEvent::Collapse,
            PanelEvent::ClickOutside,
        ] {
            let mut panel = Panel::default();
            panel.handle(PanelEvent::Show(Some(Tab::Work)));
            panel.handle(PanelEvent::SetDetail(Some("WI-1".into())));
            assert!(panel.detail_wanted());
            let e = panel.handle(leave.clone());
            assert!(e.close_detail && e.relayout, "{leave:?}");
            assert!(!panel.detail_wanted() && panel.detail.is_none(), "{leave:?}: không nhớ");
        }
        // Quay lại tab Chat công việc / mở lại khung: luôn bắt đầu đóng.
        let mut panel = Panel::default();
        panel.handle(PanelEvent::Show(Some(Tab::Work)));
        panel.handle(PanelEvent::SetDetail(Some("WI-1".into())));
        panel.handle(PanelEvent::SelectTab(Tab::Internal));
        panel.handle(PanelEvent::SelectTab(Tab::Work));
        assert!(!panel.detail_wanted());
        panel.handle(PanelEvent::SetDetail(Some("WI-1".into())));
        panel.handle(PanelEvent::Collapse);
        panel.handle(PanelEvent::BubbleClick);
        assert!(!panel.detail_wanted() && panel.tab == Tab::Work);
        // Tin work-detail đến muộn sau khi đổi tab hoặc thu khung: bỏ.
        panel.handle(PanelEvent::SelectTab(Tab::Internal));
        assert_eq!(panel.handle(PanelEvent::SetDetail(Some("WI-9".into()))), PanelEffect::default());
        panel.handle(PanelEvent::Collapse);
        panel.handle(PanelEvent::SelectTab(Tab::Work));
        assert_eq!(panel.handle(PanelEvent::SetDetail(Some("WI-9".into()))), PanelEffect::default());
        // Cùng tab Chat công việc (toast mở cuộc chat khác): giữ chi tiết cho tới khi trang chat gửi id mới.
        let mut panel = Panel::default();
        panel.handle(PanelEvent::Show(Some(Tab::Work)));
        panel.handle(PanelEvent::SetDetail(Some("WI-1".into())));
        let e = panel.handle(PanelEvent::OpenChat(ChatTarget { tab: ChatTab::Work, conversation: None, work: Some("WI-5".into()) }));
        assert!(!e.close_detail && panel.detail.as_deref() == Some("WI-1"));
    }

    #[test]
    fn chi_tiet_trong_anh_chup_cho_giao_dien() {
        let mut panel = Panel::default();
        panel.handle(PanelEvent::Show(Some(Tab::Work)));
        let v = ui_payload(serde_json::json!({}), &panel, false, &ChatView::Ready, false, false, "1");
        assert!(v["panel"]["detail"].is_null());
        panel.handle(PanelEvent::SetDetail(Some("WI-3".into())));
        let v = ui_payload(serde_json::json!({}), &panel, false, &ChatView::Ready, false, true, "1");
        assert_eq!(v["panel"]["detail"], serde_json::json!({"workItemId": "WI-3", "open": true}));
        panel.handle(PanelEvent::SelectTab(Tab::Internal));
        assert!(ui_payload(serde_json::json!({}), &panel, false, &ChatView::Ready, false, true, "1")["panel"]["detail"].is_null());
    }

    #[test]
    fn bo_cuc_hai_khung_chi_tiet_trai_chat_phai() {
        let l = layout((972, 700), 1.0, 5, true, 420, 0);
        assert_eq!(l.rail, Rect::new(0, 5, 72, 695), "thanh điều hướng trái cao trọn cửa sổ");
        assert_eq!(l.detail, Some(Rect::new(72, 5, 420, 695)), "chi tiết cao trọn cửa sổ, ngay sau thanh điều hướng");
        assert_eq!(l.splitter, Some(Rect::new(492, 5, 6, 695)), "thanh chia cao trọn");
        assert_eq!(l.internal, Rect::new(498, 5, 474, 44), "thanh tiêu đề chỉ nằm trên cột chat");
        assert_eq!(l.chat, Some(Rect::new(498, 49, 474, 651)));
        // Điều hướng | chi tiết | thanh chia | (tiêu đề / chat): không chồng, phủ kín.
        let (r, d, g, c, t) = (l.rail, l.detail.unwrap(), l.splitter.unwrap(), l.chat.unwrap(), l.internal);
        assert_eq!(r.right(), d.x);
        assert_eq!(d.right(), g.x);
        assert_eq!(g.right(), c.x);
        assert_eq!((t.x, t.right(), t.bottom()), (c.x, c.right(), c.y));
        assert_eq!(c.right(), 972);
        assert_eq!(c.bottom(), d.bottom());
        // Cài đặt/hộp xác nhận (không có trang từ xa chiếm phần thân): trang nội bộ phủ phần bên phải thanh điều hướng, chi tiết ẩn.
        let l = layout((972, 700), 1.0, 5, false, 420, 0);
        assert_eq!((l.detail, l.chat, l.splitter), (None, None, None));
        assert_eq!(l.internal, Rect::new(72, 5, 900, 695));
        // detail_w vô lý (≥ bề rộng): bỏ chi tiết, không panic.
        let l = layout((372, 700), 1.0, 5, true, 420, 0);
        assert_eq!((l.detail, l.splitter), (None, None));
        assert_eq!(l.internal, Rect::new(72, 5, 300, 44));
        // DPI 150%.
        let l = layout((1368, 960), 1.5, 8, true, 630, 0);
        assert_eq!(l.rail.w, 108);
        assert_eq!(l.internal.h, 66);
        assert_eq!(l.internal.x, 108 + 639);
        assert_eq!(l.detail.unwrap(), Rect::new(108, 8, 630, 952));
        assert_eq!(l.splitter.unwrap().w, 9);
    }

    #[test]
    fn bo_cuc_thanh_dieu_huong_va_phan_chinh() {
        let l = layout((630, 960), 1.5, 6, true, 0, 0);
        assert_eq!(l.rail, Rect::new(0, 6, 108, 954));
        assert_eq!(l.internal, Rect::new(108, 6, 522, 66));
        assert_eq!(l.chat, Some(Rect::new(108, 72, 522, 888)));
        let l = layout((420, 640), 1.0, 4, false, 0, 0);
        assert_eq!(l.internal, Rect::new(72, 4, 348, 636));
        assert_eq!(l.chat, None);
        // Khung bé bất thường: không âm, không panic; điều hướng không quá nửa cửa sổ.
        let l = layout((0, 0), 1.0, 10, true, 0, 0);
        assert!(l.internal.w >= 1 && l.internal.h >= 0);
        let l = layout((100, 300), 1.0, 0, true, 0, 340);
        assert_eq!(l.rail.w, 50);
    }

    #[test]
    fn cua_so_lam_viec_lon_danh_sach_noi_dung() {
        // Đủ rộng và đang mở trang xử lý: cột danh sách 340 logic bên trái trang.
        assert_eq!(side_width(1200, 1.0, true), 340);
        assert_eq!(side_width(1200, 1.0, false), 0, "không mở trang xử lý: không có cột danh sách");
        assert_eq!(side_width(899, 1.0, true), 0, "cửa sổ hẹp: trang phủ phần thân như trước");
        assert_eq!(side_width(1350, 1.5, true), 510);
        let l = layout((1200, 800), 1.0, 5, true, 0, 340);
        assert_eq!(l.rail, Rect::new(0, 5, 412, 795), "điều hướng + cột danh sách cao trọn cửa sổ");
        assert_eq!(l.internal, Rect::new(412, 5, 788, 44), "thanh tiêu đề trên trang xử lý");
        assert_eq!(l.chat, Some(Rect::new(412, 49, 788, 751)), "trang xử lý");
    }

    #[test]
    fn them_trang_thai_khung_vao_anh_chup() {
        let mut panel = Panel::default();
        panel.handle(PanelEvent::SelectTab(Tab::Internal));
        let v = ui_payload(serde_json::json!({"linked": true}), &panel, true, &ChatView::Ready, false, false, "0.3.7");
        assert!(v["panel"]["case"].is_null());
        assert_eq!(v["linked"], true);
        assert_eq!(v["panel"]["tab"], "internal");
        assert_eq!(v["panel"]["chatShown"], true);
        assert_eq!(v["panel"]["large"], true);
        assert_eq!(v["panel"]["chat"]["state"], "ready");
        assert_eq!(v["panel"]["version"], "0.3.7");
    }

    #[test]
    fn ten_tab_va_trang_thai_chat_cho_giao_dien() {
        assert_eq!(Tab::parse("work"), Some(Tab::Work));
        assert_eq!(Tab::parse("x"), None);
        assert_eq!(serde_json::to_value(Tab::Notification).unwrap(), "notification");
        let v = serde_json::to_value(ChatView::Unavailable { installing: true, message: "x".into() }).unwrap();
        assert_eq!(v, serde_json::json!({"state": "unavailable", "installing": true, "message": "x"}));
    }
}
