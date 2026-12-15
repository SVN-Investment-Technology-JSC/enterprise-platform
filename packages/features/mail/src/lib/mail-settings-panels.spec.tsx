/** @jest-environment jsdom */
import type { MailAccountInfo } from '@enterprise-platform/contracts-mail';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { GroupsPanel, RulesPanel, ScheduledPanel, SignaturesPanel, VacationPanel } from './mail-settings-panels';

const account = { id: 'a1', email: 'an@congty.vn', username: 'an', displayName: 'An', signature: '', color: '#2563eb', isDefault: true, sortOrder: 0, notify: true, customServer: false, status: 'ok', lastError: '', lastCheckedAt: null } as MailAccountInfo;

const mockApi: Record<string, jest.Mock> = {
  signatures: jest.fn(async () => []),
  saveSignature: jest.fn(async () => undefined),
  rules: jest.fn(async () => []),
  saveRule: jest.fn(async () => undefined),
  runRules: jest.fn(async () => ({ checked: 12, matched: 3 })),
  vacation: jest.fn(async () => ({ enabled: false, subject: '', body: '', from: null, until: null })),
  saveVacation: jest.fn(async (_id: string, value: unknown) => value),
  groups: jest.fn(async () => []),
  saveGroup: jest.fn(async () => undefined),
  scheduled: jest.fn(async () => [{ id: 's1', accountId: 'a1', sendAt: '2026-12-20T01:00:00.000Z', subject: 'Báo giá', to: ['kh@x.vn'], status: 'pending', lastError: '' }]),
  cancelScheduled: jest.fn(async () => undefined),
};

jest.mock('./mail-api', () => ({ mailApi: new Proxy({}, { get: (_t, key: string) => (mockApi as Record<string, unknown>)[key] }), MAIL_BASE: '/x' }));

beforeEach(() => jest.clearAllMocks());

describe('cài đặt Mail: chữ ký, luật, trả lời tự động, nhóm, hẹn giờ', () => {
  it('thêm chữ ký đặt mặc định cho thư mới và trả lời khi là chữ ký đầu tiên', async () => {
    render(<SignaturesPanel account={account} />);
    fireEvent.click(await screen.findByRole('button', { name: /Thêm chữ ký/ }));
    fireEvent.change(screen.getByLabelText('Tên chữ ký'), { target: { value: 'Chính thức' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu chữ ký' }));
    await waitFor(() => expect(mockApi.saveSignature).toHaveBeenCalledWith('a1', expect.objectContaining({ name: 'Chính thức', defaultNew: true, defaultReply: true })));
  });

  it('tạo luật từ điều kiện và hành động, rồi chạy luật trên thư hiện có', async () => {
    mockApi.rules!.mockResolvedValue([{ id: 'r1', accountId: 'a1', name: 'Khách', enabled: true, conditions: { from: 'kh.vn' }, actions: { category: 2 }, stopProcessing: false, sortOrder: 0 }]);
    render(<RulesPanel account={account} folders={[]} />);
    expect(await screen.findByText('Khách')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Chạy luật trên thư hiện có/ }));
    await waitFor(() => expect(mockApi.runRules).toHaveBeenCalledWith('a1', 'INBOX'));
    fireEvent.click(screen.getByRole('button', { name: /Thêm luật/ }));
    fireEvent.change(screen.getByLabelText('Tên luật'), { target: { value: 'Hoá đơn' } });
    const from = screen.getByText('Người gửi chứa').closest('label')!.querySelector('input')!;
    fireEvent.change(from, { target: { value: 'ketoan@' } });
    fireEvent.click(screen.getByLabelText(/Gắn cờ/));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu luật' }));
    await waitFor(() => expect(mockApi.saveRule).toHaveBeenCalledWith('a1', expect.objectContaining({ name: 'Hoá đơn', conditions: { from: 'ketoan@' }, actions: { flag: true }, enabled: true })));
  });

  it('trả lời tự động ghi rõ giới hạn chỉ gửi khi ERP quét và lưu đúng nội dung', async () => {
    render(<VacationPanel account={account} />);
    expect(await screen.findByText(/chỉ gửi khi hệ thống quét thư mới/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Bật trả lời tự động/));
    fireEvent.change(screen.getByLabelText('Nội dung'), { target: { value: 'Tôi nghỉ phép.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(mockApi.saveVacation).toHaveBeenCalledWith('a1', expect.objectContaining({ enabled: true, body: 'Tôi nghỉ phép.' })));
  });

  it('nhóm người nhận tách địa chỉ; thư hẹn giờ liệt kê và huỷ được', async () => {
    const { unmount } = render(<GroupsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: /Thêm nhóm/ }));
    fireEvent.change(screen.getByLabelText('Tên nhóm'), { target: { value: 'Phòng KD' } });
    fireEvent.change(screen.getByLabelText(/Địa chỉ/), { target: { value: 'a@x.vn, b@x.vn; c@x.vn' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nhóm' }));
    await waitFor(() => expect(mockApi.saveGroup).toHaveBeenCalledWith({ name: 'Phòng KD', addresses: ['a@x.vn', 'b@x.vn', 'c@x.vn'] }));
    unmount();
    render(<ScheduledPanel />);
    const item = await screen.findByText(/Báo giá → kh@x.vn/);
    expect(item).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Xoá Báo giá/ }));
    const confirm = await screen.findByRole('button', { name: /^Xoá$/ });
    fireEvent.click(within(confirm.parentElement as HTMLElement).getByRole('button', { name: /^Xoá$/ }));
    await waitFor(() => expect(mockApi.cancelScheduled).toHaveBeenCalledWith('s1'));
  });
});
