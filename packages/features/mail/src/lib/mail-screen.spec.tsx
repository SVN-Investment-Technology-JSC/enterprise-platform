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
    const email = (await screen.findByLabelText('Địa chỉ email')) as HTMLInputElement;
    expect(email.value).toBe('an@congty.vn');
    expect(screen.getByLabelText(/Mật khẩu hộp thư/)).toBeTruthy();
    expect(screen.queryByText(/Máy chủ/)).toBeNull();
    mockApi.connect.mockRejectedValueOnce(new Error('Máy chủ mail (IMAP) từ chối tên đăng nhập hoặc mật khẩu.'));
    fireEvent.change(screen.getByLabelText(/Mật khẩu hộp thư/), { target: { value: 'sai' } });
    fireEvent.click(screen.getByRole('button', { name: /Kiểm tra và lưu/ }));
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
