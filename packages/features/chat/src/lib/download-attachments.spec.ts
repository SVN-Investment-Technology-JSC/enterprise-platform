/** @jest-environment jsdom */
import type { ChatAttachmentView } from '@enterprise-platform/contracts-chat';
import { toast } from '@enterprise-platform/shared-ui';
import { downloadAttachments, downloadFailureReason } from './download-attachments';

const file = (id: string): ChatAttachmentView => ({ id, fileName: `${id}.pdf`, contentType: 'application/pdf', sizeBytes: 1, isImage: false });

describe('downloadAttachments', () => {
  afterEach(() => jest.restoreAllMocks());

  it('tải lần lượt từng tệp, báo "Đang tải…" một lần, không báo lỗi khi tất cả xong', async () => {
    const info = jest.spyOn(toast, 'info').mockImplementation(() => 1);
    const error = jest.spyOn(toast, 'error').mockImplementation(() => 1);
    const order: string[] = [];
    await downloadAttachments([file('a'), file('b')], async (item) => void order.push(item.id), 0);
    expect(order).toEqual(['a', 'b']);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0][0]).toBe('Đang tải xuống 2 tệp…');
    expect(error).not.toHaveBeenCalled();
  });

  it('một tệp: "Đang tải xuống…"; danh sách rỗng thì không làm gì', async () => {
    const info = jest.spyOn(toast, 'info').mockImplementation(() => 1);
    await downloadAttachments([], jest.fn(), 0);
    expect(info).not.toHaveBeenCalled();
    await downloadAttachments([file('a')], jest.fn().mockResolvedValue(undefined), 0);
    expect(info.mock.calls[0][0]).toBe('Đang tải xuống…');
  });

  it('lý do lỗi nói rõ: hết phiên, đã xoá/mất quyền, mất mạng, liên kết hết hạn', () => {
    expect(downloadFailureReason({ status: 401 })).toContain('đăng nhập');
    expect(downloadFailureReason({ status: 403 })).toContain('không còn quyền xem');
    expect(downloadFailureReason({ status: 404 })).toContain('đã bị xoá');
    expect(downloadFailureReason(new TypeError('Failed to fetch'))).toContain('mất kết nối mạng');
    expect(downloadFailureReason(new Error('x'))).toContain('hết hạn');
  });
});
