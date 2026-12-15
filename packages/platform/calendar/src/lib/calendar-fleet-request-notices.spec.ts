import type { CalendarFleetRequest } from '@enterprise-platform/contracts-calendar';
import { requestPayloads, REQUEST_APPROVER_PERMISSIONS, type RequestAudiences } from './calendar-fleet-request-notices.js';

const requester = '11111111-1111-4111-8111-111111111111';
const approver = '22222222-2222-4222-8222-222222222222';
const boss = '33333333-3333-4333-8333-333333333333';
const friend = '44444444-4444-4444-8444-444444444444';
const actor = { userId: requester, name: 'An' };

const request = (extra: Partial<CalendarFleetRequest> = {}): CalendarFleetRequest => ({
  id: '55555555-5555-4555-8555-555555555555',
  requesterUserId: requester,
  requesterName: 'An',
  startAt: '2026-12-21T01:00:00.000Z',
  endAt: '2026-12-21T10:00:00.000Z',
  origin: null,
  destination: 'Tây Ninh',
  purpose: 'Khảo sát',
  passengers: null,
  passengerUsers: [],
  priority: 'HIGH',
  projects: [{ id: 'p1', code: 'DA01', name: 'Dự án' }],
  preferredVehicleId: null,
  preferredVehicleName: null,
  notifyBoss: false,
  notifyUsers: [],
  note: null,
  status: 'PENDING',
  decisionByUserId: null,
  decisionByName: null,
  decisionAt: null,
  decisionNote: null,
  dispatch: null,
  createdAt: '2026-12-15T00:00:00.000Z',
  updatedAt: '2026-12-15T00:00:00.000Z',
  ...extra,
});
const audiences: RequestAudiences = { approverUserIds: [approver], notifyUserIds: [boss] };

describe('thông báo đăng ký xe', () => {
  it('đã chọn người duyệt: chỉ báo họ, không báo theo vai trò hay quyền; chưa chọn thì chỉ báo quản trị tenant', () => {
    const [approverNotice] = requestPayloads('submitted', request(), audiences, actor);
    expect(approverNotice).toMatchObject({ audience: 'approver', recipientUserIds: [approver], recipientPermissions: [], projects: ['DA01'] });
    const [fallback] = requestPayloads('submitted', request(), { approverUserIds: [], notifyUserIds: [] }, actor);
    expect(fallback).toMatchObject({ audience: 'approver', recipientUserIds: [], recipientPermissions: ['tenant.manage'] });
    expect([...REQUEST_APPROVER_PERMISSIONS]).toEqual(['tenant.manage']);
    expect([...REQUEST_APPROVER_PERMISSIONS]).not.toContain('core.calendar.fleet.dispatch');
    expect([...REQUEST_APPROVER_PERMISSIONS]).not.toContain('core.calendar.settings');
  });

  it('đăng ký mới: người nhận mọi đăng ký và người được chọn thêm đều nhận, không trùng, không báo chính người đăng ký', () => {
    const plain = requestPayloads('submitted', request(), { approverUserIds: [approver], notifyUserIds: [friend] }, actor);
    expect(plain.map((p) => [p.audience, p.recipientUserIds])).toEqual([['approver', [approver]], ['informed', [friend]]]);
    const chosen = requestPayloads('submitted', request({ notifyUsers: [{ userId: requester, name: 'An' }, { userId: boss, name: 'Sếp' }, { userId: friend, name: 'Bạn' }] }), { approverUserIds: [approver], notifyUserIds: [friend] }, actor);
    expect(chosen.map((p) => [p.audience, p.recipientUserIds])).toEqual([['approver', [approver]], ['informed', [friend, boss]]]);
  });

  it('cờ "cần báo lãnh đạo" của đăng ký cũ không còn tác dụng thông báo (không lỗi)', () => {
    const old = requestPayloads('submitted', request({ notifyBoss: true }), { approverUserIds: [approver], notifyUserIds: [] }, actor);
    expect(old.map((p) => p.audience)).toEqual(['approver']);
  });

  it('duyệt: người đăng ký, và người được báo thêm cho chuyến (không gồm người nhận mọi đăng ký); từ chối/trả lại: chỉ người đăng ký kèm lý do; rút: người duyệt', () => {
    const approved = requestPayloads('approved', request({ notifyUsers: [{ userId: boss, name: 'Sếp' }] }), { approverUserIds: [approver], notifyUserIds: [friend] }, { userId: approver, name: 'Duyệt' }, { plateNo: '51A-1', vehicleName: 'Innova', driverName: 'Tài' });
    expect(approved.map((p) => [p.audience, p.recipientUserIds])).toEqual([['requester', [requester]], ['informed', [boss]]]);
    expect(approved[0]).toMatchObject({ plateNo: '51A-1', driverName: 'Tài', deepLink: `/calendar?fleetRequest=${request().id}` });
    expect(requestPayloads('approved', request(), audiences, actor).map((p) => p.audience)).toEqual(['requester']);
    for (const kind of ['rejected', 'returned'] as const) {
      const out = requestPayloads(kind, request(), audiences, { userId: approver, name: 'Duyệt' }, { reason: 'Trùng' });
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ audience: 'requester', recipientUserIds: [requester], reason: 'Trùng', recipientPermissions: [] });
    }
    expect(requestPayloads('withdrawn', request(), audiences, actor).map((p) => [p.audience, p.recipientUserIds])).toEqual([['approver', [approver]]]);
  });
});
