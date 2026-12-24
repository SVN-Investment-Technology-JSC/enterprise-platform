/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SettingsDialog } from './staff-contact';

jest.mock('qrcode', () => ({ __esModule: true, default: { toDataURL: () => Promise.resolve('data:image/png;base64,AA') } }));
// SearchableSelect (shared-ui) thay bằng <select> thật để chọn theo nhãn.
jest.mock('@enterprise-platform/shared-ui', () => ({
  toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }),
  SearchableSelect: ({ options, value, onChange }: { options: { value: string; label: string }[]; value?: string; onChange?: (v: string) => void }) => (
    <select value={value} onChange={(e) => onChange?.(e.target.value)}>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  ),
}));
jest.mock('./message-settings', () => ({ MessageSettingsSection: () => null }));
jest.mock('./work/work-settings', () => ({ WorkSettingsSection: () => null }));
jest.mock('./meetings/staff-call-settings', () => ({ StaffCallSettingsSection: () => null }));
jest.mock('./group-w3-sections', () => ({ InviteGroupSettingsBox: () => null }));
jest.mock('./connect-api', () => ({ staffApi: { settings: jest.fn(), saveSettings: jest.fn(), companyLink: jest.fn() } }));
const { staffApi } = require('./connect-api') as { staffApi: Record<string, jest.Mock> };

const caps = { enabled: true, canChat: true, canView: true, canManage: true, canInvite: true, canManageGroups: true, canViewAll: true, canMessageAnyCustomer: false, canManageSharedInbox: true, canConfigure: true, canSendZalo: false, canCall: false, portalOrigin: 'https://connect.svndts.com', app: { name: 'SVN ERP', iosUrl: null, androidUrl: null, androidPackage: null }, tenantName: 'SAVINA' } as never;
const settings = { defaultShareLevel: 'private', ownersMayChangeShare: true, allowGroupDm: true, notifyOwnerOnDm: true, customerPushPreview: true, zaloNoticeDailyMax: 200, welcomeEnabled: false, welcomeMessage: '', customerAutoDeleteAllowed: true, customerExportAllowed: true };

describe('Cài đặt Khách hàng › "Hạn link mời"', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    staffApi.companyLink.mockResolvedValue({ path: '/savina/chung/abc', shortCode: null, createdAt: '' });
  });

  it('mặc định "Không hết hạn" (máy chủ cũ không trả trường này cũng vậy); chọn 7 ngày thì lưu inviteExpiryHours 168, chọn lại "Không hết hạn" thì lưu null; không còn dấu (?)', async () => {
    staffApi.settings.mockResolvedValue(settings);
    staffApi.saveSettings.mockImplementation((patch: object) => Promise.resolve({ ...settings, ...patch }));
    render(<SettingsDialog caps={caps} onClose={jest.fn()} />);
    const label = await screen.findByText('Hạn link mời');
    const select = within(label.closest('label') as HTMLElement).getByRole('combobox') as HTMLSelectElement;
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Không hết hạn', '48 giờ', '7 ngày', '30 ngày']);
    expect(select.value).toBe('none');
    fireEvent.change(select, { target: { value: '168' } });
    await waitFor(() => expect(staffApi.saveSettings).toHaveBeenCalledWith({ inviteExpiryHours: 168 }));
    await waitFor(() => expect(select.value).toBe('168'));
    fireEvent.change(select, { target: { value: 'none' } });
    await waitFor(() => expect(staffApi.saveSettings).toHaveBeenLastCalledWith({ inviteExpiryHours: null }));
    await waitFor(() => expect(select.value).toBe('none'));
    expect(document.querySelector('[role="img"][title]')).toBeNull();
  });

  it('công ty đã đặt 48 giờ thì ô hiện 48 giờ', async () => {
    staffApi.settings.mockResolvedValue({ ...settings, inviteExpiryHours: 48 });
    render(<SettingsDialog caps={caps} onClose={jest.fn()} />);
    const label = await screen.findByText('Hạn link mời');
    expect((within(label.closest('label') as HTMLElement).getByRole('combobox') as HTMLSelectElement).value).toBe('48');
  });
});
