//! Nhật ký ra tệp, xoay vòng ở ~1 MB (giữ một tệp cũ `.1`). Chỉ ghi thông điệp do code tự soạn; KHÔNG bao giờ truyền khoá thiết bị
//! hay mã liên kết vào đây.

use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use crate::clock;

pub const MAX_BYTES: u64 = 1_000_000;

struct FileLog {
    path: PathBuf,
}

static LOG: OnceLock<Mutex<FileLog>> = OnceLock::new();

/// Bật nhật ký vào `path`. Gọi một lần lúc khởi động; gọi lại bị bỏ qua.
pub fn init(path: PathBuf) {
    let _ = LOG.set(Mutex::new(FileLog { path }));
}

fn write_line(path: &PathBuf, line: &str) {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if std::fs::metadata(path).map(|m| m.len() >= MAX_BYTES).unwrap_or(false) {
        let mut old = path.as_os_str().to_owned();
        old.push(".1");
        let _ = std::fs::rename(path, old);
    }
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{line}");
    }
}

pub fn line(level: &str, message: &str) {
    let text: String = message.chars().filter(|c| !c.is_control() || *c == '\t').take(500).collect();
    let stamped = format!("{} {level} {text}", clock::iso_from_secs(clock::now_secs()));
    if let Some(log) = LOG.get() {
        let guard = log.lock().unwrap_or_else(|e| e.into_inner());
        write_line(&guard.path, &stamped);
    }
}

pub fn info(message: &str) {
    line("INFO", message);
}

pub fn warn(message: &str) {
    line("WARN", message);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn xoay_vong_khi_qua_gioi_han_va_chi_giu_mot_tep_cu() {
        let dir = crate::fsutil::temp_dir("log");
        let path = dir.join("assistant.log");
        std::fs::write(&path, vec![b'x'; MAX_BYTES as usize]).unwrap();
        write_line(&path, "dòng mới");
        assert!(dir.join("assistant.log.1").exists());
        let content = std::fs::read_to_string(&path).unwrap();
        assert_eq!(content.trim(), "dòng mới");
        write_line(&path, "dòng hai");
        assert_eq!(std::fs::read_to_string(&path).unwrap().lines().count(), 2);
    }

    #[test]
    fn dong_nhat_ky_khong_chua_ky_tu_dieu_khien() {
        let dir = crate::fsutil::temp_dir("log2");
        let path = dir.join("a.log");
        let stamped = format!("{} INFO {}", "t", "a\u{0007}b\nc".chars().filter(|c| !c.is_control()).collect::<String>());
        write_line(&path, &stamped);
        assert_eq!(std::fs::read_to_string(&path).unwrap().trim(), "t INFO abc");
    }
}
