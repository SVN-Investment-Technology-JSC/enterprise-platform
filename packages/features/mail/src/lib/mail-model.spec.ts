import type { MailFolder, MailListItem, MailMessageDetail } from '@enterprise-platform/contracts-mail';
import { dateGroupLabel, folderTree, forwardSeed, groupByDate, highlightHtml, isPreviewable, listDate, replySeed, sizeLabel } from './mail-model';

const NOW = new Date(2026, 11, 16, 10, 0, 0); // thứ Tư 16/12/2026

const item = (uid: number, date: string | null): MailListItem => ({
  uid,
  folder: 'INBOX',
  subject: `Thư ${uid}`,
  from: { name: 'An', address: 'an@x.vn' },
  to: [],
  date,
  seen: true,
  flagged: false,
  answered: false,
  draft: false,
  hasAttachments: false,
  categories: [],
  pinned: false,
  size: 1,
});

const message = (over: Partial<MailMessageDetail> = {}): MailMessageDetail => ({
  uid: 7,
  folder: 'INBOX',
  messageId: '<a@x>',
  subject: 'Báo giá',
  from: { name: 'Bình', address: 'binh@kh.vn' },
  to: [
    { name: '', address: 'toi@congty.vn' },
    { name: '', address: 'dong@congty.vn' },
  ],
  cc: [{ name: '', address: 'sep@congty.vn' }],
  replyTo: [],
  date: '2026-12-15T03:00:00.000Z',
  seen: true,
  flagged: false,
  html: '<p>Xin chào</p>',
  text: 'Xin chào',
  blockedImages: 0,
  attachments: [],
  references: [],
  truncated: false,
  ...over,
});

describe('nhóm thư theo ngày kiểu Outlook', () => {
  it('Hôm nay, Hôm qua, Tuần này, Tuần trước, Tháng này, Cũ hơn', () => {
    expect(dateGroupLabel(new Date(2026, 11, 16, 8).toISOString(), NOW)).toBe('Hôm nay');
    expect(dateGroupLabel(new Date(2026, 11, 15, 20).toISOString(), NOW)).toBe('Hôm qua');
    expect(dateGroupLabel(new Date(2026, 11, 14, 9).toISOString(), NOW)).toBe('Tuần này');
    expect(dateGroupLabel(new Date(2026, 11, 9, 9).toISOString(), NOW)).toBe('Tuần trước');
    expect(dateGroupLabel(new Date(2026, 11, 1, 9).toISOString(), NOW)).toBe('Tháng này');
    expect(dateGroupLabel(new Date(2026, 9, 1, 9).toISOString(), NOW)).toBe('Cũ hơn');
    expect(dateGroupLabel(null, NOW)).toBe('Không rõ ngày');
  });

  it('gom các thư liền nhau cùng nhóm', () => {
    const groups = groupByDate([item(5, new Date(2026, 11, 16, 9).toISOString()), item(4, new Date(2026, 11, 16, 8).toISOString()), item(3, new Date(2026, 11, 15, 8).toISOString())], NOW);
    expect(groups.map((g) => [g.label, g.items.length])).toEqual([
      ['Hôm nay', 2],
      ['Hôm qua', 1],
    ]);
  });

  it('ngày hiện ở danh sách: giờ, ngày/tháng, đủ ngày khác năm', () => {
    expect(listDate(new Date(2026, 11, 16, 9, 5).toISOString(), NOW)).toBe('09:05');
    expect(listDate(new Date(2026, 5, 3, 9, 5).toISOString(), NOW)).toBe('03/06');
    expect(listDate(new Date(2025, 5, 3, 9, 5).toISOString(), NOW)).toBe('03/06/2025');
    expect(sizeLabel(2048)).toBe('2 KB');
  });
});

describe('trả lời và chuyển tiếp', () => {
  it('trả lời: gửi lại người gửi, chủ đề Re:, trích dẫn thư gốc và chữ ký', () => {
    const seed = replySeed(message(), 'toi@congty.vn', false, '<p>Chữ ký</p>');
    expect(seed.to).toEqual(['binh@kh.vn']);
    expect(seed.cc).toEqual([]);
    expect(seed.subject).toBe('Re: Báo giá');
    expect(seed.quote).toContain('<blockquote><p>Xin chào</p></blockquote>');
    expect(seed.html).toContain('Chữ ký');
    expect(seed.html).not.toContain('blockquote');
    expect(seed.replyTo).toEqual({ folder: 'INBOX', uid: 7 });
  });

  it('trả lời tất cả: thêm người nhận khác vào Cc, bỏ chính mình và trùng', () => {
    const seed = replySeed(message(), 'TOI@congty.vn', true);
    expect(seed.to).toEqual(['binh@kh.vn']);
    expect(seed.cc).toEqual(['dong@congty.vn', 'sep@congty.vn']);
    expect(seed.replyTo?.all).toBe(true);
  });

  it('thư do chính mình gửi: trả lời tất cả quay về người nhận', () => {
    const seed = replySeed(message({ from: { name: '', address: 'toi@congty.vn' }, to: [{ name: '', address: 'kh@x.vn' }], cc: [] }), 'toi@congty.vn', true);
    expect(seed.to).toEqual(['kh@x.vn']);
  });

  it('chuyển tiếp: chủ đề Fwd:, mang theo tệp khi thư có tệp thật', () => {
    const seed = forwardSeed(message({ attachments: [{ part: '2', filename: 'a.pdf', contentType: 'application/pdf', size: 1, inline: false }] }));
    expect(seed.subject).toBe('Fwd: Báo giá');
    expect(seed.forwardOf).toEqual({ folder: 'INBOX', uid: 7, includeAttachments: true });
    expect(seed.html).toContain('Thư được chuyển tiếp');
  });

  it('thoát HTML trong tên người gửi khi trích dẫn', () => {
    const seed = replySeed(message({ from: { name: '<b>x</b>', address: 'a@x.vn' } }), 'toi@congty.vn', false);
    expect(seed.quote).not.toContain('<b>x</b>');
    expect(seed.quote).toContain('&lt;b&gt;x&lt;/b&gt;');
  });
});

describe('cây thư mục', () => {
  const folder = (path: string, role: MailFolder['role'], name = path): MailFolder => ({ path, name, role, total: 0, unseen: 0, delimiter: '.' });
  it('thư mục hệ thống ở trên, thư mục tuỳ chỉnh thành cây có thụt cấp', () => {
    const tree = folderTree([folder('Khách.Hà Nội', 'other'), folder('Sent', 'sent'), folder('INBOX', 'inbox', 'Hộp thư đến'), folder('Khách', 'other'), folder('INBOX.Dự án', 'other')]);
    expect(tree.system.map((n) => n.folder.path)).toEqual(['Sent', 'INBOX']);
    expect(tree.custom.map((n) => [n.label, n.depth])).toEqual([
      ['Dự án', 0],
      ['Khách', 0],
      ['Hà Nội', 1],
    ]);
  });
});

describe('tìm trong thư và xem trước tệp', () => {
  it('tô sáng mọi chỗ khớp trong phần chữ, không đụng thẻ và thuộc tính', () => {
    const result = highlightHtml('<p class="giá">Báo giá và GIÁ trị</p><a href="https://giá.vn">giá</a>', 'giá');
    expect(result.count).toBe(3);
    expect(result.html).toContain('<mark style="background-color:#fde047">giá</mark>');
    expect(result.html).toContain('class="giá"');
    expect(result.html).toContain('href="https://giá.vn"');
    expect(highlightHtml('<p>abc</p>', 'a').count).toBe(0);
  });

  it('chỉ xem trước các loại trình xem của ERP dựng được', () => {
    expect(isPreviewable('application/pdf', 'a.pdf')).toBe(true);
    expect(isPreviewable('application/octet-stream', 'bao-gia.xlsx')).toBe(true);
    expect(isPreviewable('image/png', 'a.png')).toBe(true);
    expect(isPreviewable('application/zip', 'a.zip')).toBe(false);
    expect(isPreviewable('image/svg+xml', 'a.svg')).toBe(false);
  });
});
