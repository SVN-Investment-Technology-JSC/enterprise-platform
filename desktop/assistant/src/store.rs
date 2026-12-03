//! Kho thông báo cục bộ: danh sách giữ lại sau khi tắt máy, tối đa 200 mục mỗi mục thông báo, khử trùng theo `id`.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::fsutil;
use crate::model::{Category, Notice};

pub const MAX_PER_CATEGORY: usize = 200;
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

    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        let bytes = serde_json::to_vec(self).map_err(std::io::Error::other)?;
        fsutil::write_atomic(path, &bytes)
    }

    /// Thêm thông báo. `false` nếu đã có `id` đó (khử trùng).
    pub fn insert(&mut self, notice: Notice, received_secs: u64) -> bool {
        if self.items.iter().any(|item| item.notice.id == notice.id) {
            return false;
        }
        let category = notice.category;
        self.items.push(StoredNotice { notice, read: false, received_secs });
        self.trim(category);
        true
    }

    /// Giữ 200 mục mới nhất của mục `category`; bỏ các mục cũ nhất.
    fn trim(&mut self, category: Category) {
        let mut mine: Vec<(usize, (u64, u64))> =
            self.items.iter().enumerate().filter(|(_, item)| item.notice.category == category).map(|(i, item)| (i, item.sort_key())).collect();
        if mine.len() <= MAX_PER_CATEGORY {
            return;
        }
        mine.sort_by_key(|(_, key)| *key);
        let drop: Vec<usize> = mine.iter().take(mine.len() - MAX_PER_CATEGORY).map(|(i, _)| *i).collect();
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

    pub fn get(&self, id: &str) -> Option<&StoredNotice> {
        self.items.iter().find(|item| item.notice.id == id)
    }

    /// Mới nhất ở trên.
    pub fn list(&self, category: Category) -> Vec<&StoredNotice> {
        let mut mine: Vec<&StoredNotice> = self.items.iter().filter(|item| item.notice.category == category).collect();
        mine.sort_by(|a, b| b.sort_key().cmp(&a.sort_key()));
        mine
    }

    pub fn unread(&self, category: Category) -> usize {
        self.items.iter().filter(|item| item.notice.category == category && !item.read).count()
    }

    pub fn unread_total(&self) -> usize {
        self.items.iter().filter(|item| !item.read).count()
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

    /// Xoá sạch (khi gỡ liên kết hoặc đổi tài khoản).
    pub fn clear(&mut self) {
        self.items.clear();
        self.cursor = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn notice(id: &str, category: Category, occurred_secs: u64) -> Notice {
        Notice {
            id: id.into(),
            category,
            title: format!("Tiêu đề {id}"),
            body: String::new(),
            link: "/dashboard".into(),
            occurred_at: crate::clock::iso_from_secs(occurred_secs),
            alert: false,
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
    fn giu_toi_da_200_moi_muc_bo_muc_cu_nhat_khong_dung_muc_khac() {
        let mut store = NoticeStore::new();
        store.insert(notice("thong-bao", Category::Notification, 1_600_000_000), 1);
        for i in 0..250u64 {
            store.insert(notice(&format!("c{i}"), Category::Chat, 1_700_000_000 + i), 1);
        }
        assert_eq!(store.list(Category::Chat).len(), MAX_PER_CATEGORY);
        assert!(!store.contains("c0"));
        assert!(!store.contains("c49"));
        assert!(store.contains("c50"));
        assert!(store.contains("c249"));
        assert_eq!(store.list(Category::Notification).len(), 1);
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
}
