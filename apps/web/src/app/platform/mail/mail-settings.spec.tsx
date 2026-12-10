/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { MailSettings } from './mail-settings';

const mockAuthFetch = jest.fn();

jest.mock('@enterprise-platform/shared-ui', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

const reply = (body: unknown, ok = true) => ({ ok, json: async () => body });

const CONFIGURED = {
  configured: true,
  host: 'smtp.gmail.com',
  port: 587,
  secure: false,
  from: 'SVN ERP <no-reply@svn.vn>',
  authenticated: true,
};

function serve(test: (body: unknown) => ReturnType<typeof reply>) {
  mockAuthFetch.mockImplementation(async (_url: string, init?: { method?: string; body?: string }) =>
    init?.method === 'POST' ? test(JSON.parse(init.body ?? '{}')) : reply(CONFIGURED),
  );
}

describe('MailSettings', () => {
  beforeEach(() => mockAuthFetch.mockReset());

  it('hiện cấu hình SMTP đang chạy', async () => {
    serve(() => reply({ messageId: '' }));
    render(<MailSettings />);
    expect(await screen.findByText('Đã cấu hình')).toBeTruthy();
    expect(screen.getByText('smtp.gmail.com:587')).toBeTruthy();
    expect(screen.getByText('STARTTLS')).toBeTruthy();
    expect(screen.getByText('SVN ERP <no-reply@svn.vn>')).toBeTruthy();
    expect(mockAuthFetch.mock.calls[0]?.[0]).toBe('/api/platform/v1/mail');
  });

  it('chưa cấu hình: khoá ô và nút gửi thư thử', async () => {
    mockAuthFetch.mockResolvedValue(reply({ configured: false }));
    render(<MailSettings />);
    expect(await screen.findByText('Chưa cấu hình')).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Địa chỉ nhận' }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Gửi thư thử' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('gửi thư thử tới địa chỉ đã nhập rồi báo đã gửi', async () => {
    serve(() => reply({ messageId: '<m1@svn.vn>' }));
    render(<MailSettings />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Địa chỉ nhận' }), { target: { value: ' ke.toan@svn.vn ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi thư thử' }));
    expect((await screen.findByRole('status')).textContent).toContain('Đã gửi thư thử tới ke.toan@svn.vn.');
    const [url, init] = mockAuthFetch.mock.calls[1] as [string, RequestInit];
    expect(url).toBe('/api/platform/v1/mail/test');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ to: 'ke.toan@svn.vn' });
  });

  it('máy chủ thư từ chối: hiện đúng lời giải thích của máy chủ', async () => {
    serve(() => reply({ statusCode: 502, message: 'Máy chủ thư từ chối đăng nhập: kiểm tra SMTP_USER và SMTP_PASS.' }, false));
    render(<MailSettings />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Địa chỉ nhận' }), { target: { value: 'a@svn.vn' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi thư thử' }));
    expect((await screen.findByRole('alert')).textContent).toContain('kiểm tra SMTP_USER và SMTP_PASS');
  });
});
