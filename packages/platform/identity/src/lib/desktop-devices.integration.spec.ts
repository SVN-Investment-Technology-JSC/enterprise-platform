import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { DesktopDevicesService, DesktopLinkError, MAX_DEVICES_PER_USER, WEB_HANDOFF_TTL_SECONDS, hashSecret, normalizeUserCode } from './desktop-devices.js';

// Opt-in: tạo và xoá CHỈ database ngẫu nhiên tên desktop_test_*, trên máy chủ PostgreSQL cục bộ.
const integration = process.env.DESKTOP_TEST_ADMIN_URL ? describe : describe.skip;

integration('Liên kết trợ lý máy tính trên PostgreSQL (platform 0015)', () => {
  const databaseName = 'desktop_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const userId = randomUUID();
  const otherUserId = randomUUID();
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let clock = new Date('2026-12-03T10:00:00.000Z');
  let service: DesktopDevicesService;
  const advance = (seconds: number) => {
    clock = new Date(clock.getTime() + seconds * 1000);
  };

  beforeAll(async () => {
    const url = new URL(process.env.DESKTOP_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Test tích hợp chỉ chạy trên PostgreSQL cục bộ dùng một lần.');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE ${databaseName}`);
    url.pathname = `/${databaseName}`;
    pool = createPostgresPool(url.toString());
    const directory = resolve(process.cwd(), '../../../migrations/platform');
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      await pool.query(`BEGIN; ${await readFile(resolve(directory, file), 'utf8')}; COMMIT;`);
    }
    for (const id of [tenantId, otherTenantId]) {
      await pool.query(`INSERT INTO tenancy_schema.tenants (id, slug, name) VALUES ($1, $2, 'Công ty thử')`, [id, `t-${id.slice(0, 8)}`]);
      await pool.query(
        `INSERT INTO tenancy_schema.tenant_db_configs (id, tenant_id, database_name, host, port, secret_ref) VALUES ($1, $2, 'db', 'localhost', 5432, 'ref')`,
        [randomUUID(), id],
      );
    }
    service = new DesktopDevicesService(pool, () => clock);
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${databaseName}`);
    await admin?.end();
  });

  /** Chạy trọn luồng 1a: app xin mã, người dùng duyệt, app đổi lấy khoá. */
  async function linkDevice(forUser = userId, name = 'DESKTOP-AB12') {
    const request = await service.createLinkRequest({ deviceName: name, appVersion: '0.2.0', os: 'windows' });
    await service.decide(tenantId, forUser, request.userCode, true);
    const result = await service.exchange(request.deviceCode);
    if (result.status !== 'approved') throw new Error(`Mong đợi approved, nhận ${result.status}`);
    return { request, ...result };
  }

  it('xin mã: có mã người dùng gõ được, đường dẫn tương đối, mã bí mật chỉ lưu băm', async () => {
    const created = await service.createLinkRequest({ deviceName: '  DESKTOP-AB12\n', appVersion: '0.2.0', os: 'windows' });
    expect(created.userCode).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    expect(created.verifyPath).toBe(`/account/desktop-assistant?code=${created.userCode}`);
    expect(created.expiresIn).toBe(600);
    const stored = await pool.query(`SELECT device_code_hash, device_name FROM identity_schema.desktop_link_requests WHERE user_code = $1`, [created.userCode]);
    expect(stored.rows[0]).toMatchObject({ device_code_hash: hashSecret(created.deviceCode), device_name: 'DESKTOP-AB12' });
    expect(JSON.stringify(stored.rows)).not.toContain(created.deviceCode);
    await expect(service.createLinkRequest({ deviceName: '   ' })).rejects.toMatchObject({ code: 'INVALID' });
  });

  it('chưa duyệt thì pending; duyệt xong đổi được khoá đúng MỘT lần', async () => {
    const request = await service.createLinkRequest({ deviceName: 'MAY-1' });
    expect(await service.exchange(request.deviceCode)).toEqual({ status: 'pending' });
    expect((await service.describeLinkRequest(request.userCode.toLowerCase())).deviceName).toBe('MAY-1');
    await service.decide(tenantId, userId, request.userCode.replace('-', ' '), true);
    const first = await service.exchange(request.deviceCode, { deviceName: 'MAY-1 (tên thật)', appVersion: '0.3.0', os: 'windows' });
    expect(first.status).toBe('approved');
    if (first.status !== 'approved') return;
    expect(first.deviceToken.length).toBeGreaterThan(30);
    expect(await service.exchange(request.deviceCode)).toEqual({ status: 'expired' });
    const devices = await service.listDevices(tenantId, userId);
    const mine = devices.find((device) => device.id === first.deviceId);
    expect(mine).toMatchObject({ deviceName: 'MAY-1 (tên thật)', appVersion: '0.3.0', os: 'windows' });
    expect(first.userId).toBe(userId);
    // Chỉ lưu băm của khoá.
    const row = await pool.query(`SELECT token_hash FROM identity_schema.desktop_devices WHERE id = $1`, [first.deviceId]);
    expect(row.rows[0].token_hash).toBe(hashSecret(first.deviceToken));
  });

  it('mô tả mã dựng sẵn: trả người sở hữu mà không tiêu thụ mã; đã đổi hoặc hết hạn thì không còn', async () => {
    const link = await service.createPreapprovedLink(tenantId, otherUserId);
    expect(await service.describeInstallCode(link.deviceCode)).toEqual({ tenantId, userId: otherUserId });
    expect(await service.describeInstallCode(link.deviceCode)).toEqual({ tenantId, userId: otherUserId });
    expect(await service.describeInstallCode('x'.repeat(43))).toBeNull();
    expect(await service.describeInstallCode('ngắn')).toBeNull();
    const exchanged = await service.exchange(link.deviceCode, { deviceName: 'MAY-MO-TA' });
    expect(exchanged.status === 'approved' && exchanged.userId).toBe(otherUserId);
    expect(await service.describeInstallCode(link.deviceCode)).toBeNull();
  });

  it('từ chối, hết hạn, mã sai đều không cấp khoá', async () => {
    const denied = await service.createLinkRequest({ deviceName: 'MAY-2' });
    await service.decide(tenantId, userId, denied.userCode, false);
    expect(await service.exchange(denied.deviceCode)).toEqual({ status: 'denied' });
    await expect(service.decide(tenantId, userId, denied.userCode, true)).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const stale = await service.createLinkRequest({ deviceName: 'MAY-3' });
    advance(601);
    expect(await service.exchange(stale.deviceCode)).toEqual({ status: 'expired' });
    await expect(service.decide(tenantId, userId, stale.userCode, true)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(service.describeLinkRequest(stale.userCode)).rejects.toBeInstanceOf(DesktopLinkError);

    expect(await service.exchange('x'.repeat(40))).toEqual({ status: 'expired' });
    await expect(service.exchange('ngắn')).rejects.toMatchObject({ code: 'INVALID' });
    expect(normalizeUserCode('abcd efg')).toBeNull();
    expect(normalizeUserCode('ABCD-EFGH')).toBe('ABCD-EFGH');
    expect(normalizeUserCode('ABCD-EF0H')).toBeNull();
  });

  it('cài một chạm từ web: mã tạo sẵn đã duyệt, đổi được ngay, hết hạn sau 15 phút; mã xin sau KHÔNG làm mất mã trước (tối đa 5)', async () => {
    const first = await service.createPreapprovedLink(tenantId, userId);
    expect(first.expiresIn).toBe(900);
    const second = await service.createPreapprovedLink(tenantId, userId);
    // Mã của bộ cài vừa tải vẫn dùng được dù trang đã xin thêm mã cho nút chuyển tài khoản.
    expect(await service.isInstallCodeLive(first.deviceCode)).toBe(true);
    // Xin quá 5 mã thì mã cũ nhất mới bị bỏ.
    const extra = [];
    for (let index = 0; index < 4; index += 1) extra.push(await service.createPreapprovedLink(tenantId, userId));
    expect(await service.isInstallCodeLive(first.deviceCode)).toBe(false);
    expect(await service.isInstallCodeLive(extra[3].deviceCode)).toBe(true);
    const result = await service.exchange(second.deviceCode, { deviceName: 'MAY-WEB', appVersion: '0.3.0', os: 'windows' });
    expect(result.status).toBe('approved');
    expect((await service.listDevices(tenantId, userId)).some((device) => device.deviceName === 'MAY-WEB')).toBe(true);

    // Mã cài tự động còn dùng được cho tới khi đổi hoặc hết hạn; kiểm tra không tiêu thụ mã.
    const live = await service.createPreapprovedLink(tenantId, userId);
    expect(await service.isInstallCodeLive(live.deviceCode)).toBe(true);
    expect(await service.isInstallCodeLive(live.deviceCode)).toBe(true);
    expect(await service.isInstallCodeLive('không hợp lệ!')).toBe(false);
    expect(await service.isInstallCodeLive('x'.repeat(43))).toBe(false);
    await service.exchange(live.deviceCode, { deviceName: 'MAY-LIVE' });
    expect(await service.isInstallCodeLive(live.deviceCode)).toBe(false);

    const late = await service.createPreapprovedLink(tenantId, userId);
    expect(await service.isInstallCodeLive(late.deviceCode)).toBe(true);
    advance(901);
    expect(await service.isInstallCodeLive(late.deviceCode)).toBe(false);
    expect(await service.exchange(late.deviceCode)).toEqual({ status: 'expired' });
  });

  it('liên kết lại cùng tên máy thì gỡ khoá cũ của chính người đó, không đụng người khác; máy tự gỡ bằng khoá của nó', async () => {
    const mine = randomUUID();
    const first = await linkDevice(mine, 'MAY-TRUNG');
    const other = await linkDevice(randomUUID(), 'MAY-TRUNG');
    const again = await linkDevice(mine, 'MAY-TRUNG');
    expect(await service.verifyDevice(first.deviceToken)).toBeNull();
    expect(await service.verifyDevice(again.deviceToken)).not.toBeNull();
    expect(await service.verifyDevice(other.deviceToken)).not.toBeNull();
    expect((await service.listDevices(tenantId, mine)).filter((device) => device.deviceName === 'MAY-TRUNG')).toHaveLength(1);

    expect(await service.revokeSelf(again.deviceToken)).toBe(true);
    expect(await service.verifyDevice(again.deviceToken)).toBeNull();
    expect(await service.revokeSelf(again.deviceToken)).toBe(false);
    expect(await service.revokeSelf('ngắn')).toBe(false);
  });

  it('xác thực khoá thiết bị: đúng người và công ty; gỡ máy thì vô hiệu ngay; công ty khoá thì từ chối', async () => {
    const linked = await linkDevice(otherUserId, 'MAY-XT');
    expect(await service.verifyDevice(linked.deviceToken)).toEqual({ deviceId: linked.deviceId, tenantId, userId: otherUserId });
    expect(await service.verifyDevice('sai-khoa-' + 'x'.repeat(30))).toBeNull();
    expect(await service.verifyDevice(undefined)).toBeNull();

    // Trực tuyến theo lần xác thực gần nhất.
    expect((await service.listDevices(tenantId, otherUserId))[0]).toMatchObject({ id: linked.deviceId, online: true });
    advance(400);
    expect((await service.listDevices(tenantId, otherUserId))[0].online).toBe(false);

    await pool.query(`UPDATE tenancy_schema.tenants SET status = 'suspended' WHERE id = $1`, [tenantId]);
    expect(await service.verifyDevice(linked.deviceToken)).toBeNull();
    await pool.query(`UPDATE tenancy_schema.tenants SET status = 'active' WHERE id = $1`, [tenantId]);
    expect(await service.verifyDevice(linked.deviceToken)).not.toBeNull();

    // Người khác không gỡ được máy của mình; chính chủ gỡ thì khoá vô hiệu ngay.
    expect(await service.revoke(tenantId, userId, linked.deviceId)).toBe(false);
    expect(await service.revoke(otherTenantId, otherUserId, linked.deviceId)).toBe(false);
    expect(await service.revoke(tenantId, otherUserId, linked.deviceId)).toBe(true);
    expect(await service.verifyDevice(linked.deviceToken)).toBeNull();
    expect(await service.revoke(tenantId, otherUserId, linked.deviceId)).toBe(false);
    expect(await service.revoke(tenantId, otherUserId, 'không-phải-uuid')).toBe(false);
  });

  it(`mỗi người tối đa ${MAX_DEVICES_PER_USER} máy: liên kết thêm thì máy cũ nhất bị gỡ`, async () => {
    const fresh = randomUUID();
    const tokens: string[] = [];
    for (let index = 0; index < MAX_DEVICES_PER_USER + 1; index += 1) {
      advance(5);
      tokens.push((await linkDevice(fresh, `MAY-${index}`)).deviceToken);
    }
    expect((await service.listDevices(tenantId, fresh)).length).toBe(MAX_DEVICES_PER_USER);
    expect(await service.verifyDevice(tokens[0])).toBeNull();
    expect(await service.verifyDevice(tokens[MAX_DEVICES_PER_USER])).not.toBeNull();
  });

  it('người dùng nào có máy liên kết (realtime lọc người nhận hộp thông báo)', async () => {
    const lonely = randomUUID();
    const have = await service.usersWithDevices(tenantId, [userId, lonely]);
    expect(have).toContain(userId);
    expect(have).not.toContain(lonely);
    expect(await service.usersWithDevices(tenantId, [])).toEqual([]);
    expect(await service.usersWithDevices(otherTenantId, [userId])).toEqual([]);
  });

  it('phiên web cho cửa sổ chat (5b): mã dùng một lần, hết hạn sau 60 giây, khoá sai thì không cấp; gỡ máy thu hồi phiên web của máy', async () => {
    const owner = randomUUID();
    const linked = await linkDevice(owner, 'MAY-CHAT');
    expect(await service.createWebHandoff('khoa-sai-' + 'x'.repeat(30), '/desktop/chat')).toBeNull();
    const handoff = await service.createWebHandoff(linked.deviceToken, '/desktop/chat?tab=work&work=abc');
    expect(handoff?.next).toBe('/desktop/chat?tab=work&work=abc');
    const handoffCode = handoff?.code ?? '';
    // Chỉ lưu băm.
    const stored = await pool.query(`SELECT code_hash FROM identity_schema.desktop_web_handoffs WHERE device_id = $1`, [linked.deviceId]);
    expect(stored.rows[0].code_hash).toBe(hashSecret(handoffCode));
    expect(await service.redeemWebHandoff(handoffCode)).toEqual({ deviceId: linked.deviceId, tenantId, userId: owner, next: '/desktop/chat?tab=work&work=abc' });
    expect(await service.redeemWebHandoff(handoffCode)).toBeNull();

    // `next` lạ → về trang chat mặc định.
    expect((await service.createWebHandoff(linked.deviceToken, 'https://evil.test'))?.next).toBe('/desktop/chat');
    // Màn xử lý hồ sơ quy trình được phép; đường dẫn lạ khác hoặc thoát ra ngoài thì về trang chat.
    expect((await service.createWebHandoff(linked.deviceToken, '/modules/procedure/desktop/xu-ly/6e62ba50-1fee-405e-8e12-6eaee0603849?embed=1'))?.next).toBe('/modules/procedure/desktop/xu-ly/6e62ba50-1fee-405e-8e12-6eaee0603849?embed=1');
    // Trang chi tiết công việc ở app module Dự án & Công việc cũng được phép.
    expect((await service.createWebHandoff(linked.deviceToken, '/modules/workspace/desktop/cong-viec/6e62ba50-1fee-405e-8e12-6eaee0603849?embed=1'))?.next).toBe('/modules/workspace/desktop/cong-viec/6e62ba50-1fee-405e-8e12-6eaee0603849?embed=1');
    for (const bad of ['/modules/workspace/desktop/cong-viec/', '/modules/workspace/desktop/cong-viec/x', '/desktop/cong-viec/6e62ba50-1fee-405e-8e12-6eaee0603849', '/modules/procedure/desktop/xu-ly/', '/modules/procedure/desktop/xu-ly/x', '/modules/procedure/desktop/xu-ly/../../account', '/desktop/xu-ly/6e62ba50-1fee-405e-8e12-6eaee0603849', '/dashboard', '/desktop/chatx']) {
      expect((await service.createWebHandoff(linked.deviceToken, bad))?.next).toBe('/desktop/chat');
    }

    const late = await service.createWebHandoff(linked.deviceToken, undefined);
    const lateCode = late?.code ?? '';
    advance(WEB_HANDOFF_TTL_SECONDS + 1);
    expect(await service.redeemWebHandoff(lateCode)).toBeNull();

    // Phiên web gắn máy: gỡ máy thì phiên bị thu hồi (trigger), phiên đăng nhập thường không bị đụng.
    const desktopSession = randomUUID();
    const normalSession = randomUUID();
    for (const [id, device] of [[desktopSession, linked.deviceId], [normalSession, null]] as const) {
      await pool.query(
        `INSERT INTO identity_schema.tenant_auth_sessions (id, tenant_id, core_user_id, refresh_token_hash, csrf_token_hash, expires_at, desktop_device_id)
         VALUES ($1, $2, $3, $4, $5, now() + interval '30 days', $6)`,
        [id, tenantId, owner, hashSecret(id + 'r'), hashSecret(id + 'c'), device],
      );
    }
    const pending = await service.createWebHandoff(linked.deviceToken, '/desktop/chat');
    const pendingCode = pending?.code ?? '';
    expect(await service.revoke(tenantId, owner, linked.deviceId)).toBe(true);
    const sessions = await pool.query(`SELECT id, revoked_at FROM identity_schema.tenant_auth_sessions WHERE id = ANY($1::uuid[])`, [[desktopSession, normalSession]]);
    const byId = new Map(sessions.rows.map((row) => [row.id, row.revoked_at]));
    expect(byId.get(desktopSession)).not.toBeNull();
    expect(byId.get(normalSession)).toBeNull();
    // Mã đã xin trước khi gỡ máy cũng không còn dùng được.
    expect(await service.redeemWebHandoff(pendingCode)).toBeNull();
  });

  it('trạng thái máy trình duyệt nhớ: của mình, của người khác cùng công ty, đã gỡ; công ty khác coi như không có', async () => {
    const mine = randomUUID();
    const other = randomUUID();
    const device = await linkDevice(mine, 'MAY-TRANG-THAI');
    expect(await service.deviceStatus(tenantId, mine, device.deviceId)).toBe('mine');
    expect(await service.deviceStatus(tenantId, other, device.deviceId)).toBe('other');
    expect(await service.deviceStatus(otherTenantId, other, device.deviceId)).toBe('gone');
    expect(await service.deviceStatus(tenantId, mine, 'khong-phai-uuid')).toBe('gone');
    expect(await service.deviceStatus(tenantId, mine, randomUUID())).toBe('gone');
    await service.revoke(tenantId, mine, device.deviceId);
    expect(await service.deviceStatus(tenantId, mine, device.deviceId)).toBe('gone');
  });

  it('tenant đang xoá thì không liên kết được máy mới', async () => {
    const doomed = randomUUID();
    await pool.query(`INSERT INTO tenancy_schema.tenants (id, slug, name, status) VALUES ($1, $2, 'Đang xoá', 'deleting')`, [doomed, `d-${doomed.slice(0, 8)}`]);
    await expect(
      pool.query(`INSERT INTO identity_schema.desktop_devices (tenant_id, core_user_id, token_hash, device_name) VALUES ($1, $2, $3, 'x')`, [doomed, userId, hashSecret('x')]),
    ).rejects.toMatchObject({ message: expect.stringContaining('TENANT_DELETING') });
  });
});
