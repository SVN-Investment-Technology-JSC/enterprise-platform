#!/usr/bin/env node
// Sinh packages/shared/ui/src/lib/ui-theme-tailwind.css: luật ghi đè cho các lớp Tailwind khoá cứng màu dạng `bg-[#ffc90a]`, để màu của
// chúng đi theo họ màu (primary, info, success, warning, danger) và tông xám mà công ty cấu hình. Chỉ bật khi công ty đổi họ màu đó
// (cờ `data-ep-c-<họ>` do TenantTheme gắn), nên mặc định giao diện không đổi.
// Chạy: node tools/gen-ui-theme-tailwind.mjs   (thêm --check để báo lỗi nếu tệp sinh ra đã cũ, dùng trong CI)
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const OUT = join(root, 'packages/shared/ui/src/lib/ui-theme-tailwind.css');
const STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
const MIX = { 50: ['w', 0.92], 100: ['w', 0.84], 200: ['w', 0.68], 300: ['w', 0.5], 400: ['w', 0.25], 500: ['w', 0], 600: ['k', 0.12], 700: ['k', 0.28], 800: ['k', 0.44], 900: ['k', 0.6], 950: ['k', 0.76] };
const BASE = { primary: '#ffc90a', info: '#2563eb', success: '#16a34a', warning: '#f59e0b', danger: '#dc2626' };
const SLATE = { 50: '#f8fafc', 100: '#f1f5f9', 200: '#e2e8f0', 300: '#cbd5e1', 400: '#94a3b8', 500: '#64748b', 600: '#475569', 700: '#334155', 800: '#1e293b', 900: '#0f172a', 950: '#020617' };
const GRAY = { 50: '#f9fafb', 100: '#f3f4f6', 200: '#e5e7eb', 300: '#d1d5db', 400: '#9ca3af', 500: '#6b7280', 600: '#4b5563', 700: '#374151', 800: '#1f2937', 900: '#111827', 950: '#030712' };

const rgb = (h) => [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16));
const toHex = (c) => `#${c.map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')).join('')}`;
const ramp = (base) => Object.fromEntries(STEPS.map((s) => { const [k, a] = MIX[s]; const t = k === 'w' ? 255 : 0; return [s, toHex(rgb(base).map((v) => v + (t - v) * a))]; }));
const RAMPS = Object.fromEntries(Object.entries(BASE).map(([f, b]) => [f, ramp(b)]));
function hsl(h) {
  const [r, g, b] = rgb(h).map((x) => x / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (d === 0) return [0, l, 0];
  const s = d / (1 - Math.abs(2 * l - 1));
  let hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  hue = (hue * 60 + 360) % 360;
  return [hue, l, s];
}
const dist = (a, b) => rgb(a).reduce((sum, v, i) => sum + Math.abs(v - rgb(b)[i]), 0);
function neutralStep(h) {
  let best;
  for (const set of [SLATE, GRAY]) for (const [st, c] of Object.entries(set)) { const d = dist(h, c); if (!best || d < best[0]) best = [d, st]; }
  return best && best[0] <= 14 ? Number(best[1]) : null;
}
function family(h) {
  const [hue, l, s] = hsl(h);
  if (s < 0.3 || l > 0.985 || l < 0.03) return null;
  if (hue >= 345 || hue < 15) return 'danger';
  if (hue < 38) return 'warning';
  if (hue < 62) return 'primary';
  if (hue < 170) return 'success';
  if (hue < 255) return 'info';
  return null;
}
/** { fam, step } hoặc null (màu tím/hồng, trắng, đen: giữ nguyên). */
function mapColor(h) {
  const n = neutralStep(h);
  if (n !== null) return { fam: 'neutral', step: n };
  const f = family(h);
  if (!f) return null;
  const L = hsl(h)[1];
  const step = STEPS.reduce((best, s) => (Math.abs(hsl(RAMPS[f][s])[1] - L) < Math.abs(hsl(RAMPS[f][best])[1] - L) ? s : best));
  return { fam: f, step };
}

const PROPS = { bg: ['background-color'], text: ['color'], border: ['border-color'], 'border-x': ['border-left-color', 'border-right-color'], 'border-y': ['border-top-color', 'border-bottom-color'], 'border-t': ['border-top-color'], 'border-b': ['border-bottom-color'], 'border-l': ['border-left-color'], 'border-r': ['border-right-color'], ring: ['--tw-ring-color'], fill: ['fill'], stroke: ['stroke'], from: ['--tw-gradient-from'], via: ['--tw-gradient-via'], to: ['--tw-gradient-to'], outline: ['outline-color'], accent: ['accent-color'], caret: ['caret-color'], decoration: ['text-decoration-color'] };
const PSEUDO = { hover: ':hover', focus: ':focus', 'focus-within': ':focus-within', 'focus-visible': ':focus-visible', active: ':active', 'read-only': ':read-only', disabled: ':disabled' };
const esc = (value) => value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (['node_modules', 'dist', '.next', 'out-tsc', '.turbo', '.git', 'public'].includes(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) yield* walk(full);
    else if (/\.(tsx|ts)$/.test(name) && !/\.spec\./.test(name)) yield full;
  }
}

const TOKEN = /((?:[a-z-]+:)*)(bg|text|border(?:-[xytblr])?|ring|fill|stroke|from|to|via|outline|decoration|accent|caret)-\[(#[0-9a-fA-F]{3,8})\](?:\/(\d+))?/g;
const seen = new Map();
for (const base of ['packages', 'apps']) {
  for (const file of walk(join(root, base))) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(TOKEN)) seen.set(m[0], { prefix: m[1], prop: m[2], hex: m[3].toLowerCase(), alpha: m[4] });
  }
}

const rules = new Map(); // fam -> string[]
for (const [cls, { prefix, prop, hex, alpha }] of [...seen.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  const full = hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join('')}` : hex.slice(0, 7);
  if (hex.length === 5 || hex.length === 9) continue; // có kênh alpha: giữ nguyên
  const mapped = mapColor(full);
  if (!mapped) continue;
  const parts = prefix.split(':').filter(Boolean);
  let pseudo = '';
  let group = '';
  let skip = false;
  for (const part of parts) {
    if (PSEUDO[part]) pseudo += PSEUDO[part];
    else if (part === 'group-hover') group = '.group:hover ';
    else if (part === 'group-focus-visible') group = '.group:focus-visible ';
    else skip = true; // md:, dark:... không xử lý
  }
  if (skip) continue;
  const props = PROPS[prop];
  if (!props) continue;
  const flag = `html[data-ep-c-${mapped.fam}]`;
  const variable = mapped.fam === 'neutral' ? `var(--ept-neutral-${mapped.step})` : `var(--ept-${mapped.fam}-${mapped.step})`;
  const value = alpha ? `color-mix(in srgb, ${variable} ${alpha}%, transparent)` : variable;
  const decls = props.map((p) => `${p}: ${value} !important;`).join(' ');
  const rule = `${flag} ${group}.${esc(cls)}${pseudo} { ${decls} }`;
  if (!rules.has(mapped.fam)) rules.set(mapped.fam, []);
  rules.get(mapped.fam).push(rule);
}

const header = `/*
 * TỆP SINH TỰ ĐỘNG bởi tools/gen-ui-theme-tailwind.mjs, không sửa tay (chạy lại lệnh đó khi thêm lớp màu dạng bg-[#...] vào mã).
 * Ghi đè các lớp Tailwind khoá cứng màu để đi theo họ màu và tông xám của công ty. Mỗi luật chỉ bật khi công ty đổi họ màu đó
 * (cờ data-ep-c-<họ> trên <html>); giá trị lấy từ biến --ept-<họ>-<bậc> do TenantTheme đặt.
 */
`;
const body = [...rules.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([fam, list]) => `/* ${fam}: ${list.length} lớp */\n${list.join('\n')}`).join('\n\n');
const content = `${header}\n${body}\n`;
if (process.argv.includes('--check')) {
  const current = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
  if (current !== content) {
    console.error('ui-theme-tailwind.css đã cũ so với mã: chạy `node tools/gen-ui-theme-tailwind.mjs` rồi commit.');
    process.exit(1);
  }
  console.log(`OK: ui-theme-tailwind.css khớp mã (${seen.size} lớp màu, ${[...rules.values()].reduce((n, l) => n + l.length, 0)} luật).`);
} else {
  writeFileSync(OUT, content);
  console.log(`Đã sinh ${OUT}: ${[...rules.values()].reduce((n, l) => n + l.length, 0)} luật từ ${seen.size} lớp màu.`);
}
