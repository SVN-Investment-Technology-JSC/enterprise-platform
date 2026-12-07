//! Họp bằng link trong trợ lý (`docs/desktop-assistant.md` mục 5n, `docs/internal-calls.md` mục "Họp bằng link"): nhận diện link
//! `https://erp.svndts.com/meet/<mã>`, quyết định mở cửa sổ họp riêng hay đưa cửa sổ đang có lên, và hỏi xác nhận khi đóng giữa cuộc họp.
//! Thuần (không phụ thuộc hệ điều hành) để kiểm thử được; phần cửa sổ nằm ở `platform/meeting.rs`.
//!
//! Trang `/meet/<mã>` là dữ liệu từ xa (KHÔNG tin cậy): mã chỉ nhận chữ-số (kèm `_`/`-`, cùng quy tắc với `meeting-link.ts` của web), độ
//! dài hợp lý, đường dẫn đúng một đoạn; link của gốc khác không bao giờ thành cửa sổ họp.

use crate::chat::origin_of;

/// Đầu đường dẫn trang họp của web.
pub const PREFIX: &str = "/meet/";
pub const MIN_CODE: usize = 6;
pub const MAX_CODE: usize = 40;

/// Mã họp hợp lệ: 6-40 ký tự, ký tự đầu là chữ-số, còn lại chữ-số hoặc `_`/`-` (khớp `normalizeMeetingCode` của web; mã máy chủ cấp
/// dài 12 ký tự chữ-số thường).
pub fn valid_code(code: &str) -> bool {
    let mut chars = code.chars();
    (MIN_CODE..=MAX_CODE).contains(&code.len())
        && matches!(chars.next(), Some(c) if c.is_ascii_alphanumeric())
        && code.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// Mã chuẩn của một mã người dùng/trang đưa vào: bỏ khoảng trắng hai đầu, viết thường (máy chủ so không phân biệt hoa/thường, nên hai
/// cách viết là MỘT cuộc họp). `None` nếu không hợp lệ.
pub fn normalize(raw: &str) -> Option<String> {
    let code = raw.trim();
    valid_code(code).then(|| code.to_ascii_lowercase())
}

/// Đường dẫn tương đối của trang họp.
pub fn path(code: &str) -> String {
    format!("{PREFIX}{code}")
}

/// Địa chỉ đầy đủ của trang họp trên web (`link_url` không dùng vì mã đã được kiểm).
pub fn url(base: &str, code: &str) -> Option<String> {
    let origin = origin_of(base)?;
    valid_code(code).then(|| format!("{origin}{}", path(code)))
}

/// Mã họp của một ĐƯỜNG DẪN (không gốc): đúng `/meet/<mã>`, cho phép `/` cuối, `?truy vấn`, `#neo`. Thêm đoạn (`/meet/x/y`), `//`, `..`,
/// ký tự lạ thì `None`.
pub fn code_from_path(path: &str) -> Option<String> {
    let rest = path.strip_prefix(PREFIX)?;
    let end = rest.find(['?', '#']).unwrap_or(rest.len());
    let (segment, tail) = rest.split_at(end);
    if tail.chars().any(|c| c.is_control() || c.is_whitespace() || c == '\\') {
        return None;
    }
    normalize(segment.strip_suffix('/').unwrap_or(segment))
}

/// Mã họp của một liên kết: đường dẫn tương đối (`/meet/<mã>`) hoặc địa chỉ tuyệt đối CÙNG GỐC với `base`. Gốc khác: `None`.
pub fn code_from_link(base: &str, link: &str) -> Option<String> {
    let link = link.trim();
    if link.starts_with('/') {
        return if link.starts_with("//") { None } else { code_from_path(link) };
    }
    let origin = origin_of(link)?;
    if origin_of(base)? != origin {
        return None;
    }
    // Chỉ lấy phần sau gốc (giữ nguyên hoa/thường của đường dẫn).
    let rest = link.get(link.find("://")? + 3..)?;
    let path = &rest[rest.find(['/', '?', '#']).unwrap_or(rest.len())..];
    code_from_path(path)
}

/// Việc cần làm khi có yêu cầu mở họp `requested` lúc đang có (hoặc không có) cửa sổ họp.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenPlan {
    /// Chưa có cửa sổ họp: tạo mới, nạp trang họp.
    Create,
    /// Đã có cửa sổ họp ĐÚNG cuộc họp này: đưa lên (bỏ thu nhỏ, lấy focus), không nạp lại.
    Raise,
    /// Đã có cửa sổ của cuộc họp KHÁC: hỏi trang xem có đang họp không (`Probe`) rồi mới quyết (`Outcome`).
    Check,
}

/// Chỉ MỘT cuộc họp cùng lúc: tạo cửa sổ khi chưa có; cùng mã thì đưa lên; mã khác thì kiểm tra xem cuộc họp hiện tại có đang diễn ra.
pub fn plan_open(current: Option<&str>, requested: &str) -> OpenPlan {
    match current {
        None => OpenPlan::Create,
        Some(code) if code.eq_ignore_ascii_case(requested) => OpenPlan::Raise,
        Some(_) => OpenPlan::Check,
    }
}

/// Mã JavaScript hỏi trang họp "đang họp không?": phát một sự kiện `beforeunload` GIẢ có thể huỷ. Cửa sổ họp của web chỉ gắn trình nghe này
/// khi đang ở trong cuộc họp (`call-window.tsx`: nhắc trước khi rời) và gọi `preventDefault`, nên `defaultPrevented` = đang họp. Xem trước
/// micro/camera, màn lỗi, màn "đã kết thúc" không có trình nghe → không hỏi xác nhận khi đóng. Trang đang ghi âm hoặc còn bản ghi âm chưa lưu
/// (bản ghi chỉ nằm trong bộ nhớ trang, đóng là mất) gắn `data-ep-recording` lên `<html>` → `"2"`. Trả `"2"`, `"1"` hoặc `"0"`.
pub const BUSY_PROBE_JS: &str = "(function(){try{var d=document.documentElement;if(d&&d.getAttribute('data-ep-recording'))return '2';var e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return (e.defaultPrevented||(typeof e.returnValue==='string'&&e.returnValue!==''))?'1':'0';}catch(_){return '0';}})()";

/// Trang họp trả lời "đang bận gì không?".
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Busy {
    /// Không họp (xem trước, đã kết thúc, lỗi): đóng/đổi thoải mái.
    Idle,
    /// Đang trong cuộc họp.
    Meeting,
    /// Đang ghi âm hoặc còn bản ghi âm chưa lưu (có thể cả khi cuộc họp đã kết thúc): đóng là mất bản ghi.
    Recording,
}

/// Đọc kết quả của `BUSY_PROBE_JS` (WebView2 trả chuỗi JSON: `"1"` có kèm ngoặc kép). Không hiểu thì coi là KHÔNG đang họp (không chặn
/// người dùng đóng cửa sổ vì trang trả lời lạ).
pub fn parse_probe(result: &str) -> Busy {
    match result.trim().trim_matches('"') {
        "2" => Busy::Recording,
        "1" => Busy::Meeting,
        _ => Busy::Idle,
    }
}

/// Đang chờ trả lời của trang về việc làm gì.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Awaiting {
    /// Người dùng bấm Đóng.
    Close,
    /// Có yêu cầu vào cuộc họp khác (mã chuẩn).
    Replace(String),
}

/// Quyết định cuối cùng sau khi biết trang có đang họp hay không.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// Đóng cửa sổ ngay.
    Close,
    /// Đang họp: hỏi "Rời cuộc họp?" rồi mới đóng.
    ConfirmClose,
    /// Đang ghi âm / còn bản ghi âm chưa lưu: hỏi "Bỏ bản ghi âm?" rồi mới đóng.
    ConfirmDiscardRecording,
    /// Không đang họp: nạp cuộc họp mới vào chính cửa sổ này.
    Replace(String),
    /// Đang họp: giữ cuộc họp hiện tại, chỉ đưa cửa sổ lên.
    KeepCurrent,
    /// Còn bản ghi âm chưa lưu: giữ trang hiện tại (để lưu), báo người dùng.
    KeepRecording,
}

/// Một lượt hỏi trang (bất đồng bộ: trả lời đến sau qua sự kiện) kèm số hiệu để bỏ câu trả lời cũ.
#[derive(Debug, Default)]
pub struct Probe {
    last: u64,
    pending: Option<(u64, Awaiting)>,
}

impl Probe {
    /// Bắt đầu hỏi. `None` nếu không cần hỏi thêm: đang chờ trả lời cho việc đóng (Đóng chồng Đóng không tạo hai hộp xác nhận) hoặc yêu cầu
    /// vào họp khác khi đang chờ đóng/đang chờ vào họp khác. Yêu cầu ĐÓNG thay được yêu cầu vào họp khác đang chờ.
    pub fn start(&mut self, awaiting: Awaiting) -> Option<u64> {
        match (&self.pending, &awaiting) {
            (Some((_, Awaiting::Close)), _) => return None,
            (Some((_, Awaiting::Replace(_))), Awaiting::Replace(_)) => return None,
            _ => {}
        }
        self.last += 1;
        self.pending = Some((self.last, awaiting));
        Some(self.last)
    }

    /// Trang trả lời (`busy`). Số hiệu lạ/đã hết hạn thì `None`.
    pub fn answer(&mut self, token: u64, busy: Busy) -> Option<Outcome> {
        if self.pending.as_ref().map(|(t, _)| *t) != Some(token) {
            return None;
        }
        self.pending.take().map(|(_, awaiting)| decide(awaiting, busy))
    }

    /// Hết giờ chờ (trang treo, chưa tải xong): coi như KHÔNG đang họp để người dùng vẫn đóng/đổi được.
    pub fn expire(&mut self) -> Option<Outcome> {
        self.pending.take().map(|(_, awaiting)| decide(awaiting, Busy::Idle))
    }

    /// Cửa sổ họp đã đóng/đổi: bỏ lượt hỏi đang chờ.
    pub fn cancel(&mut self) {
        self.pending = None;
    }

    pub fn is_pending(&self) -> bool {
        self.pending.is_some()
    }
}

fn decide(awaiting: Awaiting, busy: Busy) -> Outcome {
    match (awaiting, busy) {
        (Awaiting::Close, Busy::Recording) => Outcome::ConfirmDiscardRecording,
        (Awaiting::Close, Busy::Meeting) => Outcome::ConfirmClose,
        (Awaiting::Close, Busy::Idle) => Outcome::Close,
        (Awaiting::Replace(_), Busy::Recording) => Outcome::KeepRecording,
        (Awaiting::Replace(_), Busy::Meeting) => Outcome::KeepCurrent,
        (Awaiting::Replace(code), Busy::Idle) => Outcome::Replace(code),
    }
}

/// Chờ trang trả lời tối đa chừng này (mili giây).
pub const PROBE_TIMEOUT_MS: u64 = 1500;
/// Cửa sổ vừa đóng được giữ ẩn chừng này (mili giây) cho trang kịp rời họp êm (`pagehide`) trước khi huỷ hẳn.
pub const LINGER_MS: u64 = 1500;
/// Chờ trang họp tải xong (báo `ready`/`unread` hoặc nạp xong) tối đa chừng này rồi ghi nhật ký (giây).
pub const LOAD_TIMEOUT_SECS: u64 = 30;

/// Dòng nhật ký (có mã, KHÔNG có tên cuộc họp).
pub fn log_line(event: &str, code: &str) -> String {
    format!("cuộc họp {code}: {event}")
}

/// Câu hỏi khi đóng cửa sổ lúc đang họp.
pub const CONFIRM_LEAVE: &str = "Rời cuộc họp?\n\nĐóng cửa sổ này là bạn rời cuộc họp (cuộc họp vẫn tiếp tục với những người còn lại).";
/// Câu hỏi khi đóng cửa sổ lúc đang ghi âm / còn bản ghi âm chưa lưu (bản ghi chỉ nằm trong bộ nhớ của trang).
pub const CONFIRM_DISCARD_RECORDING: &str =
    "Bỏ bản ghi âm?\n\nBạn đang ghi âm hoặc còn bản ghi âm chưa lưu. Đóng cửa sổ này thì bản ghi mất hẳn (và bạn rời cuộc họp nếu đang họp).\n\nChọn Không để quay lại lưu bản ghi.";
/// Câu báo khi bấm link họp khác lúc còn bản ghi âm chưa lưu.
pub const RECORDING_NOTICE: &str = "Bạn đang ghi âm hoặc còn bản ghi âm chưa lưu. Hãy dừng ghi và lưu (hoặc bỏ) bản ghi trước khi vào cuộc họp khác.";
/// Câu báo khi bấm link họp khác lúc đang họp.
pub const BUSY_NOTICE: &str = "Bạn đang trong một cuộc họp. Hãy rời cuộc họp hiện tại trước khi vào cuộc họp khác.";

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = "https://erp.svndts.com";

    #[test]
    fn kiem_ma_hop() {
        for ok in ["k3m9x2tq7d4h", "ABCDEF", "a1b2c3d4e5f6g7h8", "k3m9x2-tq7d4h", "k3m9x2_tq7d4h", &"a".repeat(40)] {
            assert!(valid_code(ok), "{ok}");
        }
        for bad in ["", "abc12", "-k3m9x2tq7d4h", "_k3m9x2tq7d4h", "k3m9 x2tq7d4h", "k3m9x2tq7d4h/", "k3m9x2tq7d4h?x=1", "k3m9x2tq7d4h%2F", "mã-họp-có-dấu", &"a".repeat(41), "k3m9x2tq7d4h\n", "../../etc"] {
            assert!(!valid_code(bad), "{bad:?}");
        }
        assert_eq!(normalize("  K3M9X2TQ7D4H ").as_deref(), Some("k3m9x2tq7d4h"));
        assert_eq!(normalize("ngan"), None);
    }

    #[test]
    fn ma_tu_duong_dan() {
        for (path, expected) in [
            ("/meet/k3m9x2tq7d4h", Some("k3m9x2tq7d4h")),
            ("/meet/K3M9X2TQ7D4H/", Some("k3m9x2tq7d4h")),
            ("/meet/k3m9x2tq7d4h?utm=1", Some("k3m9x2tq7d4h")),
            ("/meet/k3m9x2tq7d4h#x", Some("k3m9x2tq7d4h")),
            ("/meet/k3m9x2tq7d4h/extra", None),
            ("/meet/", None),
            ("/meet", None),
            ("/meeting/k3m9x2tq7d4h", None),
            ("/meet//k3m9x2tq7d4h", None),
            ("/meet/k3m9x2tq7d4h?a=b c", None),
            ("/meet/k3m9x2tq7d4h?a=b\\c", None),
            ("/meet/..%2Fx", None),
            ("/modules/hrm/meet/k3m9x2tq7d4h", None),
        ] {
            assert_eq!(code_from_path(path).as_deref(), expected, "{path}");
        }
    }

    #[test]
    fn ma_tu_lien_ket_chi_cung_goc() {
        assert_eq!(code_from_link(BASE, "https://erp.svndts.com/meet/k3m9x2tq7d4h").as_deref(), Some("k3m9x2tq7d4h"));
        assert_eq!(code_from_link(BASE, "https://ERP.svndts.com/meet/K3M9X2TQ7D4H?x=1#y").as_deref(), Some("k3m9x2tq7d4h"));
        assert_eq!(code_from_link(BASE, "/meet/k3m9x2tq7d4h").as_deref(), Some("k3m9x2tq7d4h"));
        assert_eq!(code_from_link(BASE, "  https://erp.svndts.com/meet/k3m9x2tq7d4h  ").as_deref(), Some("k3m9x2tq7d4h"));
        for bad in [
            "https://evil.test/meet/k3m9x2tq7d4h",
            "https://erp.svndts.com.evil.test/meet/k3m9x2tq7d4h",
            "https://user@erp.svndts.com/meet/k3m9x2tq7d4h",
            "//evil.test/meet/k3m9x2tq7d4h",
            "http://erp.svndts.com/meet/k3m9x2tq7d4h",
            "javascript:alert(1)",
            "https://erp.svndts.com/",
            "https://erp.svndts.com",
            "https://erp.svndts.com/meet/ngan",
            "",
        ] {
            assert_eq!(code_from_link(BASE, bad), None, "{bad:?}");
        }
        // Môi trường thử (http cục bộ): cùng gốc thì nhận.
        assert_eq!(code_from_link("http://localhost:3000", "http://localhost:3000/meet/k3m9x2tq7d4h").as_deref(), Some("k3m9x2tq7d4h"));
    }

    #[test]
    fn dung_duong_dan_va_dia_chi() {
        assert_eq!(path("k3m9x2tq7d4h"), "/meet/k3m9x2tq7d4h");
        assert_eq!(url(BASE, "k3m9x2tq7d4h").as_deref(), Some("https://erp.svndts.com/meet/k3m9x2tq7d4h"));
        assert_eq!(url(BASE, "x y"), None);
        assert_eq!(url("khong-phai-url", "k3m9x2tq7d4h"), None);
    }

    #[test]
    fn mo_hop_chi_mot_cua_so() {
        assert_eq!(plan_open(None, "k3m9x2tq7d4h"), OpenPlan::Create);
        assert_eq!(plan_open(Some("k3m9x2tq7d4h"), "k3m9x2tq7d4h"), OpenPlan::Raise);
        assert_eq!(plan_open(Some("k3m9x2tq7d4h"), "K3M9X2TQ7D4H"), OpenPlan::Raise, "hoa/thường là một cuộc họp");
        assert_eq!(plan_open(Some("k3m9x2tq7d4h"), "z9y8x7w6v5u4"), OpenPlan::Check);
    }

    #[test]
    fn doc_ket_qua_hoi_trang() {
        assert_eq!(parse_probe("\"1\""), Busy::Meeting);
        assert_eq!(parse_probe("1"), Busy::Meeting);
        assert_eq!(parse_probe("\"2\""), Busy::Recording);
        for not_busy in ["\"0\"", "0", "null", "", "\"\"", "true", "\"yes\""] {
            assert_eq!(parse_probe(not_busy), Busy::Idle, "{not_busy:?}");
        }
        assert!(BUSY_PROBE_JS.contains("beforeunload") && BUSY_PROBE_JS.contains("defaultPrevented"));
        assert!(BUSY_PROBE_JS.contains("data-ep-recording"));
    }

    #[test]
    fn dong_cua_so_hoi_xac_nhan_khi_dang_hop() {
        let mut probe = Probe::default();
        let token = probe.start(Awaiting::Close).expect("hỏi");
        assert!(probe.is_pending());
        assert_eq!(probe.answer(token, Busy::Meeting), Some(Outcome::ConfirmClose));
        assert!(!probe.is_pending());
        let token = probe.start(Awaiting::Close).unwrap();
        assert_eq!(probe.answer(token, Busy::Idle), Some(Outcome::Close), "không họp (xem trước, đã kết thúc): đóng luôn");
    }

    #[test]
    fn con_ban_ghi_am_chua_luu_thi_hoi_truoc_khi_dong_va_khong_vao_hop_khac() {
        let mut probe = Probe::default();
        let token = probe.start(Awaiting::Close).unwrap();
        assert_eq!(probe.answer(token, Busy::Recording), Some(Outcome::ConfirmDiscardRecording), "kể cả khi cuộc họp đã kết thúc");
        let token = probe.start(Awaiting::Replace("z9y8x7w6v5u4".into())).unwrap();
        assert_eq!(probe.answer(token, Busy::Recording), Some(Outcome::KeepRecording));
        assert!(CONFIRM_DISCARD_RECORDING.contains("bản ghi âm"));
    }

    #[test]
    fn dong_chong_dong_khong_tao_hai_hop_xac_nhan() {
        let mut probe = Probe::default();
        let first = probe.start(Awaiting::Close).unwrap();
        assert_eq!(probe.start(Awaiting::Close), None);
        assert_eq!(probe.start(Awaiting::Replace("z9y8x7w6v5u4".into())), None, "đang chờ đóng: bỏ yêu cầu vào họp khác");
        assert_eq!(probe.answer(first, Busy::Idle), Some(Outcome::Close));
    }

    #[test]
    fn vao_hop_khac_giu_cuoc_dang_hop_va_thay_cuoc_khong_hop() {
        let mut probe = Probe::default();
        let token = probe.start(Awaiting::Replace("z9y8x7w6v5u4".into())).unwrap();
        assert_eq!(probe.answer(token, Busy::Meeting), Some(Outcome::KeepCurrent));
        let token = probe.start(Awaiting::Replace("z9y8x7w6v5u4".into())).unwrap();
        assert_eq!(probe.answer(token, Busy::Idle), Some(Outcome::Replace("z9y8x7w6v5u4".into())));
        // Hai yêu cầu vào họp khác liên tiếp: chỉ hỏi một lần.
        let token = probe.start(Awaiting::Replace("a".repeat(8))).unwrap();
        assert_eq!(probe.start(Awaiting::Replace("b".repeat(8))), None);
        assert!(probe.answer(token, Busy::Idle).is_some());
    }

    #[test]
    fn dong_thay_the_yeu_cau_vao_hop_khac_dang_cho() {
        let mut probe = Probe::default();
        let replace = probe.start(Awaiting::Replace("z9y8x7w6v5u4".into())).unwrap();
        let close = probe.start(Awaiting::Close).expect("Đóng thay được");
        assert_eq!(probe.answer(replace, Busy::Idle), None, "câu trả lời cũ bị bỏ");
        assert_eq!(probe.answer(close, Busy::Meeting), Some(Outcome::ConfirmClose));
    }

    #[test]
    fn cau_tra_loi_la_hoac_het_gio() {
        let mut probe = Probe::default();
        assert_eq!(probe.answer(7, Busy::Meeting), None, "không có lượt hỏi nào");
        let token = probe.start(Awaiting::Close).unwrap();
        assert_eq!(probe.answer(token + 1, Busy::Meeting), None);
        assert!(probe.is_pending(), "số hiệu sai không làm mất lượt hỏi");
        // Hết giờ: trang treo thì vẫn đóng được, không hỏi.
        assert_eq!(probe.expire(), Some(Outcome::Close));
        assert_eq!(probe.expire(), None);
        probe.start(Awaiting::Replace("z9y8x7w6v5u4".into())).unwrap();
        assert_eq!(probe.expire(), Some(Outcome::Replace("z9y8x7w6v5u4".into())));
        probe.start(Awaiting::Close).unwrap();
        probe.cancel();
        assert!(!probe.is_pending());
    }

    #[test]
    fn nhat_ky_chi_co_ma() {
        assert_eq!(log_line("mở cửa sổ", "k3m9x2tq7d4h"), "cuộc họp k3m9x2tq7d4h: mở cửa sổ");
    }
}
