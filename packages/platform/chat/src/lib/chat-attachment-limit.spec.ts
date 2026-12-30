import { CHAT_MAX_ATTACHMENT_BYTES } from '@enterprise-platform/contracts-chat';
import { chatMaxAttachmentBytes } from './chat.service.js';

describe('dung lượng tối đa một tệp chat nội bộ', () => {
  it('mặc định bằng trần 200 MB của giao diện; CHAT_MAX_FILE_MB hạ được nhưng không vượt trần; giá trị sai bỏ qua', () => {
    expect(CHAT_MAX_ATTACHMENT_BYTES).toBe(200 * 1024 * 1024);
    expect(chatMaxAttachmentBytes({})).toBe(200 * 1024 * 1024);
    expect(chatMaxAttachmentBytes({ CHAT_MAX_FILE_MB: '100' })).toBe(100 * 1024 * 1024);
    expect(chatMaxAttachmentBytes({ CHAT_MAX_FILE_MB: '500' })).toBe(200 * 1024 * 1024);
    expect(chatMaxAttachmentBytes({ CHAT_MAX_FILE_MB: 'abc' })).toBe(200 * 1024 * 1024);
    expect(chatMaxAttachmentBytes({ CHAT_MAX_FILE_MB: '0' })).toBe(200 * 1024 * 1024);
  });
});
