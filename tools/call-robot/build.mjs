// Đóng gói robot kiểm thử cuộc gọi bằng esbuild (không tải gì từ mạng):
// - phía máy chủ (`src/main.ts` -> `.build/robot.cjs`): mã realtime-api THẬT (gateway, dịch vụ gọi, controller REST) + bộ điều phối kịch bản.
//   Tệp .ts đi qua TypeScript của repo (như bản build thật) để có `design:paramtypes` (Nest cần để tiêm phụ thuộc, esbuild không sinh được).
// - phía trình duyệt (`client/harness.ts` -> `.build/harness.js`): mã gọi THẬT của web (CallController, callApi, phòng LiveKit,
//   BrowserNotificationClient) với lớp vỏ tối thiểu thay cho React; `client/customer-harness.ts` -> `.build/customer-harness.js`: mã gọi thật
//   của cổng khách SVN Connect (CustomerCallController, customerCallApi).
// Gói `@enterprise-platform/*` lấy từ mã nguồn của CHÍNH worktree này (không qua node_modules, vốn trỏ sang ERP-int); thư viện ngoài
// lấy từ node_modules sẵn có (theo đúng gói đang dùng nó trong ERP-int).
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '../..');
export const BUILD_DIR = join(HERE, '.build');
/** Thư mục chứa node_modules thật (worktree chỉ có symlink node_modules sang đây). */
export const MODULES_ROOT = dirname(realpathSync(join(ROOT, 'node_modules')));
const require = createRequire(join(ROOT, 'package.json'));

const HOIST = join(MODULES_ROOT, 'node_modules/.pnpm/node_modules');

/** Tên gói workspace -> thư mục (trong worktree). */
function workspacePackages() {
  const files = execFileSync('git', ['ls-files', '--', 'apps/*/package.json', 'packages/*/package.json', 'packages/*/*/package.json', 'tools/*/package.json'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean);
  const map = new Map();
  for (const file of files) {
    const json = JSON.parse(readFileSync(join(ROOT, file), 'utf8'));
    if (json.name) map.set(json.name, { dir: join(ROOT, dirname(file)), json });
  }
  return map;
}

function pickExport(entry, conditions) {
  if (typeof entry === 'string') return entry;
  if (!entry || typeof entry !== 'object') return undefined;
  for (const condition of conditions) {
    if (condition in entry) {
      const found = pickExport(entry[condition], conditions);
      if (found) return found;
    }
  }
  return undefined;
}

const SOURCE_CONDITIONS = ['@enterprise-platform/source', 'import', 'default'];

/** `@enterprise-platform/x[/y]` -> tệp nguồn trong worktree theo `exports` (điều kiện `@enterprise-platform/source` trước). */
function resolveWorkspace(packages, specifier) {
  let best;
  for (const name of packages.keys()) {
    if ((specifier === name || specifier.startsWith(`${name}/`)) && (!best || name.length > best.length)) best = name;
  }
  if (!best) return undefined;
  const { dir, json } = packages.get(best);
  const sub = specifier === best ? '.' : `./${specifier.slice(best.length + 1)}`;
  const target = json.exports ? pickExport(json.exports[sub], SOURCE_CONDITIONS) : sub === '.' ? json.main : undefined;
  if (!target) throw new Error(`Không tìm thấy "${sub}" trong exports của ${best}`);
  return join(dir, target);
}

/** Thư mục gói (có package.json) chứa tệp này, tính tương đối với worktree. */
function packageDirOf(file, fallback) {
  let dir = dirname(file);
  while (dir.startsWith(ROOT) && dir !== ROOT) {
    if (existsSync(join(dir, 'package.json'))) return relative(ROOT, dir);
    dir = dirname(dir);
  }
  return fallback;
}

const BUILTINS = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`)]);

/**
 * Giải gói ngoài cho phía máy chủ: theo gói đang import nó (cùng bản thư viện như realtime-api trong ERP-int), rồi kho chung; trả đường
 * dẫn tuyệt đối (để Node nạp đúng một bản, khoá theo realpath).
 */
function resolveServerExternal(specifier, importer) {
  const own = packageDirOf(importer, 'apps/realtime-api');
  // Mã của robot (tools/call-robot) dùng cùng bản thư viện với realtime-api.
  const pkg = own.startsWith('tools/call-robot') ? 'apps/realtime-api' : own;
  const paths = [join(MODULES_ROOT, pkg), join(MODULES_ROOT, 'apps/realtime-api'), MODULES_ROOT, HOIST];
  const resolved = require.resolve(specifier, { paths });
  return realpathSync(resolved);
}

function workspacePlugin({ side, packages, shims }) {
  return {
    name: 'call-robot-workspace',
    setup(build) {
      build.onResolve({ filter: /^[^./]/ }, (args) => {
        if (args.kind === 'entry-point') return undefined;
        if (BUILTINS.has(args.path)) return { path: args.path, external: true };
        if (shims[args.path] && !args.importer.startsWith(join(HERE, 'client', 'shims'))) {
          return { path: shims[args.path] };
        }
        if (args.path.startsWith('@enterprise-platform/')) {
          const file = resolveWorkspace(packages, args.path);
          if (file) return { path: file };
        }
        if (side === 'server') {
          try {
            return { path: resolveServerExternal(args.path, args.importer), external: true };
          } catch (error) {
            return { errors: [{ text: `Không giải được "${args.path}" (từ ${relative(ROOT, args.importer)}): ${error.message}` }] };
          }
        }
        // Trình duyệt: để esbuild tự giải (browser/module field), thêm đường tìm qua `nodePaths`.
        return undefined;
      });
    },
  };
}

/**
 * Biên dịch .ts phía máy chủ bằng CHÍNH TypeScript của repo, chế độ `transpileModule` với tuỳ chọn của `apps/realtime-api/tsconfig.app.json`
 * (experimentalDecorators, emitDecoratorMetadata, strictNullChecks, es2021) — đúng như bản build thật (Nx webpack dùng ts-loader
 * `transpileOnly`). Nhờ vậy metadata kiểu tham số (`design:paramtypes`) mà Nest dùng để tiêm phụ thuộc giống hệt trên VPS. (esbuild không
 * sinh metadata; swc sinh KHÁC tsc ở kiểu `X | null`.)
 */
function typescriptPlugin() {
  const ts = require('typescript');
  const compilerOptions = {
    target: ts.ScriptTarget.ES2021,
    module: ts.ModuleKind.ESNext,
    experimentalDecorators: true,
    emitDecoratorMetadata: true,
    strict: true,
    strictNullChecks: true,
    isolatedModules: true,
    importHelpers: false,
    esModuleInterop: true,
    inlineSourceMap: true,
    inlineSources: true,
  };
  return {
    name: 'call-robot-typescript',
    setup(build) {
      build.onLoad({ filter: /\.ts$/ }, (args) => {
        const source = readFileSync(args.path, 'utf8');
        const output = ts.transpileModule(source, { fileName: args.path, compilerOptions, reportDiagnostics: false });
        return { contents: output.outputText, loader: 'js', resolveDir: dirname(args.path) };
      });
    },
  };
}

export async function buildAll({ quiet = false } = {}) {
  const esbuild = require('esbuild');
  const packages = workspacePackages();
  mkdirSync(BUILD_DIR, { recursive: true });
  const started = Date.now();

  await esbuild.build({
    entryPoints: [join(HERE, 'src/main.ts')],
    outfile: join(BUILD_DIR, 'robot.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    keepNames: true,
    sourcemap: 'inline',
    logLevel: quiet ? 'error' : 'warning',
    plugins: [workspacePlugin({ side: 'server', packages, shims: {} }), typescriptPlugin()],
  });

  const browserNodePaths = [
    join(MODULES_ROOT, 'packages/features/chat/node_modules'),
    join(MODULES_ROOT, 'packages/shared/ui/node_modules'),
    join(MODULES_ROOT, 'node_modules'),
    HOIST,
  ];
  await esbuild.build({
    entryPoints: { harness: join(HERE, 'client/harness.ts'), 'customer-harness': join(HERE, 'client/customer-harness.ts') },
    outdir: BUILD_DIR,
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome120',
    sourcemap: 'inline',
    keepNames: true,
    nodePaths: browserNodePaths,
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: quiet ? 'error' : 'warning',
    plugins: [
      workspacePlugin({
        side: 'browser',
        packages,
        shims: {
          // Lớp vỏ thay cho cả gói shared-ui (vốn kéo React/UI): chỉ tái xuất đúng các tệp thật mà mã gọi dùng.
          '@enterprise-platform/shared-ui': join(HERE, 'client/shims/shared-ui.ts'),
          // Bắt socket realtime mà BrowserNotificationClient tạo (để robot cắt/nối lại socket như mất mạng).
          'socket.io-client': join(HERE, 'client/shims/socket-io-client.ts'),
        },
      }),
    ],
  });
  if (!quiet) console.log(`[robot] đóng gói xong sau ${((Date.now() - started) / 1000).toFixed(1)} s`);
  return { server: join(BUILD_DIR, 'robot.cjs'), harness: join(BUILD_DIR, 'harness.js'), buildDir: BUILD_DIR };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildAll().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
