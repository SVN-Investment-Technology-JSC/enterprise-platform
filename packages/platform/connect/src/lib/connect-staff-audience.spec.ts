import { audienceActor, audienceOf, type AudienceFacts } from './connect-staff-audience.js';
import type { ScopeActor, ScopeContext } from './connect-scope.js';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = (n: number, flags: Partial<ScopeActor> = {}): ScopeActor => ({ userId: U(n), viewAll: false, inboxShared: false, messageAny: false, personalOnly: false, ...flags });
const facts = (over: Partial<AudienceFacts> = {}): AudienceFacts => ({ kind: 'direct', peerStaffId: null, ownerId: U(1), shareLevel: 'private', staffMembers: [], userShares: [], unitShares: [], ...over });
const noBranch = async (): Promise<ScopeContext> => {
  throw new Error('không được hỏi nhánh');
};

describe('Người thấy hội thoại khách (tín hiệu realtime tới nhân viên)', () => {
  it('quyền: chỉ người có quyền vào Connect; chỉ có quyền mời = phạm vi hẹp; quản trị / tenant.manage có hết', () => {
    expect(audienceActor(U(1), false, [])).toBeNull();
    expect(audienceActor(U(1), false, ['connect.invite.manage'])).toMatchObject({ personalOnly: true, viewAll: false, inboxShared: false });
    expect(audienceActor(U(1), false, ['connect.inbox.view', 'connect.inbox.shared'])).toMatchObject({ personalOnly: false, inboxShared: true, viewAll: false });
    // "Xem tất cả" bao hàm quyền hộp thư (bảng quyền bao hàm của identity), như `staffCan`.
    expect(audienceActor(U(1), false, ['connect.customer.view_all'])).toMatchObject({ viewAll: true, personalOnly: false });
    expect(audienceActor(U(1), true, [])).toMatchObject({ viewAll: true, inboxShared: true });
    expect(audienceActor(U(1), false, ['tenant.manage'])).toMatchObject({ viewAll: true });
  });

  it('khách riêng tư: người phụ trách, thành viên, người được giao, người xem tất cả; người cùng công ty khác thì KHÔNG', async () => {
    const holders = [actor(1), actor(2), actor(3, { viewAll: true }), actor(4), actor(5, { inboxShared: true })];
    const ids = await audienceOf(facts({ staffMembers: [U(2)], userShares: [U(6)] }), holders, noBranch);
    expect(ids.sort()).toEqual([U(1), U(2), U(3), U(6)].sort());
    expect(ids).not.toContain(U(4));
    // Hộp thư chung chỉ thấy khách CHƯA có người phụ trách.
    expect(ids).not.toContain(U(5));
  });

  it('chưa ai phụ trách: người có Hộp thư chung (trừ người chỉ có quyền mời); toàn công ty: mọi người dùng hộp thư', async () => {
    const holders = [actor(4), actor(5, { inboxShared: true }), actor(7, { personalOnly: true })];
    expect(await audienceOf(facts({ ownerId: null }), holders, noBranch)).toEqual([U(5)]);
    expect((await audienceOf(facts({ shareLevel: 'company' }), holders, noBranch)).sort()).toEqual([U(1), U(4), U(5)].sort());
  });

  it('mức "Phòng ban" và giao cho đơn vị: theo nhánh của từng người (chỉ hỏi nhánh khi cần)', async () => {
    const contexts = new Map<string, ScopeContext>([
      [U(4), { ...actor(4), unitChain: ['unit-a'], branchUserIds: [U(1)] }],
      [U(5), { ...actor(5), unitChain: ['unit-b'], branchUserIds: [] }],
      [U(8), { ...actor(8), unitChain: ['unit-share'], branchUserIds: [] }],
    ]);
    const asked: string[] = [];
    const contextOf = async (a: ScopeActor) => {
      asked.push(a.userId);
      return contexts.get(a.userId) as ScopeContext;
    };
    const ids = await audienceOf(facts({ shareLevel: 'unit', unitShares: ['unit-share'] }), [actor(1), actor(4), actor(5), actor(8)], contextOf);
    expect(ids.sort()).toEqual([U(1), U(4), U(8)].sort());
    // Người phụ trách đã thấy bằng luật rẻ: không hỏi nhánh.
    expect(asked).not.toContain(U(1));
  });

  it('nhóm khách: CHỈ thành viên (người xem tất cả, quản trị cũng không); 1-1 riêng: chỉ đúng nhân viên đó', async () => {
    const holders = [actor(3, { viewAll: true }), actor(5, { inboxShared: true })];
    expect(await audienceOf(facts({ kind: 'group', ownerId: null, staffMembers: [U(2), U(2)] }), holders, noBranch)).toEqual([U(2)]);
    expect(await audienceOf(facts({ peerStaffId: U(9), staffMembers: [U(2)] }), holders, noBranch)).toEqual([U(9)]);
  });
});
