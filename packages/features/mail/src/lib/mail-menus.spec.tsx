import type { MailFolder } from '@enterprise-platform/contracts-mail';
import { accountMenu, folderMenu, listMenu, messageMenu, personMenu, type MenuRow, type MessageMenuHandlers } from './mail-menus';

const noop = () => undefined;
const handlers: MessageMenuHandlers = { reply: noop, forward: noop, seen: noop, flag: noop, pin: noop, category: noop, move: noop, archive: noop, remove: noop, junk: noop, block: noop, rule: noop, newFolderMove: noop, addContact: noop, link: noop, print: noop, download: noop, openWindow: noop, quickStep: noop };
const row = (over: Partial<MenuRow> = {}): MenuRow => ({ accountId: 'a1', folder: 'INBOX', uid: 1, seen: true, flagged: false, pinned: false, categories: [], ...over });
const folder = (path: string, role: MailFolder['role'], over: Partial<MailFolder> = {}): MailFolder => ({ path, name: path, role, total: 3, unseen: 1, delimiter: '.', ...over });
const ids = (items: ReturnType<typeof messageMenu>) => items.filter((item) => !item.hidden).map((item) => item.id);

describe('menu chuột phải', () => {
  const folders = [folder('INBOX', 'inbox'), folder('Junk', 'junk'), folder('Khách', 'other')];

  it('một thư: đủ mục, kèm phím tắt, Di chuyển loại thư mục hiện tại', () => {
    const items = messageMenu([row()], folders, 'inbox', [], handlers);
    expect(ids(items)).toEqual(expect.arrayContaining(['contact', 'reply', 'replyAll', 'forward', 'seen', 'flag', 'pin', 'category', 'move', 'archive', 'delete', 'junk', 'block', 'rule', 'link', 'print', 'eml', 'window']));
    expect(items.find((item) => item.id === 'reply')?.shortcut).toBe('Ctrl+R');
    expect(items.find((item) => item.id === 'delete')?.shortcut).toBe('Del');
    expect(items.find((item) => item.id === 'move')?.children?.map((item) => item.label)).toEqual(['Junk', 'Khách', 'Thư mục mới...']);
    expect(items.find((item) => item.id === 'rule')?.children?.map((item) => item.label)).toEqual(['Luôn chuyển thư từ người gửi này vào...', 'Luôn chuyển thư từ miền này vào...', 'Luôn chuyển thư có chủ đề này vào...']);
    expect(items.find((item) => item.id === 'category')?.children).toHaveLength(6);
    expect(items.find((item) => item.id === 'steps')?.hidden).toBe(true);
  });

  it('nhiều thư: bỏ mục chỉ áp cho một thư; nhãn đọc/cờ theo cả nhóm', () => {
    const items = messageMenu([row(), row({ uid: 2, seen: false, flagged: true })], folders, 'inbox', [], handlers);
    const shown = ids(items);
    for (const gone of ['reply', 'replyAll', 'forward', 'block', 'rule', 'link', 'print', 'eml', 'window']) expect(shown).not.toContain(gone);
    expect(items.find((item) => item.id === 'seen')?.label).toBe('Đánh dấu đã đọc');
    expect(items.find((item) => item.id === 'flag')?.label).toBe('Gắn cờ');
    const allRead = messageMenu([row(), row({ uid: 2, flagged: true }), row({ uid: 3, flagged: true })].slice(1), folders, 'inbox', [], handlers);
    expect(allRead.find((item) => item.id === 'flag')?.label).toBe('Bỏ cờ');
  });

  it('trong Thư rác: mục thư rác thành "Không phải thư rác"; danh mục đã gắn được đánh dấu; có bước nhanh thì hiện', () => {
    const items = messageMenu([row({ folder: 'Junk', categories: [2] })], folders, 'junk', [{ id: 's1', name: 'Xử lý nhanh', actions: [{ kind: 'flag' }] }], handlers);
    expect(items.find((item) => item.id === 'junk')?.label).toBe('Không phải thư rác');
    expect(items.find((item) => item.id === 'category')?.children?.find((item) => item.id === 'cat-2')?.checked).toBe(true);
    expect(items.find((item) => item.id === 'steps')?.children?.[0]?.label).toBe('Xử lý nhanh');
  });

  it('thư mục: chỉ thư mục tự tạo đổi tên/xoá; Làm trống chỉ ở Thùng rác và Thư rác', () => {
    const noFolder = { markAllRead: noop, create: noop, rename: noop, remove: noop, empty: noop, properties: noop, refresh: noop, favorite: noop, color: noop };
    const visible = (f: MailFolder) => folderMenu(f, noFolder).filter((item) => !item.hidden).map((item) => item.id);
    expect(visible(folder('Khách', 'other'))).toEqual(expect.arrayContaining(['markAll', 'create', 'rename', 'delete', 'props']));
    expect(visible(folder('Khách', 'other'))).not.toContain('empty');
    expect(visible(folder('Trash', 'trash'))).toContain('empty');
    expect(visible(folder('Trash', 'trash'))).not.toContain('rename');
    expect(visible(folder('INBOX', 'inbox'))).toContain('create');
    expect(visible(folder('Khách', 'other'))).toEqual(expect.arrayContaining(['favorite', 'color']));
    expect(folderMenu(folder('Khách', 'other'), noFolder, { favorite: true, color: '#16a34a' }).find((item) => item.id === 'favorite')?.label).toBe('Bỏ khỏi Yêu thích');
    expect(folderMenu(folder('Khách', 'other'), noFolder, { favorite: true, color: '#16a34a' }).find((item) => item.id === 'color')?.children?.find((item) => item.id === 'color-#16a34a')?.checked).toBe(true);
    expect(folderMenu(folder('Trash', 'trash', { total: 0 }), noFolder).find((item) => item.id === 'empty')?.disabled).toBe(true);
    expect(folderMenu(folder('INBOX', 'inbox', { unseen: 0 }), noFolder).find((item) => item.id === 'markAll')?.disabled).toBe(true);
  });

  it('hộp thư, người gửi và khoảng trống danh sách', () => {
    expect(accountMenu(true, { refresh: noop, toggle: noop, settings: noop, disconnect: noop }).map((item) => item.label)).toEqual(['Làm mới', 'Thu gọn', 'Cài đặt hộp thư', 'Ngắt kết nối hộp thư']);
    expect(accountMenu(false, { refresh: noop, toggle: noop, settings: noop, disconnect: noop })[1]?.label).toBe('Mở rộng');
    expect(personMenu({ copy: noop, compose: noop, block: noop, addContact: noop }).map((item) => item.label)).toEqual(['Sao chép địa chỉ', 'Soạn thư mới cho người này', 'Thêm vào danh bạ', 'Chặn người này']);
    const list = listMenu(true, false, { refresh: noop, selectAll: noop, toggleGroup: noop, togglePreview: noop, filters: noop });
    expect(list.map((item) => item.id)).toEqual(['refresh', 'all', 'group', 'preview', 'filters']);
  });
});
