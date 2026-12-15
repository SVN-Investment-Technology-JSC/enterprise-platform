/** @jest-environment jsdom */
import type { MailAccountInfo } from '@enterprise-platform/contracts-mail';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MailNotifyPanel } from './mail-notify-panel';

const account = { id: 'a1', email: 'an@congty.vn', username: 'an', displayName: 'An', signature: '', color: '#2563eb', isDefault: true, sortOrder: 0, notify: true, customServer: false, status: 'ok', lastError: '', lastCheckedAt: null } as MailAccountInfo;

const mockPrefs = { current: [] as { module: string; category: string; feedEnabled: boolean; toastEnabled: boolean; priority: string }[] };
const mockSetPreferences = jest.fn(async (list: unknown[]) => list);

jest.mock('@enterprise-platform/shared-ui', () => {
  const actual = jest.requireActual('@enterprise-platform/shared-ui');
  return {
    ...actual,
    BrowserNotificationClient: class {
      preferences = async () => mockPrefs.current;
      setPreferences = (list: unknown[]) => mockSetPreferences(list);
    },
    SearchableSelect: ({ options, value, onChange }: { options: { value: string; label: string }[]; value: string; onChange: (v: string) => void }) =>
      jest.requireActual('react').createElement('select', { 'aria-label': 'Chế độ báo', value, onChange: (event: { target: { value: string } }) => onChange(event.target.value) }, options.map((o) => jest.requireActual('react').createElement('option', { key: o.value, value: o.value }, o.label))),
    toast: { error: jest.fn(), success: jest.fn(), info: jest.fn() },
  };
});

const mockApi: Record<string, jest.Mock> = {
  notifySettings: jest.fn(async () => ({ mode: 'all' })),
  saveNotifySettings: jest.fn(async (_id: string, mode: string) => ({ mode })),
  saveProfile: jest.fn(async () => account),
};
jest.mock('./mail-api', () => ({ mailApi: new Proxy({}, { get: (_t, key: string) => (mockApi as Record<string, unknown>)[key] }), MAIL_BASE: '/x' }));

beforeEach(() => {
  jest.clearAllMocks();
  mockPrefs.current = [];
});

describe('Cài đặt Mail: thông báo thư mới', () => {
  it('công tắc tổng ghi vào tuỳ chọn thông báo chung (phân hệ mail, cả dòng cả phân hệ và dòng riêng của loại)', async () => {
    render(<MailNotifyPanel accounts={[account]} onChanged={() => undefined} />);
    const box = (await screen.findByLabelText(/Thông báo thư mới/, { selector: 'input' })) as HTMLInputElement;
    await waitFor(() => expect(box.checked).toBe(true));
    fireEvent.click(box);
    await waitFor(() => expect(mockSetPreferences).toHaveBeenCalled());
    expect(mockSetPreferences.mock.calls[0]![0]).toEqual([
      { module: 'mail', category: '*', priority: 'informational', feedEnabled: false, toastEnabled: false },
      { module: 'mail', category: 'mail', priority: 'informational', feedEnabled: false, toastEnabled: false },
    ]);
  });

  it('đã tắt từ nơi khác (web, điện thoại, trợ lý) thì hiện tắt và khoá phần từng hộp thư', async () => {
    mockPrefs.current = [{ module: 'mail', category: '*', priority: 'informational', feedEnabled: false, toastEnabled: false }];
    render(<MailNotifyPanel accounts={[account]} onChanged={() => undefined} />);
    const box = (await screen.findByLabelText(/Thông báo thư mới/, { selector: 'input' })) as HTMLInputElement;
    await waitFor(() => expect(box.checked).toBe(false));
    const own = screen.getByRole('checkbox', { name: /an@congty.vn/ }) as HTMLInputElement;
    expect(own.disabled).toBe(true);
  });

  it('chế độ chỉ thư quan trọng của từng hộp thư lưu qua API của Mail', async () => {
    render(<MailNotifyPanel accounts={[account]} onChanged={() => undefined} />);
    await waitFor(() => expect(mockApi.notifySettings).toHaveBeenCalledWith('a1'));
    fireEvent.change(await screen.findByLabelText('Chế độ báo'), { target: { value: 'important' } });
    await waitFor(() => expect(mockApi.saveNotifySettings).toHaveBeenCalledWith('a1', 'important'));
  });

  it('tắt báo thư của một hộp thư gọi saveProfile', async () => {
    const onChanged = jest.fn();
    render(<MailNotifyPanel accounts={[account]} onChanged={onChanged} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /an@congty.vn/ }));
    await waitFor(() => expect(mockApi.saveProfile).toHaveBeenCalledWith('a1', { notify: false }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });
});
