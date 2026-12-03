//! Thời gian không phụ thuộc thư viện ngoài: giờ hệ thống, đổi qua lại với chuỗi ISO 8601 (UTC).

use std::time::{SystemTime, UNIX_EPOCH};

/// Số giây kể từ 1970 (UTC).
pub fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub fn now_millis() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Số ngày từ 1970-01-01 tới ngày dương lịch (thuật toán `days_from_civil` của H. Hinnant).
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// `2026-12-03T10:42:00Z`.
pub fn iso_from_secs(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, (rem % 3600) / 60, rem % 60)
}

/// Đọc `YYYY-MM-DDTHH:MM:SS[.fff](Z|±HH:MM)` thành giây UTC. Sai dạng thì `None`.
pub fn parse_iso_secs(text: &str) -> Option<u64> {
    let bytes = text.as_bytes();
    if bytes.len() < 20 || bytes.len() > 40 || !text.is_ascii() {
        return None;
    }
    let num = |from: usize, to: usize| -> Option<i64> { text.get(from..to)?.parse::<i64>().ok() };
    if bytes[4] != b'-' || bytes[7] != b'-' || !(bytes[10] == b'T' || bytes[10] == b' ') || bytes[13] != b':' || bytes[16] != b':' {
        return None;
    }
    let (year, month, day, hour, minute, second) = (num(0, 4)?, num(5, 7)?, num(8, 10)?, num(11, 13)?, num(14, 16)?, num(17, 19)?);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    let mut idx = 19;
    if bytes[idx] == b'.' {
        idx += 1;
        let start = idx;
        while idx < bytes.len() && bytes[idx].is_ascii_digit() {
            idx += 1;
        }
        if idx == start {
            return None;
        }
    }
    let offset_secs: i64 = match bytes.get(idx)? {
        b'Z' | b'z' if idx + 1 == bytes.len() => 0,
        sign @ (b'+' | b'-') if idx + 6 == bytes.len() && bytes[idx + 3] == b':' => {
            let hours = num(idx + 1, idx + 3)?;
            let minutes = num(idx + 4, idx + 6)?;
            let total = hours * 3600 + minutes * 60;
            if *sign == b'+' { total } else { -total }
        }
        _ => return None,
    };
    let total = days_from_civil(year, month, day) * 86_400 + hour * 3600 + minute * 60 + second - offset_secs;
    u64::try_from(total).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn doi_qua_lai_giay_va_iso() {
        assert_eq!(iso_from_secs(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso_from_secs(1_796_294_520), "2026-12-03T10:42:00Z");
        assert_eq!(parse_iso_secs("2026-12-03T10:42:00Z"), Some(1_796_294_520));
        for secs in [0, 86_399, 951_782_400, 1_796_294_520, 4_102_444_799] {
            assert_eq!(parse_iso_secs(&iso_from_secs(secs)), Some(secs));
        }
    }

    #[test]
    fn doc_mili_giay_va_mui_gio() {
        assert_eq!(parse_iso_secs("2026-12-03T10:42:00.123Z"), Some(1_796_294_520));
        assert_eq!(parse_iso_secs("2026-12-03T17:42:00+07:00"), Some(1_796_294_520));
        assert_eq!(parse_iso_secs("2026-12-03T05:42:00-05:00"), Some(1_796_294_520));
    }

    #[test]
    fn tu_choi_dinh_dang_sai() {
        for bad in ["", "hôm nay", "2026-12-03", "2026-13-03T10:42:00Z", "2026-12-03T25:42:00Z", "2026-12-03T10:42:00", "2026-12-03T10:42:00.Z", "2026-12-03T10:42:00+0700", "x".repeat(60).as_str()] {
            assert_eq!(parse_iso_secs(bad), None, "{bad:?}");
        }
    }
}
