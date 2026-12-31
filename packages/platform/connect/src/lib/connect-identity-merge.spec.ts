import { CONNECT_PARTNER_ERRORS } from '@enterprise-platform/contracts-connect';
import { HttpException, UnauthorizedException } from '@nestjs/common';
import type { AccountRow } from './connect-account-store.js';
import {
  ConnectIdentityMerge,
  MERGE_ATTEMPTS,
  mergeCompanies,
  mergeStatusOf,
  planIdentityMerge,
  type MergeFacts,
  type MergeIdentityState,
  type MergeMembership,
  type MergePlatformTx,
  type MergeRepo,
  type MoveOutcome,
} from './connect-identity-merge.js';
import type { PartnerStaff } from './connect-partner.service.js';
import { ConnectIdentityMergeController } from './connect-identity-merge.controller.js';
import { splitPartnerPath } from './connect-partner-request.js';

const A = { id: '11111111-1111-4111-8111-111111111111', code: 'cty-a', name: 'Công ty A' };
const B = { id: '22222222-2222-4222-8222-222222222222', code: 'cty-b', name: 'Công ty B' };
const C = { id: '33333333-3333-4333-8333-333333333333', code: 'cty-c', name: 'Công ty C' };
const D = { id: '44444444-4444-4444-8444-444444444444', code: 'cty-d', name: 'Công ty D' };
const P = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; // tài khoản SĐT (giữ lại)
const E = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'; // danh tính không số của liên kết ERP (bị gộp)
const STAFF: PartnerStaff = { tenantId: A.id, tenantSlug: A.code, userId: '99999999-9999-4999-8999-999999999999', displayName: 'Hồ Thọ' };
const OTHER_USER = '88888888-8888-4888-8888-888888888888';
const CTX = { ip: '203.0.113.9', userAgent: 'jest' };

const acc = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const member = (t: { id: string; code: string; name: string }, accountId: string, extra: Partial<MergeMembership> = {}): MergeMembership => ({
  tenantId: t.id, tenantCode: t.code, tenantName: t.name, accountId, status: 'active', tenantActive: true, ...extra,
});
const identity = (id: string, extra: Partial<MergeIdentityState> = {}): MergeIdentityState => ({ id, status: 'active', hasPhone: false, hasPassword: false, ...extra });

async function rejects(promise: Promise<unknown>, status: number, code?: string): Promise<Record<string, unknown>> {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(HttpException);
  expect((error as HttpException).getStatus()).toBe(status);
  const body = (error as HttpException).getResponse() as Record<string, unknown>;
  if (code) expect(body['code']).toBe(code);
  return body;
}

describe('planIdentityMerge (quyết định gộp, thuần)', () => {
  const base = (extra: Partial<MergeFacts> = {}): MergeFacts => ({
    staffTenantId: A.id, staffUserId: STAFF.userId, survivor: identity(P, { hasPhone: true, hasPassword: true }), survivorLink: null, absorbed: identity(E),
    survivorMemberships: [member(C, acc(1))], absorbedMemberships: [member(B, acc(2))], absorbedHasPersonal: false, ...extra,
  });

  it('liên kết đã trỏ đúng tài khoản SĐT: đã gộp', () => {
    expect(planIdentityMerge(base({ absorbed: identity(P), survivorLink: { tenantId: A.id, userId: STAFF.userId } }))).toEqual({ kind: 'already' });
  });

  it('tài khoản SĐT đã gắn tài khoản ERP KHÁC (cùng công ty hay công ty khác): từ chối', () => {
    expect(planIdentityMerge(base({ survivorLink: { tenantId: A.id, userId: OTHER_USER } }))).toEqual({ kind: 'linked' });
    expect(planIdentityMerge(base({ survivorLink: { tenantId: B.id, userId: STAFF.userId } }))).toEqual({ kind: 'linked' });
  });

  it('danh tính ERP có số, mật khẩu hoặc vùng Cá nhân: không gộp tự động', () => {
    expect(planIdentityMerge(base({ absorbed: identity(E, { hasPhone: true }) }))).toEqual({ kind: 'unsupported' });
    expect(planIdentityMerge(base({ absorbed: identity(E, { hasPassword: true }) }))).toEqual({ kind: 'unsupported' });
    expect(planIdentityMerge(base({ absorbedHasPersonal: true }))).toEqual({ kind: 'unsupported' });
  });

  it('cùng là khách của một doanh nghiệp (kể cả đã rời hoặc doanh nghiệp tạm dừng): trùng, chỉ liệt kê doanh nghiệp trùng', () => {
    const plan = planIdentityMerge(base({
      survivorMemberships: [member(B, acc(1), { status: 'left' }), member(C, acc(3), { tenantActive: false })],
      absorbedMemberships: [member(B, acc(2)), member(C, acc(4)), member(D, acc(5))],
    }));
    expect(plan).toEqual({ kind: 'conflict', conflicts: [member(B, acc(2)), member(C, acc(4))] });
  });

  it('không trùng: chuyển MỌI doanh nghiệp của danh tính ERP (kể cả dòng đã rời); công ty của chính mình ở tài khoản SĐT không phải trùng', () => {
    const plan = planIdentityMerge(base({ survivorMemberships: [member(A, acc(1)), member(C, acc(3))], absorbedMemberships: [member(B, acc(2)), member(D, acc(5), { status: 'left' })] }));
    expect(plan).toEqual({ kind: 'merge', move: [member(B, acc(2)), member(D, acc(5), { status: 'left' })] });
    expect(mergeStatusOf(plan)).toBe('ready');
  });

  it('chưa từng vào bằng ERP: chỉ tạo liên kết (không chuyển gì)', () => {
    expect(planIdentityMerge(base({ absorbed: null, absorbedMemberships: [] }))).toEqual({ kind: 'merge', move: [] });
  });
});

describe('mergeCompanies', () => {
  it('chỉ doanh nghiệp đang hoạt động (cả hai phía), không trùng, theo tên; đánh dấu công ty của mình', () => {
    const list = mergeCompanies([member(C, acc(1)), member(A, acc(2)), member(B, acc(3), { status: 'left' }), member(D, acc(4), { tenantActive: false }), member(C, acc(5))], A.id);
    expect(list).toEqual([{ tenantCode: A.code, tenantName: A.name, ownCompany: true }, { tenantCode: C.code, tenantName: C.name, ownCompany: false }]);
    expect(mergeCompanies([member(B, acc(3), { status: 'left' })], A.id, false)).toEqual([{ tenantCode: B.code, tenantName: B.name, ownCompany: false }]);
  });
});

/* ------------------------------- Kho giả: DB nền tảng (giao dịch chụp) + DB từng doanh nghiệp ------------------------------- */

interface LinkRow { id: string; identityId: string; tenantId: string; userId: string; revoked: boolean }
interface PlatformState {
  links: LinkRow[];
  identities: Record<string, MergeIdentityState>;
  memberships: Array<{ -readonly [K in keyof MergeMembership]: MergeMembership[K] } & { identityId: string }>;
  personal: string[];
  audit: Array<{ identityId: string; action: string; detail: Record<string, unknown> }>;
}

function fakeRepo(initial: PlatformState, tenants: Record<string, Record<string, string | null>>) {
  let state: PlatformState = structuredClone(initial);
  let linkSeq = 0;
  const hooks: { failCommit?: 'before' | 'after'; afterCommit?: (s: PlatformState) => void; failTenant?: string; transactions: number; moves: string[]; reverts: string[] } = { transactions: 0, moves: [], reverts: [] };
  const txOf = (s: PlatformState): MergePlatformTx => ({
    lockStaff: async () => undefined,
    activeLink: async (tenantId, userId) => {
      const l = s.links.find((x) => x.tenantId === tenantId && x.userId === userId && !x.revoked);
      return l ? { id: l.id, identityId: l.identityId } : null;
    },
    identities: async (ids) => new Map(ids.filter((id) => s.identities[id]).map((id) => [id, s.identities[id]])),
    linkOfIdentity: async (identityId) => {
      const l = s.links.find((x) => x.identityId === identityId && !x.revoked);
      return l ? { tenantId: l.tenantId, userId: l.userId } : null;
    },
    memberships: async (identityId) =>
      s.memberships.filter((m) => m.identityId === identityId).map((m) => ({ tenantId: m.tenantId, tenantCode: m.tenantCode, tenantName: m.tenantName, accountId: m.accountId, status: m.status, tenantActive: m.tenantActive })),
    hasPersonal: async (identityId) => s.personal.includes(identityId),
    moveMembership: async (tenantId, from, to) => {
      for (const m of s.memberships) if (m.identityId === from && m.tenantId === tenantId) m.identityId = to;
    },
    relink: async (oldId, tenantId, userId, identityId) => {
      const old = s.links.find((l) => l.id === oldId);
      if (old) old.revoked = true;
      if (s.links.some((l) => !l.revoked && (l.identityId === identityId || (l.tenantId === tenantId && l.userId === userId)))) throw new Error('unique violation');
      s.links.push({ id: `link-${++linkSeq}`, identityId, tenantId, userId, revoked: false });
    },
    retire: async (identityId) => {
      s.identities[identityId] = { ...s.identities[identityId], status: 'left' };
      for (const m of s.memberships) if (m.identityId === identityId) m.status = 'left';
    },
    audit: async (identityId, action, detail) => {
      s.audit.push({ identityId, action, detail });
    },
  });
  const repo: MergeRepo = {
    platform: async (work) => {
      hooks.transactions += 1;
      const draft = structuredClone(state);
      const result = await work(txOf(draft));
      if (hooks.failCommit === 'before') {
        hooks.failCommit = undefined;
        throw new Error('commit failed');
      }
      state = draft;
      if (hooks.failCommit === 'after') {
        hooks.failCommit = undefined;
        throw new Error('connection lost after commit');
      }
      const after = hooks.afterCommit;
      hooks.afterCommit = undefined;
      after?.(state);
      return result;
    },
    moveAccount: async (tenantId, accountId, from, to): Promise<MoveOutcome> => {
      if (hooks.failTenant === tenantId) throw new Error('tenant db down');
      const accounts = tenants[tenantId] ?? {};
      if (!(accountId in accounts)) return 'missing';
      if (accounts[accountId] === to) return 'already';
      if (accounts[accountId] !== from) return 'conflict';
      if (Object.entries(accounts).some(([id, owner]) => id !== accountId && owner === to)) return 'conflict';
      accounts[accountId] = to;
      hooks.moves.push(tenantId);
      return 'moved';
    },
    revertAccount: async (tenantId, accountId, from, to) => {
      const accounts = tenants[tenantId] ?? {};
      if (accounts[accountId] === to) accounts[accountId] = from;
      hooks.reverts.push(tenantId);
    },
  };
  return { repo, hooks, state: () => state, tenants };
}

const ownerRow = { id: P, phone_e164: '+84901234567', display_name: 'Thọ (SĐT)', status: 'active' } as unknown as AccountRow;

function setup(platform: Partial<PlatformState> = {}, tenants: Record<string, Record<string, string | null>> = {}) {
  const initial: PlatformState = {
    links: [{ id: 'link-0', identityId: E, tenantId: A.id, userId: STAFF.userId, revoked: false }],
    identities: { [P]: identity(P, { hasPhone: true, hasPassword: true }), [E]: identity(E) },
    memberships: [
      { ...member(A, acc(1)), identityId: P }, // công ty của chính mình (SĐT)
      { ...member(C, acc(3)), identityId: P },
      { ...member(B, acc(2)), identityId: E },
      { ...member(D, acc(4)), identityId: E },
    ],
    personal: [],
    audit: [],
    ...platform,
  };
  const db = {
    [A.id]: { [acc(1)]: P },
    [B.id]: { [acc(2)]: E, [acc(20)]: null },
    [C.id]: { [acc(3)]: P },
    [D.id]: { [acc(4)]: E },
    ...tenants,
  };
  const fake = fakeRepo(initial, db);
  const verifyOwnership = jest.fn(async () => ownerRow);
  const throttle = jest.fn(async () => undefined);
  const logs: string[] = [];
  const service = new ConnectIdentityMerge({ verifyOwnership }, fake.repo, { throttle }, (m) => logs.push(m));
  return { ...fake, service, verifyOwnership, throttle, logs };
}

const BODY = { phone: '0901234567', password: 'mat-khau-chung-1' };

describe('ConnectIdentityMerge.preview', () => {
  it('giới hạn theo người dùng ERP rồi mới so mật khẩu; sai mật khẩu: 400 merge_login_failed (không phải 401 của phiên nhân viên), không chạm DB nền tảng', async () => {
    const t = setup();
    t.verifyOwnership.mockRejectedValueOnce(new UnauthorizedException('Số điện thoại hoặc mật khẩu không đúng.'));
    const body = await rejects(t.service.preview(STAFF, BODY, CTX), 400, CONNECT_PARTNER_ERRORS.mergeLoginFailed);
    expect(body['message']).toBe('Số điện thoại hoặc mật khẩu không đúng.');
    expect(t.throttle).toHaveBeenCalledWith(`partner:merge:${A.id}:${STAFF.userId}`, MERGE_ATTEMPTS.limit, MERGE_ATTEMPTS.windowSeconds);
    expect(t.verifyOwnership).toHaveBeenCalledWith(BODY.phone, BODY.password, CTX);
    expect(t.hooks.transactions).toBe(0);
  });

  it('lỗi khác của bước so mật khẩu (503 chưa sẵn sàng) đi nguyên lên', async () => {
    const t = setup();
    t.verifyOwnership.mockRejectedValueOnce(new HttpException('Chưa sẵn sàng', 503));
    await rejects(t.service.merge(STAFF, BODY, CTX), 503);
  });

  it('bị giới hạn theo người dùng: không so mật khẩu', async () => {
    const t = setup();
    t.throttle.mockRejectedValueOnce(new HttpException('Thử lại sau', 429));
    await rejects(t.service.preview(STAFF, BODY, CTX), 429);
    expect(t.verifyOwnership).not.toHaveBeenCalled();
  });

  it('gộp được: số che, tên, doanh nghiệp của tài khoản SĐT (công ty mình đánh dấu), không đổi gì', async () => {
    const t = setup();
    const before = structuredClone(t.state());
    const preview = await t.service.preview(STAFF, BODY, CTX);
    expect(preview).toEqual({
      status: 'ready', phoneMasked: expect.stringContaining('567'), displayName: 'Thọ (SĐT)',
      companies: [{ tenantCode: A.code, tenantName: A.name, ownCompany: true }, { tenantCode: C.code, tenantName: C.name, ownCompany: false }], conflicts: [],
    });
    expect(preview.phoneMasked).not.toContain('901234');
    expect(t.state()).toEqual(before);
    expect(t.hooks.moves).toEqual([]);
  });

  it('trùng doanh nghiệp: status conflict kèm danh sách', async () => {
    const t = setup({ memberships: [{ ...member(B, acc(5)), identityId: P }, { ...member(B, acc(2)), identityId: E }] });
    expect(await t.service.preview(STAFF, BODY, CTX)).toMatchObject({ status: 'conflict', conflicts: [{ tenantCode: B.code, tenantName: B.name, ownCompany: false }] });
  });

  it('đã gắn tài khoản ERP khác: linked; đã gộp: already', async () => {
    const linked = setup({ links: [{ id: 'l', identityId: P, tenantId: A.id, userId: OTHER_USER, revoked: false }] });
    expect((await linked.service.preview(STAFF, BODY, CTX)).status).toBe('linked');
    const done = setup({ links: [{ id: 'l', identityId: P, tenantId: A.id, userId: STAFF.userId, revoked: false }] });
    expect((await done.service.preview(STAFF, BODY, CTX)).status).toBe('already');
  });
});

describe('ConnectIdentityMerge.merge', () => {
  it('gộp: tài khoản ERP-khách ở B và D đổi sang P (mã tài khoản giữ nguyên), dòng nền tảng chuyển theo, liên kết trỏ P, E ngừng, có nhật ký', async () => {
    const t = setup();
    const result = await t.service.merge(STAFF, BODY, CTX);
    expect(result).toEqual({
      already: false, movedTenants: 2,
      companies: [A, B, C, D].map((x) => ({ tenantCode: x.code, tenantName: x.name, ownCompany: x.id === A.id })),
    });
    expect(t.tenants[B.id]).toEqual({ [acc(2)]: P, [acc(20)]: null });
    expect(t.tenants[D.id]).toEqual({ [acc(4)]: P });
    expect(t.tenants[A.id]).toEqual({ [acc(1)]: P });
    const s = t.state();
    expect(s.memberships.filter((m) => m.identityId === E)).toEqual([]);
    expect(s.memberships.filter((m) => m.identityId === P).map((m) => [m.tenantId, m.accountId])).toEqual([[A.id, acc(1)], [C.id, acc(3)], [B.id, acc(2)], [D.id, acc(4)]]);
    expect(s.links.filter((l) => !l.revoked)).toEqual([expect.objectContaining({ identityId: P, tenantId: A.id, userId: STAFF.userId })]);
    expect(s.links.find((l) => l.id === 'link-0')?.revoked).toBe(true);
    expect(s.identities[E].status).toBe('left');
    expect(s.identities[P].status).toBe('active');
    expect(s.audit).toEqual([
      { identityId: P, action: 'identity.erp-merge', detail: { erpTenantId: A.id, erpUserId: STAFF.userId, absorbed: E, tenants: [B.id, D.id] } },
      { identityId: E, action: 'identity.merged-into', detail: { into: P, erpTenantId: A.id, erpUserId: STAFF.userId } },
    ]);
  });

  it('gọi lại sau khi đã gộp: already, không đổi gì', async () => {
    const t = setup();
    await t.service.merge(STAFF, BODY, CTX);
    const after = structuredClone(t.state());
    const moves = t.hooks.moves.length;
    expect(await t.service.merge(STAFF, BODY, CTX)).toMatchObject({ already: true, movedTenants: 0 });
    expect(t.state()).toEqual(after);
    expect(t.hooks.moves).toHaveLength(moves);
  });

  it('chưa từng vào bằng ERP: chỉ tạo liên kết tới P (các doanh nghiệp của P mở được bằng ERP)', async () => {
    const t = setup({ links: [], memberships: [{ ...member(C, acc(3)), identityId: P }] });
    expect(await t.service.merge(STAFF, BODY, CTX)).toEqual({ already: false, movedTenants: 0, companies: [{ tenantCode: C.code, tenantName: C.name, ownCompany: false }] });
    expect(t.state().links).toEqual([expect.objectContaining({ identityId: P, tenantId: A.id, userId: STAFF.userId, revoked: false })]);
    expect(t.state().audit.map((a) => a.action)).toEqual(['identity.erp-merge']);
  });

  it('trùng doanh nghiệp: 409 merge_conflict kèm tên, không đổi gì', async () => {
    const t = setup({ memberships: [{ ...member(B, acc(5)), identityId: P }, { ...member(B, acc(2)), identityId: E }, { ...member(D, acc(4)), identityId: E }] });
    const before = structuredClone(t.state());
    const body = await rejects(t.service.merge(STAFF, BODY, CTX), 409, CONNECT_PARTNER_ERRORS.mergeConflict);
    expect(body['conflicts']).toEqual([{ tenantCode: B.code, tenantName: B.name, ownCompany: false }]);
    expect(String(body['message'])).toContain(B.name);
    expect(t.state()).toEqual(before);
    expect(t.hooks.moves).toEqual([]);
  });

  it('đã gắn tài khoản ERP khác: 409 merge_linked; danh tính ERP có vùng Cá nhân: 409 merge_unsupported', async () => {
    const linked = setup({ links: [{ id: 'link-0', identityId: E, tenantId: A.id, userId: STAFF.userId, revoked: false }, { id: 'x', identityId: P, tenantId: B.id, userId: OTHER_USER, revoked: false }] });
    await rejects(linked.service.merge(STAFF, BODY, CTX), 409, CONNECT_PARTNER_ERRORS.mergeLinked);
    expect(linked.hooks.moves).toEqual([]);
    const personal = setup({ personal: [E] });
    await rejects(personal.service.merge(STAFF, BODY, CTX), 409, CONNECT_PARTNER_ERRORS.mergeUnsupported);
  });

  it('DB của doanh nghiệp đã có tài khoản của P (nền tảng lệch): 409 merge_conflict, doanh nghiệp đã đổi trước đó được trả lại, nền tảng không đổi', async () => {
    // B đổi trước (theo thứ tự), rồi D phát hiện P đã có tài khoản ở DB của D.
    const t = setup({}, { [D.id]: { [acc(4)]: E, [acc(40)]: P } });
    const before = structuredClone(t.state());
    await rejects(t.service.merge(STAFF, BODY, CTX), 409, CONNECT_PARTNER_ERRORS.mergeConflict);
    expect(t.hooks.moves).toEqual([B.id]);
    expect(t.hooks.reverts).toEqual([B.id]);
    expect(t.tenants[B.id][acc(2)]).toBe(E);
    expect(t.state()).toEqual(before);
  });

  it('DB một doanh nghiệp lỗi giữa chừng: trả lại các doanh nghiệp đã đổi, lỗi đi lên, liên kết vẫn như cũ (gọi lại được)', async () => {
    const t = setup();
    t.hooks.failTenant = D.id;
    await expect(t.service.merge(STAFF, BODY, CTX)).rejects.toThrow('tenant db down');
    expect(t.tenants[B.id][acc(2)]).toBe(E);
    expect(t.state().links.filter((l) => !l.revoked)).toEqual([expect.objectContaining({ identityId: E })]);
    t.hooks.failTenant = undefined;
    expect(await t.service.merge(STAFF, BODY, CTX)).toMatchObject({ already: false, movedTenants: 2 });
    expect(t.tenants[B.id][acc(2)]).toBe(P);
  });

  it('COMMIT nền tảng lỗi: trả lại doanh nghiệp đã đổi', async () => {
    const t = setup();
    t.hooks.failCommit = 'before';
    await expect(t.service.merge(STAFF, BODY, CTX)).rejects.toThrow('commit failed');
    expect(t.tenants[B.id][acc(2)]).toBe(E);
    expect(t.tenants[D.id][acc(4)]).toBe(E);
    expect(t.state().identities[E].status).toBe('active');
  });

  it('mất kết nối SAU khi COMMIT: KHÔNG trả lại (nền tảng đã trỏ P), gọi lại thì already', async () => {
    const t = setup();
    t.hooks.failCommit = 'after';
    await expect(t.service.merge(STAFF, BODY, CTX)).rejects.toThrow('connection lost after commit');
    expect(t.hooks.reverts).toEqual([]);
    expect(t.tenants[B.id][acc(2)]).toBe(P);
    expect(t.logs.some((l) => l.includes('undo skipped'))).toBe(true);
    expect(await t.service.merge(STAFF, BODY, CTX)).toMatchObject({ already: true });
  });

  it('tài khoản ở doanh nghiệp đã mất khỏi DB của doanh nghiệp đó: vẫn chuyển dòng nền tảng (không có gì để mất)', async () => {
    const t = setup({}, { [D.id]: {} });
    expect(await t.service.merge(STAFF, BODY, CTX)).toMatchObject({ movedTenants: 2 });
    expect(t.state().memberships.find((m) => m.tenantId === D.id)?.identityId).toBe(P);
  });

  it('doanh nghiệp được nối vào E đúng lúc gộp (ghi sau COMMIT): chuyển nốt sang P', async () => {
    const F = { id: '55555555-5555-4555-8555-555555555555', code: 'cty-f', name: 'Công ty F' };
    const t = setup({}, { [F.id]: { [acc(6)]: E } });
    t.hooks.afterCommit = (s) => s.memberships.push({ ...member(F, acc(6)), identityId: E });
    await t.service.merge(STAFF, BODY, CTX);
    expect(t.tenants[F.id][acc(6)]).toBe(P);
    expect(t.state().memberships.find((m) => m.tenantId === F.id)?.identityId).toBe(P);
    expect(t.state().audit.map((a) => a.action)).toContain('identity.erp-merge-late');
  });

  it('tài khoản SĐT bị xoá giữa lúc so mật khẩu và lúc khoá: lỗi chung như sai mật khẩu', async () => {
    const t = setup({ identities: { [P]: identity(P, { status: 'left', hasPhone: true }), [E]: identity(E) } });
    await rejects(t.service.merge(STAFF, BODY, CTX), 400, CONNECT_PARTNER_ERRORS.mergeLoginFailed);
    expect(t.hooks.moves).toEqual([]);
  });
});

describe('Route gộp (`partner/merge`, `partner/merge-preview`)', () => {
  it('không đi qua bộ định tuyến cầu nối `partner/<mã-dn>/<đường>` (đường một đoạn)', () => {
    expect(splitPartnerPath('/api/platform/v1/connect/partner/merge')).toBeNull();
    expect(splitPartnerPath('/api/platform/v1/connect/partner/merge-preview')).toBeNull();
  });

  it('xác thực NHÂN VIÊN trước, rồi CSRF, rồi mới tới dịch vụ (cả xem trước lẫn gộp)', async () => {
    const order: string[] = [];
    const bridge = {
      staff: jest.fn(async () => (order.push('staff'), STAFF)),
      requireCsrf: jest.fn(() => void order.push('csrf')),
    };
    const merges = { preview: jest.fn(async () => (order.push('preview'), {})), merge: jest.fn(async () => (order.push('merge'), {})) };
    const controller = new ConnectIdentityMergeController(bridge as never, merges as never);
    const request = { ip: '203.0.113.5', headers: { 'user-agent': 'jest' } } as never;
    await controller.preview(request, BODY);
    await controller.merge(request, BODY);
    expect(order).toEqual(['staff', 'csrf', 'preview', 'staff', 'csrf', 'merge']);
    expect(merges.merge).toHaveBeenCalledWith(STAFF, BODY, expect.objectContaining({ ip: expect.any(String) }));
    bridge.requireCsrf.mockImplementationOnce(() => {
      throw new HttpException('CSRF', 403);
    });
    await expect(controller.merge(request, BODY)).rejects.toThrow('CSRF');
    expect(merges.merge).toHaveBeenCalledTimes(1);
  });
});
