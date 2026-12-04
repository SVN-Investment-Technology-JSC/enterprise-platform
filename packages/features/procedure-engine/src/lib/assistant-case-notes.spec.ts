import type { ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';
import { assistantCaseNotes } from './assistant-case-notes';

it('các bước đã qua và ý kiến, mới nhất ở cuối; bỏ dòng hệ thống không có nội dung', () => {
  const entry = { actorId: 'u-1', actorName: 'Người duyệt', stepInstanceId: 's-1' };
  const instance = {
    steps: [{ id: 's-1', name: 'Kiểm tra' }],
    attributeValues: { 'process:amount': { value: 5 } },
    activity: [
      { ...entry, id: 'a-4', action: 'comment', summary: 'Đã gửi trao đổi.', comment: 'Đã bổ sung báo giá', createdAt: '2026-12-03T02:00:00.000Z' },
      { ...entry, id: 'a-3', action: 'comment', summary: 'Cập nhật thông tin: Số tiền.', createdAt: '2026-12-03T01:00:00.000Z' },
      { ...entry, id: 'a-2', action: 'return', summary: 'Đã trả hồ sơ về bước trước.', comment: 'Thiếu báo giá', createdAt: '2026-12-02T01:00:00.000Z' },
      { ...entry, id: 'a-1', action: 'start', summary: 'Khởi tạo quy trình.', stepInstanceId: undefined, createdAt: '2026-12-01T01:00:00.000Z' },
    ],
  } as unknown as ProcedureInstance;
  expect(assistantCaseNotes(instance).map(({ id, tab, text }) => [id, tab, text])).toEqual([
    ['a-1', 'history', 'Khởi tạo quy trình.'],
    ['a-2', 'history', 'Kiểm tra: Đã trả hồ sơ về bước trước. Ý kiến: Thiếu báo giá'],
    ['a-4', 'chat', 'Đã bổ sung báo giá'],
  ]);
});
