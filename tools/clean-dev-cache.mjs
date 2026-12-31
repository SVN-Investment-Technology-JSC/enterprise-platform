#!/usr/bin/env node
// Dọn cache của dev server Next (Turbopack) ở apps/<app>/.next/dev/cache.
//
//   node tools/clean-dev-cache.mjs         xem app nào có cache lớn (KHÔNG xoá gì)
//   node tools/clean-dev-cache.mjs --yes   xoá cache của MỌI app đang tắt
//
// App nào dev server còn chạy sẽ bị bỏ qua: tắt dev server rồi chạy lại.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const GB = 1024 ** 3;

export function formatSize(bytes) {
  return bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
}

/** Tổng dung lượng thư mục; bỏ qua file lỗi và không đi theo liên kết. */
export function directorySize(path) {
  let total = 0;
  const stack = [path];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) {
        try {
          total += lstatSync(full).size;
        } catch {
          /* file vừa bị xoá */
        }
      }
    }
  }
  return total;
}

/** Tên các app có thư mục cache dev. */
export function findApps(root) {
  const appsDir = join(root, 'apps');
  if (!existsSync(appsDir)) return [];
  return readdirSync(appsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(appsDir, entry.name, '.next', 'dev', 'cache')))
    .map((entry) => entry.name)
    .sort();
}

/** Tên các app đang có tiến trình dev Next chạy (dò theo dòng lệnh tiến trình). */
export function runningApps() {
  const output =
    process.platform === 'win32'
      ? (spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | ForEach-Object { $_.CommandLine }"], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout ?? '')
      : (spawnSync('ps', ['-eo', 'args'], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout ?? '');
  const found = new Set();
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/apps[\\/]([a-z0-9-]+)[\\/](?:node_modules|\.next)[\\/]/i);
    if (match && /next|turbopack/i.test(line)) found.add(match[1]);
  }
  return found;
}

function main(argv) {
  const unknown = argv.filter((arg) => arg !== '--yes');
  if (unknown.length) {
    console.error(`Tham số không hợp lệ: ${unknown.join(' ')}. Chỉ có một tham số: --yes (xoá thật).`);
    return 1;
  }
  const apply = argv.includes('--yes');
  const root = resolve(fileURLToPath(import.meta.url), '..', '..');
  const apps = findApps(root);
  console.log(`Đang tính dung lượng ${apps.length} app (có thể mất vài chục giây)...`);
  const running = runningApps();
  const rows = apps
    .map((name) => {
      const target = join(root, 'apps', name, '.next', 'dev', 'cache');
      return { name, target, size: directorySize(target), busy: running.has(name) };
    })
    .filter((row) => row.size > 0)
    .sort((a, b) => b.size - a.size);

  console.log('\nApp                      Cache      Ghi chú');
  for (const row of rows) {
    const note = row.busy ? 'đang chạy, sẽ bị bỏ qua' : 'sẽ bị xoá nếu chạy --yes';
    console.log(`${row.name.padEnd(24)} ${formatSize(row.size).padEnd(10)} ${note}`);
  }

  const toDelete = rows.filter((row) => !row.busy);
  if (!apply) {
    console.log(toDelete.length ? '\nChưa xoá gì. Chạy lại với --yes để xoá cache của mọi app đang tắt.' : '\nKhông có cache nào cần dọn.');
    return 0;
  }
  let freed = 0;
  for (const row of toDelete) {
    try {
      rmSync(row.target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      freed += row.size;
      console.log(`Đã xoá ${row.name} (${formatSize(row.size)}).`);
    } catch (error) {
      console.log(`Không xoá được ${row.name}: ${error.message}`);
    }
  }
  console.log(`\nGiải phóng ${formatSize(freed)}. Lần mở trang kế tiếp sẽ chậm hơn một lần vì phải biên dịch lại.`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
