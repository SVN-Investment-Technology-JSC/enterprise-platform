import {
  auditDevice,
  auditEventLabel,
  auditFieldNames,
  auditHttpLabel,
  auditNamedAction,
  auditTarget,
  classifyAuditRequest,
  maskQueryString,
} from './audit.js';

describe('nhật ký hoạt động: chọn request cần ghi', () => {
  it('ghi mọi thao tác ghi dữ liệu, phân loại tạo/sửa/xoá', () => {
    expect(classifyAuditRequest('POST', '/api/hrm/v1/leave-requests')).toEqual({ record: true, category: 'create' });
    expect(classifyAuditRequest('PATCH', '/api/workspace/v1/projects/abc')).toEqual({ record: true, category: 'update' });
    expect(classifyAuditRequest('PUT', '/api/workspace/v1/projects/abc')).toEqual({ record: true, category: 'update' });
    expect(classifyAuditRequest('DELETE', '/api/workspace/v1/tasks/abc')).toEqual({ record: true, category: 'delete' });
  });

  it('POST là động từ (duyệt, từ chối, huỷ…) là cập nhật, không phải tạo', () => {
    expect(classifyAuditRequest('POST', '/api/hrm/v1/leave-requests/6f1c2a7e-1111-4222-8333-944455556666/approve').category).toBe('update');
    expect(classifyAuditRequest('POST', '/api/hrm/v1/leave-requests/6f1c2a7e-1111-4222-8333-944455556666/reject').category).toBe('update');
    expect(classifyAuditRequest('POST', '/api/platform/v1/chat/conversations/x/messages').category).toBe('create');
  });

  it('thao tác phân quyền / khoá tài khoản là quản trị', () => {
    expect(classifyAuditRequest('PUT', '/api/platform/v1/roles/abc').category).toBe('admin');
    expect(classifyAuditRequest('POST', '/api/platform/v1/users/abc/lock').category).toBe('admin');
    expect(classifyAuditRequest('PUT', '/api/platform/v1/data-scopes/abc').category).toBe('admin');
  });

  it('bỏ nhịp nền: đang xem, đang gõ, đánh dấu đã đọc, làm mới phiên, đăng ký thiết bị, nội bộ', () => {
    for (const path of [
      '/api/platform/v1/chat/conversations/x/viewing',
      '/api/platform/v1/chat/conversations/x/typing',
      '/api/platform/v1/chat/conversations/x/read',
      '/api/auth/v1/refresh',
      '/api/platform/v1/devices',
      '/api/realtime/v1/calls/x/events',
      '/api/hrm/v1/internal/sync',
      '/api/platform/internal/v1/access-decisions',
    ]) {
      expect(classifyAuditRequest('POST', path).record).toBe(false);
    }
  });

  it('GET thường không ghi; GET xuất / tải / xem dữ liệu nhạy cảm thì ghi', () => {
    expect(classifyAuditRequest('GET', '/api/workspace/v1/projects').record).toBe(false);
    expect(classifyAuditRequest('GET', '/api/hrm/v1/timesheets/export?month=2026-12')).toEqual({ record: true, category: 'export' });
    expect(classifyAuditRequest('GET', '/api/platform/v1/chat/attachments/x/url')).toEqual({ record: true, category: 'view' });
    expect(auditHttpLabel('view', '/api/platform/v1/chat/attachments/:id/url')).toBe('Xem tệp đính kèm');
    expect(classifyAuditRequest('GET', '/api/hrm/v1/payslips/x')).toEqual({ record: true, category: 'view' });
    expect(classifyAuditRequest('GET', '/api/hrm/v1/employees/x/identity-cards')).toEqual({ record: true, category: 'view' });
    expect(classifyAuditRequest('GET', '/api/shared/v1/files/x/download')).toEqual({ record: true, category: 'download' });
  });

  it('admin xem nhật ký của người khác cũng được ghi; xem lịch sử của chính mình thì không', () => {
    expect(classifyAuditRequest('GET', '/api/platform/v1/audit/events?actorId=x').record).toBe(true);
    expect(classifyAuditRequest('GET', '/api/platform/v1/audit/me').record).toBe(false);
  });

  it('OPTIONS/HEAD không ghi', () => {
    expect(classifyAuditRequest('OPTIONS', '/api/hrm/v1/x').record).toBe(false);
    expect(classifyAuditRequest('HEAD', '/api/hrm/v1/x').record).toBe(false);
  });
});

describe('nhật ký hoạt động: nhãn tiếng Việt và đối tượng', () => {
  it('dựng nhãn từ mẫu đường dẫn', () => {
    expect(auditHttpLabel('update', '/api/hrm/v1/leave-requests/:id/approve')).toBe('Duyệt đơn nghỉ phép');
    expect(auditHttpLabel('delete', '/api/workspace/v1/tasks/:id')).toBe('Xoá công việc');
    // Thao tác trên một tin (chat nội bộ và chat khách): ẩn, lưu/bỏ lưu, đánh dấu chưa đọc, ghim/bỏ ghim, cảm xúc.
    expect(auditHttpLabel('create', '/api/platform/v1/chat/messages/:id/hide')).toBe('Ẩn tin nhắn');
    expect(auditHttpLabel('update', '/api/platform/v1/chat/messages/:id/save')).toBe('Lưu tin nhắn');
    expect(auditHttpLabel('delete', '/api/platform/v1/chat/messages/:id/save')).toBe('Bỏ lưu tin nhắn');
    expect(auditHttpLabel('create', '/api/platform/v1/chat/messages/:id/unread')).toBe('Đánh dấu chưa đọc tin nhắn');
    expect(auditHttpLabel('update', '/api/platform/v1/chat/messages/:id/pin')).toBe('Ghim tin nhắn');
    expect(auditHttpLabel('delete', '/api/platform/v1/chat/messages/:id/pin')).toBe('Bỏ ghim tin nhắn');
    expect(auditHttpLabel('update', '/api/platform/v1/chat/messages/:id/reaction')).toBe('Thả cảm xúc tin nhắn');
    expect(auditHttpLabel('create', '/api/platform/v1/connect/chat/messages/:id/hide')).toBe('Ẩn tin nhắn');
    expect(auditHttpLabel('create', '/api/workspace/v1/projects')).toBe('Tạo dự án');
    expect(auditHttpLabel('export', '/api/hrm/v1/payroll/export')).toBe('Xuất bảng lương');
    expect(auditHttpLabel('create', '/api/platform/v1/chat/conversations/:id/messages')).toBe('Gửi tin cuộc trò chuyện');
  });

  it('slug lạ thì hiện slug đã làm sạch', () => {
    expect(auditHttpLabel('create', '/api/crm/v1/volume-readings')).toBe('Tạo volume readings');
  });

  it('sự kiện đăng nhập dùng nhãn cố định; nhãn truyền sẵn được giữ', () => {
    expect(auditEventLabel({ action: 'auth.login.failed', category: 'auth' })).toBe('Đăng nhập thất bại');
    expect(auditEventLabel({ action: 'x', category: 'other', label: 'Nhãn riêng' })).toBe('Nhãn riêng');
  });

  it('lấy loại và mã đối tượng từ tham số đường dẫn', () => {
    expect(auditTarget('/api/hrm/v1/leave-requests/:id/approve', { id: 'L-1' })).toEqual({ targetType: 'leave-requests', targetId: 'L-1' });
    expect(auditTarget('/api/workspace/v1/projects/:projectId/tasks/:taskId', { projectId: 'P', taskId: 'T' })).toEqual({ targetType: 'tasks', targetId: 'T' });
    expect(auditTarget('/api/workspace/v1/projects', {})).toEqual({ targetType: 'projects', targetId: null });
  });
});

describe('nhật ký hoạt động: không lộ dữ liệu bí mật', () => {
  it('che giá trị nhạy cảm trong chuỗi truy vấn', () => {
    expect(maskQueryString('/x?token=abc&month=12')).toBe('/x?token=***&month=12');
    expect(maskQueryString('/x?api_key=k')).toBe('/x?api_key=***');
    expect(maskQueryString('/x')).toBe('/x');
  });

  it('chỉ ghi tên trường, bỏ trường mật khẩu/token', () => {
    expect(auditFieldNames({ name: 'a', password: 'p', currentPassword: 'c', refreshToken: 't', otpCode: '1', note: 'n' })).toEqual(['name', 'note']);
    expect(auditFieldNames(['a'])).toEqual([]);
    expect(auditFieldNames(null)).toEqual([]);
  });

  it('trường thường có chữ pin/key ở giữa không bị bỏ nhầm', () => {
    expect(auditFieldNames({ pinned: true, shipping: 'x', monkey: 1 })).toEqual(['pinned', 'shipping', 'monkey']);
  });
});

describe('nhật ký hoạt động: thiết bị', () => {
  it('nhận biết web, app, trợ lý máy tính', () => {
    expect(auditDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36')).toBe('Web · Chrome · Windows');
    expect(auditDevice('Dart/3.11 (dart:io)', 'android')).toBe('App Android');
    expect(auditDevice('Dart/3.11 (dart:io)')).toBe('App di động');
    expect(auditDevice('SVN-ERP-Assistant/0.1.137')).toBe('Trợ lý máy tính');
    expect(auditDevice('')).toBe('');
  });
});

describe('nhật ký hoạt động: tên lượt duyệt trong Bán hàng', () => {
  const act = '/api/crm/v1/quotes/:id/versions/:versionNo/:action';
  const decision = '/api/crm/v1/procedure-approvals/:instanceId/decision';
  const plan = '/api/crm/v1/quotes/:id/versions/:versionNo/business-plan';

  it('duyệt tại chỗ hồ sơ Quy trình: duyệt hay từ chối lấy từ body', () => {
    expect(auditNamedAction(decision, {}, { action: 'approve' })).toEqual({ label: 'Duyệt báo giá', category: 'update' });
    expect(auditNamedAction(decision, {}, { action: 'reject', comment: 'x' })).toEqual({ label: 'Từ chối báo giá', category: 'update' });
  });

  it('gửi duyệt, duyệt, từ chối trực tiếp: lấy từ tham số đường dẫn', () => {
    expect(auditNamedAction(act, { action: 'submit' }, {})?.label).toBe('Gửi duyệt báo giá');
    expect(auditNamedAction(act, { action: 'approve' }, {})?.label).toBe('Duyệt báo giá');
    expect(auditNamedAction(act, { action: 'reject' }, {})?.label).toBe('Từ chối báo giá');
  });

  it('phương án kinh doanh không bị gọi nhầm là duyệt báo giá', () => {
    expect(auditNamedAction(`${plan}/submit`, {}, {})?.label).toBe('Gửi duyệt phương án kinh doanh');
    expect(auditNamedAction(`${plan}/approve`, {}, {})?.label).toBe('Duyệt phương án kinh doanh');
    expect(auditNamedAction(`${plan}/reject`, {}, {})?.label).toBe('Từ chối phương án kinh doanh');
  });

  it('giá trị lạ, thiếu body hoặc đường dẫn khác thì giữ cách đặt tên chung', () => {
    expect(auditNamedAction(decision, {}, undefined)).toBeNull();
    expect(auditNamedAction(decision, {}, { action: 'constructor' })).toBeNull();
    expect(auditNamedAction(act, { action: 'send' }, {})).toBeNull();
    expect(auditNamedAction('/api/hrm/v1/leave-requests/:id/approve', {}, { action: 'approve' })).toBeNull();
  });
});
