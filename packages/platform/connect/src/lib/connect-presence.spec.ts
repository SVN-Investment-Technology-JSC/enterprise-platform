import { CONNECT_DEFAULT_ACCOUNT_PRIVACY, parsePresenceIds, partnerRouteAllowed } from '@enterprise-platform/contracts-connect';
import { connectPresenceSpace } from '@enterprise-platform/contracts-realtime';
import { ConnectPresence, NO_PRESENCE, presenceSourceFromEnv, type PresenceSource, type PresenceState } from './connect-presence';
import type { Viewer } from './connect-chat.service';

const TENANT = '11111111-1111-4111-8111-111111111111';
const C1 = 'c1000000-0000-4000-8000-000000000001';
const C2 = 'c2000000-0000-4000-8000-000000000002';
const C3 = 'c3000000-0000-4000-8000-000000000003';
const C4 = 'c4000000-0000-4000-8000-000000000004';
const K1 = 'a1000000-0000-4000-8000-000000000001';
const K2 = 'a2000000-0000-4000-8000-000000000002';
const K3 = 'a3000000-0000-4000-8000-000000000003';
const ME = 'e1000000-0000-4000-8000-000000000001';
const OTHER_STAFF = 'e2000000-0000-4000-8000-000000000002';
const POSTER = 'e3000000-0000-4000-8000-000000000003';

const staff: Viewer = { type: 'staff', id: ME, name: 'Tôi', scope: { userId: ME, viewAll: false, inboxShared: false, messageAny: false } };
const customer: Viewer = { type: 'customer', id: K1, name: 'Khách' };

/** DB giả: trả theo câu SQL (bảng nào) — chỉ những truy vấn ConnectPresence dùng. */
function fakeDb(data: { conversations?: unknown[]; customerConversations?: unknown[]; posters?: unknown[]; recipients?: unknown[]; presenceHidden?: string[] }) {
  const query = jest.fn(async (sql: string, params: unknown[]) => {
    if (sql.includes('information_schema.columns')) return { rows: [{ ready: data.presenceHidden !== undefined }] };
    if (sql.includes('FROM chat_schema.user_settings')) return { rows: (data.presenceHidden ?? []).filter((id) => (params[0] as string[]).includes(id)).map((user_id) => ({ user_id })) };
    if (sql.includes('row_number()')) return { rows: data.posters ?? [] };
    if (sql.includes('JOIN connect_schema.participants p ON p.conversation_id = c.id')) return { rows: (data.customerConversations ?? []).filter((row) => (params[0] as string[]).includes((row as { id: string }).id)) };
    if (sql.includes('SELECT DISTINCT s.id')) return { rows: data.recipients ?? [] };
    if (sql.includes('FROM connect_schema.conversations c')) return { rows: (data.conversations ?? []).filter((row) => (params[0] as string[]).includes((row as { id: string }).id)) };
    throw new Error(`SQL lạ: ${sql}`);
  });
  return { query };
}

function build(options: { db: ReturnType<typeof fakeDb>; visible?: string[]; hidden?: string[]; states?: Record<string, PresenceState> }) {
  const reads: Array<{ space: string; ids: readonly string[] }> = [];
  const source: PresenceSource = {
    read: async (space, ids) => {
      reads.push({ space, ids });
      return new Map(ids.filter((id) => options.states?.[id]).map((id) => [id, options.states?.[id] as PresenceState]));
    },
  };
  const scope = {
    context: jest.fn(async () => ({ userId: ME, viewAll: false, inboxShared: false, messageAny: false, unitChain: [], branchUserIds: [] })),
    visibleCustomerIds: jest.fn(async (_db: unknown, _ctx: unknown, ids: readonly string[]) => new Set(ids.filter((id) => (options.visible ?? []).includes(id)))),
  };
  const privacy = {
    of: jest.fn(async (_t: string, _db: unknown, ids: readonly string[]) => new Map(ids.map((id) => [id, { ...CONNECT_DEFAULT_ACCOUNT_PRIVACY, showOnlineStatus: !(options.hidden ?? []).includes(id) }]))),
    one: jest.fn(async (_t: string, _db: unknown, id: string) => ({ ...CONNECT_DEFAULT_ACCOUNT_PRIVACY, showOnlineStatus: !(options.hidden ?? []).includes(id) })),
  };
  const databases = { pool: jest.fn(async () => options.db), transaction: jest.fn() };
  const presence = new ConnectPresence(databases as never, { scope, privacy } as never, source, () => 1_000);
  return { presence, reads, scope, privacy };
}

describe('ConnectPresence: nhân viên xem khách', () => {
  const conversations = [
    { id: C1, customer_id: K1, peer_staff_id: null },
    { id: C2, customer_id: K2, peer_staff_id: null },
    // Hội thoại riêng của nhân viên khác với khách K3: không bao giờ lộ cho tôi.
    { id: C3, customer_id: K3, peer_staff_id: OTHER_STAFF },
    // Hội thoại riêng của chính tôi với K3: được.
    { id: C4, customer_id: K3, peer_staff_id: ME },
  ];

  it('chỉ khách trong phạm vi, hội thoại riêng của chính mình, khách bật hiện trạng thái; đọc ở không gian connect:<tenant>', async () => {
    const { presence, reads, scope } = build({
      db: fakeDb({ conversations }),
      visible: [K1],
      hidden: [],
      states: { [K1]: { online: true, lastSeenAt: null }, [K2]: { online: false, lastSeenAt: '2026-12-29T07:00:00.000Z' }, [K3]: { online: false, lastSeenAt: '2026-12-29T06:00:00.000Z' } },
    });
    const result = await presence.forStaff(TENANT, staff, `${C1},${C2},${C3},${C4}`);
    expect(result.items).toEqual([
      { conversationId: C4, participantType: 'customer', participantId: K3, online: false, lastSeenAt: '2026-12-29T06:00:00.000Z' },
      { conversationId: C1, participantType: 'customer', participantId: K1, online: true, lastSeenAt: null },
    ]);
    // K2 ngoài phạm vi: không hỏi trạng thái của K2.
    expect(scope.visibleCustomerIds).toHaveBeenCalledWith(expect.anything(), expect.anything(), [K1, K2]);
    expect(reads).toEqual([{ space: connectPresenceSpace(TENANT), ids: [K3, K1] }]);
  });

  it('khách tắt "Hiện trạng thái trực tuyến": không có mục nào, không đọc trạng thái', async () => {
    const { presence, reads } = build({ db: fakeDb({ conversations }), visible: [K1], hidden: [K1, K3], states: { [K1]: { online: true, lastSeenAt: null } } });
    expect((await presence.forStaff(TENANT, staff, [C1, C4])).items).toEqual([]);
    expect(reads.every((read) => read.ids.length === 0)).toBe(true);
  });

  it('mã sai, nhóm, khách xem bằng đường nhân viên: rỗng; chưa biết trạng thái (Valkey lỗi) thì không có mục', async () => {
    const { presence } = build({ db: fakeDb({ conversations }), visible: [K1] });
    expect((await presence.forStaff(TENANT, staff, 'rác,1')).items).toEqual([]);
    expect((await presence.forStaff(TENANT, customer, C1)).items).toEqual([]);
    expect((await presence.forStaff(TENANT, staff, C1)).items).toEqual([]);
  });
});

describe('ConnectPresence: khách xem nhân viên', () => {
  it('chỉ hội thoại 1-1 mình là thành viên; người phụ trách + nhân viên đã nhắn (tối đa 5), đọc ở không gian của công ty', async () => {
    const db = fakeDb({
      customerConversations: [{ id: C1, owner: OTHER_STAFF }],
      posters: [{ conversation_id: C1, sender_id: POSTER }, { conversation_id: C1, sender_id: OTHER_STAFF }],
    });
    const { presence, reads } = build({ db, states: { [OTHER_STAFF]: { online: true, lastSeenAt: null }, [POSTER]: { online: false, lastSeenAt: '2026-12-29T05:00:00.000Z' } } });
    const result = await presence.forCustomer(TENANT, customer, [C1, C2]);
    expect(result.items).toEqual([
      { conversationId: C1, participantType: 'staff', participantId: OTHER_STAFF, online: true, lastSeenAt: null },
      { conversationId: C1, participantType: 'staff', participantId: POSTER, online: false, lastSeenAt: '2026-12-29T05:00:00.000Z' },
    ]);
    expect(reads).toEqual([{ space: TENANT, ids: [OTHER_STAFF, POSTER] }]);
    // Câu hỏi luôn ràng buộc chính khách đang xem (không lấy hội thoại của khách khác).
    expect(db.query.mock.calls.find(([sql]) => String(sql).includes('participant_id = $2'))?.[1]).toEqual([[C1, C2], K1]);
  });

  it('nhân viên bật "Ẩn trạng thái hoạt động" (chat nội bộ): khách không thấy, không đọc trạng thái của họ', async () => {
    const db = fakeDb({
      customerConversations: [{ id: C1, owner: OTHER_STAFF }],
      posters: [{ conversation_id: C1, sender_id: POSTER }],
      presenceHidden: [POSTER],
    });
    const { presence, reads } = build({ db, states: { [OTHER_STAFF]: { online: true, lastSeenAt: null }, [POSTER]: { online: true, lastSeenAt: null } } });
    expect((await presence.forCustomer(TENANT, customer, [C1])).items).toEqual([
      { conversationId: C1, participantType: 'staff', participantId: OTHER_STAFF, online: true, lastSeenAt: null },
    ]);
    expect(reads).toEqual([{ space: TENANT, ids: [OTHER_STAFF] }]);
  });

  it('không là thành viên / nhân viên gọi đường khách: rỗng', async () => {
    const { presence, reads } = build({ db: fakeDb({ customerConversations: [] }) });
    expect((await presence.forCustomer(TENANT, customer, C1)).items).toEqual([]);
    expect((await presence.forCustomer(TENANT, staff, C1)).items).toEqual([]);
    expect(reads).toEqual([]);
  });
});

describe('ConnectPresence: ai nhận tín hiệu', () => {
  it('khách bật hiện trạng thái: nhân viên của các hội thoại 1-1; tắt: không ai', async () => {
    const on = build({ db: fakeDb({ recipients: [{ id: ME }, { id: OTHER_STAFF }] }) });
    expect(await on.presence.recipients(TENANT, K1)).toEqual([ME, OTHER_STAFF]);
    const off = build({ db: fakeDb({ recipients: [{ id: ME }] }), hidden: [K1] });
    expect(await off.presence.recipients(TENANT, K1)).toEqual([]);
  });
});

describe('hợp đồng trạng thái trực tuyến', () => {
  it('parsePresenceIds: chỉ UUID, chữ thường, bỏ trùng, tối đa 50; nhận cả mảng', () => {
    expect(parsePresenceIds(`${C1.toUpperCase()}, ${C1},rác`)).toEqual([C1]);
    expect(parsePresenceIds([C1, `${C2},${C3}`])).toEqual([C1, C2, C3]);
    const many = Array.from({ length: 60 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    expect(parsePresenceIds(many.join(','))).toHaveLength(50);
    expect(parsePresenceIds(undefined)).toEqual([]);
  });

  it('tài khoản ERP làm khách gọi được qua cầu nối (partner/<mã-dn>/chat/presence)', () => {
    expect(partnerRouteAllowed('chat/presence')).toBe(true);
  });

  it('không đặt VALKEY_URL: không biết ai trực tuyến (rỗng)', async () => {
    expect(presenceSourceFromEnv({})).toBe(NO_PRESENCE);
    expect((await NO_PRESENCE.read(TENANT, [ME], 0)).size).toBe(0);
  });
});
