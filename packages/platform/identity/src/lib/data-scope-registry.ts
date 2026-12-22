import type {
  DataScopeAreaDeclaration,
  DataScopeAreaGroup,
  DataScopeModuleDeclaration,
} from '@enterprise-platform/contracts-identity';
import { CONNECT_DATA_SCOPE } from '@enterprise-platform/contracts-connect';
import { CRM_DATA_SCOPE } from '@enterprise-platform/contracts-crm';
import { HRM_DATA_SCOPE } from '@enterprise-platform/contracts-hrm';
import { PROCEDURE_DATA_SCOPE } from '@enterprise-platform/contracts-procedure-engine';
import { WORKSPACE_DATA_SCOPE } from '@enterprise-platform/contracts-workspace';

/**
 * Danh mục khu vực xem theo nhánh, gom từ khai báo của từng phân hệ (thứ tự ở đây là thứ tự nhóm trên màn cấu hình).
 * Thêm phân hệ: khai báo `XXX_DATA_SCOPE` trong contracts của phân hệ, lọc theo nhánh ở máy chủ phân hệ, rồi thêm vào
 * danh sách này. Màn Phân quyền tự hiện, không phải sửa.
 */
export const DATA_SCOPE_MODULES: readonly DataScopeModuleDeclaration[] = [
  HRM_DATA_SCOPE,
  PROCEDURE_DATA_SCOPE,
  WORKSPACE_DATA_SCOPE,
  CRM_DATA_SCOPE,
  CONNECT_DATA_SCOPE,
];

const AREAS = new Map<string, DataScopeAreaDeclaration & { module: string }>();
for (const group of DATA_SCOPE_MODULES)
  for (const area of group.areas) {
    if (AREAS.has(area.key)) throw new Error(`Khu vực phạm vi trùng khoá: ${area.key}`);
    AREAS.set(area.key, { ...area, module: group.module });
  }
for (const area of AREAS.values())
  for (const required of area.requires ?? [])
    if (!AREAS.has(required)) throw new Error(`Khu vực ${area.key} đòi ${required} không có trong danh mục`);

/** Ứng dụng lõi (không nằm trong gói ứng dụng của tenant): luôn cho chọn; tính năng bật/tắt theo `feature.connect` của tenant. */
const CORE_SCOPE_MODULES: ReadonlySet<string> = new Set(['connect']);

/** Thứ tự chuẩn của mọi khoá (theo nhóm rồi theo khai báo), để lưu và hiển thị ổn định. */
export const DATA_SCOPE_AREA_KEYS: readonly string[] = [...AREAS.keys()];

export function isDataScopeArea(value: unknown): value is string {
  return typeof value === 'string' && AREAS.has(value);
}

/** Khoá thuộc danh mục, xếp theo thứ tự danh mục, bỏ trùng và khoá lạ (khu vực của phân hệ đã gỡ khỏi danh mục). */
export function knownDataScopeAreas(keys: readonly string[]): string[] {
  const wanted = new Set(keys);
  return DATA_SCOPE_AREA_KEYS.filter((key) => wanted.has(key));
}

/** Khoá đã chọn cộng khu vực bắt buộc đi kèm, xếp theo thứ tự danh mục; bỏ khoá lạ. */
export function withRequiredAreas(keys: readonly string[]): string[] {
  const wanted = new Set(keys.filter(isDataScopeArea));
  for (const key of [...wanted]) for (const required of AREAS.get(key)?.requires ?? []) wanted.add(required);
  return DATA_SCOPE_AREA_KEYS.filter((key) => wanted.has(key));
}

/** Khu vực của một phân hệ (theo khoá ứng dụng), vd để HRM biết người gọi có phạm vi ở những khu vực nào. */
export function dataScopeAreasOf(module: string): string[] {
  return DATA_SCOPE_MODULES.find((group) => group.module === module)?.areas.map((area) => area.key) ?? [];
}

/**
 * Danh mục cho màn cấu hình: mọi nhóm, đánh dấu nhóm thuộc ứng dụng tenant đang bật. `enabledModules` vắng nghĩa là
 * không biết (lỗi đọc gói): coi như bật hết để không chặn cấu hình.
 */
export function dataScopeAreaGroups(enabledModules?: readonly string[]): DataScopeAreaGroup[] {
  return DATA_SCOPE_MODULES.map((group) => ({
    module: group.module,
    label: group.label,
    enabled: !enabledModules || enabledModules.includes('*') || enabledModules.includes(group.module) || CORE_SCOPE_MODULES.has(group.module),
    areas: group.areas.map((area) => ({ ...area, ...(area.requires ? { requires: [...area.requires] } : {}) })),
  }));
}
