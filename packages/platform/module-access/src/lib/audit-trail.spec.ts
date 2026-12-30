import { EventEmitter } from 'node:events';
import type { AuditEventInput, AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import type { Request, Response } from 'express';
import { auditEventFromRequest, auditTrail, BufferedAuditSink, routeParams, type AuditSink } from './audit-trail';

const principal: AuthenticatedPrincipal = {
  kind: 'tenant-user',
  userId: '6f1c2a7e-1111-4222-8333-944455556666',
  sessionId: '7a2b3c4d-1111-4222-8333-944455556666',
  email: 'a@savina.vn',
  displayName: 'Nguyễn Văn A',
  roles: [],
  permissions: [],
  tenantId: '11111111-2222-4333-8444-555555555555',
  tenantSlug: 'savina',
  membershipId: 'm',
};

function request(over: Partial<Request> & { routePath?: string } = {}): Request {
  const { routePath, ...rest } = over;
  return {
    method: 'POST',
    originalUrl: '/api/hrm/v1/leave-requests/L-1/approve?token=abc&x=1',
    url: '/api/hrm/v1/leave-requests/L-1/approve?token=abc&x=1',
    baseUrl: '',
    route: { path: routePath ?? '/api/hrm/v1/leave-requests/:id/approve' },
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36', authorization: 'Bearer t', 'x-request-id': 'r-1' },
    body: { note: 'ok', password: 'p' },
    ip: '113.189.61.148',
    cookies: {},
    socket: {},
    ...rest,
  } as unknown as Request;
}

class FakeResponse extends EventEmitter {
  statusCode = 200;
}

class CollectSink implements AuditSink {
  readonly events: AuditEventInput[] = [];
  push(event: AuditEventInput) {
    this.events.push(event);
  }
  async flush() {
    /* hàng đợi giả: không có gì để gửi */
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('bộ ghi nhật ký hoạt động', () => {
  it('lượt duyệt tại chỗ của Bán hàng mang tên rõ, vẫn không ghi giá trị gửi lên', () => {
    const path = '/api/crm/v1/procedure-approvals/6f1c2a7e-1111-4222-8333-944455556666/decision';
    const event = auditEventFromRequest(
      request({
        originalUrl: path,
        url: path,
        routePath: '/api/crm/v1/procedure-approvals/:instanceId/decision',
        body: { action: 'reject', comment: 'Giá thấp' },
      }),
      200,
      principal,
      { service: 'crm-api', moduleKey: 'crm' },
      'create',
      5,
    );
    expect(event).toMatchObject({ label: 'Từ chối báo giá', category: 'update', detail: { fields: ['action', 'comment'] } });
    expect(JSON.stringify(event)).not.toContain('Giá thấp');
  });

  it('ghép tham số từ mẫu đường dẫn', () => {
    expect(routeParams('/api/hrm/v1/leave-requests/:id/approve', '/api/hrm/v1/leave-requests/L%2D1/approve?x=1')).toEqual({ id: 'L-1' });
  });

  it('dựng sự kiện: người làm, đối tượng, IP thật, thiết bị, chỉ tên trường (không mật khẩu), che token trong đường dẫn', () => {
    const event = auditEventFromRequest(request(), 200, principal, { service: 'hrm-api', moduleKey: 'hrm' }, 'update', 12);
    expect(event).toMatchObject({
      tenantId: principal.kind === 'tenant-user' ? principal.tenantId : null,
      actorId: principal.userId,
      actorName: 'Nguyễn Văn A',
      action: 'POST /api/hrm/v1/leave-requests/:id/approve',
      module: 'hrm',
      targetType: 'leave-requests',
      targetId: 'L-1',
      outcome: 'success',
      ip: '113.189.61.148',
      device: 'Web · Chrome · Windows',
      requestId: 'r-1',
      durationMs: 12,
      detail: { fields: ['note'] },
    });
    expect(event.path).toBe('/api/hrm/v1/leave-requests/L-1/approve?token=***&x=1');
  });

  it('kết quả theo mã HTTP', () => {
    const outcome = (status: number) => auditEventFromRequest(request(), status, principal, { service: 's', moduleKey: 'm' }, 'update', 1).outcome;
    expect([outcome(201), outcome(403), outcome(401), outcome(409), outcome(500)]).toEqual(['success', 'denied', 'denied', 'failed', 'error']);
  });

  it('chỉ ghi sau khi phản hồi xong, của người đã xác minh; bỏ GET thường, nhịp nền và request không token', async () => {
    const sink = new CollectSink();
    const verify = jest.fn(async (token: string) => {
      if (token !== 't') throw new Error('bad');
      return principal;
    });
    const middleware = auditTrail({ service: 'hrm-api', moduleKey: 'hrm', sink, verifyToken: verify, enabled: true });
    const run = async (req: Request, status = 200) => {
      const res = new FakeResponse();
      res.statusCode = status;
      const next = jest.fn();
      middleware(req, res as unknown as Response, next);
      expect(next).toHaveBeenCalled();
      res.emit('finish');
      await tick();
      await tick();
    };
    await run(request());
    await run(request({ method: 'GET', originalUrl: '/api/hrm/v1/leave-requests', url: '/api/hrm/v1/leave-requests' }));
    await run(request({ originalUrl: '/api/platform/v1/chat/conversations/x/typing', url: '/x' }));
    await run(request({ headers: { 'user-agent': 'x' } } as Partial<Request>));
    await run(request({ headers: { authorization: 'Bearer forged' } } as Partial<Request>), 401);
    await run(request({ method: 'GET', originalUrl: '/api/hrm/v1/payroll/export?month=12', url: '/x', routePath: '/api/hrm/v1/payroll/export' }));
    expect(sink.events.map((e) => [e.category, e.route])).toEqual([
      ['update', '/api/hrm/v1/leave-requests/:id/approve'],
      ['export', '/api/hrm/v1/payroll/export'],
    ]);
  });

  it('đọc token từ header Cookie khi dịch vụ không có cookie-parser', async () => {
    const sink = new CollectSink();
    const middleware = auditTrail({ service: 's', moduleKey: 'm', sink, verifyToken: async (t) => (t === 'c%3D' ? principal : Promise.reject(new Error('x'))), enabled: true });
    const res = new FakeResponse();
    middleware(request({ headers: { cookie: 'a=1; ep_access=c%253D; b=2' }, cookies: undefined } as Partial<Request>), res as unknown as Response, jest.fn());
    res.emit('finish');
    await tick();
    await tick();
    expect(sink.events).toHaveLength(1);
  });

  it('tắt bằng AUDIT_TRAIL=off', async () => {
    const sink = new CollectSink();
    const middleware = auditTrail({ service: 's', moduleKey: 'm', sink, verifyToken: async () => principal, enabled: false });
    const res = new FakeResponse();
    middleware(request(), res as unknown as Response, jest.fn());
    res.emit('finish');
    await tick();
    expect(sink.events).toHaveLength(0);
  });
});

describe('hàng đợi gửi theo lô', () => {
  it('gửi theo lô; lỗi thì giữ lại và gửi lần sau; đầy thì bỏ cũ nhất', async () => {
    const sent: number[] = [];
    let fail = true;
    const sink = new BufferedAuditSink(
      async (events) => {
        if (fail) throw new Error('down');
        sent.push(events.length);
      },
      { batchSize: 2, intervalMs: 60_000, maxQueue: 3 },
    );
    const e = (i: number) => ({ action: `a${i}` }) as AuditEventInput;
    sink.push(e(1));
    sink.push(e(2));
    await sink.flush();
    expect(sink.size).toBe(2);
    sink.push(e(3));
    sink.push(e(4));
    expect(sink.size).toBe(3);
    // Lượt gửi đang lỗi dở (do đầy lô) phải xong trước; lượt sau mới gửi được.
    await sink.flush();
    fail = false;
    await sink.flush();
    expect(sent).toEqual([2, 1]);
    expect(sink.size).toBe(0);
  });
});
