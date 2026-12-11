import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { editComment, listComments } from './hrm-request-comment';

const integration = process.env.HRM_TEST_ADMIN_URL ? describe : describe.skip;

async function registeredMigrations(): Promise<string[]> {
  const source = await readFile(
    resolve(process.cwd(), '../../../packages/platform/entitlement/src/lib/tenant-migrations.ts'),
    'utf8',
  );
  const pathsBetween = (from: string, to: string) => {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start + 1);
    return [...source.slice(start, end === -1 ? undefined : end).matchAll(/path:\s*'([^']+)'/g)].map((m) => m[1]);
  };
  return [
    ...pathsBetween('export const TENANT_CORE_MIGRATIONS', 'export const TENANT_MODULE_MIGRATIONS'),
    'tenant/0001-integration.sql',
    ...pathsBetween('  hrm: [', '  inventory: ['),
  ];
}

/** Sửa ý kiến / trao đổi của chính mình trên đơn từ (PostgreSQL thật). */
integration('Sửa ý kiến trao đổi của đơn từ (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const requestId = randomUUID();
  const author = randomUUID();
  const other = randomUUID();
  const ownerUser = randomUUID();
  const newcomer = randomUUID();
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  const me = { userId: author, permissions: [] as string[], name: 'Người viết' };
  const owner = { userId: ownerUser, employeeId: randomUUID(), employeeName: 'Chủ đơn', status: 'PENDING' } as never;
  const base = { tenantId, kind: 'leave' as const, requestId, actor: me, owner };

  const insert = async (userId: string, kind: 'COMMENT' | 'DECISION', body: string, mentions: string[] = []) =>
    (
      await pool.query(
        `INSERT INTO hrm_schema.request_comments (tenant_id, request_kind, request_id, author_user_id, author_name, kind, decision, body, mention_user_ids)
         VALUES ($1,'leave',$2,$3,'x',$4,$5,$6,$7::uuid[]) RETURNING id`,
        [tenantId, requestId, userId, kind, kind === 'DECISION' ? 'APPROVE' : null, body, mentions],
      )
    ).rows[0].id as string;
  const mentionEvents = async () =>
    (
      await pool.query(
        `SELECT payload->'payload' AS p FROM integration_schema.outbox_events WHERE aggregate_id=$1 AND event_type='hrm.request.comment.mentioned'`,
        [requestId],
      )
    ).rows.map((r) => r.p);

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  });

  it('người viết sửa được: đổi nội dung, đánh dấu editedAt, giữ chỗ trong luồng', async () => {
    const first = await insert(author, 'COMMENT', 'Ghi nhầm');
    const second = await insert(other, 'COMMENT', 'Tin sau');
    const res = await editComment(pool, { ...base, commentId: first, body: 'Đã sửa lại', mentionUserIds: [] });
    expect(res.changed).toBe(true);
    const list = await listComments(pool, tenantId, 'leave', requestId, author);
    expect(list.map((c) => c.id)).toEqual([first, second]);
    expect(list[0]).toMatchObject({ body: 'Đã sửa lại', mine: true });
    expect(list[0].editedAt).toEqual(expect.any(String));
    expect(list[1].editedAt).toBeNull();
  });

  it('nội dung không đổi thì không làm gì, không đánh dấu đã sửa', async () => {
    const id = await insert(author, 'COMMENT', 'Giữ nguyên');
    const res = await editComment(pool, { ...base, commentId: id, body: 'Giữ nguyên', mentionUserIds: [] });
    expect(res.changed).toBe(false);
    const row = (await pool.query(`SELECT edited_at FROM hrm_schema.request_comments WHERE id=$1`, [id])).rows[0];
    expect(row.edited_at).toBeNull();
  });

  it('người khác không sửa được trao đổi của mình', async () => {
    const id = await insert(other, 'COMMENT', 'Của người khác');
    await expect(editComment(pool, { ...base, commentId: id, body: 'Chiếm quyền', mentionUserIds: [] })).rejects.toMatchObject({ status: 403 });
    const row = (await pool.query(`SELECT body FROM hrm_schema.request_comments WHERE id=$1`, [id])).rows[0];
    expect(row.body).toBe('Của người khác');
  });

  it('ý kiến kèm quyết định duyệt không sửa được', async () => {
    const id = await insert(author, 'DECISION', 'Đồng ý');
    await expect(editComment(pool, { ...base, commentId: id, body: 'Đổi ý', mentionUserIds: [] })).rejects.toMatchObject({ status: 403 });
  });

  it('trao đổi của đơn khác hoặc không tồn tại: 404', async () => {
    const id = await insert(author, 'COMMENT', 'Đơn này');
    await expect(
      editComment(pool, { ...base, requestId: randomUUID(), commentId: id, body: 'x', mentionUserIds: [] }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(editComment(pool, { ...base, commentId: randomUUID(), body: 'x', mentionUserIds: [] })).rejects.toMatchObject({ status: 404 });
    await expect(editComment(pool, { ...base, commentId: 'không-phải-uuid', body: 'x', mentionUserIds: [] })).rejects.toMatchObject({ status: 404 });
  });

  it('thêm người nhắc khi sửa: chỉ người MỚI nhận thông báo, người cũ không bị báo lại', async () => {
    const id = await insert(author, 'COMMENT', 'Nhờ @A xem', [other]);
    const before = (await mentionEvents()).length;
    await editComment(pool, { ...base, commentId: id, body: 'Nhờ @A và @B xem', mentionUserIds: [other, newcomer] });
    const events = (await mentionEvents()).slice(before);
    expect(events).toHaveLength(1);
    expect(events[0].mentionedUserIds).toEqual([newcomer]);
    expect(events[0].commentId).toBe(id);
  });
});
