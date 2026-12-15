import { assignFolderRoles, compareFolders, FOLDER_ROLE_LABEL, decodeText, describeParts, folderRole, safeFileName, type MimeNode } from './mail-parse.js';

const alternative: MimeNode = {
  type: 'multipart/mixed',
  childNodes: [
    {
      part: '1',
      type: 'multipart/alternative',
      childNodes: [
        { part: '1.1', type: 'text/plain', parameters: { charset: 'utf-8' }, size: 10 },
        {
          part: '1.2',
          type: 'multipart/related',
          childNodes: [
            { part: '1.2.1', type: 'text/html', parameters: { charset: 'windows-1258' }, size: 50 },
            { part: '1.2.2', type: 'image/png', id: '<logo@x>', disposition: 'inline', size: 5 },
          ],
        },
      ],
    },
    { part: '2', type: 'application/pdf', disposition: 'attachment', dispositionParameters: { filename: 'bao-gia.pdf' }, size: 999 },
  ],
};

describe('describeParts', () => {
  it('tách phần văn bản, HTML và tệp đính kèm', () => {
    const parts = describeParts(alternative);
    expect(parts.text?.part).toBe('1.1');
    expect(parts.html).toMatchObject({ part: '1.2.1', charset: 'windows-1258' });
    expect(parts.attachments.map((a) => [a.part, a.filename, a.inline])).toEqual([
      ['1.2.2', 'anh', true],
      ['2', 'bao-gia.pdf', false],
    ]);
  });

  it('thư một phần dùng mã phần 1', () => {
    expect(describeParts({ type: 'text/plain', size: 3 }).text?.part).toBe('1');
  });
});

describe('thư mục và tên tệp', () => {
  it('nhận vai trò thư mục', () => {
    expect(folderRole('INBOX', undefined)).toBe('inbox');
    expect(folderRole('Sent Items', '\\Sent')).toBe('sent');
    expect(folderRole('Khac', undefined)).toBe('other');
    const sorted = [
      { role: 'other' as const, name: 'B' },
      { role: 'trash' as const, name: 'T' },
      { role: 'inbox' as const, name: 'I' },
    ].sort(compareFolders);
    expect(sorted.map((f) => f.name)).toEqual(['I', 'T', 'B']);
  });

  it('nhận vai trò theo tên quen dùng khi máy chủ không khai special-use', () => {
    expect(folderRole('Drafts', undefined)).toBe('drafts');
    expect(folderRole('INBOX.Sent', undefined)).toBe('sent');
    expect(folderRole('Sent Items', undefined)).toBe('sent');
    expect(folderRole('Deleted Items', undefined)).toBe('trash');
    expect(folderRole('spam', undefined)).toBe('junk');
    expect(folderRole('Junk E-mail', undefined)).toBe('junk');
    expect(folderRole('Archive', undefined)).toBe('archive');
    expect(folderRole('Thư rác', undefined)).toBe('junk');
    expect(folderRole('Thùng rác', undefined)).toBe('trash');
    expect(folderRole('Đã gửi', undefined)).toBe('sent');
    expect(folderRole('Lưu trữ', undefined)).toBe('archive');
    // Thư mục tự tạo không bị nhầm.
    expect(folderRole('Khách hàng/Spam lớn', undefined)).toBe('other');
    expect(folderRole('Archive/2023', undefined)).toBe('other');
  });

  it('mỗi vai trò chỉ một thư mục chính, ưu tiên special-use; thư mục trùng giữ tên gốc', () => {
    const roles = assignFolderRoles([{ path: 'INBOX' }, { path: 'Junk' }, { path: 'Spam', specialUse: '\\Junk' }, { path: 'Archive' }, { path: 'Khach' }]);
    expect(roles.get('Spam')).toBe('junk');
    expect(roles.get('Junk')).toBe('other');
    expect(roles.get('Archive')).toBe('archive');
    expect(roles.get('Khach')).toBe('other');
    expect(FOLDER_ROLE_LABEL.junk).toBe('Thư rác');
    expect(FOLDER_ROLE_LABEL.trash).toBe('Thùng rác');
    expect(FOLDER_ROLE_LABEL.drafts).toBe('Thư nháp');
  });

  it('tên tệp an toàn', () => {
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('a"b<c>.txt')).toBe('a_b_c_.txt');
    expect(safeFileName('')).toBe('tep-dinh-kem');
  });

  it('giải mã bộ ký tự cũ, lạ thì dùng UTF-8', () => {
    expect(decodeText(Buffer.from([0xe9]), 'iso-8859-1')).toBe('é');
    expect(decodeText(Buffer.from('xin chào'), 'x-khong-co')).toBe('xin chào');
  });
});
