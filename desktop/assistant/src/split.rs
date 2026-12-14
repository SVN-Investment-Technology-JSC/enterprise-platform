//! Chia vùng hiển thị của khung thành nhiều khung đặt cạnh nhau (`docs/desktop-assistant.md` mục 5p): thanh điều hướng bên trái là menu
//! phân hệ, phần bên phải là vùng hiển thị. Kéo một phân hệ từ thanh điều hướng thả vào vùng hiển thị thì vùng đó chia thêm một khung
//! (thả mép trái / mép phải của một khung), hoặc thay khung đó (thả giữa). Mỗi khung có nút đóng; người dùng kéo thanh giữa hai khung để đổi
//! độ rộng, hoặc chọn bố cục có sẵn. Không mở thêm cửa sổ nào.
//!
//! Thuần (không phụ thuộc hệ điều hành) để kiểm thử được; phần đặt WebView nằm ở `platform/panel.rs`.

use serde::{Deserialize, Serialize};

use crate::geometry::{scaled, Rect};
use crate::panel::Tab;

/// Số khung tối đa cạnh nhau (mỗi khung là một WebView, ~150–300 MB RAM).
pub const MAX_PANES: usize = 3;
/// Bề rộng tối thiểu (logic) của khung chat (trang chat tự chuyển một cột dưới 560px).
pub const PANE_MIN_LOGICAL: f64 = 360.0;
/// Bề rộng tối thiểu (logic) của khung phân hệ (bảng, biểu mẫu cần chỗ hơn chat).
pub const MODULE_MIN_LOGICAL: f64 = 600.0;
/// Bề ngang (CSS px) mà trang phân hệ được thiết kế tối thiểu: khung phân hệ hẹp hơn thì thu nhỏ trang (zoom) để trang vẫn thấy đủ chỗ
/// này, không vỡ bố cục; không thu nhỏ dưới `MODULE_ZOOM_MIN`.
pub const MODULE_DESIGN_WIDTH: f64 = 960.0;
pub const MODULE_ZOOM_MIN: f64 = 0.85;
/// Chiều cao (logic) dải tiêu đề của mỗi khung (tên khu + nút đóng), nằm ngay trên khung đó.
pub const PANE_HEAD_LOGICAL: f64 = 34.0;

/// Bề rộng tối thiểu (logic) của khung chứa khu `tab`.
pub fn min_logical(tab: Tab) -> f64 {
    if tab.chat().is_some() {
        PANE_MIN_LOGICAL
    } else {
        MODULE_MIN_LOGICAL
    }
}

/// Mức thu phóng cho trang của khu `tab` khi khung rộng `css_width` (logic): chat giữ 1; phân hệ hẹp hơn bề ngang thiết kế thì thu nhỏ vừa đủ.
pub fn zoom_for(tab: Tab, css_width: f64) -> f64 {
    if tab.chat().is_some() || !(css_width > 0.0) || css_width >= MODULE_DESIGN_WIDTH {
        return 1.0;
    }
    ((css_width / MODULE_DESIGN_WIDTH).max(MODULE_ZOOM_MIN) * 100.0).round() / 100.0
}

/// Cửa sổ không đủ chỗ cho mọi khung (mỗi khung tối thiểu theo khu): bỏ tạm các khung xa khung đang chọn nhất cho tới khi vừa. Trả chỉ số
/// các khung còn hiện (theo thứ tự trái → phải); khung đang chọn luôn còn.
pub fn fit_panes(panes: &[Tab], focus: Tab, body_w: i32, scale: f64) -> Vec<usize> {
    let gap = scaled(GAP_LOGICAL, scale);
    let focus_at = panes.iter().position(|p| *p == focus).unwrap_or(0);
    let mut kept: Vec<usize> = (0..panes.len()).collect();
    loop {
        let need: i32 = kept.iter().map(|i| scaled(min_logical(panes[*i]), scale)).sum::<i32>() + gap * (kept.len() as i32 - 1).max(0);
        if need <= body_w || kept.len() <= 1 {
            return kept;
        }
        let far = kept.iter().enumerate().filter(|(_, i)| **i != focus_at).max_by_key(|(_, i)| (i.abs_diff(focus_at), **i)).map(|(at, _)| at);
        match far {
            Some(at) => {
                kept.remove(at);
            }
            None => return kept,
        }
    }
}
/// Bề rộng (logic) của thanh kéo giữa hai khung.
pub const GAP_LOGICAL: f64 = 6.0;
/// Phần trăm bề ngang của một khung tính là "mép" khi thả (dưới mức này: chia bên trái; trên 1 − mức này: chia bên phải; giữa: thay khung).
const EDGE: f64 = 0.3;

/// Thả phân hệ vào đâu so với một khung.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Side {
    Left,
    Right,
    Replace,
}

/// Bố cục có sẵn (nút "Bố cục" trên thanh tiêu đề).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Preset {
    /// Một khung (bỏ chia).
    Single,
    /// Hai khung bằng nhau.
    Halves,
    /// Hai khung, khung phải rộng gấp đôi.
    WideRight,
    /// Hai khung, khung trái rộng gấp đôi.
    WideLeft,
    /// Ba khung bằng nhau.
    Thirds,
}

impl Preset {
    pub fn parse(text: &str) -> Option<Preset> {
        match text {
            "single" => Some(Preset::Single),
            "halves" => Some(Preset::Halves),
            "wide_right" => Some(Preset::WideRight),
            "wide_left" => Some(Preset::WideLeft),
            "thirds" => Some(Preset::Thirds),
            _ => None,
        }
    }

    fn weights(self) -> &'static [f64] {
        match self {
            Preset::Single => &[1.0],
            Preset::Halves => &[1.0, 1.0],
            Preset::WideRight => &[1.0, 2.0],
            Preset::WideLeft => &[2.0, 1.0],
            Preset::Thirds => &[1.0, 1.0, 1.0],
        }
    }
}

/// Phân hệ đặt được vào một khung: mọi khu có trang trong phần thân (chat và các phân hệ web nhúng). Thông báo là danh sách của trang nội
/// bộ (chiếm cả vùng), không chia được.
pub fn splittable(tab: Tab) -> bool {
    tab != Tab::Notification
}

/// Chat nội bộ / chat công việc / Trợ lý AI dùng CHUNG một trang chat: mỗi lúc chỉ một khung là chat.
fn is_chat(tab: Tab) -> bool {
    tab.chat().is_some()
}

/// Các khung đang chia (trái → phải) và tỉ lệ bề ngang của chúng. Ít hơn hai khung = không chia.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Split {
    #[serde(default)]
    pub panes: Vec<Tab>,
    #[serde(default)]
    pub weights: Vec<f64>,
}

impl Split {
    /// Đang chia và khu đang chọn là một trong các khung (chọn Thông báo thì tạm hiện cả vùng, quay lại một khung thì hiện lại các khung).
    pub fn active(&self, focus: Tab) -> bool {
        self.panes.len() >= 2 && self.panes.contains(&focus)
    }

    /// Chỉ số khung của `tab`.
    pub fn index_of(&self, tab: Tab) -> Option<usize> {
        self.panes.iter().position(|pane| *pane == tab)
    }

    /// Làm sạch (dữ liệu đọc từ tệp cài đặt hay trang gửi): bỏ trùng, bỏ khu không chia được hay người dùng không có, tối đa một khung chat,
    /// tối đa `MAX_PANES` khung, tỉ lệ dương và đủ số. Còn dưới hai khung thì bỏ chia.
    pub fn sanitize(&mut self, available: impl Fn(Tab) -> bool) {
        let mut panes: Vec<Tab> = Vec::new();
        let mut weights: Vec<f64> = Vec::new();
        for (index, tab) in self.panes.iter().copied().enumerate() {
            if !splittable(tab) || !available(tab) || panes.contains(&tab) || (is_chat(tab) && panes.iter().any(|p| is_chat(*p))) {
                continue;
            }
            panes.push(tab);
            weights.push(clean_weight(self.weights.get(index).copied()));
            if panes.len() == MAX_PANES {
                break;
            }
        }
        if panes.len() < 2 {
            panes.clear();
            weights.clear();
        }
        self.panes = panes;
        self.weights = normalize(&weights);
    }

    fn clear(&mut self) {
        self.panes.clear();
        self.weights.clear();
    }

    /// Các khung hiện có, hoặc (chưa chia) một khung là khu đang chọn nếu khu đó chia được.
    fn base(&self, focus: Tab) -> (Vec<Tab>, Vec<f64>) {
        if self.active(focus) {
            (self.panes.clone(), self.weights.clone())
        } else if splittable(focus) {
            (vec![focus], vec![1.0])
        } else {
            (Vec::new(), Vec::new())
        }
    }

    /// Thả `tab` vào khung thứ `target` (theo các khung đang hiện; chưa chia thì khung 0 là khu đang chọn). Trả khu cần chọn sau khi thả
    /// (khu vừa thả), hoặc `None` nếu không làm gì (khu không chia được, đã đủ số khung mà thả để chia thêm).
    pub fn drop(&mut self, focus: Tab, tab: Tab, target: usize, side: Side) -> Option<Tab> {
        if !splittable(tab) {
            return None;
        }
        let (mut panes, mut weights) = self.base(focus);
        if panes.is_empty() {
            self.clear();
            return Some(tab);
        }
        let mut target = target.min(panes.len() - 1);
        // Đã có khung này ở chỗ khác: chuyển (bỏ khung cũ).
        if let Some(old) = panes.iter().position(|p| *p == tab) {
            if old == target && side == Side::Replace {
                return Some(tab);
            }
            if panes.len() == 1 {
                return Some(tab);
            }
            panes.remove(old);
            weights.remove(old);
            if old < target {
                target -= 1;
            }
            target = target.min(panes.len() - 1);
        }
        // Chat chỉ một khung: thả chat khác vào thì thay khung chat đang có (khi chia thêm) hoặc bỏ nó (khi thay khung khác).
        if is_chat(tab) {
            if let Some(chat) = panes.iter().position(|p| is_chat(*p)) {
                if side == Side::Replace && chat == target {
                    // thay đúng khung chat: không cần làm gì thêm
                } else {
                    panes.remove(chat);
                    weights.remove(chat);
                    if panes.is_empty() {
                        self.clear();
                        return Some(tab);
                    }
                    if chat < target || target >= panes.len() {
                        target = target.saturating_sub(1);
                    }
                    target = target.min(panes.len() - 1);
                }
            }
        }
        match side {
            Side::Replace => {
                if panes.is_empty() {
                    panes.push(tab);
                    weights.push(1.0);
                } else {
                    panes[target] = tab;
                }
            }
            Side::Left | Side::Right => {
                if panes.len() >= MAX_PANES {
                    return None;
                }
                let at = if side == Side::Left { target } else { (target + 1).min(panes.len()) };
                let weight = weights.iter().sum::<f64>() / weights.len().max(1) as f64;
                panes.insert(at, tab);
                weights.insert(at, if weight > 0.0 { weight } else { 1.0 });
            }
        }
        self.panes = panes;
        self.weights = weights;
        self.sanitize(|_| true);
        Some(tab)
    }

    /// Bấm một khu trên thanh điều hướng khi đang chia: đã có khung thì chỉ chọn khung đó; chưa có thì thay khung đang chọn bằng khu đó
    /// (chat: thay khung chat đang có nếu có). Thông báo: giữ nguyên các khung (tạm hiện cả vùng).
    pub fn select(&mut self, focus: Tab, tab: Tab) {
        if !self.active(focus) || !splittable(tab) || self.panes.contains(&tab) {
            return;
        }
        let at = if is_chat(tab) { self.panes.iter().position(|p| is_chat(*p)) } else { None };
        let at = at.or_else(|| self.index_of(focus)).unwrap_or(0);
        self.panes[at] = tab;
        self.sanitize(|_| true);
    }

    /// Đóng khung thứ `index`. Trả khu nên chọn sau khi đóng (khung bên cạnh); `None` nếu chỉ số sai.
    pub fn close(&mut self, index: usize) -> Option<Tab> {
        if index >= self.panes.len() {
            return None;
        }
        self.panes.remove(index);
        self.weights.remove(index);
        let next = self.panes.get(index.min(self.panes.len().saturating_sub(1))).copied();
        if self.panes.len() < 2 {
            self.clear();
        } else {
            self.weights = normalize(&self.weights);
        }
        next
    }

    /// Áp bố cục có sẵn: giữ các khung đang có (khu đang chọn luôn còn), thiếu thì lấy thêm từ `candidates` (thứ tự thanh điều hướng, chỉ
    /// khu người dùng có), thừa thì bỏ bớt từ bên phải. Trả khu nên chọn.
    pub fn preset(&mut self, focus: Tab, preset: Preset, candidates: &[Tab]) -> Tab {
        let want = preset.weights();
        if want.len() < 2 {
            self.clear();
            return focus;
        }
        let (mut panes, _) = self.base(focus);
        for tab in candidates.iter().copied() {
            if panes.len() >= want.len() {
                break;
            }
            if splittable(tab) && !panes.contains(&tab) && !(is_chat(tab) && panes.iter().any(|p| is_chat(*p))) {
                panes.push(tab);
            }
        }
        while panes.len() > want.len() {
            match panes.iter().rposition(|p| *p != focus) {
                Some(index) => {
                    panes.remove(index);
                }
                None => break,
            }
        }
        if panes.len() < 2 {
            self.clear();
            return focus;
        }
        self.weights = normalize(&want[..panes.len()]);
        self.panes = panes;
        if self.panes.contains(&focus) {
            focus
        } else {
            self.panes[0]
        }
    }

    /// Đặt tỉ lệ (trang gửi khi kéo thanh trên tiêu đề). Sai số lượng thì bỏ qua.
    pub fn set_weights(&mut self, weights: &[f64]) -> bool {
        if weights.len() != self.panes.len() || self.panes.len() < 2 {
            return false;
        }
        let cleaned: Vec<f64> = weights.iter().map(|w| clean_weight(Some(*w))).collect();
        let next = normalize(&cleaned);
        let changed = next != self.weights;
        self.weights = next;
        changed
    }
}

fn clean_weight(value: Option<f64>) -> f64 {
    match value {
        Some(w) if w.is_finite() && w > 0.0 => w.clamp(0.05, 20.0),
        _ => 1.0,
    }
}

/// Tỉ lệ cộng lại bằng 1 (làm tròn 4 chữ số để lưu gọn và so sánh ổn định).
fn normalize(weights: &[f64]) -> Vec<f64> {
    let total: f64 = weights.iter().sum();
    if !(total > 0.0) {
        return weights.iter().map(|_| 1.0 / weights.len().max(1) as f64).collect();
    }
    weights.iter().map(|w| (w / total * 10_000.0).round() / 10_000.0).collect()
}

/// Vùng (vật lý) của từng khung trong `body`, chừa thanh kéo giữa các khung; `mins` là bề rộng tối thiểu (logic) của từng khung.
/// `None` khi không đủ chỗ (xem `fit_panes` để bỏ bớt khung trước).
pub fn pane_rects(body: Rect, weights: &[f64], mins: &[f64], scale: f64) -> Option<Vec<Rect>> {
    let n = weights.len();
    if n == 0 || mins.len() != n {
        return None;
    }
    let gap = scaled(GAP_LOGICAL, scale);
    let min: Vec<i32> = mins.iter().map(|m| scaled(*m, scale)).collect();
    let avail = body.w - gap * (n as i32 - 1);
    if avail < min.iter().sum::<i32>() {
        return None;
    }
    let total: f64 = weights.iter().sum::<f64>().max(f64::EPSILON);
    let mut widths: Vec<i32> = weights.iter().map(|w| ((w / total) * f64::from(avail)).round() as i32).collect();
    // Khung nào dưới mức tối thiểu thì nâng lên, lấy phần thiếu từ khung còn dư nhiều nhất.
    for _ in 0..n {
        let Some(small) = (0..n).find(|i| widths[*i] < min[*i]) else { break };
        let need = min[small] - widths[small];
        widths[small] = min[small];
        if let Some(big) = (0..n).filter(|i| *i != small).max_by_key(|i| widths[*i] - min[*i]) {
            widths[big] -= need;
        }
    }
    // Phần lẻ do làm tròn dồn vào khung cuối.
    let used: i32 = widths.iter().sum();
    if let Some(last) = widths.last_mut() {
        *last += avail - used;
    }
    let mut x = body.x;
    Some(
        widths
            .iter()
            .map(|w| {
                let rect = Rect::new(x, body.y, (*w).max(1), body.h);
                x += w + gap;
                rect
            })
            .collect(),
    )
}

/// Con trỏ ở `(x, y)` có nằm trên thanh kéo giữa khung `i - 1` và khung `i` không (trả `i`). `slack`: nới vùng bắt chuột ra hai bên.
pub fn splitter_at(rects: &[Rect], x: i32, y: i32, slack: i32) -> Option<usize> {
    (1..rects.len()).find(|&i| {
        let (left, right) = (rects[i - 1], rects[i]);
        x >= left.right() - slack && x < right.x + slack && y >= right.y && y < right.bottom()
    })
}

/// Tỉ lệ mới khi kéo thanh `index` (giữa khung `index - 1` và `index`) tới toạ độ `x`: chỉ hai khung kề thanh đổi cỡ, giữ tối thiểu mỗi khung.
pub fn drag_weights(rects: &[Rect], weights: &[f64], mins: &[f64], index: usize, x: i32, scale: f64) -> Option<Vec<f64>> {
    if index == 0 || index >= rects.len() || rects.len() != weights.len() || mins.len() != weights.len() {
        return None;
    }
    let (left, right) = (rects[index - 1], rects[index]);
    let gap = right.x - left.right();
    let pair = left.w + right.w;
    let (min_l, min_r) = (scaled(mins[index - 1], scale), scaled(mins[index], scale));
    if min_l + min_r > pair {
        return None;
    }
    let new_left = (x - gap / 2 - left.x).clamp(min_l, pair - min_r);
    let total: f64 = weights[index - 1] + weights[index];
    let mut next = weights.to_vec();
    next[index - 1] = total * f64::from(new_left) / f64::from(pair.max(1));
    next[index] = total - next[index - 1];
    Some(normalize(&next))
}

/// Thả ở `(x, y)`: khung nào và phía nào (mép trái / mép phải / giữa) theo các vùng khung hiện có. Ngoài mọi khung: `None`.
pub fn drop_zone(rects: &[Rect], x: i32, y: i32) -> Option<(usize, Side)> {
    let index = rects.iter().position(|r| r.contains(x, y))?;
    let rect = rects[index];
    let rel = f64::from(x - rect.x) / f64::from(rect.w.max(1));
    let side = if rel < EDGE {
        Side::Left
    } else if rel > 1.0 - EDGE {
        Side::Right
    } else {
        Side::Replace
    };
    Some((index, side))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn split(panes: &[Tab]) -> Split {
        let mut s = Split { panes: panes.to_vec(), weights: vec![1.0; panes.len()] };
        s.sanitize(|_| true);
        s
    }

    #[test]
    fn chua_chia_keo_phan_he_vao_mep_phai_thanh_hai_khung() {
        let mut s = Split::default();
        assert_eq!(s.drop(Tab::Internal, Tab::Projects, 0, Side::Right), Some(Tab::Projects));
        assert_eq!(s.panes, vec![Tab::Internal, Tab::Projects]);
        assert_eq!(s.weights, vec![0.5, 0.5]);
        assert!(s.active(Tab::Projects) && s.active(Tab::Internal));
        assert!(!s.active(Tab::Notification), "chọn Thông báo thì tạm hiện cả vùng");
    }

    #[test]
    fn tha_mep_trai_thay_khung_va_toi_da_ba_khung() {
        let mut s = split(&[Tab::Internal, Tab::Projects]);
        assert_eq!(s.drop(Tab::Projects, Tab::Inventory, 0, Side::Left), Some(Tab::Inventory));
        assert_eq!(s.panes, vec![Tab::Inventory, Tab::Internal, Tab::Projects]);
        assert_eq!(s.drop(Tab::Projects, Tab::Finance, 1, Side::Right), None, "đủ 3 khung thì không chia thêm");
        assert_eq!(s.drop(Tab::Projects, Tab::Finance, 1, Side::Replace), Some(Tab::Finance));
        assert_eq!(s.panes, vec![Tab::Inventory, Tab::Finance, Tab::Projects]);
    }

    #[test]
    fn tha_khung_da_co_la_chuyen_cho_khong_nhan_doi() {
        let mut s = split(&[Tab::Internal, Tab::Projects, Tab::Inventory]);
        assert_eq!(s.drop(Tab::Projects, Tab::Inventory, 0, Side::Left), Some(Tab::Inventory));
        assert_eq!(s.panes, vec![Tab::Inventory, Tab::Internal, Tab::Projects]);
        assert_eq!(s.drop(Tab::Projects, Tab::Projects, 2, Side::Replace), Some(Tab::Projects));
        assert_eq!(s.panes.len(), 3);
    }

    #[test]
    fn chi_mot_khung_chat() {
        let mut s = split(&[Tab::Internal, Tab::Projects]);
        assert_eq!(s.drop(Tab::Projects, Tab::Work, 1, Side::Right), Some(Tab::Work));
        assert_eq!(s.panes, vec![Tab::Projects, Tab::Work], "chat công việc thay khung chat nội bộ (chung một trang chat)");
        let mut bad = Split { panes: vec![Tab::Internal, Tab::Work, Tab::Notification, Tab::Projects], weights: vec![] };
        bad.sanitize(|_| true);
        assert_eq!(bad.panes, vec![Tab::Internal, Tab::Projects]);
    }

    #[test]
    fn thong_bao_khong_chia_duoc() {
        let mut s = Split::default();
        assert_eq!(s.drop(Tab::Internal, Tab::Notification, 0, Side::Right), None);
        assert_eq!(s.drop(Tab::Notification, Tab::Projects, 0, Side::Right), Some(Tab::Projects), "đang ở Thông báo: chỉ mở khu đó");
        assert!(s.panes.is_empty());
    }

    #[test]
    fn dong_khung_va_con_mot_khung_thi_bo_chia() {
        let mut s = split(&[Tab::Internal, Tab::Projects, Tab::Inventory]);
        assert_eq!(s.close(1), Some(Tab::Inventory));
        assert_eq!(s.panes, vec![Tab::Internal, Tab::Inventory]);
        assert_eq!(s.close(0), Some(Tab::Inventory));
        assert!(s.panes.is_empty() && s.weights.is_empty());
        assert_eq!(s.close(5), None);
    }

    #[test]
    fn bam_khu_tren_thanh_trai_thay_khung_dang_chon() {
        let mut s = split(&[Tab::Internal, Tab::Projects]);
        s.select(Tab::Projects, Tab::Finance);
        assert_eq!(s.panes, vec![Tab::Internal, Tab::Finance]);
        s.select(Tab::Finance, Tab::Internal);
        assert_eq!(s.panes, vec![Tab::Internal, Tab::Finance], "đã có khung: chỉ chọn");
        s.select(Tab::Finance, Tab::Work);
        assert_eq!(s.panes, vec![Tab::Work, Tab::Finance], "chat khác thay khung chat");
        s.select(Tab::Finance, Tab::Notification);
        assert_eq!(s.panes, vec![Tab::Work, Tab::Finance]);
    }

    #[test]
    fn bo_cuc_co_san() {
        let order = [Tab::Notification, Tab::Internal, Tab::Work, Tab::Projects, Tab::Inventory];
        let mut s = Split::default();
        assert_eq!(s.preset(Tab::Internal, Preset::WideRight, &order), Tab::Internal);
        assert_eq!(s.panes, vec![Tab::Internal, Tab::Projects], "bỏ Thông báo và chat thứ hai");
        assert_eq!(s.weights, vec![0.3333, 0.6667]);
        s.preset(Tab::Projects, Preset::Thirds, &order);
        assert_eq!(s.panes, vec![Tab::Internal, Tab::Projects, Tab::Inventory]);
        s.preset(Tab::Inventory, Preset::Halves, &order);
        assert_eq!(s.panes, vec![Tab::Internal, Tab::Inventory], "bớt khung nhưng giữ khung đang chọn");
        s.preset(Tab::Inventory, Preset::Single, &order);
        assert!(s.panes.is_empty());
        assert_eq!(Preset::parse("wide_left"), Some(Preset::WideLeft));
        assert_eq!(Preset::parse("x"), None);
    }

    #[test]
    fn vung_khung_chia_theo_ti_le_chua_thanh_keo_va_toi_thieu() {
        let body = Rect::new(100, 50, 1206, 600);
        let mins = [300.0, 300.0];
        let rects = pane_rects(body, &[1.0, 2.0], &mins, 1.0).unwrap();
        assert_eq!(rects, vec![Rect::new(100, 50, 400, 600), Rect::new(506, 50, 800, 600)]);
        assert_eq!(rects[1].right(), body.right());
        // Tỉ lệ cực nhỏ: khung vẫn tối thiểu theo khu (chat 360, phân hệ 600).
        let rects = pane_rects(body, &[0.05, 1.0], &[PANE_MIN_LOGICAL, MODULE_MIN_LOGICAL], 1.0).unwrap();
        assert_eq!(rects[0].w, 360);
        assert_eq!(rects[1].right(), body.right());
        let rects = pane_rects(body, &[1.0, 0.05], &[PANE_MIN_LOGICAL, MODULE_MIN_LOGICAL], 1.0).unwrap();
        assert_eq!(rects[1].w, 600);
        assert_eq!(pane_rects(Rect::new(0, 0, 900, 600), &[1.0, 1.0, 1.0], &[300.0; 3], 1.0), None, "không đủ chỗ cho 3 khung 300");
        assert!(pane_rects(Rect::new(0, 0, 1800, 600), &[1.0, 1.0, 1.0], &[300.0; 3], 1.5).is_some());
    }

    #[test]
    fn keo_thanh_giua_doi_ti_le_hai_khung_ke() {
        let body = Rect::new(0, 0, 1206, 600);
        let weights = [0.5, 0.5];
        let mins = [300.0, 300.0];
        let rects = pane_rects(body, &weights, &mins, 1.0).unwrap();
        assert_eq!(splitter_at(&rects, rects[0].right() + 2, 100, 3), Some(1));
        assert_eq!(splitter_at(&rects, 50, 100, 3), None);
        let next = drag_weights(&rects, &weights, &mins, 1, 403, 1.0).unwrap();
        assert_eq!(next, vec![0.3333, 0.6667]);
        let clamped = drag_weights(&rects, &weights, &mins, 1, 10, 1.0).unwrap();
        assert_eq!(clamped[0], 0.25, "không nhỏ hơn 300 / 1200");
        let clamped = drag_weights(&rects, &weights, &[360.0, 600.0], 1, 1100, 1.0).unwrap();
        assert_eq!(clamped[1], 0.5, "khung phân hệ không hẹp hơn 600");
        assert_eq!(drag_weights(&rects, &weights, &mins, 0, 10, 1.0), None);
    }

    #[test]
    fn vung_tha_theo_mep_va_giua() {
        let rects = [Rect::new(0, 0, 400, 600), Rect::new(406, 0, 800, 600)];
        assert_eq!(drop_zone(&rects, 50, 10), Some((0, Side::Left)));
        assert_eq!(drop_zone(&rects, 200, 10), Some((0, Side::Replace)));
        assert_eq!(drop_zone(&rects, 1150, 10), Some((1, Side::Right)));
        assert_eq!(drop_zone(&rects, 403, 10), None, "trên thanh kéo");
    }

    #[test]
    fn luu_va_doc_lai_dang_json() {
        let s = split(&[Tab::Internal, Tab::Inventory]);
        let json = serde_json::to_string(&s).unwrap();
        assert_eq!(json, r#"{"panes":["internal","inventory"],"weights":[0.5,0.5]}"#);
        assert_eq!(serde_json::from_str::<Split>(&json).unwrap(), s);
        assert_eq!(serde_json::from_str::<Split>("{}").unwrap(), Split::default());
    }

    #[test]
    fn cua_so_hep_bo_tam_khung_xa_khung_dang_chon() {
        let panes = [Tab::Internal, Tab::Projects, Tab::Inventory];
        // 360 + 600 + 600 + 2 thanh 6 = 1572.
        assert_eq!(fit_panes(&panes, Tab::Projects, 1572, 1.0), vec![0, 1, 2]);
        assert_eq!(fit_panes(&panes, Tab::Projects, 1300, 1.0), vec![0, 1], "bỏ khung xa nhất (bên phải khi cách đều)");
        assert_eq!(fit_panes(&panes, Tab::Internal, 1300, 1.0), vec![0, 1]);
        assert_eq!(fit_panes(&panes, Tab::Inventory, 1300, 1.0), vec![1, 2]);
        assert_eq!(fit_panes(&panes, Tab::Inventory, 700, 1.0), vec![2], "còn đúng khung đang chọn");
    }

    #[test]
    fn thu_phong_trang_phan_he_khi_khung_hep() {
        assert_eq!(zoom_for(Tab::Internal, 400.0), 1.0, "chat tự co theo khung");
        assert_eq!(zoom_for(Tab::Inventory, 1200.0), 1.0);
        assert_eq!(zoom_for(Tab::Inventory, 864.0), 0.9);
        assert_eq!(zoom_for(Tab::Inventory, 600.0), MODULE_ZOOM_MIN, "không thu nhỏ quá mức đọc được");
        assert_eq!(min_logical(Tab::Work), PANE_MIN_LOGICAL);
        assert_eq!(min_logical(Tab::Finance), MODULE_MIN_LOGICAL);
    }

}
