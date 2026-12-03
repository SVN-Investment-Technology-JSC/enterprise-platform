/**
 * Tải một URL ký sẵn về máy ngay, không mở tab mới và không rời trang.
 *
 * URL do máy chủ ký kèm `Content-Disposition: attachment` nên trình duyệt tự lưu tệp. Thuộc tính `download` chỉ là gợi ý tên
 * (trình duyệt bỏ qua với URL khác nguồn), tên thật do máy chủ đặt trong header.
 */
export function downloadFromUrl(url: string, fileName?: string): void {
  const link = document.createElement('a');
  link.href = url;
  if (fileName) link.download = fileName;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}
