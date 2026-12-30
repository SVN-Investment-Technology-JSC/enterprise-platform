import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { parseMessageCryptoConfig, setMessageCryptoConfigForTests } from '@enterprise-platform/contracts-integration/message-crypto';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import { Pool, type PoolClient } from 'pg';
import { ChatService, type ChatDatabases, type ChatStorage } from './chat.service.js';
import { insertAttachment } from './chat.store.js';

const integration = process.env.CORE_CHAT_TEST_ADMIN_URL ? describe : describe.skip;
const TENANT = '11111111-1111-4111-8111-111111111111';

class TestDatabases {
  constructor(private readonly testPool: Pool) {}
  async pool() {
    return this.testPool;
  }
  async transaction<T>(_tenantId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.testPool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

function principal(userId: string, displayName: string): TenantUserPrincipal {
  return { kind: 'tenant-user', userId, sessionId: randomUUID(), email: `${displayName}@test.local`, displayName, roles: [], permissions: [], tenantId: TENANT, tenantSlug: 'test', membershipId: userId };
}

const KEK = randomBytes(32).toString('base64');

/**
 * Tìm kiếm như Zalo (góp ý 31/12): ô tìm của danh sách chat tìm tin và tệp trên MỌI cuộc mình tham gia, không phân biệt dấu ("thong bao" ra "Thông báo");
 * tìm trong một cuộc cũng không phân biệt dấu; "Nhóm của tôi (N)" đếm cả nhóm đã ẩn. Chạy hai lượt: tin bản rõ và tin đã mã hoá (chỉ mục tìm kiếm mù).
 */
for (const mode of ['bản rõ', 'mã hoá'] as const) {
  integration(`Chat nội bộ: tìm kiếm chung + nhóm của tôi (${mode}, PostgreSQL)`, () => {
    const databaseName = `core_chat_find_${mode === 'mã hoá' ? 'enc' : 'plain'}_${randomUUID().replace(/-/g, '')}`;
    let admin: Pool;
    let pool: Pool;
    let chat: ChatService;
    const ids = { an: randomUUID(), binh: randomUUID(), chi: randomUUID() };
    const an = principal(ids.an, 'An');
    const binh = principal(ids.binh, 'Binh');
    const chi = principal(ids.chi, 'Chi');
    const tick = () => new Promise((done) => setTimeout(done, 5));
    /** Gắn một tệp đã tải xong vào tin (như gửi kèm tệp), tên tệp lưu qua lớp mã hoá như thật. */
    const attach = async (conversationId: string, messageId: string, uploadedBy: string, fileName: string) => {
      const id = randomUUID();
      await insertAttachment(pool, { id, conversationId, uploadedBy, fileName, contentType: 'application/pdf', sizeBytes: 1234, storageKey: `k/${id}`, isImage: false });
      await pool.query(`UPDATE chat_schema.attachments SET message_id = $1, completed_at = now() WHERE id = $2`, [messageId, id]);
      return id;
    };

    beforeAll(async () => {
      if (mode === 'mã hoá') setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: `v1:${KEK}` }));
      else setMessageCryptoConfigForTests(null);
      const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
      if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
      admin = new Pool({ connectionString: url.toString(), max: 1 });
      await admin.query(`CREATE DATABASE "${databaseName}"`);
      url.pathname = `/${databaseName}`;
      pool = new Pool({ connectionString: url.toString(), max: 4 });
      const root = resolve(process.cwd(), '../../../migrations');
      await pool.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
      for (const migration of TENANT_CORE_MIGRATIONS) await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
      for (const [key, id] of Object.entries(ids)) {
        await pool.query(`INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active) VALUES ($1, $2, $2, $2, 'x', 'active', true)`, [id, `${key}@test.local`]);
      }
      chat = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, {} as ChatStorage, () => new Date());
    }, 120_000);

    afterAll(async () => {
      setMessageCryptoConfigForTests(null);
      await pool?.end();
      if (admin) {
        await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
        await admin.end();
      }
    }, 60_000);

    it('tìm tin trên mọi cuộc, không phân biệt dấu; bỏ cuộc không tham gia, tin thu hồi, tin đã xoá phía mình, trước mốc xoá lịch sử; trang kế', async () => {
      const direct = await chat.openDirect(an, ids.binh);
      const group = await chat.createGroup(an, { title: 'Phòng Kỹ thuật', memberIds: [ids.binh] });
      const outsider = await chat.createGroup(binh, { title: 'Nhóm riêng của Bình', memberIds: [ids.chi] });
      const d1 = (await chat.send(binh, direct.id, { body: 'Anh xem THÔNG BÁO nộp thuế nhé' })).message;
      await tick();
      const g1 = (await chat.send(an, group.id, { body: 'Thông báo họp lúc 9h' })).message;
      await tick();
      await chat.send(binh, outsider.id, { body: 'Thông báo bí mật' });
      const recalled = (await chat.send(binh, direct.id, { body: 'thông báo đã thu hồi' })).message;
      await chat.recall(binh, recalled.id);
      await tick();
      const hidden = (await chat.send(binh, group.id, { body: 'Thông báo ẩn ở phía An' })).message;
      await chat.hideMessage(an, hidden.id);
      await chat.send(an, group.id, { body: 'Không liên quan' });

      const page = await chat.searchAllMessages(an, { q: 'thong bao' });
      expect(page.hits.map((hit) => hit.message.id)).toEqual([g1.id, d1.id]);
      expect(page.hits.map((hit) => hit.conversationId)).toEqual([group.id, direct.id]);
      expect(page.hasMore).toBe(false);
      // Gõ có dấu, hoa thường lẫn lộn, gõ dở vẫn ra.
      expect((await chat.searchAllMessages(an, { q: 'THÔNG báo' })).hits.map((hit) => hit.message.id)).toEqual([g1.id, d1.id]);
      expect((await chat.searchAllMessages(an, { q: 'nop thue' })).hits.map((hit) => hit.message.id)).toEqual([d1.id]);
      // Bình thấy cả nhóm riêng và tin An đã ẩn ở phía An.
      expect((await chat.searchAllMessages(binh, { q: 'thong bao' })).hits).toHaveLength(4);
      // Quá ngắn: trang rỗng, không lỗi.
      expect(await chat.searchAllMessages(an, { q: 't' })).toEqual({ hits: [], hasMore: false, nextBefore: null });

      // Trang kế bằng `nextBefore`.
      const first = await chat.searchAllMessages(an, { q: 'thong bao', limit: '1' });
      expect(first.hits.map((hit) => hit.message.id)).toEqual([g1.id]);
      expect(first).toMatchObject({ hasMore: true, nextBefore: g1.id });
      const second = await chat.searchAllMessages(an, { q: 'thong bao', limit: '1', before: first.nextBefore });
      expect(second.hits.map((hit) => hit.message.id)).toEqual([d1.id]);

      // Xoá lịch sử cuộc 1-1: tin cũ hơn mốc không tìm ra nữa.
      await chat.clearHistory(an, direct.id);
      expect((await chat.searchAllMessages(an, { q: 'thong bao' })).hits.map((hit) => hit.message.id)).toEqual([g1.id]);
      // Tìm trong một cuộc cũng không phân biệt dấu.
      expect((await chat.searchMessages(an, group.id, { q: 'thong bao hop' })).messages.map((message) => message.id)).toEqual([g1.id]);
    });

    it('tìm tệp theo tên trên mọi cuộc, không phân biệt dấu; rời nhóm thì không còn thấy', async () => {
      const group = await chat.createGroup(chi, { title: 'Dự án Ninh Thuận', memberIds: [ids.an] });
      const direct = await chat.openDirect(chi, ids.binh);
      const m1 = (await chat.send(chi, group.id, { body: 'gửi giấy tờ' })).message;
      const f1 = await attach(group.id, m1.id, ids.chi, 'Giấy thông báo nộp thuế.PDF');
      await tick();
      const m2 = (await chat.send(chi, direct.id, { body: 'tệp riêng' })).message;
      await attach(direct.id, m2.id, ids.chi, 'Thong_Bao_Ford.docx');

      const forAn = await chat.searchAllFiles(an, { q: 'thong bao' });
      expect(forAn.hits.map((hit) => hit.attachment.id)).toEqual([f1]);
      expect(forAn.hits[0]).toMatchObject({ conversationId: group.id, messageId: m1.id, senderId: ids.chi, attachment: { fileName: 'Giấy thông báo nộp thuế.PDF' } });
      expect((await chat.searchAllFiles(chi, { q: 'THONG BAO' })).hits).toHaveLength(2);

      await chat.leave(an, group.id);
      expect((await chat.searchAllFiles(an, { q: 'thong bao' })).hits).toEqual([]);
      expect((await chat.searchAllMessages(an, { q: 'giay to' })).hits).toEqual([]);
    });

    it('nhóm của tôi: đếm mọi nhóm đang tham gia (kể cả nhóm đã ẩn và cuộc chung công ty), không đếm 1-1 và nhóm đã rời', async () => {
      const viewer = principal(randomUUID(), 'Dung');
      await pool.query(`INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active) VALUES ($1, $2, $2, $2, 'x', 'active', true)`, [viewer.userId, 'dung@test.local']);
      const ga = await chat.createGroup(viewer, { title: 'Bảo trì', memberIds: [ids.an] });
      const gb = await chat.createGroup(viewer, { title: 'An toàn', memberIds: [ids.binh] });
      const gc = await chat.createGroup(an, { title: 'Cũ', memberIds: [viewer.userId] });
      await chat.openDirect(viewer, ids.chi);
      await chat.updateConversation(viewer, gb.id, { hidden: true });
      await chat.leave(viewer, gc.id);

      const mine = await chat.myGroups(viewer);
      const titles = mine.groups.filter((group) => group.kind === 'group').map((group) => group.title);
      expect(titles).toEqual(['An toàn', 'Bảo trì']);
      expect(mine.hiddenIds).toEqual([gb.id]);
      expect(mine.groups.every((group) => group.kind === 'group' || group.kind === 'company')).toBe(true);
      // Danh sách chat vẫn không hiện nhóm đã ẩn.
      expect((await chat.conversations(viewer)).items.map((item) => item.id)).not.toContain(gb.id);
      expect(mine.groups.map((group) => group.id)).toContain(ga.id);
    });
  });
}
