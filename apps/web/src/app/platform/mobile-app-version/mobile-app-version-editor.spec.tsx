/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { defaultMobileAppVersionConfig, type MobileAppVersionAdminResponse } from '@enterprise-platform/contracts-identity';
import { MobileAppVersionEditor } from './mobile-app-version-editor';

const mockAuthFetch = jest.fn();

jest.mock('@enterprise-platform/shared-ui', () => ({
  Popconfirm: ({ children, onConfirm }: { children: React.ReactElement; onConfirm: () => void }) => <span onClick={onConfirm}>{children}</span>,
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

const reply = (body: unknown, ok = true) => ({ ok, json: async () => body });

function admin(overrides: Partial<MobileAppVersionAdminResponse> = {}): MobileAppVersionAdminResponse {
  return {
    ...defaultMobileAppVersionConfig(),
    updatedAt: null,
    playCredentials: { configured: false, clientEmail: null, encryptionReady: true },
    detectStatus: {},
    pushRuns: [],
    ...overrides,
  };
}

async function mount(initial = admin()) {
  let current = initial;
  mockAuthFetch.mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
    if (url.endsWith('/store-lookup')) {
      return reply({ platform: 'ios', version: '1.4.1', build: null, storeUrl: 'https://apps.apple.com/vn/app/svn-erp/id6833822060', releaseNotes: 'Sửa lỗi', releasedAt: null });
    }
    if (url.endsWith('/push')) {
      return reply({ created: true, run: { id: 'r1', platform: 'ios', version: '1.4.0', build: null, source: 'manual', status: 'pending', createdAt: '2026-12-16T00:00:00Z', completedAt: null, tenantsDone: 0, devicesSent: 0, devicesFailed: 0, devicesRemoved: 0, lastError: null } });
    }
    if (init?.method === 'PUT') {
      const body = JSON.parse(init.body ?? '{}') as MobileAppVersionAdminResponse;
      current = { ...current, android: { ...current.android, ...body.android }, ios: { ...current.ios, ...body.ios }, settings: { ...current.settings, ...body.settings } };
      return reply(current);
    }
    return reply(current);
  });
  render(<MobileAppVersionEditor />);
  await screen.findByRole('heading', { name: 'Phiên bản ứng dụng di động' });
}

describe('MobileAppVersionEditor', () => {
  beforeEach(() => mockAuthFetch.mockReset());

  it('hiện hai khối Android/iOS, khối Tự động, Google Play; chưa sửa thì không lưu được', async () => {
    await mount();
    expect(screen.getByRole('region', { name: 'Android' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'iOS' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Tự động' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Google Play' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('nhập phiên bản + build (chỉ nhận chữ số) rồi lưu gửi đúng dạng số', async () => {
    await mount();
    fireEvent.change(screen.getByLabelText('Android: phiên bản mới nhất'), { target: { value: '1.4.1' } });
    fireEvent.change(screen.getByLabelText('Android: build mới nhất'), { target: { value: '3a2' } });
    expect((screen.getByLabelText('Android: build mới nhất') as HTMLInputElement).value).toBe('32');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Đã lưu'));
    const put = mockAuthFetch.mock.calls.find((call) => (call[1] as { method?: string } | undefined)?.method === 'PUT');
    const body = JSON.parse((put?.[1] as { body: string }).body);
    expect(body.android).toMatchObject({ latestVersion: '1.4.1', latestBuild: 32, minVersion: null, snoozeHours: 24 });
  });

  it('"Lấy từ store" điền form (không tự lưu)', async () => {
    await mount();
    fireEvent.click(screen.getAllByRole('button', { name: /Lấy từ store/ })[1]!);
    await waitFor(() => expect((screen.getByLabelText('iOS: phiên bản mới nhất') as HTMLInputElement).value).toBe('1.4.1'));
    expect((screen.getByLabelText('iOS: ghi chú phát hành') as HTMLTextAreaElement).value).toBe('Sửa lỗi');
    expect(mockAuthFetch.mock.calls.some((call) => (call[1] as { method?: string } | undefined)?.method === 'PUT')).toBe(false);
    expect((screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('"Gửi thông báo ngay" chỉ bật khi đã lưu phiên bản; gửi đúng nền tảng', async () => {
    await mount(admin({ ios: { ...defaultMobileAppVersionConfig().ios, latestVersion: '1.4.0' } }));
    const [androidPush, iosPush] = screen.getAllByRole('button', { name: /Gửi thông báo ngay/ }) as HTMLButtonElement[];
    expect(androidPush!.disabled).toBe(true);
    expect(iosPush!.disabled).toBe(false);
    fireEvent.click(iosPush!);
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Đã xếp lượt gửi'));
    const push = mockAuthFetch.mock.calls.find((call) => String(call[0]).endsWith('/push'));
    expect(JSON.parse((push?.[1] as { body: string }).body)).toEqual({ platform: 'ios' });
  });

  it('máy chủ chưa có khoá mã hoá: báo rõ, không cho lưu service account', async () => {
    await mount(admin({ playCredentials: { configured: false, clientEmail: null, encryptionReady: false } }));
    expect(screen.getByRole('note').textContent).toContain('MOBILE_APP_SECRET_KEY');
    fireEvent.change(screen.getByLabelText('JSON service account Google Play'), { target: { value: '{"type":"service_account"}' } });
    expect((screen.getByRole('button', { name: 'Lưu service account' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
