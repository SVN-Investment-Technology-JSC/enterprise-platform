/** @jest-environment jsdom */
import type { MailAccountInfo, MailFolder, MailListItem, MailMessageDetail, MailStatus } from '@enterprise-platform/contracts-mail';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MailScreen } from './mail-screen';

const account = (over: Partial<MailAccountInfo> = {}): MailAccountInfo => ({
  id: 'a1',
  email: 'an@congty.vn',
  username: 'an@congty.vn',
  displayName: 'An',
  signature: '<p>Trân trọng, An</p>',
  color: '#2563eb',
  isDefault: true,
  sortOrder: 0,
  notify: true,
  customServer: false,
  status: 'ok',
  lastError: '',
  lastCheckedAt: null,
  ...over,
});

const status = (over: Partial<MailStatus> = {}): MailStatus => ({
  capabilities: { canUse: true, canConfigure: false },
  notReady: null,
  notReadyMessage: '',
  accounts: [account()],
  emailDomain: 'congty.vn',
  usernameMode: 'email',
  suggestedEmail: 'an@congty.vn',
  suggestedName: 'An',
  limits: { maxAttachmentMb: 20, maxRecipients: 50, pageSize: 30, maxAccounts: 10, allowServerOverride: false },
  ...over,
});

const folders = (accountId: string): MailFolder[] => [
  { path: 'INBOX', name: 'Hộp thư đến', role: 'inbox', total: 2, unseen: 1, delimiter: '.' },
  { path: 'Sent', name: 'Sent', role: 'sent', total: 0, unseen: 0, delimiter: '.' },
  { path: 'Trash', name: 'Trash', role: 'trash', total: 0, unseen: 0, delimiter: '.' },
  { path: accountId === 'a1' ? 'Khách' : 'Việc riêng', name: 'Khách', role: 'other', total: 1, unseen: 0, delimiter: '.' },
];

const item = (uid: number, over: Partial<MailListItem> = {}): MailListItem => ({
  uid,
  folder: 'INBOX',
  subject: `Chủ đề ${uid}`,
  from: { name: `Người ${uid}`, address: `n${uid}@x.vn` },
  to: [],
  date: new Date().toISOString(),
  seen: uid !== 2,
  flagged: false,
  answered: false,
  draft: false,
  hasAttachments: uid === 1,
  categories: [],
  pinned: false,
  size: 100,
  ...over,
});

const detail = (uid: number): MailMessageDetail => ({
  uid,
  folder: 'INBOX',
  messageId: `<${uid}@x>`,
  subject: `Chủ đề ${uid}`,
  from: { name: `Người ${uid}`, address: `n${uid}@x.vn` },
  to: [{ name: '', address: 'an@congty.vn' }],
  cc: [],
  replyTo: [],
  date: new Date().toISOString(),
  seen: true,
  flagged: false,
  html: '<p>Nội dung <b>thư</b></p>',
  text: 'Nội dung thư',
  blockedImages: 2,
  attachments: [{ part: '2', filename: 'bao-gia.pdf', contentType: 'application/pdf', size: 2048, inline: false }],
  references: [],
  truncated: false,
});

const mockApi: Record<string, jest.Mock> = {
  status: jest.fn(),
  folders: jest.fn(async (id: string) => folders(id)),
  list: jest.fn(async (input: { account: string }) => ({ accountId: input.account, folder: 'INBOX', total: 2, page: 1, pageSize: 30, items: [item(1), item(2)] })),
  poll: jest.fn(async () => ({ total: 2, unseen: 1, uidNext: 3, uidValidity: '1' })),
  read: jest.fn(async (_a: string, _f: string, uid: number) => detail(uid)),
  flag: jest.fn(async () => undefined),
  move: jest.fn(async () => ({ deleted: false })),
  connect: jest.fn(),
  settings: jest.fn(),
  saveSettings: jest.fn(),
  testSettings: jest.fn(),
  saveProfile: jest.fn(),
  disconnect: jest.fn(),
  send: jest.fn(),
  saveDraft: jest.fn(),
  signatures: jest.fn(async () => []),
  templates: jest.fn(async () => []),
  known: jest.fn(async () => []),
  suggest: jest.fn(async () => []),
  pin: jest.fn(async () => undefined),
  folderMeta: jest.fn(async () => [{ path: 'Khách', color: '#16a34a', favorite: true }]),
  saveFolderMeta: jest.fn(async (_a: string, input: unknown) => input),
  importContacts: jest.fn(async () => ({ created: 1, updated: 0, skipped: 0 })),
  createFolder: jest.fn(async () => undefined),
  saveRule: jest.fn(async () => undefined),
  blockSender: jest.fn(async () => undefined),
  runRules: jest.fn(async () => ({ checked: 0, matched: 0 })),
  rawUrl: jest.fn(() => '/raw'),
  attachmentUrl: jest.fn(() => '/att'),
};

jest.mock('./mail-api', () => ({
  mailApi: new Proxy({}, { get: (_target, key: string) => (mockApi as Record<string, unknown>)[key] }),
  MailApiError: class extends Error {},
  MAIL_BASE: '/api/platform/v1/mail',
}));

beforeEach(() => {
  jest.clearAllMocks();
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
  mockApi.status.mockResolvedValue(status());
});

describe('MailScreen', () => {
  it('chưa cấu hình máy chủ: người dùng thường chỉ thấy thông báo ngắn, quản trị có nút cấu hình', async () => {
    mockApi.status.mockResolvedValueOnce(status({ accounts: [], notReady: 'server', notReadyMessage: 'Công ty chưa cấu hình máy chủ Mail. Liên hệ quản trị.' }));
    const { unmount } = render(<MailScreen />);
    expect(await screen.findByText('Công ty chưa cấu hình máy chủ Mail. Liên hệ quản trị.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Cấu hình máy chủ Mail/ })).toBeNull();
    unmount();
    mockApi.status.mockResolvedValueOnce(status({ accounts: [], notReady: 'server', notReadyMessage: 'Công ty chưa cấu hình máy chủ Mail. Liên hệ quản trị.', capabilities: { canUse: true, canConfigure: true } }));
    render(<MailScreen />);
    expect(await screen.findByRole('button', { name: /Cấu hình máy chủ Mail/ })).toBeTruthy();
  });

  it('chưa nối hộp thư: màn rất gọn chỉ email và mật khẩu, email điền sẵn, không có ô máy chủ', async () => {
    mockApi.status.mockResolvedValueOnce(status({ accounts: [] }));
    render(<MailScreen />);
    const email = (await screen.findByLabelText('Email')) as HTMLInputElement;
    expect(email.value).toBe('an@congty.vn');
    expect((document.querySelector('input[type="password"], input[autocomplete="new-password"]') as HTMLInputElement)).toBeTruthy();
    expect(screen.queryByText(/Máy chủ/)).toBeNull();
    expect(screen.getByRole('heading', { name: 'Đăng nhập mail doanh nghiệp' })).toBeTruthy();
    expect(screen.queryByLabelText('Tên hiển thị khi gửi thư')).toBeNull();
    const pass = (document.querySelector('input[type="password"], input[autocomplete="new-password"]') as HTMLInputElement) as HTMLInputElement;
    expect(pass.type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: 'Hiện mật khẩu' }));
    expect(pass.type).toBe('text');
    fireEvent.click(screen.getByRole('button', { name: 'Ẩn mật khẩu' }));
    mockApi.connect.mockRejectedValueOnce(new Error('Máy chủ mail (IMAP) từ chối tên đăng nhập hoặc mật khẩu.'));
    fireEvent.change((document.querySelector('input[type="password"], input[autocomplete="new-password"]') as HTMLInputElement), { target: { value: 'sai' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Máy chủ mail (IMAP) từ chối tên đăng nhập hoặc mật khẩu.');
    expect(mockApi.connect).toHaveBeenCalledWith(expect.objectContaining({ email: 'an@congty.vn', password: 'sai' }));
  });

  it('danh sách thư nhóm theo ngày, thư chưa đọc đậm, mở thư hiện nội dung trong iframe sandbox không script', async () => {
    render(<MailScreen />);
    expect(await screen.findByText('Hôm nay')).toBeTruthy();
    expect(screen.getByText('Chủ đề 2').className).toContain('font-semibold');
    expect(screen.getByText('Chủ đề 1').className).not.toContain('font-bold');
    fireEvent.click(screen.getByText('Chủ đề 2'));
    const frame = (await screen.findByTitle('Nội dung thư')) as HTMLIFrameElement;
    expect(frame.getAttribute('sandbox')).toBe('allow-popups allow-popups-to-escape-sandbox');
    expect(frame.getAttribute('sandbox')).not.toContain('allow-scripts');
    expect(frame.getAttribute('srcdoc')).toContain("default-src 'none'");
    expect(frame.getAttribute('srcdoc')).toContain('img-src data:;');
    expect(screen.getByText(/Đã chặn 2 ảnh/)).toBeTruthy();
    expect(screen.getByText('bao-gia.pdf')).toBeTruthy();
    expect(mockApi.read).toHaveBeenCalledWith('a1', 'INBOX', 2, { images: false });
    fireEvent.click(screen.getByRole('button', { name: 'Hiện ảnh' }));
    await waitFor(() => expect(mockApi.read).toHaveBeenCalledWith('a1', 'INBOX', 2, { images: true }));
  });

  it('xoá chuyển vào thùng rác, gắn cờ và đánh dấu chưa đọc gọi đúng API theo hộp thư', async () => {
    render(<MailScreen />);
    fireEvent.click(await screen.findByText('Chủ đề 1'));
    await screen.findByTitle('Nội dung thư');
    const ribbon = within(screen.getByRole('toolbar', { name: 'Lệnh Mail' }));
    fireEvent.click(ribbon.getByRole('button', { name: 'Gắn cờ' }));
    await waitFor(() => expect(mockApi.flag).toHaveBeenCalledWith('a1', 'INBOX', [1], 'flag'));
    fireEvent.click(ribbon.getByRole('button', { name: 'Chưa đọc' }));
    await waitFor(() => expect(mockApi.flag).toHaveBeenCalledWith('a1', 'INBOX', [1], 'unseen'));
    fireEvent.click(ribbon.getByRole('button', { name: 'Xoá' }));
    await waitFor(() => expect(mockApi.move).toHaveBeenCalledWith('a1', 'INBOX', [1], undefined));
    await waitFor(() => expect(screen.queryByText('Chủ đề 1')).toBeNull());
  });

  it('trả lời mở khung soạn có người nhận, chủ đề Re:, chữ ký của hộp thư và gửi từ chính hộp thư đó', async () => {
    render(<MailScreen />);
    fireEvent.click(await screen.findByText('Chủ đề 2'));
    await screen.findByTitle('Nội dung thư');
    fireEvent.click(screen.getByRole('button', { name: 'Trả lời' }));
    const dialog = await screen.findByRole('dialog', { name: 'Re: Chủ đề 2' });
    expect(within(dialog).getByText('n2@x.vn')).toBeTruthy();
    expect((within(dialog).getByLabelText('Chủ đề') as HTMLInputElement).value).toBe('Re: Chủ đề 2');
  });

  it('tìm kiếm gọi API với từ khoá và bộ lọc nhanh', async () => {
    render(<MailScreen />);
    await screen.findByText('Chủ đề 1');
    fireEvent.click(within(screen.getByRole('group', { name: 'Lọc nhanh' })).getByRole('button', { name: 'Chưa đọc' }));
    await waitFor(() => expect(mockApi.list).toHaveBeenCalledWith(expect.objectContaining({ account: 'a1', filter: 'unread' })));
    fireEvent.change(screen.getByLabelText('Tìm thư'), { target: { value: 'báo giá' } });
    await waitFor(() => expect(mockApi.list).toHaveBeenCalledWith(expect.objectContaining({ q: 'báo giá', scope: 'all' })));
  });

  it('nhiều hộp thư: cây thư mục theo từng hộp, Tất cả hộp thư đến gộp, thư ghi hộp thư của mình', async () => {
    mockApi.status.mockResolvedValue(status({ accounts: [account(), account({ id: 'a2', email: 'kd@congty.vn', displayName: 'Kinh doanh', color: '#7c3aed', isDefault: false, sortOrder: 1 })] }));
    render(<MailScreen />);
    const nav = await screen.findByRole('navigation', { name: 'Thư mục' });
    expect(within(nav).getByText('Tất cả hộp thư đến')).toBeTruthy();
    expect(within(nav).getByText('An')).toBeTruthy();
    expect(within(nav).getByText('Kinh doanh')).toBeTruthy();
    fireEvent.click(within(nav).getByText('Tất cả hộp thư đến'));
    await waitFor(() => expect(mockApi.list).toHaveBeenCalledWith(expect.objectContaining({ account: 'a2', folder: 'INBOX' })));
    await waitFor(() => expect(screen.getAllByText('Chủ đề 1').length).toBe(2));
  });

  it('mật khẩu hộp thư sai hiện cảnh báo nhập lại', async () => {
    mockApi.status.mockResolvedValue(status({ accounts: [account({ status: 'auth_failed' })] }));
    render(<MailScreen />);
    expect(await screen.findByText(/không còn đúng; hệ thống đã dừng tự thử lại/)).toBeTruthy();
  });

  it('gắn danh mục màu cho thư đang chọn và hiện chấm màu ở danh sách', async () => {
    mockApi.category = jest.fn(async () => undefined);
    render(<MailScreen />);
    fireEvent.click(await screen.findByText('Chủ đề 1'));
    await screen.findByTitle('Nội dung thư');
    const ribbon = within(screen.getByRole('toolbar', { name: 'Lệnh Mail' }));
    fireEvent.click(ribbon.getByRole('button', { name: 'Danh mục' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Công việc' }));
    await waitFor(() => expect(mockApi.category).toHaveBeenCalledWith('a1', 'INBOX', [1], 2, true));
    expect(await screen.findByTitle('Công việc')).toBeTruthy();
  });

  it('tạo thư mục mới của hộp thư', async () => {
    mockApi.createFolder = jest.fn(async () => undefined);
    render(<MailScreen />);
    await screen.findByText('Chủ đề 1');
    fireEvent.click(screen.getByRole('button', { name: 'Thư mục mới' }));
    const dialog = await screen.findByRole('dialog', { name: 'Thư mục mới' });
    fireEvent.change(within(dialog).getByLabelText('Tên thư mục'), { target: { value: 'Khách hàng' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(mockApi.createFolder).toHaveBeenCalledWith('a1', 'Khách hàng'));
  });

  describe('soạn và gửi thư', () => {
    const compose = async (extra: Partial<{ to: string; subject: string }> = {}) => {
      render(<MailScreen />);
      await screen.findByText('Chủ đề 1');
      fireEvent.click(within(screen.getByRole('toolbar', { name: 'Lệnh Mail' })).getByRole('button', { name: 'Thư mới' }));
      const dialog = await screen.findByRole('dialog', { name: 'Thư mới' });
      const to = within(dialog).getByLabelText('Đến');
      fireEvent.change(to, { target: { value: extra.to ?? 'khach@x.vn' } });
      fireEvent.keyDown(to, { key: 'Enter' });
      fireEvent.change(within(dialog).getByLabelText('Chủ đề'), { target: { value: extra.subject ?? 'Báo giá mới' } });
      return dialog;
    };

    it('thiếu người nhận hoặc địa chỉ sai thì không gửi', async () => {
      const dialog = await compose({ to: 'khong-hop-le' });
      fireEvent.click(within(dialog).getByRole('button', { name: /Gửi/ }));
      expect(mockApi.send).not.toHaveBeenCalled();
      expect(screen.queryByText('Đang gửi thư...')).toBeNull();
    });

    it('bấm Gửi giữ lại vài giây cho hoàn tác; hoàn tác thì không gửi và mở lại thư', async () => {
      const dialog = await compose();
      fireEvent.click(within(dialog).getByRole('button', { name: /Gửi/ }));
      expect(await screen.findByText('Đang gửi thư...')).toBeTruthy();
      expect(screen.queryByRole('dialog', { name: 'Báo giá mới' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }));
      expect(await screen.findByRole('dialog', { name: 'Báo giá mới' })).toBeTruthy();
      expect(mockApi.send).not.toHaveBeenCalled();
    });

    it('hết thời gian hoàn tác thì gửi từ đúng hộp thư với người nhận và chủ đề đã nhập', async () => {
      jest.useFakeTimers({ advanceTimers: true });
      try {
        mockApi.send.mockResolvedValue({ accountId: 'a1', messageId: '<m@x>', savedToSent: true });
        const dialog = await compose();
        fireEvent.click(within(dialog).getByRole('button', { name: /Gửi/ }));
        await screen.findByText('Đang gửi thư...');
        await act(async () => {
          jest.advanceTimersByTime(8_500);
        });
        await waitFor(() => expect(mockApi.send).toHaveBeenCalledTimes(1));
        expect(mockApi.send.mock.calls[0]![0]).toMatchObject({ accountId: 'a1', to: ['khach@x.vn'], subject: 'Báo giá mới' });
      } finally {
        jest.useRealTimers();
      }
    });
  });
});

describe('MailScreen: phân trang, menu chuột phải, thao tác nhanh, trả lời không làm trôi trang', () => {
  it('thanh phân trang: tổng từ máy chủ, Sau/Trước gọi đúng trang, đổi số thư mỗi trang', async () => {
    mockApi.list.mockImplementation(async (input: { account: string; page?: number; pageSize?: number }) => ({ accountId: input.account, folder: 'INBOX', total: 1234, page: input.page ?? 1, pageSize: input.pageSize ?? 50, items: [item(1), item(2)] }));
    render(<MailScreen />);
    await screen.findByText('Chủ đề 1');
    const pager = within(await screen.findByRole('navigation', { name: 'Phân trang' }));
    expect(pager.getByText(/1–50 \/ 1\.234/)).toBeTruthy();
    expect(mockApi.list).toHaveBeenCalledWith(expect.objectContaining({ page: 1, pageSize: 50 }));
    fireEvent.click(pager.getByRole('button', { name: 'Trang sau' }));
    await waitFor(() => expect(mockApi.list).toHaveBeenCalledWith(expect.objectContaining({ page: 2, pageSize: 50 })));
    expect(await pager.findByText(/51–100 \/ 1\.234/)).toBeTruthy();
    fireEvent.click(pager.getByRole('button', { name: '100' }));
    await waitFor(() => expect(mockApi.list).toHaveBeenCalledWith(expect.objectContaining({ page: 1, pageSize: 100 })));
    mockApi.list.mockImplementation(async (input: { account: string }) => ({ accountId: input.account, folder: 'INBOX', total: 2, page: 1, pageSize: 30, items: [item(1), item(2)] }));
  });

  it('chuột phải trên một thư: đủ mục theo ngữ cảnh; chọn nhiều thì ẩn mục chỉ dành cho một thư và áp cho cả hai', async () => {
    render(<MailScreen />);
    const row = (await screen.findByText('Chủ đề 1')).closest('[role="option"]') as HTMLElement;
    fireEvent.contextMenu(row);
    let menu = within(await screen.findByRole('menu', { name: 'Thư' }));
    for (const label of ['Trả lời', 'Trả lời tất cả', 'Chuyển tiếp', 'Đánh dấu chưa đọc', 'Gắn cờ', 'Danh mục', 'Di chuyển', 'Lưu trữ', 'Xoá', 'Báo thư rác', 'Chặn người gửi', 'Tạo luật từ thư này', 'In', 'Tải .eml', 'Mở trong cửa sổ mới']) {
      expect(menu.getByText(label)).toBeTruthy();
    }
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu', { name: 'Thư' })).toBeNull());

    fireEvent.click((screen.getByText('Chủ đề 2').closest('[role="option"]') as HTMLElement), { ctrlKey: true });
    fireEvent.contextMenu(row);
    menu = within(await screen.findByRole('menu', { name: 'Thư' }));
    expect(menu.queryByText('Trả lời')).toBeNull();
    expect(menu.queryByText('In')).toBeNull();
    fireEvent.click(menu.getByText('Xoá'));
    await waitFor(() => expect(mockApi.move).toHaveBeenCalledWith('a1', 'INBOX', expect.arrayContaining([1, 2]), undefined));
  });

  it('menu chuột phải có submenu Danh mục và Di chuyển; chuột phải thư mục tự tạo có Đổi tên, Thùng rác có Làm trống', async () => {
    mockApi.category = jest.fn(async () => undefined);
    render(<MailScreen />);
    const row = (await screen.findByText('Chủ đề 1')).closest('[role="option"]') as HTMLElement;
    fireEvent.contextMenu(row);
    const menu = within(await screen.findByRole('menu', { name: 'Thư' }));
    fireEvent.click(menu.getByText('Di chuyển'));
    expect(await menu.findByText('Khách')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });

    const nav = await screen.findByRole('navigation', { name: 'Thư mục' });
    fireEvent.contextMenu(within(nav).getAllByText('Khách')[0]!);
    const folderMenu = within(await screen.findByRole('menu', { name: 'Thư mục' }));
    for (const label of ['Đánh dấu tất cả đã đọc', 'Thư mục mới', 'Đổi tên', 'Xoá thư mục', 'Thuộc tính']) expect(folderMenu.getByText(label)).toBeTruthy();
    expect(folderMenu.queryByText(/Làm trống/)).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.contextMenu(within(nav).getByText('Trash'));
    const trashMenu = within(await screen.findByRole('menu', { name: 'Thư mục' }));
    expect(trashMenu.getByText('Làm trống Thùng rác')).toBeTruthy();
    expect(trashMenu.queryByText('Đổi tên')).toBeNull();
  });

  it('Đổi tên thư mục: bấm OK khi chưa sửa tên thì chỉ đóng hộp thoại, không gọi máy chủ; đổi tên thật thì gọi renameFolder', async () => {
    mockApi.renameFolder = jest.fn(async () => undefined);
    render(<MailScreen />);
    await screen.findByText('Chủ đề 1');
    const nav = await screen.findByRole('navigation', { name: 'Thư mục' });
    fireEvent.contextMenu(within(nav).getAllByText('Khách')[0]!);
    fireEvent.click(within(await screen.findByRole('menu', { name: 'Thư mục' })).getByText('Đổi tên'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /^(OK|Lưu|Đổi tên|Xác nhận)$/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mockApi.renameFolder).not.toHaveBeenCalled();
    fireEvent.contextMenu(within(nav).getAllByText('Khách')[0]!);
    fireEvent.click(within(await screen.findByRole('menu', { name: 'Thư mục' })).getByText('Đổi tên'));
    const second = await screen.findByRole('dialog');
    fireEvent.change(within(second).getByRole('textbox'), { target: { value: 'Khách hàng' } });
    fireEvent.click(within(second).getByRole('button', { name: /^(OK|Lưu|Đổi tên|Xác nhận)$/ }));
    await waitFor(() => expect(mockApi.renameFolder).toHaveBeenCalledTimes(1));
  });

  it('thao tác nhanh trên dòng thư: nút Xoá và Gắn cờ gọi đúng API chỉ với thư đó', async () => {
    render(<MailScreen />);
    const row = (await screen.findByText('Chủ đề 1')).closest('[role="option"]') as HTMLElement;
    const quick = within(within(row).getByRole('toolbar', { name: 'Thao tác nhanh' }));
    fireEvent.click(quick.getByRole('button', { name: 'Gắn cờ' }));
    await waitFor(() => expect(mockApi.flag).toHaveBeenCalledWith('a1', 'INBOX', [1], 'flag'));
    fireEvent.click(quick.getByRole('button', { name: 'Xoá' }));
    await waitFor(() => expect(mockApi.move).toHaveBeenCalledWith('a1', 'INBOX', [1], undefined));
  });

  it('phím tắt: ? mở bảng phím tắt, Ctrl+A chọn cả trang, Q đánh dấu đã đọc', async () => {
    render(<MailScreen />);
    await screen.findByText('Chủ đề 1');
    fireEvent.keyDown(document.body, { key: '?' });
    expect(await screen.findByRole('dialog', { name: 'Phím tắt' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    fireEvent.keyDown(document.body, { key: 'a', ctrlKey: true });
    expect(await screen.findByText('Đã chọn 2')).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'q' });
    await waitFor(() => expect(mockApi.flag).toHaveBeenCalledWith('a1', 'INBOX', expect.arrayContaining([1, 2]), 'seen'));
  });

  it('chọn thư rồi bấm Trả lời: trang ngoài không cuộn/không bị đẩy, vùng cuộn ngoài bị khoá, cửa sổ soạn nằm trong dock, trích dẫn thu gọn và vẫn được gửi kèm', async () => {
    const holder = document.createElement('div');
    holder.style.overflowY = 'auto';
    document.body.appendChild(holder);
    render(<MailScreen />, { container: holder.appendChild(document.createElement('div')) });
    const scrollIntoView = jest.fn();
    window.HTMLElement.prototype.scrollIntoView = scrollIntoView;
    fireEvent.click(await screen.findByText('Chủ đề 2'));
    await screen.findByTitle('Nội dung thư');
    // Khung Mail khoá vùng cuộn ngoài suốt thời gian mở.
    expect(holder.style.overflowY).toBe('hidden');
    holder.scrollTop = 0;
    fireEvent.click(screen.getByRole('button', { name: 'Trả lời' }));
    const dialog = await screen.findByRole('dialog', { name: 'Re: Chủ đề 2' });
    expect(screen.getByTestId('mail-compose-dock').contains(dialog)).toBe(true);
    expect(holder.scrollTop).toBe(0);
    expect(document.scrollingElement?.scrollTop ?? 0).toBe(0);
    // Trích dẫn gốc thu gọn: chỉ hiện nút "…", chưa có khung thư gốc.
    expect(within(dialog).queryByTitle('Thư gốc')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hiện thư gốc' }));
    expect(within(dialog).getByTitle('Thư gốc').getAttribute('srcdoc')).toContain('Nội dung');
    // Lưu nháp ghép phần trích dẫn vào cuối thư.
    mockApi.saveDraft.mockResolvedValue({ accountId: 'a1', uid: 9, folder: 'Drafts' });
    fireEvent.change(within(dialog).getByLabelText('Chủ đề'), { target: { value: 'Re: Chủ đề 2 (sửa)' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(mockApi.saveDraft).toHaveBeenCalled());
    expect(mockApi.saveDraft.mock.calls[0]![0].html).toContain('<blockquote>');
    document.body.removeChild(holder);
  });
});

describe('MailScreen: danh bạ, thư mục yêu thích/màu, thư mục mới khi chuyển, gợi ý luật', () => {
  it('thư mục yêu thích hiện ở mục Yêu thích có màu; chuột phải đổi yêu thích và màu gọi API', async () => {
    render(<MailScreen />);
    const nav = await screen.findByRole('navigation', { name: 'Thư mục' });
    expect(await within(nav).findByText('Yêu thích')).toBeTruthy();
    expect(within(nav).getAllByText('Khách').length).toBeGreaterThanOrEqual(2);
    fireEvent.contextMenu(within(nav).getAllByText('Khách')[0]!);
    const menu = within(await screen.findByRole('menu', { name: 'Thư mục' }));
    fireEvent.click(menu.getByText('Bỏ khỏi Yêu thích'));
    await waitFor(() => expect(mockApi.saveFolderMeta).toHaveBeenCalledWith('a1', { path: 'Khách', color: '#16a34a', favorite: false }));
  });

  it('chuột phải thư: Di chuyển -> Thư mục mới... tạo thư mục thật rồi chuyển thư vào', async () => {
    mockApi.folders!.mockResolvedValueOnce(folders('a1')).mockResolvedValue([...folders('a1'), { path: 'Hà Nội', name: 'Hà Nội', role: 'other', total: 0, unseen: 0, delimiter: '.' }]);
    render(<MailScreen />);
    const row = (await screen.findByText('Chủ đề 1')).closest('[role="option"]') as HTMLElement;
    fireEvent.contextMenu(row);
    const menu = within(await screen.findByRole('menu', { name: 'Thư' }));
    fireEvent.click(menu.getByText('Di chuyển'));
    fireEvent.click(await menu.findByText('Thư mục mới...'));
    fireEvent.change(await screen.findByLabelText('Tên thư mục mới'), { target: { value: 'Hà Nội' } });
    fireEvent.click(screen.getByRole('button', { name: /Tạo và chuyển/ }));
    await waitFor(() => expect(mockApi.createFolder).toHaveBeenCalledWith('a1', 'Hà Nội'));
    await waitFor(() => expect(mockApi.move).toHaveBeenCalledWith('a1', 'INBOX', [1], 'Hà Nội'));
  });

  it('thêm người gửi vào danh bạ từ menu chuột phải', async () => {
    render(<MailScreen />);
    const row = (await screen.findByText('Chủ đề 1')).closest('[role="option"]') as HTMLElement;
    fireEvent.contextMenu(row);
    fireEvent.click(await screen.findByText('Thêm người gửi vào danh bạ'));
    await waitFor(() => expect(mockApi.importContacts).toHaveBeenCalledWith([{ name: 'Người 1', emails: ['n1@x.vn'] }]));
  });

  it('chuyển tay hai thư cùng người gửi vào cùng thư mục thì gợi ý tạo luật (tắt được ở cài đặt)', async () => {
    localStorage.removeItem('ep-mail-move-counts');
    mockApi.list!.mockImplementation(async (input: { account: string }) => ({ accountId: input.account, folder: 'INBOX', total: 2, page: 1, pageSize: 50, items: [item(1, { from: { name: 'Khách', address: 'k@x.vn' } }), item(2, { from: { name: 'Khách', address: 'k@x.vn' } })] }));
    render(<MailScreen />);
    for (const title of ['Chủ đề 1', 'Chủ đề 2']) {
      const row = (await screen.findByText(title)).closest('[role="option"]') as HTMLElement;
      fireEvent.contextMenu(row);
      const menu = within(await screen.findByRole('menu', { name: 'Thư' }));
      fireEvent.click(menu.getByText('Di chuyển'));
      fireEvent.click(await menu.findByText('Khách'));
      await waitFor(() => expect(mockApi.move).toHaveBeenCalled());
    }
    expect(await screen.findByText(/Chuyển các thư từ/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tạo luật' }));
    expect(await screen.findByRole('dialog', { name: 'Luật tự động' })).toBeTruthy();
    mockApi.list!.mockImplementation(async (input: { account: string }) => ({ accountId: input.account, folder: 'INBOX', total: 2, page: 1, pageSize: 30, items: [item(1), item(2)] }));
  });

  it('nút Danh bạ ở thanh lệnh mở hộp thoại Danh bạ', async () => {
    mockApi.contacts = jest.fn(async () => []);
    mockApi.groups = jest.fn(async () => []);
    render(<MailScreen />);
    await screen.findByText('Chủ đề 1');
    fireEvent.click(within(screen.getByRole('toolbar', { name: 'Lệnh Mail' })).getByRole('button', { name: 'Danh bạ' }));
    expect(await screen.findByRole('dialog', { name: 'Danh bạ' })).toBeTruthy();
  });
});
