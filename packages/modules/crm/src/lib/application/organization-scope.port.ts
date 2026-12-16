import type { ReportingLineSnapshot } from '../domain/reporting-line.js';

/** Token DI của `ReportingLineReader`. */
export const REPORTING_LINE_READER = Symbol('CRM_REPORTING_LINE_READER');

/**
 * Đọc quan hệ "Báo cáo cho" của một tenant từ Tenant Core.
 *
 * Không đọc được và chưa có bản nào đã biết thì ném
 * `CrmOrganizationUnavailableError` (503): phạm vi dữ liệu không bao giờ được
 * đoán.
 */
export interface ReportingLineReader {
  snapshot(tenantId: string): Promise<ReportingLineSnapshot>;
}

/** Token DI của `OrganizationDirectory`. */
export const ORGANIZATION_DIRECTORY = Symbol('CRM_ORGANIZATION_DIRECTORY');

/** Cơ cấu tổ chức để chọn người duyệt và tính điều kiện theo đơn vị (luồng duyệt). */
export interface OrganizationStructure {
  readonly units: readonly { readonly id: string; readonly name: string; readonly parentId: string | null }[];
  readonly positions: readonly { readonly id: string; readonly name: string; readonly unitId: string | null; readonly unitName: string }[];
  /** Đơn vị trực tiếp của từng người (theo phân công đầu tiên). */
  readonly memberUnits: ReadonlyMap<string, string>;
  /**
   * Mọi nút tổ chức mà người "thuộc": chức danh đang giữ, đơn vị của chức danh đó và các đơn vị cha của nó. Dùng cho điều
   * kiện "Người tạo / Người phụ trách thuộc đơn vị, chức danh".
   */
  readonly memberNodes: ReadonlyMap<string, readonly string[]>;
}

export interface OrganizationDirectory {
  structure(tenantId: string): Promise<OrganizationStructure>;
}

/** Đơn vị và mọi đơn vị con (gồm chính nó). */
export function unitWithDescendants(structure: OrganizationStructure, unitId: string): string[] {
  const children = new Map<string, string[]>();
  for (const unit of structure.units) {
    if (!unit.parentId) continue;
    children.set(unit.parentId, [...(children.get(unit.parentId) ?? []), unit.id]);
  }
  const result: string[] = [];
  const seen = new Set<string>();
  const stack = [unitId];
  while (stack.length) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    stack.push(...(children.get(id) ?? []));
  }
  return result;
}
