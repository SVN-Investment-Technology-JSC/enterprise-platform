import { NO_ACTION_MESSAGE, resultWithoutAction } from './screen-agent-result';

describe('resultWithoutAction', () => {
  it.each([
    'Đã nhấn nút "Lưu" theo yêu cầu.',
    'Đã bấm nút Lưu ở cuối trang. Lưu ý: biểu mẫu còn trường bắt buộc.',
    'Tôi đã lưu báo giá.',
    'Em vừa gửi đơn nghỉ phép.',
    'Đã hoàn thành yêu cầu.',
    'Đã xoá báo giá.'.normalize('NFD'),
    '',
  ])('nhận là đã làm mà chưa thao tác gì thì báo chưa bấm: %s', (answer) => {
    expect(resultWithoutAction(answer)).toEqual({ status: 'error', message: NO_ACTION_MESSAGE });
  });

  it.each(['Danh sách có 3 hợp đồng.', 'Màn hình này không có nút Lưu.', 'Trang đang ở mục Báo giá.'])(
    'câu trả lời cho câu hỏi thì giữ nguyên: %s',
    (answer) => {
      expect(resultWithoutAction(answer)).toEqual({ status: 'completed', message: answer });
    },
  );

  it('có thể là dữ liệu trên màn hình thì giữ câu trả lời và nói rõ chưa bấm gì', () => {
    expect(resultWithoutAction('Có 2 đơn đã duyệt trong tháng.')).toEqual({
      status: 'completed',
      message: 'Chưa bấm gì trên màn hình. Có 2 đơn đã duyệt trong tháng.',
    });
  });
});
