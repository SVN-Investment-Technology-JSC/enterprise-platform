/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StaffGroupLinks } from './staff-group-manage';

// SearchableSelect (shared-ui) không có role combobox/option gốc; thay bằng <select> thật để test đổi được lựa chọn.
jest.mock('@enterprise-platform/shared-ui', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
  SearchableSelect: ({ options, value, disabled, onChange }: { options: { value: string; label: string; disabled?: boolean }[]; value?: string; disabled?: boolean; onChange?: (v: string) => void }) => (
    <select value={value} disabled={disabled} onChange={(e) => onChange?.(e.target.value)}>
      {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
    </select>
  ),
}));
jest.mock('./connect-api', () => ({ staffApi: { invitations: jest.fn(), createInvitation: jest.fn(), revokeInvitation: jest.fn(), customers: jest.fn() } }));
const { staffApi } = require('./connect-api') as { staffApi: Record<string, jest.Mock> };

// SearchableSelect không mang nhãn gốc; tìm ô chọn theo một lựa chọn có trong nó.
const comboWith = (optionText: string): HTMLSelectElement =>
  screen.getAllByRole('combobox').find((c) => Array.from(c.querySelectorAll('option')).some((o) => o.textContent === optionText)) as HTMLSelectElement;

const link = (over: Record<string, unknown> = {}) => ({
  id: 'inv-1', kind: 'group', label: 'Link tham gia nhóm', codeHint: 'a1b2', assignedUserId: null, groupConversationId: 'g1', expiresAt: '2026-12-30T01:00:00.000Z', maxUses: null, usedCount: 2,
  revokedAt: null, createdAt: '', inviteeName: null, inviteePhone: null, shared: false, state: 'active', ...over,
});

describe('Link tham gia nhóm khách (lưu ở máy chủ qua API lời mời)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Object.assign(navigator, { clipboard: { writeText: jest.fn().mockResolvedValue(undefined) } });
  });

  it('chỉ liệt kê link CÒN HIỆU LỰC của đúng nhóm này', async () => {
    staffApi.invitations.mockResolvedValue([link(), link({ id: 'inv-2', codeHint: 'zzzz', groupConversationId: 'g2' }), link({ id: 'inv-3', codeHint: 'old1', state: 'revoked' }), link({ id: 'inv-4', kind: 'tenant', codeHint: 'tttt' })]);
    render(<StaffGroupLinks conversationId="g1" caps={{ portalOrigin: 'https://connect.svndts.com' }} />);
    const list = await screen.findByRole('list', { name: 'Link còn hiệu lực' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(within(list).getByText(/…a1b2/).textContent).toMatch(/2 lượt dùng/);
  });

  it('tạo link (chọn thời hạn): gọi API lời mời loại nhóm, hiện và sao chép link đầy đủ; thu hồi cần xác nhận', async () => {
    staffApi.invitations.mockResolvedValueOnce([]).mockResolvedValue([link({ id: 'inv-9', codeHint: 'new9' })]);
    staffApi.createInvitation.mockResolvedValue({ invitation: link({ id: 'inv-9', codeHint: 'new9' }), code: 'xxxxnew9', path: '/savina/nhom/xxxxnew9' });
    staffApi.revokeInvitation.mockResolvedValue(undefined);
    render(<StaffGroupLinks conversationId="g1" caps={{ portalOrigin: 'https://connect.svndts.com' }} />);
    expect(await screen.findByText('Chưa có link nào còn hiệu lực.')).toBeTruthy();
    fireEvent.change(comboWith('30 ngày'), { target: { value: '720' } });
    fireEvent.click(screen.getByRole('button', { name: /Tạo link tham gia/ }));
    await waitFor(() => expect(staffApi.createInvitation).toHaveBeenCalledWith({ kind: 'group', groupConversationId: 'g1', expiresInHours: 720, maxUses: null, label: 'Link tham gia nhóm' }));
    expect(((await screen.findByLabelText('Link tham gia nhóm vừa tạo')) as HTMLInputElement).value).toBe('connect.svndts.com/savina/nhom/xxxxnew9');
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('https://connect.svndts.com/savina/nhom/xxxxnew9');
    const row = await screen.findByText(/…new9/);
    expect(row.textContent).toMatch(/vừa tạo/);
    fireEvent.click(screen.getByRole('button', { name: 'Thu hồi' }));
    const dialog = await screen.findByRole('dialog');
    expect(staffApi.revokeInvitation).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thu hồi' }));
    await waitFor(() => expect(staffApi.revokeInvitation).toHaveBeenCalledWith('inv-9'));
    await waitFor(() => expect(screen.queryByLabelText('Link tham gia nhóm vừa tạo')).toBeNull());
  });

  it('lỗi tạo link (không có quyền) hiện tiếng Việt', async () => {
    staffApi.invitations.mockResolvedValue([]);
    staffApi.createInvitation.mockRejectedValue(new Error('Không tìm thấy nhóm.'));
    render(<StaffGroupLinks conversationId="g1" caps={{ portalOrigin: null }} />);
    fireEvent.click(await screen.findByRole('button', { name: /Tạo link tham gia/ }));
    expect((await screen.findByRole('alert')).textContent).toBe('Không tìm thấy nhóm.');
  });
});
