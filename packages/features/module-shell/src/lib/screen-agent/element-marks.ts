/** Lớp mà page-agent vẽ số thứ tự và khung quanh từng phần tử; thư viện không có tuỳ chọn tắt. */
const MARKS_CONTAINER_ID = 'playwright-highlight-container';

/**
 * Giấu số thứ tự và khung quanh các phần tử khi Trợ lý thao tác. Chúng chỉ để nhìn, Trợ lý đọc phần tử từ cấu trúc trang.
 * Thư viện dùng lại lớp này nếu đã có, nên đặt sẵn một lớp ẩn thì không có lúc nào lộ ra.
 */
export function hideElementMarks(): void {
  let container = document.getElementById(MARKS_CONTAINER_ID);
  if (!container) {
    container = document.createElement('div');
    container.id = MARKS_CONTAINER_ID;
    document.body.appendChild(container);
  }
  container.style.display = 'none';
}
