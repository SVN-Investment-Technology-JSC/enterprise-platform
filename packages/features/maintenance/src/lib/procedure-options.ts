import type { MaintenanceProcedureCatalogEntry } from '@enterprise-platform/contracts-maintenance';

/**
 * Quy trình được phép CHỌN mới: chỉ bản đang công bố. Bản đã ngừng dùng vẫn nằm trong danh mục (để hiện tên cho lịch cũ)
 * nhưng chọn nó thì lịch sinh phiếu ra sẽ lỗi.
 */
export function selectableProcedures(
  catalog: readonly MaintenanceProcedureCatalogEntry[] | undefined,
): MaintenanceProcedureCatalogEntry[] {
  return (catalog ?? []).filter((entry) => entry.status === 'published');
}

/**
 * Ô chọn quy trình của ma trận: CHỈ bản đang công bố. Quy trình đã ngừng dùng hoặc đã xoá không hiện trong danh sách; lịch
 * nào còn gắn nó thì ô chọn để trống kèm cảnh báo "chọn lại" (xem `isProcedureUsable`).
 */
export function publishedProcedureOptions(
  catalog: readonly MaintenanceProcedureCatalogEntry[] | undefined,
): { value: string; label: string }[] {
  return selectableProcedures(catalog).map((entry) => ({ value: entry.definitionId, label: `${entry.code} — ${entry.name}` }));
}

/** Quy trình (theo id) còn dùng được cho lịch: có trong danh mục và đang công bố. Rỗng (không gắn quy trình) coi là dùng được. */
export function isProcedureUsable(
  definitionId: string | undefined,
  catalog: readonly MaintenanceProcedureCatalogEntry[] | undefined,
): boolean {
  if (!definitionId) return true;
  return (catalog ?? []).some((entry) => entry.definitionId === definitionId && entry.status === 'published');
}

/** Danh sách quy trình cho ô chọn của lịch: chỉ các bản đang công bố. */
export function procedureChoices(
  catalog: readonly MaintenanceProcedureCatalogEntry[] | undefined,
): { value: string; label: string }[] {
  return selectableProcedures(catalog).map((entry) => ({ value: entry.definitionId, label: `${entry.name} (${entry.code})` }));
}
