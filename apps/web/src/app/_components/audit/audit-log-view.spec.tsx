import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import type { AuditEventPage } from '@enterprise-platform/contracts-identity';
import { AuditLogView } from './audit-log-view';
import { auditQueryString, EMPTY_FILTERS } from './audit-api';

jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({
  DatePickerInput: ({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) => (
    <input aria-label={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

const page: AuditEventPage = {
  items: [
    {
      id: 'e1', seq: 7, occurredAt: '2026-12-30T02:00:00.000Z', actorId: 'u1', actorName: 'Nguyễn Văn A', actorEmail: 'a@savina.vn',
      category: 'auth', categoryLabel: 'Đăng nhập', action: 'auth.login.failed', label: 'Đăng nhập thất bại', module: 'auth', moduleLabel: 'Đăng nhập',
      method: 'POST', route: '/api/auth/v1/login', path: '/api/auth/v1/login', targetType: null, targetId: null, outcome: 'failed', outcomeLabel: 'Thất bại',
      status: 401, reason: 'Sai mật khẩu', ip: '113.189.61.148', userAgent: 'Mozilla/5.0', device: 'Web · Chrome · Windows', durationMs: 20, detail: {},
    },
  ],
  nextCursor: null,
  from: '2026-11-30T00:00:00.000Z',
  to: '2026-12-30T03:00:00.000Z',
};

describe('nhật ký hoạt động (web)', () => {
  const fetchMock = jest.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string) => ({ ok: true, status: 200, json: async () => (String(url).includes('/me') ? page : { users: [] }) }));
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it('dựng chuỗi truy vấn: ngày → đầu/cuối ngày, bỏ ô trống', () => {
    const qs = new URLSearchParams(auditQueryString({ ...EMPTY_FILTERS, from: '2026-12-01', q: ' ip ', module: '' }));
    expect(qs.get('q')).toBe('ip');
    expect(qs.has('module')).toBe(false);
    expect(new Date(qs.get('from') as string).getDate()).toBe(1);
  });

  it('"Lịch sử của tôi" gọi /audit/me, không có cột người thực hiện; bấm dòng mở chi tiết có lý do và IP', async () => {
    render(<AuditLogView mode="mine" />);
    await waitFor(() => expect(screen.getByText('Đăng nhập thất bại')).toBeTruthy());
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/api/platform/v1/audit/me?');
    expect(screen.queryByText('Người thực hiện')).toBeNull();
    expect(screen.queryByText('Kiểm tra toàn vẹn')).toBeNull();
    fireEvent.click(screen.getByText('Đăng nhập thất bại'));
    await waitFor(() => expect(screen.getByText('Sai mật khẩu')).toBeTruthy());
    expect(screen.getAllByText('113.189.61.148').length).toBeGreaterThan(0);
  });

  it('quản trị: gọi /audit/events, có lọc theo người và nút kiểm tra toàn vẹn', async () => {
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => (String(url).includes('/audit/events') ? page : String(url).includes('tenant-users') ? { users: [{ id: 'u1', fullName: 'Nguyễn Văn A', email: 'a' }] } : { retentionMonths: 24 }),
    }));
    render(<AuditLogView mode="admin" initialActorId="u1" />);
    await waitFor(() => expect(screen.getByText('Kiểm tra toàn vẹn')).toBeTruthy());
    const first = String(fetchMock.mock.calls.find((call) => String(call[0]).includes('/audit/events'))?.[0]);
    expect(first).toContain('actorId=u1');
    expect(screen.getByText('Người thực hiện')).toBeTruthy();
  });

  it('quản trị: chi tiết đăng nhập sai ghi "Tài khoản bị thử" và mục "Ai đã thử" (máy này từng đăng nhập: ai; lần cũ chưa có mã máy thì chỉ gợi ý)', async () => {
    const trace = {
      attempts: [
        { seq: 7, occurredAt: '2026-12-30T02:00:00.000Z', action: 'auth.login.failed', reason: 'Sai mật khẩu', ip: '117.3.0.135', device: 'Web · Chrome · Windows', userAgent: 'x', hasDevice: true,
          deviceUsers: [{ userId: 'u2', name: 'Trần Thị B', email: 'b@savina.vn', lastAt: '2026-12-29T01:00:00.000Z', count: 3 }], sameNetwork: [] },
      ],
    };
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => (String(url).includes('/login-trace') ? trace : String(url).includes('/audit/events') ? page : String(url).includes('tenant-users') ? { users: [] } : { retentionMonths: 24 }),
    }));
    render(<AuditLogView mode="admin" />);
    await waitFor(() => expect(screen.getAllByText('Đăng nhập thất bại').length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByText('Đăng nhập thất bại')[0]);
    await waitFor(() => expect(screen.getByText('Trần Thị B')).toBeTruthy());
    expect(screen.getByText('Tài khoản bị thử')).toBeTruthy();
    expect(screen.getByText('Ai đã thử')).toBeTruthy();
    expect(screen.getByText(/Máy này từng đăng nhập/)).toBeTruthy();
    expect(String(fetchMock.mock.calls.find((call) => String(call[0]).includes('/login-trace'))?.[0])).toContain('/api/platform/v1/audit/events/7/login-trace');
  });
});
