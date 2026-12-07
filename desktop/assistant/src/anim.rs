//! Hiệu ứng nới/thu cửa sổ khung (mở trang xử lý khi khung đang nhỏ: `geometry::grow_for_work`, mục 4c): đường cong và nội suy khung hình.
//! Thuần (đơn vị: điểm ảnh vật lý), kiểm thử được trên mọi máy. (Trước đây file này còn tính khung chi tiết công việc chia đôi bên trái
//! khung chat; chi tiết công việc nay là cửa sổ riêng, xem `workwin`.)

use crate::geometry::Rect;

/// Thời gian hiệu ứng nới/thu cửa sổ (ms). Windows tắt hiệu ứng thì đặt thẳng, không chạy.
pub const ANIM_MS: u64 = 220;

/// Đường cong chậm dần (cubic ease-out): nhanh lúc đầu, êm khi dừng. `t` ngoài [0, 1] bị kẹp.
pub fn ease_out(t: f64) -> f64 {
    let t = if t.is_finite() { t.clamp(0.0, 1.0) } else { 1.0 };
    1.0 - (1.0 - t).powi(3)
}

/// Khung hình trung gian giữa `from` và `to` ở tiến độ `e` (0..1, đã qua đường cong). Nội suy từng CẠNH (không phải gốc + cỡ) để cạnh
/// nào đứng yên ở hai đầu thì đứng yên suốt hiệu ứng (mở chi tiết: cạnh phải không rung).
pub fn tween_rect(from: Rect, to: Rect, e: f64) -> Rect {
    let e = e.clamp(0.0, 1.0);
    let lerp = |a: i32, b: i32| a + ((b - a) as f64 * e).round() as i32;
    let (left, right) = (lerp(from.x, to.x), lerp(from.right(), to.right()));
    let (top, bottom) = (lerp(from.y, to.y), lerp(from.bottom(), to.bottom()));
    Rect::new(left, top, (right - left).max(1), (bottom - top).max(1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hieu_ung_nhanh_dau_em_cuoi_va_canh_phai_dung_yen() {
        assert_eq!(ease_out(0.0), 0.0);
        assert_eq!(ease_out(1.0), 1.0);
        assert_eq!(ease_out(2.0), 1.0);
        assert_eq!(ease_out(-1.0), 0.0);
        assert_eq!(ease_out(f64::NAN), 1.0);
        assert!(ease_out(0.5) > 0.8, "đi được phần lớn đường sau nửa thời gian");
        let mut last = 0.0;
        for i in 0..=20 {
            let v = ease_out(i as f64 / 20.0);
            assert!(v >= last);
            last = v;
        }
        // Nới sang trái: cửa sổ 420 thành 1111, cạnh phải (1500) đứng yên ở mọi khung hình.
        let (from, to) = (Rect::new(1080, 100, 420, 700), Rect::new(389, 100, 1111, 700));
        for i in 0..=10 {
            let r = tween_rect(from, to, i as f64 / 10.0);
            assert_eq!((r.right(), r.y, r.h), (1500, 100, 700));
        }
        assert_eq!(tween_rect(from, to, 0.0), from);
        assert_eq!(tween_rect(from, to, 1.0), to);
    }
}
