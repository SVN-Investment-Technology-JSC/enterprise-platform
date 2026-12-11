/** Tải lại trang (tách riêng để test thay bằng bản giả: jsdom không cho ghi đè `location.reload`). */
export function reloadPage(): void {
  window.location.reload();
}
