/** Trợ lý kết thúc khi chưa thao tác gì: nhắc một lần, giữ nguyên yêu cầu gốc. */
export const NO_ACTION_REMINDER = [
  '[Nhắc] Lượt trước bạn gọi `done` khi chưa thao tác gì trên màn hình.',
  'Nếu yêu cầu cần bấm, nhập, chọn hoặc cuộn thì phải gọi công cụ tương ứng và xem kết quả rồi mới gọi `done`.',
  'Nếu yêu cầu chỉ cần trả lời thì trả lời bằng thông tin trên màn hình, không nói là đã bấm, đã lưu hay đã gửi.',
].join(' ');

export const NO_ACTION_MESSAGE = 'Chưa bấm gì trên màn hình, yêu cầu chưa được thực hiện.';

const ACTION_VERBS = [
  'bấm', 'nhấn', 'click', 'chọn', 'nhập', 'điền', 'mở', 'chuyển', 'cuộn', 'lưu', 'tạo', 'thêm', 'sửa', 'cập nhật', 'gửi', 'nộp',
  'duyệt', 'phê duyệt', 'từ chối', 'huỷ', 'hủy', 'xoá', 'xóa', 'thực hiện', 'hoàn thành', 'hoàn tất',
].join('|');
/** "Đã nhấn nút Lưu...", "Tôi đã lưu...", "Trợ lý vừa gửi...": câu mở đầu nhận là đã làm. */
const LEADING_CLAIM = new RegExp(`^(?:(?:tôi|em|mình|trợ lý)\\s+)?(?:đã|vừa)\\s+(?:${ACTION_VERBS})(?![\\p{L}])`, 'iu');
/** Nhận là đã làm ở giữa câu: "Nút Lưu đã được bấm". Có thể chỉ là dữ liệu trên màn hình nên không bỏ câu trả lời. */
const INNER_CLAIM = new RegExp(`(?<![\\p{L}])(?:đã|vừa)\\s+(?:được\\s+)?(?:${ACTION_VERBS})(?![\\p{L}])`, 'iu');

/**
 * Kết quả của phiên mà Trợ lý báo xong nhưng không có thao tác nào: câu trả lời cho câu hỏi thì giữ, còn nhận là đã làm thì
 * không được hiện như đã xong.
 */
export function resultWithoutAction(answer: string): { readonly status: 'completed' | 'error'; readonly message: string } {
  const text = answer.normalize('NFC').trim();
  if (!text || LEADING_CLAIM.test(text)) return { status: 'error', message: NO_ACTION_MESSAGE };
  return { status: 'completed', message: INNER_CLAIM.test(text) ? `Chưa bấm gì trên màn hình. ${text}` : text };
}
