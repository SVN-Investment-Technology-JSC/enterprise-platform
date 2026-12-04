import { tenantModulePermissions, type TenantAction } from '@enterprise-platform/contracts-identity';

/** Phần chung của mọi khai báo chỉ đọc cho Trợ lý: bản tóm tắt danh sách, nguồn số liệu, tóm tắt một hồ sơ. */
export interface AssistantItem {
  readonly key: string;
  readonly title: string;
  /** Khoá quyền sẵn có của phân hệ. Người không có quyền này không thấy khai báo. */
  readonly permission: TenantAction | 'module.access';
}

/** Gắn mã phân hệ cho từng khai báo, giữ nguyên tên khoá. */
export function withModule<TItems extends Record<string, object>>(
  module: string,
  items: TItems,
): { readonly [K in keyof TItems]: TItems[K] & { readonly module: string } } {
  return Object.fromEntries(
    Object.entries(items).map(([name, item]) => [name, Object.freeze({ ...item, module })]),
  ) as { readonly [K in keyof TItems]: TItems[K] & { readonly module: string } };
}

/** Khai báo như Trợ lý nhận trong danh mục: không kèm khoá quyền. */
export function toAssistantItem<TItem extends AssistantItem>(item: TItem): Omit<TItem, 'permission'> {
  const copy: { permission?: unknown } = { ...item };
  delete copy.permission;
  return copy as Omit<TItem, 'permission'>;
}

/** Ô động của Quy trình: có thể chứa lý do nghỉ, số tiền. */
const FORBIDDEN_FIELDS = new Set(['attributeValues', 'sourceSummary']);
/** Dữ liệu nhạy cảm không bao giờ đưa cho mô hình. */
const FORBIDDEN_FIELD = /salary|wage|bank|accountNo|accountNumber|identity|taxCode|insurance|cost|leaveType/i;

export const forbiddenField = (path: string) =>
  path.split('.').some((field) => FORBIDDEN_FIELDS.has(field) || FORBIDDEN_FIELD.test(field));

/** Đường GET của phân hệ, không phải route nội bộ. */
export const publicApiPath = (path: string) => path.startsWith('/api/') && !path.includes('/internal/');

/** Lỗi ở phần chung của từng khai báo; `check` trả lỗi riêng của loại đó. */
export function itemProblems<TItem extends AssistantItem & { readonly module: string }>(
  catalog: Readonly<Record<string, TItem>>,
  keyPattern: RegExp,
  keyShape: string,
  check: (item: TItem) => string[],
): string[] {
  const seen = new Set<string>();
  return Object.entries(catalog).flatMap(([name, item]) => {
    const problems: string[] = [];
    const allowed = tenantModulePermissions(item.module);
    const prefixes = new Set(allowed.filter((p) => p !== 'module.access').map((p) => p.split('.')[0]));

    if (!keyPattern.test(item.key)) problems.push(`key "${item.key}" phải có dạng ${keyShape}, chữ thường.`);
    else if (prefixes.size > 0 && !prefixes.has(item.key.split('.')[0]))
      problems.push(`key "${item.key}" phải bắt đầu bằng "${[...prefixes].join('" hoặc "')}.".`);
    if (seen.has(item.key)) problems.push(`key "${item.key}" bị trùng.`);
    seen.add(item.key);

    if (!allowed.includes(item.permission))
      problems.push(`quyền "${item.permission}" không thuộc phân hệ "${item.module}".`);
    if (!item.title.trim()) problems.push('thiếu title.');
    return [...problems, ...check(item)].map((problem) => `${item.module}/${name}: ${problem}`);
  });
}
