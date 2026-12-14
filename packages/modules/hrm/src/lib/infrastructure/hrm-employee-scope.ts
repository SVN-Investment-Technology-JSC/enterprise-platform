/**
 * Tham số lọc nhân viên cho SQL dạng `($n::uuid[] IS NULL OR employee_id = ANY($n::uuid[]))` từ kết quả `scoped`:
 * một người (`employeeId`), một nhánh (`employeeIds`) hoặc `null` = không giới hạn.
 */
export function employeeScopeParam(scope: { employeeId?: string | null; employeeIds?: readonly string[] }): string[] | null {
  if (scope.employeeId) return [scope.employeeId];
  if (scope.employeeIds) return [...scope.employeeIds];
  return null;
}
