#!/usr/bin/env node
// Một lệnh chạy robot kiểm thử cuộc gọi: đóng gói (esbuild), dựng hạ tầng thử, chạy kịch bản, ghi báo cáo, dọn dẹp.
//   flock /tmp/erp-heavy.lock node tools/call-robot/run.mjs [--chi 01,05] [--nhanh] [--chuong 15] [--webhook] [--out <thư mục>]
//   node tools/call-robot/run.mjs --don-dep      (xoá container goi-robot-* còn sót do lần chạy bị giết ngang)
// Xem tools/call-robot/README.md.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { buildAll, MODULES_ROOT, ROOT } from './build.mjs';

const args = process.argv.slice(2);
const flag = (...names) => names.some((name) => args.includes(name));
const value = (...names) => {
  for (const name of names) {
    const index = args.indexOf(name);
    if (index >= 0 && args[index + 1]) return args[index + 1];
  }
  return undefined;
};

if (flag('--help', '-h', '--tro-giup')) {
  console.log(`Robot kiểm thử cuộc gọi
  --chi <mã,...>     chỉ chạy kịch bản có mã bắt đầu bằng các giá trị này (vd: --chi 01,05,10)
  --nhanh            bỏ các kịch bản chạy lâu (> 40 giây)
  --chuong <giây>    thời gian đổ chuông của máy chủ robot (mặc định 15; VPS là 45)
  --webhook          LiveKit gửi webhook sự kiện phòng tới realtime-api (như đặt LIVEKIT_WEBHOOK_URL trên VPS)
  --out <thư mục>    nơi ghi báo cáo (mặc định tools/call-robot/out)
  --don-dep          xoá mọi container goi-robot-* còn sót rồi thoát`);
  process.exit(0);
}

const require = createRequire(join(ROOT, 'package.json'));
const git = (...rest) => {
  try {
    return execFileSync('git', rest, { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
};

const built = await buildAll();
// playwright-core không nằm ở node_modules gốc: lấy bản trong kho pnpm sẵn có.
process.env.ROBOT_PLAYWRIGHT = require.resolve('playwright-core', { paths: [join(MODULES_ROOT, 'node_modules/.pnpm/node_modules')] });
const robot = require(built.server);

if (flag('--don-dep', '--cleanup')) {
  const removed = await robot.removeAllRobotContainers();
  console.log(removed.length ? `đã xoá ${removed.length} container goi-robot-*` : 'không có container goi-robot-* nào');
  process.exit(0);
}

const only = (value('--chi', '--only') ?? '')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);
const ringSeconds = Number(value('--chuong', '--ring') ?? 15);
const code = await robot.main({
  worktree: ROOT,
  outRoot: value('--out') ?? join(ROOT, 'tools/call-robot/out'),
  buildDir: built.buildDir,
  only,
  fast: flag('--nhanh', '--fast'),
  ringTimeoutMs: Math.max(5, Math.min(60, Number.isFinite(ringSeconds) ? ringSeconds : 15)) * 1000,
  webhook: flag('--webhook'),
  git: {
    branch: git('rev-parse', '--abbrev-ref', 'HEAD') || '?',
    commit: git('rev-parse', '--short', 'HEAD') || '?',
    // Commit cuối cùng đụng tới mã sản phẩm (không tính chính robot): để so báo cáo giữa các nhánh.
    productCommit: git('log', '-1', '--first-parent', '--format=%h %s', '--', '.', ':!tools/call-robot') || '?',
    dirty: git('status', '--porcelain', '--', ':!tools/call-robot').length > 0,
  },
});
process.exit(code);
