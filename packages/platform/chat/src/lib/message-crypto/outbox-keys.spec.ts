import { CORE_CHAT_MENTION_EVENT, CORE_CHAT_MESSAGE_EVENT, CORE_CHAT_REMINDER_DUE_EVENT } from '@enterprise-platform/contracts-chat';
import { OUTBOX_SEALED_PAYLOAD_KEYS } from '@enterprise-platform/contracts-integration/message-crypto';

/** Danh sách khoá nội dung được mã hoá trong outbox ghi tên loại sự kiện bằng chữ: phải khớp hằng số của chat nội bộ. */
describe('outbox: khoá nội dung được mã hoá của chat nội bộ', () => {
  it('khớp tên sự kiện và trường nội dung', () => {
    expect(OUTBOX_SEALED_PAYLOAD_KEYS[CORE_CHAT_MESSAGE_EVENT]).toEqual(['excerpt']);
    expect(OUTBOX_SEALED_PAYLOAD_KEYS[CORE_CHAT_MENTION_EVENT]).toEqual(['excerpt']);
    expect(OUTBOX_SEALED_PAYLOAD_KEYS[CORE_CHAT_REMINDER_DUE_EVENT]).toEqual(['title']);
  });
});
