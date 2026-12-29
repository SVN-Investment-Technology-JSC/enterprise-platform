import type { CoreChatMessagePayload } from '@enterprise-platform/contracts-chat';
import { writeMessageEvent } from './chat-events.js';

jest.mock('../message-crypto.js', () => ({ sealOutboxEnvelopeFor: async (_db: unknown, event: unknown) => event }));

const payload = (over: Partial<CoreChatMessagePayload> = {}): CoreChatMessagePayload => ({
  conversationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', conversationKind: 'group', conversationTitle: 'Nhóm', messageId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  actorUserId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', actorName: 'An', excerpt: 'Chào', attachmentCount: 0, hasImage: false, mentionedUserIds: [], recipientUserIds: [], ...over,
});

describe('sự kiện tin mới của chat nội bộ (core.chat.message)', () => {
  it('không ai được báo và không ai chỉ nhận gói đổi số: không ghi; chỉ có người tắt thông báo: vẫn ghi (để số trên biểu tượng app tăng)', async () => {
    const db = { query: jest.fn(async () => ({ rows: [], rowCount: 1 })) };
    await writeMessageEvent(db as never, 't', payload());
    expect(db.query).not.toHaveBeenCalled();
    await writeMessageEvent(db as never, 't', payload({ silentUserIds: ['dddddddd-dddd-4ddd-8ddd-dddddddddddd'] }));
    expect(db.query).toHaveBeenCalledTimes(1);
    const stored = JSON.parse(String((db.query.mock.calls[0] as unknown as [string, unknown[]])[1][3]));
    expect(stored.payload.silentUserIds).toEqual(['dddddddd-dddd-4ddd-8ddd-dddddddddddd']);
  });
});
