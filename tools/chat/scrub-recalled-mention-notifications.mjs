#!/usr/bin/env node
// Dọn MỘT LẦN thông báo "A nhắc đến bạn" (chat nội bộ của core) tạo TRƯỚC bản sửa thu hồi tin: các thông báo này không
// lưu id tin (`data.messageId`) nên sự kiện `core.chat.message.recalled` không tìm ra chúng, và chuông vẫn hiện đoạn
// trích của tin đã thu hồi. Thông báo tạo từ bản sửa trở đi được notification-worker tự gỡ, không cần script này.
//
//   Xem trước (mặc định, KHÔNG ghi gì):  node tools/chat/scrub-recalled-mention-notifications.mjs --tenant=<slug>
//   Áp dụng:                             node tools/chat/scrub-recalled-mention-notifications.mjs --tenant=<slug> --apply --confirm=<slug>
//
// Cần PLATFORM_DATABASE_URL và TENANT_DATABASE_URL_TEMPLATE (chứa {databaseName}) trong môi trường hoặc .env ở gốc repo.
// Cần build sẵn gói thông báo (`npx tsc -p packages/modules/notifications/tsconfig.lib.json`): khi áp dụng, script dùng
// đúng hàm gỡ của notification-worker (`withdrawByMessage`) nên thông báo đổi chữ trung tính, đánh dấu đã đọc, số chưa
// đọc giảm và trình duyệt đang mở nhận sự kiện cập nhật như với tin thu hồi mới.
//
// Cách nhận ra (tin thu hồi đã bị xoá nội dung nên không so được đoạn trích với tin gốc): thông báo nhắc tên cũ của một
// cuộc trò chuyện (`aggregation_key = chat:mention:<id>`) mà
//   - KHÔNG còn tin nào chưa thu hồi trong cuộc đó, gửi trong khoảng [cập nhật - 20 phút, cập nhật + 1 phút], có đoạn
//     trích trùng nội dung thông báo, và
//   - CÓ tin đã thu hồi trong khoảng đó
// thì coi là "tin đã thu hồi" và được gỡ khi --apply. Không còn tin trùng mà cũng không có tin thu hồi (thường là tin đã
// sửa) thì chỉ liệt kê "không xác định", không đụng tới. Chạy lại an toàn: thông báo đã gỡ không bị tính lại.
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '../..');
const { Client, Pool } = createRequire(join(root, 'packages/modules/notifications/package.json'))('pg');

const WITHDRAWN_TITLE = 'Tin nhắn nhắc đến bạn đã được thu hồi';
const WITHDRAWN_BODY = 'Tin nhắn đã được thu hồi';
/** Như `excerptOf` của platform-chat (chat.store.ts). */
const EXCERPT_LENGTH = 160;
const FALLBACK_BODIES = new Set(['Đã gửi tệp đính kèm.', 'Bạn được nhắc đến trong chat nội bộ.']);

function excerptOf(body) {
  const flat = String(body ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > EXCERPT_LENGTH ? `${flat.slice(0, EXCERPT_LENGTH - 1)}…` : flat;
}

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, ...rest] = a.replace(/^--/, '').split('=');
    return [k, rest.length ? rest.join('=') : true];
  }),
);
const slug = typeof args.tenant === 'string' ? args.tenant.trim() : '';
const apply = args.apply === true;
if (!slug || slug.includes(',')) {
  console.error('Thiếu --tenant=<slug>. Chỉ một tenant mỗi lần chạy.');
  process.exit(1);
}
if (apply && args.confirm !== slug) {
  console.error(`Để áp dụng phải thêm --confirm=${slug} (gõ lại đúng slug của tenant).`);
  process.exit(1);
}
try {
  process.loadEnvFile(join(root, '.env'));
} catch {
  /* biến môi trường có thể được truyền từ ngoài */
}
const template = process.env.TENANT_DATABASE_URL_TEMPLATE;
if (!process.env.PLATFORM_DATABASE_URL || !template?.includes('{databaseName}')) {
  console.error('Thiếu PLATFORM_DATABASE_URL hoặc TENANT_DATABASE_URL_TEMPLATE.');
  process.exit(1);
}

const platform = new Client({ connectionString: process.env.PLATFORM_DATABASE_URL, connectionTimeoutMillis: 10_000 });
await platform.connect();
const found = await platform.query(
  `SELECT t.id, d.database_name
     FROM tenancy_schema.tenants t
     JOIN tenancy_schema.tenant_db_configs d ON d.tenant_id = t.id AND d.status = 'active'
    WHERE t.slug = $1 AND t.status = 'active'`,
  [slug],
);
await platform.end();
if (!found.rows[0]) {
  console.error(`Không tìm thấy tenant đang hoạt động: ${slug}`);
  process.exit(1);
}
const { id: tenantId, database_name: databaseName } = found.rows[0];
const pool = new Pool({ connectionString: template.replace('{databaseName}', databaseName), max: 2, connectionTimeoutMillis: 10_000 });

let exitCode = 0;
try {
  console.log(`Tenant ${slug} (CSDL ${databaseName}) | ${apply ? 'ÁP DỤNG' : 'XEM TRƯỚC, chưa ghi gì'}\n`);
  const legacy = (
    await pool.query(
      `SELECT id, user_id, body, aggregation_key, updated_at
         FROM notification_schema.notifications
        WHERE module = 'chat' AND source_type = 'core_chat_message' AND expires_at > now()
          AND aggregation_key LIKE 'chat:mention:%'
          AND NOT (data ? 'messageId')
          AND body <> $1
        ORDER BY updated_at`,
      [WITHDRAWN_BODY],
    )
  ).rows;

  const recalled = [];
  const unknown = [];
  let live = 0;
  for (const row of legacy) {
    const conversationId = row.aggregation_key.slice('chat:mention:'.length);
    if (!/^[0-9a-f-]{36}$/i.test(conversationId)) continue;
    const messages = (
      await pool.query(
        `SELECT id, body, is_deleted, created_at,
                EXISTS (SELECT 1 FROM chat_schema.attachments a WHERE a.message_id = m.id) AS has_attachment
           FROM chat_schema.messages m
          WHERE conversation_id = $1 AND kind = 'text'
            AND created_at BETWEEN $2::timestamptz - interval '20 minutes' AND $2::timestamptz + interval '1 minute'
          ORDER BY created_at DESC`,
        [conversationId, row.updated_at],
      )
    ).rows;
    const stillShown = messages.some(
      (m) =>
        !m.is_deleted &&
        (excerptOf(m.body) === row.body || (FALLBACK_BODIES.has(row.body) && (!excerptOf(m.body) || m.has_attachment))),
    );
    if (stillShown) {
      live += 1;
      continue;
    }
    const deleted = messages.find((m) => m.is_deleted);
    if (deleted) recalled.push({ ...row, conversationId, messageId: deleted.id });
    else unknown.push({ ...row, conversationId });
  }

  console.log(`Thông báo nhắc tên cũ (chưa có id tin): ${legacy.length}`);
  console.log(`  còn khớp tin chưa thu hồi (giữ nguyên):     ${live}`);
  console.log(`  nghi là tin đã thu hồi (gỡ khi --apply):    ${recalled.length}`);
  console.log(`  không xác định, có thể tin đã sửa (bỏ qua): ${unknown.length}`);
  // Không in nội dung thông báo ra màn hình: chính nội dung đó là thứ cần gỡ.
  for (const item of recalled) {
    console.log(`  - gỡ   thông báo ${item.id} người nhận ${item.user_id} cuộc ${item.conversationId} (${item.updated_at.toISOString?.() ?? item.updated_at})`);
  }
  for (const item of unknown) {
    console.log(`  - ?    thông báo ${item.id} người nhận ${item.user_id} cuộc ${item.conversationId}`);
  }

  if (apply && recalled.length > 0) {
    const distPath = join(root, 'packages/modules/notifications/dist/index.js');
    const { PostgresNotificationStore } = await import(pathToFileURL(distPath).href);
    const store = new PostgresNotificationStore(pool);
    let withdrawn = 0;
    for (const item of recalled) {
      // Gắn lại liên kết với tin đã thu hồi rồi gỡ bằng đúng hàm của notification-worker (idempotent).
      await pool.query(
        `UPDATE notification_schema.notifications
            SET data = data || jsonb_build_object('messageId', $2::text, 'messageIds', jsonb_build_array($2::text),
                                                  'conversationId', $3::text, 'legacyScrub', true)
          WHERE id = $1 AND NOT (data ? 'messageId')`,
        [item.id, item.messageId, item.conversationId],
      );
      const result = await store.withdrawByMessage(tenantId, {
        module: 'chat',
        sourceType: 'core_chat_message',
        messageId: item.messageId,
        title: WITHDRAWN_TITLE,
        body: WITHDRAWN_BODY,
      });
      withdrawn += result.withdrawn;
    }
    console.log(`\nĐã gỡ ${withdrawn} thông báo. Sự kiện cập nhật sẽ được notification-worker đẩy tới trình duyệt ở lượt bảo trì kế tiếp.`);
  } else if (!apply) {
    console.log(`\nChưa ghi gì. Để áp dụng: thêm --apply --confirm=${slug}`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  exitCode = 1;
} finally {
  await pool.end();
}
process.exit(exitCode);
