import {
  CONNECT_DEFAULT_ACCOUNT_TERMS,
  termsAcceptanceRequired,
} from './connect-account-auth.js';
import {
  accessLogCsv,
  accessLogRange,
  accessLogRetentionProblem,
  CONNECT_ACCESS_LOG_MIN_MONTHS,
  isIsoDay,
  moderationReason,
  type ConnectAccessLogEntry,
} from './connect-compliance.js';

describe('Nhật ký truy cập: thời hạn giữ, khoảng ngày, CSV', () => {
  it('thời hạn giữ: không dưới 24 tháng, không quá 120, phải là số nguyên', () => {
    expect(CONNECT_ACCESS_LOG_MIN_MONTHS).toBe(24);
    expect(accessLogRetentionProblem(24)).toBeNull();
    expect(accessLogRetentionProblem('36')).toBeNull();
    expect(accessLogRetentionProblem(23)).toMatch(/tối thiểu 24/);
    expect(accessLogRetentionProblem(121)).toMatch(/tối đa 120/);
    expect(accessLogRetentionProblem(24.5)).toMatch(/nguyên/);
    expect(accessLogRetentionProblem(undefined)).not.toBeNull();
  });

  it('khoảng ngày theo giờ Việt Nam: từ 00:00 ngày đầu tới hết ngày cuối; ngày sai bị bỏ qua', () => {
    expect(isIsoDay('2026-02-30')).toBe(false);
    expect(isIsoDay('2026-12-25')).toBe(true);
    const range = accessLogRange('2026-12-25', '2026-12-25');
    expect(range.from?.toISOString()).toBe('2026-12-24T17:00:00.000Z');
    expect(range.to?.toISOString()).toBe('2026-12-25T17:00:00.000Z');
    expect(accessLogRange('25/12/2026', undefined)).toEqual({ from: null, to: null });
  });

  it('CSV có BOM, tiêu đề tiếng Việt, chặn công thức Excel ở đầu ô', () => {
    const entry: ConnectAccessLogEntry = {
      id: '1', at: '2026-12-25T01:02:03.000Z', event: 'login', scope: 'company', identityId: null, accountId: 'a', tenantId: 't', customerName: '=HYPERLINK("x")', phone: '09•• ••• 123',
      platform: 'web', device: 'Windows · Chrome', ip: '203.0.113.5', reason: 'password',
    };
    const csv = accessLogCsv([entry]);
    expect(csv.startsWith('\uFEFFThời gian,Sự kiện,Khách')).toBe(true);
    expect(csv).toContain('Đăng nhập');
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('203.0.113.5');
    expect(accessLogCsv([entry], { withTenant: true }).split('\r\n')[0]).toContain('Doanh nghiệp');
  });
});

describe('Kiểm duyệt: lý do bắt buộc', () => {
  it('lý do được làm gọn; thiếu hoặc quá ngắn là null', () => {
    expect(moderationReason('  Spam   quảng cáo ')).toBe('Spam quảng cáo');
    expect(moderationReason('ab')).toBeNull();
    expect(moderationReason(undefined)).toBeNull();
    expect(moderationReason('x'.repeat(900))?.length).toBe(500);
  });
});

describe('Thoả thuận theo Luật BVDLCN 2025', () => {
  it('nội dung mặc định nêu đủ: dữ liệu, mục đích, lưu ở Việt Nam + thời hạn, ai được xem, quyền của khách, liên hệ', () => {
    const body = CONNECT_DEFAULT_ACCOUNT_TERMS.body;
    for (const part of ['Dữ liệu được thu thập', 'Mục đích', 'Việt Nam', '24 tháng', 'Ai được xem', 'Quyền của bạn', 'Rút lại sự đồng ý', 'Xoá tài khoản', 'khiếu nại', 'Liên hệ']) {
      expect(body).toContain(part);
    }
    // Chữ "bản nháp" chỉ để ở chú thích cho dev, không bao giờ hiện cho khách.
    expect(body.toLowerCase()).not.toContain('nháp');
    expect(CONNECT_DEFAULT_ACCOUNT_TERMS.title.toLowerCase()).not.toContain('nháp');
  });

  it('phải đồng ý lại khi phiên bản đổi hoặc chưa từng đồng ý', () => {
    expect(termsAcceptanceRequired({ version: '2026-12-25', acceptedVersion: '2026-12-23' })).toBe(true);
    expect(termsAcceptanceRequired({ version: '2026-12-25', acceptedVersion: null })).toBe(true);
    expect(termsAcceptanceRequired({ version: '2026-12-25', acceptedVersion: '2026-12-25' })).toBe(false);
    expect(termsAcceptanceRequired(null)).toBe(false);
  });
});
