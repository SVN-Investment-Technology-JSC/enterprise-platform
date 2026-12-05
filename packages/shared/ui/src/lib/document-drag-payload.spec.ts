import { DOCUMENT_DRAG_PREFIX, encodeDocumentDrag, parseDocumentDrag } from './document-drag-payload';

const P = '11111111-1111-4111-8111-111111111111';
const D = '22222222-2222-4222-8222-222222222222';

describe('chuỗi kéo thả tài liệu', () => {
  it('mã hoá rồi đọc lại đúng id dự án và tài liệu (chữ thường)', () => {
    const text = encodeDocumentDrag({ projectId: P.toUpperCase(), documentId: D });
    expect(text).toBe(`${DOCUMENT_DRAG_PREFIX}${P}:${D}`);
    expect(parseDocumentDrag(text)).toEqual({ projectId: P, documentId: D });
  });

  it('tài liệu kho dùng chung có id dự án rỗng', () => {
    const text = encodeDocumentDrag({ projectId: '', documentId: D });
    expect(text).toBe(`ep-doc::${D}`);
    expect(parseDocumentDrag(text)).toEqual({ projectId: '', documentId: D });
  });

  it('id sai dạng thì không mã hoá được; chữ lạ, thừa ký tự, thiếu phần thì không đọc được', () => {
    expect(encodeDocumentDrag({ projectId: 'x', documentId: D })).toBeNull();
    expect(encodeDocumentDrag({ projectId: P, documentId: 'y' })).toBeNull();
    for (const bad of ['', null, undefined, 'xin chào', `ep-doc:${P}`, `ep-doc:${P}:${D}:thua`, `http://x/?ep-doc:${P}:${D}`, `ep-doc:zzzz:${D}`, `ep-doc:${P}:not-a-uuid`]) {
      expect(parseDocumentDrag(bad as string | null | undefined)).toBeNull();
    }
  });
});
