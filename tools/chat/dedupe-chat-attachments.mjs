#!/usr/bin/env node
// Dọn tệp chat nội bộ CŨ (tạo trước khi có khử trùng, migration core 0086) của MỘT tenant:
//   (a) tính SHA-256 cho tệp chưa có `content_sha256` (đọc object từ kho theo luồng),
//   (b) gộp các bản trùng (cùng hash + cùng dung lượng): mọi bản ghi trỏ về MỘT object (object cũ nhất), xoá object thừa,
//   (c) tuỳ chọn --recompress: nén lại ảnh JPEG/PNG/WebP > 1 MB (cạnh dài 2048, JPEG 80; PNG trong suốt giữ PNG; bỏ EXIF/GPS),
//   (d) tuỳ chọn --orphans: object dưới tenants/<id>/core/chat/ không còn bản ghi nào trỏ tới (vd api dừng giữa lúc khử trùng nền),
//       cũ hơn --orphan-min-age-hours (mặc định 24, tối thiểu 1).
//
//   Xem trước (mặc định, KHÔNG ghi gì, chỉ ĐỌC kho):   node tools/chat/dedupe-chat-attachments.mjs --tenant=<slug>
//   Chỉ ước lượng theo DB (cùng tên + cỡ, không đọc kho): thêm --no-read
//   Thêm phần nén lại ảnh cũ / object mồ côi:             thêm --recompress / --orphans
//   Ghi thật:  ... --apply --confirm=<slug> --backup=<tệp.json>   (thêm --keep-objects: chỉ đổi bản ghi, chưa xoá object thừa)
//
// Cần PLATFORM_DATABASE_URL, TENANT_DATABASE_URL_TEMPLATE (chứa {databaseName}) và S3_* như api (S3_INTERNAL_ENDPOINT, S3_BUCKET,
// S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_REGION) trong môi trường hoặc .env ở gốc repo. Tenant phải đã chạy migration 0086 và api
// đang chạy phải là bản có đếm tham chiếu khi xoá (bản cũ xoá object dùng chung khi thu hồi tin).
//
// An toàn: hash do script tự tính từ object; mỗi nhóm trùng được khoá dòng (FOR UPDATE) khi đổi khoá, object giữ lại phải còn trong kho
// đúng dung lượng; object chỉ bị xoá khi KHÔNG còn bản ghi nào trỏ tới (kiểm lại ngay trước khi xoá). Quyền xem không đổi (vẫn theo
// bản ghi của từng hội thoại). File --backup ghi TRƯỚC mỗi thay đổi: id bản ghi, khoá cũ → khoá mới, dung lượng/loại/tên cũ. Khôi phục
// một nhóm đã gộp: sao chép object giữ lại sang khoá cũ rồi UPDATE storage_key theo file sao lưu. Chạy lại an toàn (nhóm đã gộp không
// còn trùng, tệp đã có hash không đọc lại).
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const { Client, Pool } = createRequire(join(root, 'packages/platform/chat/package.json'))('pg');
const s3 = createRequire(join(root, 'packages/adapters/storage/package.json'))('@aws-sdk/client-s3');

const RECOMPRESS_MIN_BYTES = 1024 * 1024;
const MAX_EDGE = 2048;
const JPEG_QUALITY = 80;
const RECOMPRESS_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, ...rest] = a.replace(/^--/, '').split('=');
    return [k, rest.length ? rest.join('=') : true];
  }),
);
const slug = typeof args.tenant === 'string' ? args.tenant.trim() : '';
const apply = args.apply === true;
const readStore = args['no-read'] !== true;
const recompress = args.recompress === true;
const orphans = args.orphans === true;
const keepObjects = args['keep-objects'] === true;
const backupPath = typeof args.backup === 'string' ? resolve(args.backup) : '';
if (!slug || slug.includes(',')) {
  console.error('Thiếu --tenant=<slug>. Chỉ một tenant mỗi lần chạy.');
  process.exit(1);
}
if (apply && args.confirm !== slug) {
  console.error(`Để ghi thật phải thêm --confirm=${slug} (gõ lại đúng slug của tenant).`);
  process.exit(1);
}
if (apply && !readStore) {
  console.error('--apply cần đọc kho (bỏ --no-read).');
  process.exit(1);
}
if (apply && !backupPath) {
  console.error('--apply cần --backup=<tệp.json> (danh sách storage_key bị đổi/xoá).');
  process.exit(1);
}
if (apply && existsSync(backupPath)) {
  console.error(`File sao lưu ${backupPath} đã có; chọn tên khác để không ghi đè.`);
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

let sharp = null;
if (recompress && readStore) {
  try {
    // sharp đi kèm Next.js (apps/web); không có thì bỏ phần nén lại.
    const nextPkg = createRequire(join(root, 'apps/web/package.json')).resolve('next/package.json');
    sharp = createRequire(nextPkg)('sharp');
  } catch {
    console.warn('Không nạp được sharp: bỏ qua phần nén lại ảnh (--recompress).');
  }
}

const bucket = process.env.S3_BUCKET ?? 'enterprise-platform';
const endpoint = process.env.S3_INTERNAL_ENDPOINT ?? process.env.S3_ENDPOINT ?? 'http://localhost:9010';
const client = new s3.S3Client({
  endpoint,
  region: process.env.S3_REGION ?? 'us-east-1',
  forcePathStyle: true,
  credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID ?? 'platform', secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? 'platform-development-secret' },
});

const mb = (bytes) => `${(Number(bytes) / 1024 / 1024).toFixed(1)} MB`;
const previewKey = (key) => `${key}.preview.pdf`;

function backup(entry) {
  if (!apply) return;
  appendFileSync(backupPath, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
}

async function hashObject(key, expected) {
  const result = await client.send(new s3.GetObjectCommand({ Bucket: bucket, Key: key }));
  const hash = createHash('sha256');
  let read = 0;
  for await (const chunk of result.Body) {
    read += chunk.length;
    hash.update(chunk);
  }
  if (read !== Number(expected)) throw new Error(`dung lượng ${read} khác ${expected}`);
  return hash.digest('hex');
}

async function readObject(key) {
  const result = await client.send(new s3.GetObjectCommand({ Bucket: bucket, Key: key }));
  return Buffer.from(await result.Body.transformToByteArray());
}

async function objectSize(key) {
  try {
    return Number((await client.send(new s3.HeadObjectCommand({ Bucket: bucket, Key: key }))).ContentLength);
  } catch {
    return -1;
  }
}

/** Trong các khoá, những khoá không còn bản ghi nào trỏ tới (giống `releasableKeys` của api). */
async function releasable(db, keys) {
  if (keys.length === 0) return [];
  const result = await db.query(
    `SELECT k FROM unnest($1::text[]) AS k WHERE NOT EXISTS (SELECT 1 FROM chat_schema.attachments a WHERE a.storage_key = k)`,
    [keys],
  );
  return result.rows.map((row) => row.k);
}

async function deleteKeys(keys) {
  for (let index = 0; index < keys.length; index += 500) {
    const batch = keys.slice(index, index + 500);
    await client.send(new s3.DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true } }));
  }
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
  console.log(`Tenant ${slug} (CSDL ${databaseName}, kho ${endpoint}/${bucket}) | ${apply ? 'GHI THẬT' : 'XEM TRƯỚC, chưa ghi gì'}\n`);
  const ready = (
    await pool.query(
      `SELECT EXISTS (SELECT 1 FROM information_schema.columns
                       WHERE table_schema = 'chat_schema' AND table_name = 'attachments' AND column_name = 'content_sha256') AS ok`,
    )
  ).rows[0]?.ok;
  if (!ready) throw new Error('Tenant chưa chạy migration core 0086 (cột content_sha256).');
  if (apply) writeFileSync(backupPath, '');

  // Mỗi object (storage_key) một dòng: dung lượng, hash (nếu đã có), số bản ghi trỏ tới, thời điểm bản ghi đầu tiên.
  const objects = (
    await pool.query(
      `SELECT storage_key, max(size_bytes)::bigint AS size_bytes, max(content_sha256) AS sha, count(*)::int AS refs,
              min(created_at) AS first_at, min(content_type) AS content_type, bool_or(is_image) AS is_image
         FROM chat_schema.attachments
        WHERE completed_at IS NOT NULL
        GROUP BY storage_key`,
    )
  ).rows;
  const totalBytes = objects.reduce((sum, o) => sum + Number(o.size_bytes), 0);
  const hashed = objects.filter((o) => o.sha);
  console.log(`Object đang dùng: ${objects.length} (${mb(totalBytes)}); đã có hash: ${hashed.length}; chưa có: ${objects.length - hashed.length}`);

  // Ước lượng nhanh theo DB: cùng tên + cùng cỡ (không cần đọc kho).
  const byName = (
    await pool.query(
      `SELECT count(DISTINCT storage_key)::int AS copies, max(size_bytes)::bigint AS size_bytes
         FROM chat_schema.attachments WHERE completed_at IS NOT NULL
        GROUP BY file_name, size_bytes HAVING count(DISTINCT storage_key) > 1`,
    )
  ).rows;
  const nameExtra = byName.reduce((sum, g) => sum + g.copies - 1, 0);
  const nameBytes = byName.reduce((sum, g) => sum + (g.copies - 1) * Number(g.size_bytes), 0);
  console.log(`Ước lượng theo tên + cỡ: ${byName.length} nhóm, ${nameExtra} object thừa, ${mb(nameBytes)}`);

  // (a) Tính hash cho object chưa có.
  let hashFailed = 0;
  if (readStore) {
    let done = 0;
    for (const object of objects) {
      if (object.sha) continue;
      try {
        object.sha = await hashObject(object.storage_key, object.size_bytes);
        if (apply) {
          await pool.query(`UPDATE chat_schema.attachments SET content_sha256 = $2 WHERE storage_key = $1 AND content_sha256 IS NULL`, [
            object.storage_key,
            object.sha,
          ]);
        }
      } catch (error) {
        hashFailed += 1;
        console.warn(`  ! không đọc được ${object.storage_key}: ${error?.message ?? error}`);
      }
      done += 1;
      if (done % 100 === 0) console.log(`  đã tính hash ${done} object…`);
    }
    console.log(`(a) Tính hash: ${objects.filter((o) => o.sha).length - hashed.length} object${apply ? ' (đã lưu)' : ''}, lỗi đọc ${hashFailed}`);
  }

  // (b) Gộp bản trùng theo hash + cỡ.
  const groups = new Map();
  for (const object of objects) {
    if (!object.sha) continue;
    const id = `${object.sha}:${object.size_bytes}`;
    groups.set(id, [...(groups.get(id) ?? []), object]);
  }
  const duplicates = [...groups.values()].filter((list) => list.length > 1);
  const dupExtra = duplicates.reduce((sum, list) => sum + list.length - 1, 0);
  const dupBytes = duplicates.reduce((sum, list) => sum + (list.length - 1) * Number(list[0].size_bytes), 0);
  for (const list of duplicates) list.sort((x, y) => new Date(x.first_at) - new Date(y.first_at) || x.storage_key.localeCompare(y.storage_key));
  /** Object sẽ bị gộp vào object cũ nhất của nhóm (không tính ở bước nén lại). */
  const dropped = new Set(duplicates.flatMap((list) => list.slice(1).map((o) => o.storage_key)));
  console.log(`(b) Trùng theo nội dung: ${duplicates.length} nhóm, ${dupExtra} object thừa, tiết kiệm ${mb(dupBytes)}`);

  let merged = 0;
  let freed = 0;
  if (apply) {
    for (const list of duplicates) {
      const [keep, ...drop] = list;
      if ((await objectSize(keep.storage_key)) !== Number(keep.size_bytes)) {
        console.warn(`  ! bỏ nhóm ${keep.sha.slice(0, 12)}…: object giữ lại không còn đúng trong kho`);
        continue;
      }
      const dropKeys = drop.map((o) => o.storage_key);
      const db = await pool.connect();
      let released = [];
      try {
        await db.query('BEGIN');
        const rows = (
          await db.query(`SELECT id, storage_key FROM chat_schema.attachments WHERE storage_key = ANY($1::text[]) FOR UPDATE`, [dropKeys])
        ).rows;
        backup({ action: 'merge', keep: keep.storage_key, sha256: keep.sha, rows: rows.map((r) => ({ id: r.id, from: r.storage_key })) });
        await db.query(`UPDATE chat_schema.attachments SET storage_key = $1, content_sha256 = $2 WHERE storage_key = ANY($3::text[])`, [
          keep.storage_key,
          keep.sha,
          dropKeys,
        ]);
        released = await releasable(db, dropKeys);
        await db.query('COMMIT');
      } catch (error) {
        await db.query('ROLLBACK').catch(() => undefined);
        console.warn(`  ! lỗi gộp nhóm ${keep.sha.slice(0, 12)}…: ${error?.message ?? error}`);
        continue;
      } finally {
        db.release();
      }
      merged += 1;
      if (!keepObjects && released.length > 0) {
        // Kiểm lại ngay trước khi xoá (api có thể vừa dùng khoá khác, không thể dùng lại khoá đã hết bản ghi).
        const free = await releasable(pool, released);
        backup({ action: 'delete', keys: free });
        await deleteKeys([...free, ...free.map(previewKey)]);
        freed += free.length * Number(keep.size_bytes);
      }
    }
    console.log(`    → đã gộp ${merged} nhóm${keepObjects ? ' (giữ object thừa: --keep-objects)' : `, xoá ${mb(freed)}`}`);
  }

  // (c) Nén lại ảnh cũ > 1 MB.
  if (recompress) {
    const candidates = objects.filter(
      (o) => o.is_image && RECOMPRESS_TYPES.has(o.content_type) && Number(o.size_bytes) > RECOMPRESS_MIN_BYTES && !dropped.has(o.storage_key),
    );
    // Đã gộp ở (b) thì chỉ còn object giữ lại.
    const live = new Set(
      (await pool.query(`SELECT DISTINCT storage_key FROM chat_schema.attachments WHERE storage_key = ANY($1::text[])`, [candidates.map((o) => o.storage_key)])).rows.map(
        (r) => r.storage_key,
      ),
    );
    const list = candidates.filter((o) => live.has(o.storage_key));
    const before = list.reduce((sum, o) => sum + Number(o.size_bytes), 0);
    console.log(`(c) Ảnh > 1 MB: ${list.length} object (${mb(before)})`);
    if (sharp) {
      let saved = 0;
      let changed = 0;
      for (const object of list) {
        try {
          const source = await readObject(object.storage_key);
          const image = sharp(source, { failOn: 'none' });
          const meta = await image.metadata();
          if ((meta.pages ?? 1) > 1) continue; // ảnh động
          const transparent = object.content_type !== 'image/jpeg' && meta.hasAlpha && !(await image.stats()).isOpaque;
          const pipeline = sharp(source, { failOn: 'none' }).rotate().resize(MAX_EDGE, MAX_EDGE, { fit: 'inside', withoutEnlargement: true });
          const output = transparent ? await pipeline.png({ compressionLevel: 9 }).toBuffer() : await pipeline.jpeg({ quality: JPEG_QUALITY, mozjpeg: true }).toBuffer();
          if (output.length >= source.length) continue;
          saved += source.length - output.length;
          changed += 1;
          if (!apply) continue;
          const type = transparent ? 'image/png' : 'image/jpeg';
          const newKey = `${object.storage_key}.nen.${transparent ? 'png' : 'jpg'}`;
          const sha = createHash('sha256').update(output).digest('hex');
          await client.send(new s3.PutObjectCommand({ Bucket: bucket, Key: newKey, Body: output, ContentType: type }));
          const db = await pool.connect();
          let released = [];
          try {
            await db.query('BEGIN');
            const rows = (
              await db.query(`SELECT id, file_name, content_type, size_bytes FROM chat_schema.attachments WHERE storage_key = $1 FOR UPDATE`, [object.storage_key])
            ).rows;
            backup({ action: 'recompress', from: object.storage_key, to: newKey, rows });
            await db.query(
              `UPDATE chat_schema.attachments
                  SET storage_key = $2, size_bytes = $3, content_type = $4, content_sha256 = $5,
                      -- Tên tệp đã mã hoá khi lưu (enc:..., docs/ma-hoa-tin-nhan.md) thì giữ nguyên: sửa chuỗi bản mã làm hỏng tên tệp.
                      file_name = CASE WHEN file_name LIKE 'enc:%' THEN file_name
                                       ELSE left(regexp_replace(file_name, '\\.[^./\\\\]{1,5}$', ''), 240) || $6 END
                WHERE storage_key = $1`,
              [object.storage_key, newKey, output.length, type, sha, transparent ? '.png' : '.jpg'],
            );
            released = await releasable(db, [object.storage_key]);
            await db.query('COMMIT');
          } catch (error) {
            await db.query('ROLLBACK').catch(() => undefined);
            await deleteKeys([newKey]).catch(() => undefined);
            throw error;
          } finally {
            db.release();
          }
          if (!keepObjects && released.length > 0) {
            backup({ action: 'delete', keys: released });
            await deleteKeys(released);
          }
        } catch (error) {
          console.warn(`  ! không nén lại được ${object.storage_key}: ${error?.message ?? error}`);
        }
      }
      console.log(`    → ${apply ? 'đã nén lại' : 'sẽ nén lại'} ${changed} ảnh, tiết kiệm ${mb(saved)}`);
    } else {
      console.log('    (không đọc kho hoặc thiếu sharp: chỉ đếm, chưa tính được dung lượng sau nén)');
    }
  }

  // (d) Object mồ côi dưới tenants/<id>/core/chat/.
  if (orphans && readStore) {
    const prefix = `tenants/${tenantId}/core/chat/`;
    const referenced = new Set((await pool.query(`SELECT DISTINCT storage_key FROM chat_schema.attachments`)).rows.map((r) => r.storage_key));
    const minAgeHours = Number(args['orphan-min-age-hours'] ?? 24);
    const dayAgo = Date.now() - (Number.isFinite(minAgeHours) && minAgeHours >= 1 ? minAgeHours : 24) * 3_600_000;
    const found = [];
    let token;
    do {
      const page = await client.send(new s3.ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
      for (const item of page.Contents ?? []) {
        const key = item.Key;
        const owner = key.endsWith('.preview.pdf') ? key.slice(0, -'.preview.pdf'.length) : key;
        if (referenced.has(owner)) continue;
        if (item.LastModified && item.LastModified.getTime() > dayAgo) continue; // tải lên dở hoặc vừa khử trùng nền: để lần sau
        found.push({ key, size: Number(item.Size ?? 0) });
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    console.log(`(d) Object mồ côi (cũ hơn ${minAgeHours} giờ, không bản ghi nào trỏ tới): ${found.length} (${mb(found.reduce((s, o) => s + o.size, 0))})`);
    if (apply && found.length > 0 && !keepObjects) {
      const keys = found.map((o) => o.key);
      const free = await releasable(pool, keys.map((key) => (key.endsWith('.preview.pdf') ? key.slice(0, -'.preview.pdf'.length) : key)));
      const freeSet = new Set(free);
      const deletable = keys.filter((key) => freeSet.has(key.endsWith('.preview.pdf') ? key.slice(0, -'.preview.pdf'.length) : key));
      backup({ action: 'delete-orphans', keys: deletable });
      await deleteKeys(deletable);
      console.log(`    → đã xoá ${deletable.length} object mồ côi`);
    }
  }

  if (!apply) console.log('\nChưa ghi gì. Ghi thật: thêm --apply --confirm=<slug> --backup=<tệp.json>.');
  else console.log(`\nSao lưu: ${backupPath}`);
} catch (error) {
  console.error(error?.message ?? error);
  exitCode = 1;
} finally {
  await pool.end();
}
process.exit(exitCode);
