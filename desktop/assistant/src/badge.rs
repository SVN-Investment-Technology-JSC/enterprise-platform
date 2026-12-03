//! Biểu tượng khay có chấm đỏ khi còn thông báo chưa đọc (vẽ trực tiếp lên ảnh RGBA, không cần tệp ảnh thứ hai).

/// Vẽ chấm đỏ ở góc dưới bên phải. `rgba` dài `width * height * 4`; sai kích thước thì trả nguyên bản.
pub fn with_unread_dot(rgba: &[u8], width: u32, height: u32) -> Vec<u8> {
    let mut out = rgba.to_vec();
    if width == 0 || height == 0 || out.len() != (width as usize) * (height as usize) * 4 {
        return out;
    }
    let radius = (width.min(height) as f32) * 0.24;
    let cx = width as f32 - radius - 1.0;
    let cy = height as f32 - radius - 1.0;
    for y in 0..height {
        for x in 0..width {
            let (dx, dy) = (x as f32 + 0.5 - cx, y as f32 + 0.5 - cy);
            let distance = (dx * dx + dy * dy).sqrt();
            let index = ((y * width + x) * 4) as usize;
            if distance <= radius {
                // Viền trắng mảnh quanh chấm để nổi trên nền tối lẫn sáng.
                let color = if distance > radius - 1.5 { [255, 255, 255, 255] } else { [229, 72, 77, 255] };
                out[index..index + 4].copy_from_slice(&color);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn blank(w: u32, h: u32) -> Vec<u8> {
        vec![20; (w * h * 4) as usize]
    }

    #[test]
    fn ve_cham_do_o_goc_duoi_phai_va_giu_nguyen_phan_con_lai() {
        let (w, h) = (32, 32);
        let out = with_unread_dot(&blank(w, h), w, h);
        let pixel = |x: u32, y: u32| -> [u8; 4] { let i = ((y * w + x) * 4) as usize; [out[i], out[i + 1], out[i + 2], out[i + 3]] };
        assert_eq!(pixel(23, 23), [229, 72, 77, 255], "tâm chấm");
        assert_eq!(pixel(2, 2), [20, 20, 20, 20], "góc trên trái không đổi");
        assert_eq!(pixel(2, 29), [20, 20, 20, 20]);
    }

    #[test]
    fn sai_kich_thuoc_thi_tra_nguyen_ban() {
        assert_eq!(with_unread_dot(&[1, 2, 3], 4, 4), vec![1, 2, 3]);
        assert_eq!(with_unread_dot(&[], 0, 0), Vec::<u8>::new());
    }
}
