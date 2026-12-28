//! Tải tệp từ các trang web nhúng (mọi WebView từ xa: khung, cửa sổ công việc, cửa sổ họp), phần thuần:
//!
//! - [`Planner`]: lượt tải nào hỏi hộp "Lưu thành" (mặc định thư mục Downloads), lượt nào lưu thẳng vào thư mục vừa chọn. Một loạt tải liền
//!   nhau ("Tải xuống tất cả": các lượt cách nhau dưới [`BURST_GAP`], hoặc đang chờ trong hàng khi hộp Lưu còn mở) chỉ hỏi MỘT lần, các tệp sau
//!   vào cùng thư mục (trùng tên thì thêm " (1)", " (2)"…). Lượt tải lẻ sau đó lại hỏi, mở ở thư mục Downloads.
//! - [`Batch`]: gom kết quả của một loạt để chỉ hiện MỘT thông báo Windows khi cả loạt xong: một tệp thì "Đã tải xong" + tên + thư mục lưu,
//!   nhiều tệp thì "Đã tải N tệp" + thư mục; kèm nút Mở / Mở thư mục (`platform/toast.rs`).
//! - [`describe_start`]: một dòng nhật ký cho mỗi lượt tải (loại nội dung, `Content-Disposition`) để biết vì sao một lần XEM thành TẢI.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// Hai lượt tải cách nhau dưới chừng này (tính từ lúc lượt trước được quyết xong) là cùng một loạt: không hỏi lại nơi lưu.
/// "Tải xuống tất cả" của chat giãn 450 ms giữa hai tệp (`download-attachments.ts`).
pub const BURST_GAP: Duration = Duration::from_millis(2500);

/// Việc với một lượt tải.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Plan {
    /// Hỏi hộp "Lưu thành": mở ở thư mục `folder`, điền sẵn tên `name`.
    Ask { folder: PathBuf, name: String },
    /// Lưu thẳng vào đường dẫn này (cùng loạt với lượt vừa chọn nơi lưu).
    Auto(PathBuf),
}

/// Nhớ thư mục người dùng vừa chọn cho loạt tải đang diễn ra.
#[derive(Debug, Default)]
pub struct Planner {
    folder: Option<PathBuf>,
    decided_at: Option<Instant>,
}

impl Planner {
    pub fn new() -> Self {
        Self::default()
    }

    /// Quyết một lượt tải. `suggested`: đường dẫn WebView2 đề xuất (tên tệp lấy từ máy chủ); `downloads`: thư mục Downloads của người dùng
    /// (không có thì dùng thư mục của `suggested`); `queued`: lượt này đã nằm chờ trong hàng lúc hộp Lưu của lượt trước còn mở.
    /// `exists` kiểm một đường dẫn đã có tệp chưa (để không ghi đè khi lưu thẳng).
    pub fn plan(&self, suggested: &Path, downloads: Option<&Path>, now: Instant, queued: bool, exists: impl Fn(&Path) -> bool) -> Plan {
        let name = file_name_of(suggested);
        let in_burst = queued || self.decided_at.is_some_and(|at| now.saturating_duration_since(at) <= BURST_GAP);
        if let (true, Some(folder)) = (in_burst, &self.folder) {
            return Plan::Auto(unique_path(folder, &name, exists));
        }
        let folder = downloads
            .map(Path::to_path_buf)
            .or_else(|| suggested.parent().filter(|p| !p.as_os_str().is_empty()).map(Path::to_path_buf))
            .unwrap_or_default();
        Plan::Ask { folder, name }
    }

    /// Người dùng chọn `path` ở hộp Lưu (hoặc một lượt cùng loạt vừa lưu thẳng vào đó).
    pub fn chose(&mut self, path: &Path, now: Instant) {
        self.folder = path.parent().map(Path::to_path_buf);
        self.decided_at = Some(now);
    }

    /// Người dùng bấm Huỷ ở hộp Lưu: lượt sau (kể cả lượt cùng loạt đang chờ) hỏi lại.
    pub fn cancelled(&mut self) {
        self.folder = None;
        self.decided_at = None;
    }
}

/// Tên tệp của đường dẫn WebView2 đề xuất; trống thì "tep-tai-ve".
pub fn file_name_of(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).filter(|n| !n.trim().is_empty()).unwrap_or_else(|| "tep-tai-ve".to_owned())
}

/// `folder/name`, trùng thì `folder/name (1).ext`, `(2)`… như Windows Explorer.
pub fn unique_path(folder: &Path, name: &str, exists: impl Fn(&Path) -> bool) -> PathBuf {
    let first = folder.join(name);
    if !exists(&first) {
        return first;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(index) if index > 0 => (&name[..index], &name[index..]),
        _ => (name, ""),
    };
    (1..10_000).map(|n| folder.join(format!("{stem} ({n}){ext}"))).find(|p| !exists(p)).unwrap_or(first)
}

/// Kết quả gộp của một loạt tải để hiện thông báo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Summary {
    /// Một tệp tải xong.
    One(PathBuf),
    /// Nhiều tệp tải xong (đường dẫn từng tệp), `failed` tệp lỗi.
    Many { saved: Vec<PathBuf>, failed: usize },
    /// Không tệp nào xong.
    Failed(usize),
}

impl Summary {
    /// (tiêu đề, dòng 1, dòng 2) của thông báo Windows.
    pub fn texts(&self) -> (String, String, String) {
        match self {
            Summary::One(path) => ("Đã tải xong".to_owned(), file_name_of(path), saved_in(path.parent())),
            Summary::Many { saved, failed } => {
                let title = if *failed == 0 { format!("Đã tải {} tệp", saved.len()) } else { format!("Đã tải {}/{} tệp", saved.len(), saved.len() + failed) };
                (title, saved_in(self.folder().as_deref()), String::new())
            }
            Summary::Failed(count) => {
                let title = if *count > 1 { format!("Không tải được {count} tệp") } else { "Không tải được tệp".to_owned() };
                (title, "Thử tải lại.".to_owned(), String::new())
            }
        }
    }

    /// Tệp để nút "Mở" mở (chỉ khi một tệp).
    pub fn file(&self) -> Option<&Path> {
        match self {
            Summary::One(path) => Some(path),
            _ => None,
        }
    }

    /// Tệp để "Mở thư mục" chọn sẵn trong Explorer: tệp duy nhất, hoặc tệp cuối của loạt.
    pub fn reveal(&self) -> Option<&Path> {
        match self {
            Summary::One(path) => Some(path),
            Summary::Many { saved, .. } => saved.last().map(PathBuf::as_path),
            Summary::Failed(_) => None,
        }
    }

    /// Thư mục chung của mọi tệp đã lưu (không chung thì thư mục của tệp cuối).
    pub fn folder(&self) -> Option<PathBuf> {
        match self {
            Summary::One(path) => path.parent().map(Path::to_path_buf),
            Summary::Many { saved, .. } => {
                let last = saved.last()?.parent()?.to_path_buf();
                Some(last)
            }
            Summary::Failed(_) => None,
        }
    }
}

fn saved_in(folder: Option<&Path>) -> String {
    match folder {
        Some(folder) if !folder.as_os_str().is_empty() => format!("Lưu ở: {}", folder.display()),
        _ => String::new(),
    }
}

/// Đếm các lượt tải đang chạy để gộp thông báo: chỉ báo khi không còn lượt nào đang chạy hay đang chờ hỏi nơi lưu.
#[derive(Debug, Default)]
pub struct Batch {
    running: usize,
    saved: Vec<PathBuf>,
    failed: usize,
}

impl Batch {
    pub fn new() -> Self {
        Self::default()
    }

    /// Một lượt tải đã có nơi lưu và bắt đầu chạy.
    pub fn started(&mut self) {
        self.running += 1;
    }

    /// Một lượt tải kết thúc (`path` khi thành công). `waiting`: còn lượt đang chờ hỏi nơi lưu (sắp chạy, cùng loạt). Trả thông báo cần hiện khi cả loạt xong.
    pub fn finished(&mut self, path: Option<PathBuf>, ok: bool, waiting: bool) -> Option<Summary> {
        self.running = self.running.saturating_sub(1);
        match (ok, path) {
            (true, Some(path)) => self.saved.push(path),
            _ => self.failed += 1,
        }
        if self.running > 0 || waiting {
            return None;
        }
        self.flush()
    }

    /// Hàng chờ vừa hết (người dùng huỷ lượt cuối) mà không còn lượt nào chạy: báo phần đã xong.
    pub fn idle(&mut self) -> Option<Summary> {
        if self.running > 0 {
            return None;
        }
        self.flush()
    }

    fn flush(&mut self) -> Option<Summary> {
        let saved = std::mem::take(&mut self.saved);
        let failed = std::mem::take(&mut self.failed);
        match (saved.len(), failed) {
            (0, 0) => None,
            (0, n) => Some(Summary::Failed(n)),
            (1, 0) => saved.into_iter().next().map(Summary::One),
            _ => Some(Summary::Many { saved, failed }),
        }
    }
}

/// Lượt tải đến từ một URL dùng để XEM (URL ký của kho không buộc tải về): dấu hiệu một khung xem trước bị WebView2 biến thành tải xuống.
/// (`blob:` không tính: nút Tải về của hộp xem trước / khung xem tệp cũng lưu từ `blob:`.)
pub fn meant_for_view(url: &str) -> bool {
    crate::chat::is_signed_file_url(url) && !url.to_ascii_lowercase().contains("response-content-disposition=attachment")
}

/// Một dòng nhật ký cho lượt tải: loại nội dung + dạng `Content-Disposition` (chỉ `inline`/`attachment`, không ghi tên tệp) + URL đã che.
pub fn describe_start(url: &str, mime: &str, disposition: &str) -> String {
    let kind = disposition.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    let kind = if kind.is_empty() { "(không có)".to_owned() } else { kind.chars().take(20).collect() };
    let mime: String = mime.split(';').next().unwrap_or("").trim().chars().take(60).collect();
    format!("{} loại '{}', disposition '{}'", crate::chat::redact_url(url), if mime.is_empty() { "(không rõ)" } else { &mime }, kind)
}

/// Lượt tải đáng ngờ: URL dùng để xem, và loại nội dung là thứ trình duyệt tự hiện được (PDF, ảnh, video, âm thanh) mà không buộc tải về.
/// Gặp dòng này trong nhật ký nghĩa là trình xem của WebView2 không hiện được tệp (thường là trình xem PDF bị tắt) chứ không phải do máy chủ.
pub fn viewer_failed(url: &str, mime: &str, disposition: &str) -> bool {
    let mime = mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    let viewable = mime == "application/pdf" || mime.starts_with("image/") || mime.starts_with("video/") || mime.starts_with("audio/");
    meant_for_view(url) && viewable && !disposition.trim().to_ascii_lowercase().starts_with("attachment")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn none(_: &Path) -> bool {
        false
    }

    #[test]
    fn luot_le_hoi_hop_luu_o_thu_muc_downloads_voi_ten_may_chu_dat() {
        let planner = Planner::new();
        let plan = planner.plan(Path::new("/x/Tai ve/Bao gia.pdf"), Some(Path::new("/u/Downloads")), Instant::now(), false, none);
        assert_eq!(plan, Plan::Ask { folder: "/u/Downloads".into(), name: "Bao gia.pdf".into() });
        // Không biết thư mục Downloads: dùng thư mục WebView2 đề xuất.
        let plan = planner.plan(Path::new("/x/Tai ve/a.pdf"), None, Instant::now(), false, none);
        assert_eq!(plan, Plan::Ask { folder: "/x/Tai ve".into(), name: "a.pdf".into() });
    }

    #[test]
    fn tai_tat_ca_chi_hoi_mot_lan_tep_sau_vao_cung_thu_muc_khong_ghi_de() {
        let mut planner = Planner::new();
        let t0 = Instant::now();
        planner.chose(Path::new("/d/Hop dong/a.pdf"), t0);
        // Tệp sau đã chờ sẵn trong hàng lúc hộp Lưu mở: lưu thẳng.
        assert_eq!(planner.plan(Path::new("/u/Downloads/b.xlsx"), Some(Path::new("/u/Downloads")), t0 + Duration::from_secs(30), true, none), Plan::Auto("/d/Hop dong/b.xlsx".into()));
        // Tệp đến ngay sau (cách 450 ms): cùng loạt.
        let existing: HashSet<PathBuf> = ["/d/Hop dong/a.pdf".into(), "/d/Hop dong/a (1).pdf".into()].into_iter().collect();
        assert_eq!(
            planner.plan(Path::new("/u/Downloads/a.pdf"), Some(Path::new("/u/Downloads")), t0 + Duration::from_millis(450), false, |p| existing.contains(p)),
            Plan::Auto("/d/Hop dong/a (2).pdf".into())
        );
        // Lượt lẻ về sau: hỏi lại ở Downloads.
        assert!(matches!(planner.plan(Path::new("/u/Downloads/c.pdf"), Some(Path::new("/u/Downloads")), t0 + BURST_GAP + Duration::from_millis(1), false, none), Plan::Ask { .. }));
    }

    #[test]
    fn huy_hop_luu_thi_luot_cung_loat_hoi_lai() {
        let mut planner = Planner::new();
        let t0 = Instant::now();
        planner.chose(Path::new("/d/a.pdf"), t0);
        planner.cancelled();
        assert!(matches!(planner.plan(Path::new("/u/Downloads/b.pdf"), None, t0, true, none), Plan::Ask { .. }));
    }

    #[test]
    fn ten_trung_them_so_nhu_explorer() {
        let existing: HashSet<PathBuf> = ["/d/bao cao.v2.docx".into(), "/d/README".into()].into_iter().collect();
        assert_eq!(unique_path(Path::new("/d"), "bao cao.v2.docx", |p| existing.contains(p)), PathBuf::from("/d/bao cao.v2 (1).docx"));
        assert_eq!(unique_path(Path::new("/d"), "README", |p| existing.contains(p)), PathBuf::from("/d/README (1)"));
        assert_eq!(unique_path(Path::new("/d"), ".env", |p| existing.contains(p)), PathBuf::from("/d/.env"));
        assert_eq!(file_name_of(Path::new("")), "tep-tai-ve");
    }

    #[test]
    fn mot_thong_bao_cho_ca_loat_ghi_ro_thu_muc_luu() {
        let mut batch = Batch::new();
        batch.started();
        assert_eq!(batch.finished(Some("/u/Downloads/a.pdf".into()), true, false), Some(Summary::One("/u/Downloads/a.pdf".into())));
        let (title, line1, line2) = Summary::One("/u/Downloads/a.pdf".into()).texts();
        assert_eq!((title.as_str(), line1.as_str(), line2.as_str()), ("Đã tải xong", "a.pdf", "Lưu ở: /u/Downloads"));

        batch.started();
        batch.started();
        assert_eq!(batch.finished(Some("/d/a.pdf".into()), true, false), None, "còn lượt đang chạy");
        // Lượt thứ ba còn chờ hộp Lưu / chờ lưu thẳng: chưa báo.
        assert_eq!(batch.finished(None, false, true), None);
        batch.started();
        let summary = batch.finished(Some("/d/c.pdf".into()), true, false).unwrap();
        assert_eq!(summary, Summary::Many { saved: vec!["/d/a.pdf".into(), "/d/c.pdf".into()], failed: 1 });
        assert_eq!(summary.texts().0, "Đã tải 2/3 tệp");
        assert_eq!(summary.texts().1, "Lưu ở: /d");
        assert_eq!(summary.reveal(), Some(Path::new("/d/c.pdf")));
        assert_eq!(summary.file(), None);
        assert_eq!(batch.idle(), None, "đã báo rồi");

        batch.started();
        assert_eq!(batch.finished(None, false, false), Some(Summary::Failed(1)));
    }

    #[test]
    fn nhat_ky_luot_tai_ghi_loai_va_disposition_khong_lo_chu_ky() {
        let url = "https://kho.test/b/a.pdf?X-Amz-Credential=c&X-Amz-Signature=s";
        let line = describe_start(url, "application/pdf", "inline; filename=\"Hop dong.pdf\"");
        assert!(line.contains("loại 'application/pdf'") && line.contains("disposition 'inline'"), "{line}");
        assert!(!line.contains("X-Amz-Signature") && !line.contains("Hop dong"), "{line}");
        assert!(describe_start("blob:https://erp.test/1", "", "").contains("'(không rõ)'"));
        assert!(viewer_failed(url, "application/pdf", "inline"));
        assert!(!viewer_failed("blob:https://erp.test/1", "application/pdf", ""), "nút Tải về lưu từ blob: là tải thật");
        assert!(!viewer_failed(url, "application/octet-stream", "inline"), "máy chủ trả loại chung chung: không phải lỗi trình xem");
        assert!(!viewer_failed(&format!("{url}&response-content-disposition=attachment"), "application/pdf", "attachment"));
        assert!(!viewer_failed("https://erp.test/api/x/download", "application/pdf", ""));
    }
}
