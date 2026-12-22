import { buildChatReplyPreview, chatReplyAttachmentLabel, chatReplyFallbackExcerpt, type ChatReplySource } from './chat-reply-preview.js';

const flat = (body: string) => body.replace(/\s+/g, ' ').trim();
const image = (id: string) => ({ id, isImage: true, fileName: `${id}.png`, contentType: 'image/png' });
const album: ChatReplySource = {
  id: 'm1',
  senderId: 'u1',
  body: '',
  isDeleted: false,
  attachments: [image('a'), image('b'), { id: 'pdf', isImage: false, fileName: 'bao-gia.pdf', contentType: 'application/pdf' }, image('c')],
};

describe('trích dẫn tin trả lời có ảnh', () => {
  it('trả lời một ảnh trong album: đúng ảnh đó, vị trí trong các ẢNH của tin ("Ảnh 3/3"), app cũ thấy nhãn thay ô trống', () => {
    const preview = buildChatReplyPreview(album, 'C', flat);
    expect(preview).toEqual({
      id: 'm1',
      senderId: 'u1',
      excerpt: '[Ảnh 3/3]',
      text: '',
      isDeleted: false,
      hasAttachments: true,
      attachment: { id: 'c', isImage: true, fileName: 'c.png', contentType: 'image/png' },
      attachmentIndex: 2,
      attachmentCount: 3,
    });
    expect(chatReplyAttachmentLabel(preview)).toBe('Ảnh 3/3');
  });

  it('trả lời cả tin: ảnh đầu ("Ảnh 1/3"); tin một ảnh chỉ ghi "Ảnh"; chữ kèm ảnh giữ nguyên làm excerpt', () => {
    expect(buildChatReplyPreview(album, null, flat)).toMatchObject({ attachment: { id: 'a' }, attachmentIndex: 0, attachmentCount: 3, excerpt: '[Ảnh 1/3]' });
    const single = buildChatReplyPreview({ ...album, body: '  xem   giúp\nnhé ', attachments: [image('x')] }, undefined, flat);
    expect(single).toMatchObject({ text: 'xem giúp nhé', excerpt: 'xem giúp nhé', attachmentCount: 1 });
    expect(chatReplyAttachmentLabel(single)).toBe('Ảnh');
  });

  it('tệp không phải ảnh: nhãn là tên tệp, chỉ đếm giữa các tệp; tin chỉ có tệp thì tệp đầu', () => {
    const file = buildChatReplyPreview(album, 'pdf', flat);
    expect(file).toMatchObject({ attachment: { id: 'pdf', isImage: false }, attachmentIndex: 0, attachmentCount: 1, excerpt: '[Tệp] bao-gia.pdf' });
    expect(chatReplyAttachmentLabel(file)).toBe('bao-gia.pdf');
    const docs = buildChatReplyPreview({ ...album, attachments: [album.attachments[2]] }, null, flat);
    expect(docs.attachment?.id).toBe('pdf');
  });

  it('tin gốc thu hồi, ảnh đã chọn không còn, tin chữ thường', () => {
    expect(buildChatReplyPreview({ ...album, isDeleted: true }, 'a', flat)).toEqual({
      id: 'm1',
      senderId: 'u1',
      excerpt: '',
      text: '',
      isDeleted: true,
      hasAttachments: false,
      attachment: null,
    });
    expect(buildChatReplyPreview(album, 'khong-con', flat)).toMatchObject({ attachment: null, hasAttachments: true, excerpt: '[Tệp đính kèm]' });
    expect(buildChatReplyPreview({ ...album, body: 'chào', attachments: [] }, null, flat)).toMatchObject({
      excerpt: 'chào',
      text: 'chào',
      hasAttachments: false,
      attachment: null,
    });
  });

  it('nhãn khi thiếu dữ liệu (máy chủ cũ)', () => {
    expect(chatReplyAttachmentLabel({})).toBe('');
    expect(chatReplyFallbackExcerpt({ attachment: null })).toBe('[Tệp đính kèm]');
    expect(chatReplyAttachmentLabel({ attachment: { id: 'x', isImage: false, fileName: '', contentType: '' } })).toBe('Tệp đính kèm');
  });
});
