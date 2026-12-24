/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RecoveryEmailEditor } from './recovery-email-editor';

const mockAuthFetch = jest.fn();

jest.mock('@enterprise-platform/shared-ui', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
  AppIcon: ({ fallback: Fallback }: { fallback: () => null }) => <Fallback />,
}));

const reply = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

const EMPTY = { email: null, verified: false, verifiedAt: null, pendingEmail: null, pendingRequestId: null, expiresInSeconds: null, resendAfterSeconds: null };
const VERIFIED = { ...EMPTY, email: 'an.nguyen@gmail.com', verified: true, verifiedAt: '2026-12-24T03:00:00.000Z' };
const REQUEST_ID = '11111111-1111-4111-8111-111111111111';

type Route = (init: { method?: string; body?: string } | undefined) => ReturnType<typeof reply>;

function serve(routes: Record<string, Route | Route[]>) {
  const queues = Object.fromEntries(Object.entries(routes).map(([key, value]) => [key, Array.isArray(value) ? [...value] : value]));
  mockAuthFetch.mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    const route = queues[key];
    if (!route) throw new Error(`Không có route giả cho ${key}`);
    const handler = Array.isArray(route) ? (route.length > 1 ? route.shift() : route[0]) : route;
    return (handler as Route)(init);
  });
}

const calls = () =>
  mockAuthFetch.mock.calls.map(([url, init]) => ({
    request: `${(init as RequestInit | undefined)?.method ?? 'GET'} ${String(url)}`,
    body: (init as RequestInit | undefined)?.body ? JSON.parse(String((init as RequestInit).body)) : undefined,
  }));

describe('RecoveryEmailEditor', () => {
  beforeEach(() => mockAuthFetch.mockReset());

  it('chưa có email cá nhân: nhập email → gửi mã → nhập mã → hiện "Đã xác nhận"', async () => {
    serve({
      'GET /api/platform/v1/me/recovery-email': [() => reply(EMPTY), () => reply(VERIFIED)],
      'PUT /api/platform/v1/me/recovery-email': () => reply({ requestId: REQUEST_ID, maskedEmail: 'an***@gmail.com', expiresInSeconds: 600, resendAfterSeconds: 60 }),
      'POST /api/platform/v1/me/recovery-email/verify': () => reply({ email: 'an.nguyen@gmail.com', verified: true, verifiedAt: '2026-12-24T03:00:00.000Z' }),
    });
    render(<RecoveryEmailEditor />);
    expect(await screen.findByText('Chưa có')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Email cá nhân' }), { target: { value: ' An.Nguyen@Gmail.com ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi mã' }));
    expect((await screen.findByRole('status')).textContent).toBe('Đã gửi mã tới an***@gmail.com.');
    expect(screen.getByRole('button', { name: 'Gửi lại (60s)' }).hasAttribute('disabled')).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Mã xác nhận' }), { target: { value: '12 34 56' } });
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
    expect(await screen.findByText('Đã xác nhận')).toBeTruthy();
    expect(screen.getByText('an.nguyen@gmail.com')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Đã xác nhận email cá nhân.');
    expect(calls().filter((call) => call.request !== 'GET /api/platform/v1/me/recovery-email')).toEqual([
      { request: 'PUT /api/platform/v1/me/recovery-email', body: { email: 'an.nguyen@gmail.com' } },
      { request: 'POST /api/platform/v1/me/recovery-email/verify', body: { requestId: REQUEST_ID, code: '123456' } },
    ]);
  });

  it('mã sai: hiện đúng câu của máy chủ, vẫn ở ô nhập mã', async () => {
    serve({
      'GET /api/platform/v1/me/recovery-email': () => reply({ ...EMPTY, pendingEmail: 'b@gmail.com', pendingRequestId: REQUEST_ID, expiresInSeconds: 500, resendAfterSeconds: 0 }),
      'POST /api/platform/v1/me/recovery-email/verify': () => reply({ code: 'CODE_INVALID', message: 'Mã không đúng hoặc đã hết hạn.' }, 400),
    });
    render(<RecoveryEmailEditor />);
    // Mở lại trang khi mã còn hạn: nhập tiếp mã của email đang chờ.
    expect(await screen.findByText('b@gmail.com')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Gửi lại' }).hasAttribute('disabled')).toBe(false);
    fireEvent.change(screen.getByRole('textbox', { name: 'Mã xác nhận' }), { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Mã không đúng hoặc đã hết hạn.');
    expect(screen.getByRole('textbox', { name: 'Mã xác nhận' })).toBeTruthy();
  });

  it('đã xác nhận: Đổi email mở ô nhập, Xoá gọi DELETE rồi về "Chưa có"; chưa cấu hình email thì báo lỗi của máy chủ', async () => {
    serve({
      'GET /api/platform/v1/me/recovery-email': [() => reply(VERIFIED), () => reply(EMPTY)],
      'PUT /api/platform/v1/me/recovery-email': () => reply({ code: 'MAIL_NOT_CONFIGURED', message: 'Hệ thống chưa cấu hình email.' }, 409),
      'DELETE /api/platform/v1/me/recovery-email': () => reply(undefined, 204),
    });
    render(<RecoveryEmailEditor />);
    expect(await screen.findByText('Đã xác nhận')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Đổi email' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Email cá nhân' }), { target: { value: 'moi@gmail.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi mã' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Hệ thống chưa cấu hình email.');
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Xoá' }));
    await waitFor(() => expect(screen.getByText('Chưa có')).toBeTruthy());
    expect(calls().some((call) => call.request === 'DELETE /api/platform/v1/me/recovery-email')).toBe(true);
  });
});
