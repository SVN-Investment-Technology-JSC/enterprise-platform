import 'reflect-metadata';

const compute = jest.fn();
// `jose` là ES module thuần; bài kiểm này chỉ cần bộ nhớ đệm, không cần xác thực token.
jest.mock('jose', () => ({ createRemoteJWKSet: jest.fn(), jwtVerify: jest.fn() }));
jest.mock('@enterprise-platform/platform-identity', () => ({ PlatformIdentityService: class {} }));
jest.mock('./hrm-approval-policy.js', () => ({
  ...jest.requireActual('./hrm-approval-policy.js'),
  assignedKindsWithoutPermission: (...args: unknown[]) => compute(...args),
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
