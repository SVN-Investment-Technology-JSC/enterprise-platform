import { HttpInitiatorActorResolver } from './http-initiator-actor.resolver.js';

describe('HttpInitiatorActorResolver', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  const resolver = new HttpInitiatorActorResolver('http://core/organization-contexts');
  const serve = () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        units: [],
        members: [],
        membershipSubjects: {},
        otherMembers: [{ userId: 'chua-xep', displayName: 'Chưa Xếp' }],
      }),
    });
  };

  it('mặc định không nhận tài khoản chưa xếp vào sơ đồ (HRM, Workspace giữ nguyên)', async () => {
    serve();
    await expect(resolver.resolve('t', 'chua-xep')).resolves.toBeNull();
  });

  it('includeUnplaced: nhận tài khoản đang hoạt động chưa xếp; tài khoản khoá không có trong danh sách nên vẫn null', async () => {
    serve();
    const options = { includeUnplaced: true };
    await expect(resolver.resolve('t', 'chua-xep', undefined, options)).resolves.toMatchObject({
      userId: 'chua-xep',
      membershipId: 'chua-xep',
      displayName: 'Chưa Xếp',
      isOverride: false,
      organizationUnitIds: [],
      positionIds: [],
    });
    await expect(resolver.resolve('t', 'da-khoa', undefined, options)).resolves.toBeNull();
  });
});
