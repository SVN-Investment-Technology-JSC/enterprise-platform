import 'reflect-metadata';

const compute = jest.fn();
const decided = jest.fn();
// `jose` là ES module thuần; bài kiểm này chỉ cần bộ nhớ đệm, không cần xác thực token.
jest.mock('jose', () => ({ createRemoteJWKSet: jest.fn(), jwtVerify: jest.fn() }));
jest.mock('@enterprise-platform/platform-identity', () => ({ PlatformIdentityService: class {} }));
jest.mock('./hrm-approval-policy.js', () => ({
  ...jest.requireActual('./hrm-approval-policy.js'),
  assignedKindsWithoutPermission: (...args: unknown[]) => compute(...args),
  decidedKindsOfUser: (...args: unknown[]) => decided(...args),
}));

import { HrmContextService } from './hrm-context.service';

describe('HrmContextService.assignedKinds (đơn được giao riêng: QLTT, quản lý trực tiếp, chức danh dự phòng)', () => {
  const context = { pool: {} as never, tenantId: 't1', principal: { userId: 'u1', permissions: ['hrm.read'] } };
  const make = () => new HrmContextService({} as never, {} as never);
  beforeEach(() => compute.mockReset());

  it('nhiều lời gọi đồng thời (6 danh sách + năng lực khi mở màn duyệt) chỉ tính MỘT lần', async () => {
    compute.mockResolvedValue(['ot']);
    const service = make();
    const results = await Promise.all([1, 2, 3, 4, 5, 6, 7].map(() => service.assignedKinds(context)));
    expect(compute).toHaveBeenCalledTimes(1);
    for (const kinds of results) expect(kinds).toEqual(['ot']);
  });

  it('giữ kết quả vài giây; `fresh` bỏ qua phần đang giữ để đơn mới giao hiện ngay', async () => {
    compute.mockResolvedValueOnce([]).mockResolvedValueOnce(['leave']);
    const service = make();
    expect(await service.assignedKinds(context)).toEqual([]);
    expect(await service.assignedKinds(context)).toEqual([]);
    expect(compute).toHaveBeenCalledTimes(1);
    expect(await service.assignedKinds(context, { fresh: true })).toEqual(['leave']);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it('tính lỗi thì giữ kết quả cũ (không làm mất quyền đang có), người khác không dùng chung kết quả', async () => {
    compute.mockResolvedValueOnce(['ot']).mockRejectedValueOnce(new Error('db')).mockResolvedValueOnce(['leave']);
    const service = make();
    expect(await service.assignedKinds(context)).toEqual(['ot']);
    expect(await service.assignedKinds(context, { fresh: true })).toEqual(['ot']);
    expect(await service.assignedKinds({ ...context, principal: { userId: 'u2', permissions: [] } })).toEqual(['leave']);
  });
});

describe('HrmContextService.scoped với danh sách duyệt (forApproval): người đã duyệt / từ chối đơn của người khác', () => {
  const base = { pool: {} as never, tenantId: 't1', principal: { userId: 'mgr', permissions: ['hrm.read'] } };
  const make = () => {
    const service = new HrmContextService({} as never, {} as never);
    jest.spyOn(service, 'getContext').mockResolvedValue(base as never);
    jest.spyOn(service, 'branchScope').mockResolvedValue(null);
    jest.spyOn(service, 'resolveEmployee').mockResolvedValue({ employeeId: 'own-emp' } as never);
    return service;
  };
  beforeEach(() => {
    compute.mockReset().mockResolvedValue([]);
    decided.mockReset();
  });

  it('không được giao đơn nào nhưng đã xử lý đơn của người khác: không bị ép về đơn của chính mình', async () => {
    decided.mockResolvedValue(['ot']);
    const scoped = await make().scoped({} as never, 'hrm.request.read', undefined, ['hrm.request.approve'], 'hrm.request');
    expect(scoped.employeeId).toBeUndefined();
    expect(scoped.employeeIds).toBeUndefined();
    expect(decided).toHaveBeenCalledWith(base.pool, 't1', 'mgr');
  });

  it('chưa xử lý đơn nào và không được giao: vẫn chỉ thấy đơn của chính mình', async () => {
    decided.mockResolvedValue([]);
    const scoped = await make().scoped({} as never, 'hrm.request.read', undefined, ['hrm.request.approve'], 'hrm.request');
    expect(scoped.employeeId).toBe('own-emp');
  });

  it('danh sách thường (không phải forApproval) không hỏi "đã xử lý"', async () => {
    const scoped = await make().scoped({} as never, 'hrm.request.read', undefined, [], 'hrm.request');
    expect(scoped.employeeId).toBe('own-emp');
    expect(decided).not.toHaveBeenCalled();
  });

  it('tính "đã xử lý" lỗi thì coi như không có (không làm hỏng danh sách)', async () => {
    decided.mockRejectedValue(new Error('db'));
    const scoped = await make().scoped({} as never, 'hrm.request.read', undefined, ['hrm.request.approve'], 'hrm.request');
    expect(scoped.employeeId).toBe('own-emp');
  });
});
