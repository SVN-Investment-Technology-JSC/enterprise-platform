import { applyCustomerListBumps, bumpCustomerListItem, onCustomerListBump, sentPreview } from './list-bump';

const row = (id: string, lastMessageAt: string | null, preview = '') => ({ id, lastMessageAt, preview });

describe('đẩy cuộc khách lên đầu danh sách ngay', () => {
  it('dòng được đẩy lên trên dòng mới nhất của máy chủ kể cả khi đồng hồ máy chậm; nhiều lần đẩy giữ đúng thứ tự', () => {
    const items = [row('a', '2026-12-29T08:00:00.000Z', 'cũ'), row('b', '2026-12-29T09:00:00.000Z'), row('c', null)];
    const bumps = new Map([
      ['c', { id: 'c', at: '2026-12-01T00:00:00.000Z' }],
      ['a', { id: 'a', at: '2026-12-02T00:00:00.000Z', preview: 'Bạn: chào' }],
    ]);
    const out = applyCustomerListBumps(items, bumps);
    const at = (id: string) => Date.parse(out.find((i) => i.id === id)?.lastMessageAt ?? '');
    expect(at('a')).toBeGreaterThan(at('c'));
    expect(at('c')).toBeGreaterThan(at('b'));
    expect(out.find((i) => i.id === 'a')?.preview).toBe('Bạn: chào');
    expect(out.find((i) => i.id === 'c')?.preview).toBe('');
    // Lần đẩy cho dòng không có trong danh sách: bỏ qua, không thêm dòng.
    expect(applyCustomerListBumps(items, new Map([['x', { id: 'x', at: '2026-12-29T10:00:00.000Z' }]]))).toEqual(items);
  });

  it('dòng phụ tạm của tin mình gửi như máy chủ dựng', () => {
    expect(sentPreview({ body: '  Dạ\n em gửi ' })).toBe('Bạn: Dạ em gửi');
    expect(sentPreview({ body: '', sticker: 'noto-1f600' })).toBe('Bạn: Nhãn dán');
    expect(sentPreview({ location: { lat: 1, lng: 2 } })).toBe('Bạn: Vị trí');
    expect(sentPreview({ body: '', attachments: [{}] })).toBe('Bạn: Tệp đính kèm');
  });

  it('báo cho mọi nơi đang nghe, gỡ thì thôi', () => {
    const got: string[] = [];
    const off = onCustomerListBump((bump) => got.push(bump.id));
    bumpCustomerListItem('k1');
    off();
    bumpCustomerListItem('k2');
    expect(got).toEqual(['k1']);
  });
});
