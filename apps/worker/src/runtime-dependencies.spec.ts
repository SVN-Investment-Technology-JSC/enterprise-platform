import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Ảnh Docker của worker chỉ cài các gói npm khai trong `apps/worker/package.json` (esbuild `thirdParty: false`, prune-lockfile chép
 * nguyên danh sách này). Gói npm mà một gói nội bộ (workspace) worker kéo theo cần lúc chạy mà KHÔNG khai ở đây thì worker sập ngay khi
 * khởi động (sự cố 11/12/2026: `@enterprise-platform/adapter-mail` cần `nodemailer`, worker khởi động lại liên tục, mất thông báo đẩy và
 * dừng relay outbox). Test này đi hết cây gói nội bộ của worker và đòi khai mọi gói npm chúng cần.
 */
// Chỉ được nạp lười (bên trong hàm, khi xuất báo cáo Công việc) nên worker không cần lúc khởi động; worker không chạy đường xuất đó.
const LAZY_ONLY = new Set(['exceljs', 'pdfkit']);

describe('worker khai đủ gói npm mà các gói nội bộ cần lúc chạy', () => {
  it('không thiếu gói nào', () => {
    const root = resolve(__dirname, '../../..');
    const packages = new Map<string, { dependencies?: Record<string, string> }>();
    for (const group of ['apps', ...readdirSync(join(root, 'packages')).map((name) => `packages/${name}`)]) {
      for (const dir of readdirSync(join(root, group), { withFileTypes: true })) {
        if (!dir.isDirectory()) continue;
        try {
          const manifest = JSON.parse(readFileSync(join(root, group, dir.name, 'package.json'), 'utf8'));
          packages.set(manifest.name, manifest);
        } catch {
          // không phải gói
        }
      }
    }
    const worker = JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf8')) as { dependencies: Record<string, string> };
    const declared = new Set(Object.keys(worker.dependencies));
    const missing = new Set<string>();
    const seen = new Set<string>();
    const stack = [...declared].filter((name) => packages.has(name));
    while (stack.length > 0) {
      const name = stack.pop() as string;
      if (seen.has(name)) continue;
      seen.add(name);
      for (const dependency of Object.keys(packages.get(name)?.dependencies ?? {})) {
        if (packages.has(dependency)) stack.push(dependency);
        else if (!declared.has(dependency) && dependency !== 'tslib' && !LAZY_ONLY.has(dependency)) missing.add(`${dependency} (từ ${name})`);
      }
    }
    expect([...missing].sort()).toEqual([]);
  });
});
