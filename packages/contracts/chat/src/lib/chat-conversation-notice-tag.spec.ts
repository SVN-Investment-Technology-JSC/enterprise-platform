import { chatConversationNoticeTag, chatNoticeTag } from './contracts-chat.js';

describe('thẻ thông báo chat theo cuộc', () => {
  const CONVERSATION = 'AAAAAAAA-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  it('cùng một cuộc luôn cùng một thẻ (chữ thường), khác thẻ theo tin; vừa trần 64 byte của apns-collapse-id', () => {
    const tag = chatConversationNoticeTag(CONVERSATION);
    expect(tag).toBe('ep-chat-c:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(chatConversationNoticeTag(CONVERSATION.toLowerCase())).toBe(tag);
    expect(Buffer.byteLength(tag, 'utf8')).toBeLessThanOrEqual(64);
    expect(tag).not.toBe(chatNoticeTag('m1'));
    expect(tag.startsWith('ep-chat:')).toBe(false);
  });
});
