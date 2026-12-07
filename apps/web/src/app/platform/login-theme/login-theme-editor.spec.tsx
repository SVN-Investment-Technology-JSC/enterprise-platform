/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LoginThemeEditor } from './login-theme-editor';

const mockAuthFetch = jest.fn();

jest.mock('next/navigation', () => ({ useRouter: () => ({ replace: jest.fn(), refresh: jest.fn() }) }));
jest.mock('../../_components/session-recovery', () => ({ SessionRecovery: () => null }));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ColorPicker: ({ value, onChange, 'aria-label': label }: { value: string; onChange: (next: string) => void; 'aria-label': string }) => (
    <input aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} />
  ),
  Popconfirm: ({ children, onConfirm }: { children: React.ReactElement<{ onClick?: () => void }>; onConfirm: () => void }) => <span onClick={onConfirm}>{children}</span>,
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
  useBrandSlot: () => ({ item: undefined, hasCustom: false, loaded: true }),
  DesktopAssistantLoginInvite: () => null,
  OpenInAppPrompt: () => null,
}));

const reply = (body: unknown, ok = true) => ({ ok, json: async () => body });

async function mount(overrides: Record<string, string> = {}) {
  mockAuthFetch.mockImplementation(async (_url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'PUT') return reply({ overrides: (JSON.parse(init.body ?? '{}') as { overrides: Record<string, string> }).overrides });
    return reply({ overrides });
  });
  render(<LoginThemeEditor />);
  await screen.findByRole('heading', { name: 'Giao diện đăng nhập' });
}

describe('LoginThemeEditor', () => {
  beforeEach(() => mockAuthFetch.mockReset());

  it('tải cấu hình, có xem trước trang đăng nhập thật và đủ ba nhóm mục', async () => {
    await mount();
    expect(screen.getByRole('region', { name: 'Xem trước' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Màu sắc' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Chữ hiển thị' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Khối hiển thị và kích thước' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Lưu giao diện' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('đổi chữ thì xem trước đổi theo, lưu gửi đúng phần đã đổi', async () => {
    await mount();
    fireEvent.change(screen.getByLabelText('Tiêu đề thẻ đăng nhập'), { target: { value: 'Chào Acme' } });
    expect(screen.getAllByText('Chào Acme').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu giao diện' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Đã lưu'));
    const put = mockAuthFetch.mock.calls.find((call) => (call[1] as { method?: string } | undefined)?.method === 'PUT');
    expect(JSON.parse((put?.[1] as { body: string }).body)).toEqual({ overrides: { titleText: 'Chào Acme' } });
  });

  it('bảng màu mẫu đổi tông nền, nút và icon cùng lúc', async () => {
    await mount();
    fireEvent.click(screen.getByRole('button', { name: /Tím/ }));
    expect((screen.getByLabelText('Nút đăng nhập: màu cuối') as HTMLInputElement).value).not.toBe('#1d4ed8');
    expect((screen.getByRole('button', { name: 'Lưu giao diện' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('chữ khó đọc thì báo lỗi và không cho lưu', async () => {
    await mount();
    fireEvent.change(screen.getByLabelText('Màu chữ tiêu đề'), { target: { value: '#f0f0f0' } });
    expect(screen.getByRole('alert').textContent).toContain('chưa lưu được');
    expect((screen.getByRole('button', { name: 'Lưu giao diện' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('khôi phục mặc định gửi cấu hình rỗng', async () => {
    await mount({ eyebrow: 'ĐĂNG NHẬP ACME' });
    fireEvent.click(screen.getByRole('button', { name: /Khôi phục mặc định/ }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Đã khôi phục'));
    const put = mockAuthFetch.mock.calls.find((call) => (call[1] as { method?: string } | undefined)?.method === 'PUT');
    expect(JSON.parse((put?.[1] as { body: string }).body)).toEqual({ overrides: {} });
  });
});
