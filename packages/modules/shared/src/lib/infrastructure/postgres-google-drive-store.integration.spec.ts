import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  createPostgresPool,
  type PostgresPoolRegistry,
  type TenantDatabaseRegistry,
} from '@enterprise-platform/adapter-database';
import type { Pool } from 'pg';
import type { SharedActor } from '../application/shared-actor.js';
import { PostgresGoogleDriveStore } from './postgres-google-drive-store.js';

const integration = process.env.SHARED_TEST_ADMIN_URL ? describe : describe.skip;

const TENANT = 'tenant-1';
const MIGRATIONS = resolve(process.cwd(), '../../../migrations/tenant/shared');
const ACTOR: SharedActor = { tenantId: TENANT, userId: 'u', displayName: 'U', isTenantAdmin: false, canManage: false, canWriteDocuments: true, canDeleteDocuments: false };

integration('Google Drive cá nhân: lưu trữ trong DB tenant (PostgreSQL)', () => {
  const databaseName = 'shared_test_' + randomUUID().replace(/-/g, '');
  const alice = randomUUID();
  const bob = randomUUID();
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: Pool;
  let store: PostgresGoogleDriveStore;

  beforeAll(async () => {
    const url = new URL(process.env.SHARED_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString()) as unknown as Pool;
    await pool.query(`CREATE SCHEMA core_schema;
      CREATE TABLE core_schema.users (id UUID PRIMARY KEY, full_name TEXT NOT NULL, email TEXT,
        status TEXT NOT NULL DEFAULT 'active', is_active BOOLEAN NOT NULL DEFAULT true)`);
    for (const file of (await readdir(MIGRATIONS)).filter((name) => name.endsWith('.sql')).sort()) {
      await pool.query(await readFile(resolve(MIGRATIONS, file), 'utf8'));
    }
    store = new PostgresGoogleDriveStore(
      { require: () => ({}) } as unknown as TenantDatabaseRegistry,
      { forTenant: async () => pool } as unknown as PostgresPoolRegistry,
    );
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^shared_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  it('migration chạy lại được mà không lỗi (idempotent)', async () => {
    await expect(pool.query(await readFile(resolve(MIGRATIONS, '0010-shared-google-drive.sql'), 'utf8'))).resolves.toBeDefined();
  });

  it('kết nối: mỗi người một dòng, ghi đè khi kết nối lại, đổi trạng thái, xoá; bản mã được lưu nguyên văn', async () => {
    const enc = 'v1.iv.tag.body';
    await store.connections.upsert(TENANT, { userId: alice, googleSub: 's1', email: 'a@gmail.test', displayName: 'A', scopeLevel: 'file', scope: 'x', refreshTokenEnc: enc });
    await store.connections.upsert(TENANT, { userId: bob, googleSub: 's2', email: 'b@gmail.test', displayName: null, scopeLevel: 'readonly', scope: 'y', refreshTokenEnc: 'v1.b.b.b' });
    expect((await store.connections.find(TENANT, alice))?.refreshTokenEnc).toBe(enc);
    expect((await store.connections.find(TENANT, bob))?.email).toBe('b@gmail.test');
    await store.connections.setState(TENANT, alice, 'revoked', 'Quyền đã bị thu hồi');
    expect(await store.connections.find(TENANT, alice)).toMatchObject({ state: 'revoked', lastError: 'Quyền đã bị thu hồi' });
    await store.connections.upsert(TENANT, { userId: alice, googleSub: 's1', email: 'a2@gmail.test', displayName: null, scopeLevel: 'readonly', scope: 'z', refreshTokenEnc: 'v1.new' });
    expect(await store.connections.find(TENANT, alice)).toMatchObject({ state: 'active', lastError: null, email: 'a2@gmail.test', scopeLevel: 'readonly' });
    await store.connections.remove(TENANT, alice);
    expect(await store.connections.find(TENANT, alice)).toBeUndefined();
    expect(await store.connections.find(TENANT, bob)).toBeDefined();
  });

  it('state OAuth: dùng đúng một lần; hết hạn thì không dùng được', async () => {
    const base = { userId: alice, verifierEnc: 'v1.x', scopeLevel: 'file' as const, returnTo: 'web' as const };
    await store.oauthStates.create(TENANT, { ...base, stateHash: 'a'.repeat(64), ttlSeconds: 600 });
    await store.oauthStates.create(TENANT, { ...base, stateHash: 'b'.repeat(64), ttlSeconds: -5 });
    expect(await store.oauthStates.consume(TENANT, 'a'.repeat(64))).toMatchObject({ userId: alice, returnTo: 'web' });
    expect(await store.oauthStates.consume(TENANT, 'a'.repeat(64))).toBeUndefined();
    expect(await store.oauthStates.consume(TENANT, 'b'.repeat(64))).toBeUndefined();
  });

  const shortcut = (owner: string, fileId: string, name: string, folderId: string | null = null) => ({
    ownerUserId: owner, ownerName: 'Chủ', driveFileId: fileId, name, mimeType: 'application/pdf', isFolder: false, sizeBytes: 5,
    webViewLink: `https://drive.google.com/file/d/${fileId}/view`, iconLink: null, thumbnailLink: null, driveOwner: 'X', driveModifiedAt: '2026-12-01T00:00:00Z', folderId,
  });

  it('lối tắt: thêm lại cùng tệp thì làm mới thay vì trùng; lọc theo chủ, thư mục, tên (ký tự % _ được thoát); chuyển; gỡ', async () => {
    const folder = (await pool.query<{ id: string }>(`INSERT INTO shared_schema.folders (name, depth, created_by) VALUES ('Dự án A', 0, $1) RETURNING id`, [alice])).rows[0].id;
    const first = await store.shortcuts.insert(TENANT, shortcut(alice, 'f1', 'Báo giá 100%'));
    const again = await store.shortcuts.insert(TENANT, shortcut(alice, 'f1', 'Báo giá mới'));
    expect(again.id).toBe(first.id);
    expect(again.name).toBe('Báo giá mới');
    const inFolder = await store.shortcuts.insert(TENANT, shortcut(alice, 'f1', 'Báo giá mới', folder));
    expect(inFolder.id).not.toBe(first.id);
    await store.shortcuts.insert(TENANT, shortcut(bob, 'f9', 'Của Bình'));

    expect((await store.shortcuts.list(TENANT, { ownerUserId: alice, limit: 50 })).map((row) => row.ownerUserId)).toEqual([alice, alice]);
    expect(await store.shortcuts.list(TENANT, { folderId: folder, limit: 50 })).toHaveLength(1);
    expect(await store.shortcuts.list(TENANT, { ownerUserId: alice, search: '100%', limit: 50 })).toHaveLength(0);
    await store.shortcuts.insert(TENANT, shortcut(alice, 'f2', 'Tỷ lệ 100% đạt'));
    expect(await store.shortcuts.list(TENANT, { ownerUserId: alice, search: '100%', limit: 50 })).toHaveLength(1);
    expect(await store.shortcuts.list(TENANT, { ownerUserId: alice, search: 'tỷ_lệ', limit: 50 })).toHaveLength(0);

    await store.shortcuts.updateMeta(TENANT, first.id, { status: 'missing', thumbnailLink: null });
    expect((await store.shortcuts.find(TENANT, first.id))?.status).toBe('missing');
    expect((await store.shortcuts.move(TENANT, first.id, null))?.folderId).toBeNull();
    // Chuyển về "chỉ của tôi" mà đã có lối tắt cùng tệp ở đó thì báo trùng, không mất dòng nào.
    await expect(store.shortcuts.move(TENANT, inFolder.id, null)).rejects.toMatchObject({ code: 'SHORTCUT_EXISTS' });
    // Xoá hẳn thư mục Tài liệu thì lối tắt đặt trong đó đi theo; tệp trên Drive không liên quan.
    await pool.query(`DELETE FROM shared_schema.folders WHERE id = $1`, [folder]);
    expect(await store.shortcuts.find(TENANT, inFolder.id)).toBeUndefined();
    await store.shortcuts.remove(TENANT, first.id);
    expect(await store.shortcuts.find(TENANT, first.id)).toBeUndefined();
    await store.shortcuts.removeAllOf(TENANT, bob);
    expect(await store.shortcuts.list(TENANT, { ownerUserId: bob, limit: 5 })).toEqual([]);
  });

  it('hàng đợi: nhận việc an toàn khi nhiều bên cùng nhận, việc đã lỗi không bị nhận, việc dở hết hạn giữ chỗ được nhận lại', async () => {
    const batchId = randomUUID();
    const make = (name: string, extra: object = {}) => ({ batchId, userId: alice, actor: ACTOR, direction: 'import' as const, name, driveFileId: name, erpFolderId: randomUUID(), ...extra });
    await store.transfers.enqueue(TENANT, [make('a'), make('b'), make('c'), make('lỗi', { status: 'failed', error: 'Thư mục không nhập được' })]);
    const [first, second] = await Promise.all([store.transfers.claim(TENANT, 1, 300), store.transfers.claim(TENANT, 1, 300)]);
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(first[0].id).not.toBe(second[0].id);
    expect(first[0]).toMatchObject({ status: 'running', attempts: 1, userId: alice });
    expect(first[0].actor).toMatchObject({ canWriteDocuments: true });
    const rest = await store.transfers.claim(TENANT, 10, 300);
    expect(rest).toHaveLength(1);
    expect(rest.map((job) => job.name)).not.toContain('lỗi');

    // Việc bị bỏ dở: hết hạn giữ chỗ thì nhận lại.
    await pool.query(`UPDATE shared_schema.google_drive_transfers SET locked_until = now() - interval '1 minute' WHERE id = $1`, [first[0].id]);
    expect(await store.transfers.hasPending(TENANT, alice)).toBe(true);
    const reclaimed = await store.transfers.claim(TENANT, 5, 300);
    expect(reclaimed.map((job) => job.id)).toEqual([first[0].id]);
    expect(reclaimed[0].attempts).toBe(2);

    await store.transfers.finish(TENANT, first[0].id, { status: 'done', documentId: randomUUID(), sizeBytes: 12 });
    await store.transfers.finish(TENANT, second[0].id, { status: 'failed', error: 'Mất kết nối' });
    await store.transfers.finish(TENANT, rest[0].id, { status: 'done' });
    expect(await store.transfers.hasPending(TENANT, alice)).toBe(false);
    expect((await store.transfers.listForUser(TENANT, alice, batchId)).map((row) => row.status).sort()).toEqual(['done', 'done', 'failed', 'failed']);
    expect(await store.transfers.listForUser(TENANT, bob)).toEqual([]);

    await store.transfers.requeue(TENANT, second[0].id);
    expect(await store.transfers.find(TENANT, second[0].id)).toMatchObject({ status: 'queued', error: null, attempts: 0 });
    // Việc đang chờ không xoá được; việc xong thì xoá.
    await store.transfers.remove(TENANT, second[0].id);
    expect(await store.transfers.find(TENANT, second[0].id)).toBeDefined();
    await store.transfers.remove(TENANT, first[0].id);
    expect(await store.transfers.find(TENANT, first[0].id)).toBeUndefined();
  });
});
