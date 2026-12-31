#!/usr/bin/env node
// Chạy dev server cho đúng những module bạn chọn, không phải sửa file mỗi lần.
//
//   node tools/dev-pick.mjs                 hỏi bạn chọn module (gõ số), Enter để dùng lại lựa chọn lần trước
//   node tools/dev-pick.mjs kho crm pe      chọn thẳng bằng tên, không hỏi
//   node tools/dev-pick.mjs kho --dry-run   chỉ in danh sách dịch vụ sẽ chạy, không chạy
//
// Luôn có lõi (web, api). Các dịch vụ nền (thông báo thời gian thực, outbox) được thêm sẵn; gõ "khong-nen" hoặc số 0 để bỏ.
// Lựa chọn lần trước lưu ở node_modules/.cache/dev-pick.json (không đưa lên git).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { runDevelopment } from './dev.mjs';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');
const STATE_FILE = join(root, 'node_modules', '.cache', 'dev-pick.json');

/** Module chọn được: `names` là các tên gõ được (tên đầu tiên là tên hiển thị), `projects` là dự án Nx. */
export const MODULES = [
  { names: ['kho', 'inventory'], label: 'Kho', projects: ['inventory-web', 'inventory-api'] },
  { names: ['crm'], label: 'CRM', projects: ['crm-web', 'crm-api'] },
  { names: ['pe', 'quy-trinh', 'procedure'], label: 'Quy trình (PE)', projects: ['procedure-web', 'procedure-api'] },
  { names: ['hrm', 'nhan-su'], label: 'Nhân sự (HRM)', projects: ['hrm-web', 'hrm-api'] },
  { names: ['tai-chinh', 'finance'], label: 'Tài chính', projects: ['finance-web', 'finance-api'] },
  { names: ['bao-tri', 'maintenance'], label: 'Bảo trì', projects: ['maintenance-web', 'maintenance-api'] },
  { names: ['cong-viec', 'workspace'], label: 'Công việc (Workspace)', projects: ['workspace-web', 'workspace-api'] },
  { names: ['van-thu', 'correspondence'], label: 'Văn thư', projects: ['correspondence-web', 'correspondence-api'] },
  { names: ['chia-se', 'shared'], label: 'Dùng chung (Shared)', projects: ['shared-web', 'shared-api'] },
  { names: ['mang-xa-hoi', 'social'], label: 'Mạng xã hội (Social)', projects: ['social-web', 'social-api'] },
];

export const CORE = ['web', 'api'];
export const BACKGROUND = ['realtime-api', 'notification-worker', 'worker'];
const DEFAULT_PICK = ['kho', 'crm', 'pe'];
const NO_BACKGROUND = 'khong-nen';

export function findModule(token) {
  const key = token.trim().toLowerCase();
  return MODULES.find((module) => module.names.includes(key));
}

/** Đổi danh sách tên thành danh sách dự án Nx; trả thêm các tên không nhận ra. */
export function resolveProjects(tokens) {
  const unknown = [];
  const picked = [];
  let background = true;
  for (const token of tokens) {
    if (token.trim().toLowerCase() === NO_BACKGROUND) {
      background = false;
      continue;
    }
    const module = findModule(token);
    if (!module) unknown.push(token);
    else if (!picked.includes(module)) picked.push(module);
  }
  const projects = [...CORE, ...picked.flatMap((module) => module.projects), ...(background ? BACKGROUND : [])];
  return { projects: [...new Set(projects)], picked, unknown, background };
}

/** Đổi chuỗi người dùng gõ ("1 3", "1,3", "kho crm", "all", "0" = khong-nen) thành danh sách tên module. */
export function parseSelection(input) {
  const tokens = input.split(/[\s,;]+/).filter(Boolean);
  const names = [];
  for (const token of tokens) {
    if (token.toLowerCase() === 'all') names.push(...MODULES.map((module) => module.names[0]));
    else if (token === '0') names.push(NO_BACKGROUND);
    else if (/^\d+$/.test(token)) {
      const module = MODULES[Number(token) - 1];
      names.push(module ? module.names[0] : token);
    } else names.push(token);
  }
  return names;
}

function loadLast() {
  try {
    const data = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    return Array.isArray(data.names) && data.names.length ? data.names.filter((name) => typeof name === 'string') : undefined;
  } catch {
    return undefined;
  }
}

function saveLast(names) {
  try {
    mkdirSync(dirname(STATE_FILE), { recursive: true });
    writeFileSync(STATE_FILE, JSON.stringify({ names }), 'utf8');
  } catch {
    /* không lưu được thì lần sau hỏi lại, không ảnh hưởng việc chạy */
  }
}

async function ask(last) {
  const lastResolved = resolveProjects(last);
  const lastNames = lastResolved.picked.map((module) => module.names[0]);
  console.log('\nChọn module cần chạy (lõi web + api luôn có):\n');
  MODULES.forEach((module, index) => {
    const mark = lastNames.includes(module.names[0]) ? '*' : ' ';
    console.log(`  ${mark} ${String(index + 1).padStart(2)}. ${module.label.padEnd(24)} (${module.names.join(', ')})`);
  });
  console.log(`  ${' '} 0. ${'Không chạy dịch vụ nền'.padEnd(24)} (${NO_BACKGROUND})`);
  console.log(`\n  Dấu * là lựa chọn lần trước. Gõ số hoặc tên, cách nhau bằng dấu cách (ví dụ: 1 2 3 hoặc kho crm pe), "all" để chọn hết,`);
  console.log(`  thêm "${NO_BACKGROUND}" hoặc 0 để bỏ dịch vụ nền. Chỉ nhấn Enter để dùng lại lựa chọn lần trước: ${lastNames.join(' ') || '(không có)'}\n`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question('Module: ')).trim();
    return answer ? parseSelection(answer) : last;
  } finally {
    rl.close();
  }
}

async function main(argv) {
  const dryRun = argv.includes('--dry-run');
  const args = argv.filter((arg) => arg !== '--dry-run');
  if (args.some((arg) => arg.startsWith('-'))) {
    console.error(`Tham số không hợp lệ: ${args.filter((arg) => arg.startsWith('-')).join(' ')}. Chỉ có --dry-run.`);
    return 1;
  }

  const last = loadLast() ?? DEFAULT_PICK;
  let names = args.flatMap((arg) => parseSelection(arg));
  if (!names.length) {
    if (!process.stdin.isTTY) names = last;
    else names = await ask(last);
  }

  const { projects, picked, unknown, background } = resolveProjects(names);
  if (unknown.length) {
    console.error(`Không nhận ra: ${unknown.join(', ')}. Chạy không tham số để xem danh sách.`);
    return 1;
  }
  const missing = projects.filter((name) => !existsSync(join(root, 'apps', name)));
  if (missing.length) {
    console.error(`Không tìm thấy dự án trong apps/: ${missing.join(', ')}`);
    return 1;
  }

  console.log(`\nModule: ${picked.map((module) => module.label).join(', ') || '(chỉ lõi)'}${background ? '' : ' (không có dịch vụ nền)'}`);
  console.log(`Dịch vụ (${projects.length}): ${projects.join(', ')}\n`);
  if (dryRun) return 0;

  saveLast([...picked.map((module) => module.names[0]), ...(background ? [] : [NO_BACKGROUND])]);
  const result = runDevelopment([
    'run-many',
    '-t',
    'dev',
    'serve',
    `--projects=${projects.join(',')}`,
    '--configuration=development',
    '--parallel=2',
    '--outputStyle=stream',
  ]);
  if (result.error) console.error(result.error.message);
  return result.status ?? (result.signal === 'SIGINT' ? 130 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
