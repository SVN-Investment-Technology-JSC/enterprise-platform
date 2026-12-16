//! Kho thông báo cục bộ: danh sách giữ lại sau khi tắt máy, tối đa 200 mục mỗi mục thông báo, khử trùng theo `id`.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::fsutil;
use crate::model::{Category, Notice};

/// Ghi đĩa tối đa bấy nhiêu mục mỗi mục thông báo (các mục mới nhất).
pub const MAX_PER_CATEGORY: usize = 200;
/// Trong bộ nhớ giữ được nhiều hơn (mục cũ tải dần khi cuộn), nhưng có trần cứng để chạy lâu ngày không phình mãi.
pub const MAX_IN_MEMORY: usize = 1000;
const FILE_VERSION: u32 = 1;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredNotice {
    pub notice: Notice,
    pub read: bool,
    /// Giờ app nhận (giây UTC), dùng khi thông báo không có giờ hợp lệ.
    pub received_secs: u64,
}

impl StoredNotice {
    fn sort_key(&self) -> (u64, u64) {
        (self.notice.occurred_secs().max(1), self.received_secs)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoticeStore {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    items: Vec<StoredNotice>,
    /// Id của thông báo cuối cùng nhận từ server (theo thứ tự của server): dùng làm `after` khi bù thông báo bỏ lỡ.
    #[serde(default)]
    cursor: Option<String>,
}

impl NoticeStore {
    pub fn new() -> Self {
        NoticeStore { version: FILE_VERSION, items: Vec::new(), cursor: None }
    }

    /// Đọc từ tệp; không có hoặc hỏng thì kho trống (tệp hỏng được giữ lại thành `.bad`).
    pub fn load(path: &Path) -> Self {
        fsutil::read_json::<NoticeStore>(path).map(|mut store| {
            store.version = FILE_VERSION;
            store
        }).unwrap_or_else(NoticeStore::new)
    }

    /// Ghi đĩa: chỉ giữ 200 mục mới nhất mỗi mục thông báo (phần cũ hơn tải từ server chỉ nằm trong bộ nhớ).
    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        let mut kept = NoticeStore { version: FILE_VERSION, items: Vec::new(), cursor: self.cursor.clone() };
        for category in Category::ALL {
            kept.items.extend(self.list(category).into_iter().take(MAX_PER_CATEGORY).cloned());
        }
        let bytes = serde_json::to_vec(&kept).map_err(std::io::Error::other)?;
        fsutil::write_atomic(path, &bytes)
    }

    /// Thêm thông báo. `false` nếu đã có `id` đó (khử trùng).
    /// Mục server báo đã đọc (`notice.read`) vào kho ở trạng thái đã đọc. Đã có `id` đó thì không thêm, nhưng nếu server báo đã đọc
    /// thì đánh dấu đã đọc (một chiều: không bao giờ biến đã đọc thành chưa đọc).
    pub fn insert(&mut self, notice: Notice, received_secs: u64) -> bool {
        if let Some(existing) = self.items.iter_mut().find(|item| item.notice.id == notice.id) {
            if notice.read {
                existing.read = true;
            }
            return false;
        }
        let category = notice.category;
        let read = notice.read;
        self.items.push(StoredNotice { notice, read, received_secs });
        self.trim(category);
        true
    }

    /// Giữ tối đa `MAX_IN_MEMORY` mục mới nhất của mục `category`; bỏ các mục cũ nhất.
    fn trim(&mut self, category: Category) {
        let mut mine: Vec<(usize, (u64, u64))> =
            self.items.iter().enumerate().filter(|(_, item)| item.notice.category == category).map(|(i, item)| (i, item.sort_key())).collect();
        if mine.len() <= MAX_IN_MEMORY {
            return;
        }
        mine.sort_by_key(|(_, key)| *key);
        let drop: Vec<usize> = mine.iter().take(mine.len() - MAX_IN_MEMORY).map(|(i, _)| *i).collect();
        let mut index = 0;
        self.items.retain(|_| {
            let keep = !drop.contains(&index);
            index += 1;
            keep
        });
    }

    pub fn cursor(&self) -> Option<&str> {
        self.cursor.as_deref()
    }

    pub fn set_cursor(&mut self, id: &str) {
        self.cursor = Some(id.to_owned());
    }

    pub fn contains(&self, id: &str) -> bool {
        self.items.iter().any(|item| item.notice.id == id)
    }

    /// Chỉ dùng trong kiểm thử: bỏ một mục để chèn lại với nội dung khác.
    #[cfg(test)]
    pub fn clear_id_for_test(&mut self, id: &str) {
        self.items.retain(|item| item.notice.id != id);
    }

    pub fn get(&self, id: &str) -> Option<&StoredNotice> {
        self.items.iter().find(|item| item.notice.id == id)
    }

    /// Mới nhất ở trên.
    pub fn list(&self, category: Category) -> Vec<&StoredNotice> {
        let mut mine: Vec<&StoredNotice> = self.items.iter().filter(|item| item.notice.category == category).collect();
        mine.sort_by(|a, b| b.sort_key().cmp(&a.sort_key()));
        mine
    }

    /// `limit` mục mới nhất (mới → cũ): một "cửa sổ" của danh sách tải dần.
    pub fn list_window(&self, category: Category, limit: usize) -> Vec<&StoredNotice> {
        self.list(category).into_iter().take(limit).collect()
    }

    /// Số mục của một mục thông báo đang có trên máy (cả phần chỉ nằm trong bộ nhớ).
    pub fn count(&self, category: Category) -> usize {
        self.items.iter().filter(|item| item.notice.category == category).count()
    }

    /// Id của mục cũ nhất của `category` trên máy: mốc `before` khi hỏi server trang cũ hơn.
    pub fn oldest_id(&self, category: Category) -> Option<&str> {
        self.items.iter().filter(|item| item.notice.category == category).min_by_key(|item| item.sort_key()).map(|item| item.notice.id.as_str())
    }

    pub fn unread(&self, category: Category) -> usize {
        self.items.iter().filter(|item| item.notice.category == category && !item.read).count()
    }

    /// Số mục chưa đọc thoả điều kiện (ví dụ thông báo thư mới cho huy hiệu khu Thư).
    pub fn unread_where(&self, matches: impl Fn(&Notice) -> bool) -> usize {
        self.items.iter().filter(|item| !item.read && matches(&item.notice)).count()
    }

    pub fn unread_total(&self) -> usize {
        self.items.iter().filter(|item| !item.read).count()
    }

    /// Mã mọi mục đang giữ kèm trạng thái đã đọc cục bộ (để đối chiếu với server khi khởi động).
    pub fn ids_with_read(&self) -> Vec<(String, bool)> {
        self.items.iter().map(|item| (item.notice.id.clone(), item.read)).collect()
    }

    /// Mã các mục chưa đọc của một mục thông báo.
    pub fn unread_ids(&self, category: Category) -> Vec<String> {
        self.items.iter().filter(|item| item.notice.category == category && !item.read).map(|item| item.notice.id.clone()).collect()
    }

    /// `true` nếu mục đang chưa đọc và vừa được đánh dấu.
    pub fn mark_read(&mut self, id: &str) -> bool {
        match self.items.iter_mut().find(|item| item.notice.id == id) {
            Some(item) if !item.read => {
                item.read = true;
                true
            }
            _ => false,
        }
    }

    /// Đánh dấu đã đọc cả mục; trả số mục vừa đổi.
    pub fn mark_all_read(&mut self, category: Category) -> usize {
        let mut changed = 0;
        for item in self.items.iter_mut().filter(|item| item.notice.category == category && !item.read) {
            item.read = true;
            changed += 1;
        }
        changed
    }

    /// Gỡ các thông báo có `id` trong `ids` (máy chủ báo việc đã xong, `assistant.notice.removed`): mục chưa đọc bị gỡ thì số chưa đọc giảm tự nhiên.
    /// Id không có trong kho thì bỏ qua. Trả số mục đã gỡ.
    pub fn remove(&mut self, ids: &[String]) -> usize {
        let before = self.items.len();
        self.items.retain(|item| !ids.contains(&item.notice.id));
        before - self.items.len()
    }

    /// Xoá sạch (khi gỡ liên kết hoặc đổi tài khoản).
    pub fn clear(&mut self) {
        self.items.clear();
        self.cursor = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn go_thong_bao_theo_id_giam_so_chua_doc_va_bo_qua_id_la() {
        let mut store = NoticeStore::new();
        for (id, secs) in [("a", 10), ("b", 20), ("c", 30)] {
            store.insert(notice(id, Category::Notification, secs), secs);
        }
        store.mark_read("a");
        assert_eq!(store.unread_total(), 2);
        let removed = store.remove(&["b".to_owned(), "khong-co".to_owned(), "a".to_owned()]);
        assert_eq!(removed, 2);
        assert!(!store.contains("a") && !store.contains("b") && store.contains("c"));
        assert_eq!(store.unread_total(), 1, "mục chưa đọc bị gỡ thì số chưa đọc giảm");
        assert_eq!(store.remove(&[]), 0);
        assert_eq!(store.remove(&["b".to_owned()]), 0, "gỡ lại id đã gỡ: không làm gì (idempotent)");
    }

    fn notice(id: &str, category: Category, occurred_secs: u64) -> Notice {
        Notice {
            id: id.into(),
            category,
            title: format!("Tiêu đề {id}"),
            body: String::new(),
            link: "/dashboard".into(),
            occurred_at: crate::clock::iso_from_secs(occurred_secs),
            alert: false,
            read: false,
        }
    }

    #[test]
    fn khu_trung_theo_id() {
        let mut store = NoticeStore::new();
        assert!(store.insert(notice("a", Category::Chat, 1_700_000_000), 1));
        assert!(!store.insert(notice("a", Category::Chat, 1_700_000_001), 2));
        assert_eq!(store.list(Category::Chat).len(), 1);
    }

    #[test]
    fn dem_chua_doc_theo_muc_va_danh_dau_da_doc() {
        let mut store = NoticeStore::new();
        store.insert(notice("n1", Category::Notification, 1_700_000_001), 1);
        store.insert(notice("c1", Category::Chat, 1_700_000_002), 1);
        store.insert(notice("c2", Category::Chat, 1_700_000_003), 1);
        store.insert(notice("w1", Category::WorkChat, 1_700_000_004), 1);
        assert_eq!((store.unread(Category::Notification), store.unread(Category::Chat), store.unread(Category::WorkChat)), (1, 2, 1));
        assert_eq!(store.unread_total(), 4);
        assert!(store.mark_read("c1"));
        assert!(!store.mark_read("c1"));
        assert!(!store.mark_read("khong-co"));
        assert_eq!(store.unread(Category::Chat), 1);
        assert_eq!(store.mark_all_read(Category::Chat), 1);
        assert_eq!(store.unread(Category::Chat), 0);
        assert_eq!(store.unread(Category::WorkChat), 1);
    }

    #[test]
    fn danh_sach_moi_nhat_o_tren() {
        let mut store = NoticeStore::new();
        store.insert(notice("cu", Category::Chat, 1_700_000_001), 5);
        store.insert(notice("moi", Category::Chat, 1_700_000_900), 1);
        store.insert(notice("giua", Category::Chat, 1_700_000_500), 9);
        let ids: Vec<&str> = store.list(Category::Chat).iter().map(|item| item.notice.id.as_str()).collect();
        assert_eq!(ids, ["moi", "giua", "cu"]);
    }

    #[test]
    fn trong_bo_nho_giu_nhieu_hon_200_nhung_co_tran_cung() {
        let mut store = NoticeStore::new();
        store.insert(notice("thong-bao", Category::Notification, 1_600_000_000), 1);
        for i in 0..(MAX_IN_MEMORY as u64 + 50) {
            store.insert(notice(&format!("c{i}"), Category::Chat, 1_700_000_000 + i), 1);
        }
        assert_eq!(store.count(Category::Chat), MAX_IN_MEMORY);
        assert!(!store.contains("c0"), "mục cũ nhất bị bỏ khi vượt trần bộ nhớ");
        assert!(!store.contains("c49"));
        assert!(store.contains("c50"));
        assert_eq!(store.count(Category::Notification), 1, "mục khác không ảnh hưởng");
    }

    #[test]
    fn ghi_dia_chi_giu_200_muc_moi_nhat_moi_muc_phan_vuot_tran_chi_o_bo_nho() {
        let dir = fsutil::temp_dir("tran200");
        let path = dir.join("notices.json");
        let mut store = NoticeStore::new();
        for i in 0..230u64 {
            store.insert(notice(&format!("c{i}"), Category::Chat, 1_700_000_000 + i), 1);
        }
        store.insert(notice("w0", Category::WorkChat, 1_700_000_005), 1);
        store.set_cursor("c229");
        assert_eq!(store.count(Category::Chat), 230, "trong bộ nhớ còn đủ");
        store.save(&path).unwrap();
        let loaded = NoticeStore::load(&path);
        assert_eq!(loaded.count(Category::Chat), MAX_PER_CATEGORY, "trên đĩa chỉ 200");
        assert!(loaded.contains("c229") && loaded.contains("c30") && !loaded.contains("c29"), "giữ các mục MỚI nhất");
        assert_eq!(loaded.count(Category::WorkChat), 1);
        assert_eq!(loaded.cursor(), Some("c229"));
        assert_eq!(store.count(Category::Chat), 230, "ghi đĩa không làm mất bản trong bộ nhớ");
    }

    #[test]
    fn cua_so_dem_va_moc_cu_nhat() {
        let mut store = NoticeStore::new();
        for i in 0..10u64 {
            store.insert(notice(&format!("c{i}"), Category::Chat, 1_700_000_000 + i), 1);
        }
        store.insert(notice("n0", Category::Notification, 1_600_000_000), 1);
        let window: Vec<&str> = store.list_window(Category::Chat, 3).iter().map(|i| i.notice.id.as_str()).collect();
        assert_eq!(window, ["c9", "c8", "c7"], "mới → cũ");
        assert_eq!(store.list_window(Category::Chat, 100).len(), 10);
        assert_eq!(store.count(Category::Chat), 10);
        assert_eq!(store.oldest_id(Category::Chat), Some("c0"));
        assert_eq!(store.oldest_id(Category::Notification), Some("n0"));
        assert_eq!(store.oldest_id(Category::WorkChat), None);
        assert_eq!(store.unread(Category::Chat), 10, "chưa đọc tính trên toàn kho, không theo cửa sổ");
    }

    #[test]
    fn luu_va_doc_lai_giu_trang_thai_da_doc_va_con_tro() {
        let dir = fsutil::temp_dir("store");
        let path = dir.join("notices.json");
        let mut store = NoticeStore::new();
        store.insert(notice("a", Category::Chat, 1_700_000_001), 7);
        store.insert(notice("b", Category::WorkChat, 1_700_000_002), 7);
        store.mark_read("a");
        store.set_cursor("b");
        store.save(&path).unwrap();
        let loaded = NoticeStore::load(&path);
        assert_eq!(loaded, store);
        assert_eq!(loaded.cursor(), Some("b"));
        assert!(loaded.get("a").unwrap().read);
        assert!(!dir.join("notices.json.tmp").exists());
    }

    #[test]
    fn tep_hong_thi_bat_dau_lai_va_giu_tep_hong() {
        let dir = fsutil::temp_dir("hong");
        let path = dir.join("notices.json");
        std::fs::write(&path, b"{ day khong phai json").unwrap();
        let store = NoticeStore::load(&path);
        assert_eq!(store.unread_total(), 0);
        assert!(dir.join("notices.json.bad").exists());
        assert!(NoticeStore::load(&dir.join("khong-co.json")).list(Category::Chat).is_empty());
    }

    #[test]
    fn xoa_sach_khi_go_lien_ket() {
        let mut store = NoticeStore::new();
        store.insert(notice("a", Category::Chat, 1_700_000_001), 7);
        store.set_cursor("a");
        store.clear();
        assert_eq!(store.unread_total(), 0);
        assert_eq!(store.cursor(), None);
    }

    #[test]
    fn muc_da_doc_tren_web_vao_kho_la_da_doc_va_dong_bo_mot_chieu() {
        let mut store = NoticeStore::new();
        let mut old = notice("old", Category::Notification, 1_700_000_000);
        old.read = true;
        assert!(store.insert(old, 1));
        assert_eq!(store.unread(Category::Notification), 0, "đọc trên web từ trước: không tính chưa đọc");
        assert!(store.insert(notice("a", Category::Notification, 1_700_000_100), 1));
        assert_eq!(store.unread(Category::Notification), 1);
        // Server báo "a" đã đọc (đọc trên web sau đó): máy đánh dấu đã đọc, không thêm bản trùng.
        let mut again = notice("a", Category::Notification, 1_700_000_100);
        again.read = true;
        assert!(!store.insert(again, 2));
        assert_eq!(store.unread(Category::Notification), 0);
        assert_eq!(store.count(Category::Notification), 2);
        // Một chiều: đã đọc trên máy mà server gửi lại chưa đọc thì vẫn đã đọc.
        store.mark_read("old");
        assert!(!store.insert(notice("old", Category::Notification, 1_700_000_000), 3));
        assert_eq!(store.unread(Category::Notification), 0);
        // Sắp theo thời gian phát sinh: mục cũ về sau vẫn nằm dưới.
        let list: Vec<&str> = store.list(Category::Notification).iter().map(|i| i.notice.id.as_str()).collect();
        assert_eq!(list, vec!["a", "old"]);
    }
}
