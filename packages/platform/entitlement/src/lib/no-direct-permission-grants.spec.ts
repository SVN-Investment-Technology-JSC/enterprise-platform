import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Quyền của người dùng chỉ đến từ cấu hình phân quyền trên web (vai trò + gói quyền). Migration KHÔNG được cấp quyền riêng cho từng
 * tài khoản (`user_permission_grants`): các migration cũ dưới đây là ngoại lệ đã chạy trên môi trường thật, mọi migration mới
 * mà ghi vào bảng này đều làm hỏng test. Quyền mới cho một nhóm người thì đưa vào gói quyền của vai trò.
 */
const LEGACY_ALLOWED = new Set([
  '0013-user-permission-grants.sql',
  '0014-hrm-request-approve-merge.sql',
  '0040-chat-call-record-permission.sql',
  '0041-inventory-cost-read-grant.sql',
  '0042-crm-cost-receivable-grant.sql',
  '0043-workspace-procedure-rbac-grants.sql',
  '0044-social-member-permissions-grant.sql',
  '0045-hrm-request-approve-skip-level-grant.sql',
]);

const WRITES_GRANTS = /(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(core_schema\.)?user_permission_grants/i;

describe('migration không cấp quyền riêng cho từng tài khoản', () => {
  const root = resolve(process.cwd(), '../../../migrations/tenant');
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => ({ name: entry.name, path: resolve(entry.parentPath, entry.name) }));

  it('tìm thấy migration để kiểm', () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it('chỉ các migration cũ đã chạy mới được ghi vào user_permission_grants', () => {
    const offenders = files.filter((file) => !LEGACY_ALLOWED.has(file.name) && WRITES_GRANTS.test(readFileSync(file.path, 'utf8'))).map((file) => file.name);
    expect(offenders).toEqual([]);
  });
});
