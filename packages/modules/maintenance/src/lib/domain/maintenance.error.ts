export type MaintenanceErrorCode = 'validation' | 'forbidden' | 'not_found' | 'conflict' | 'unavailable';

/** Mã máy đọc được cho giao diện, đi kèm lỗi cùng loại HTTP (ví dụ 409 `PROCEDURE_NOT_COMPLETED`). */
export type MaintenanceErrorDetailCode =
  | 'PROCEDURE_NOT_COMPLETED'
  | 'NOT_RESUBMITTABLE'
  | 'PROCEDURE_NOT_ATTACHED';

export class MaintenanceError extends Error {
  constructor(
    readonly code: MaintenanceErrorCode,
    message: string,
    /** Mã chi tiết; có thì thay cho mã chung (`CONFLICT`...) trong phản hồi HTTP. */
    readonly detailCode?: MaintenanceErrorDetailCode,
  ) {
    super(message);
    this.name = 'MaintenanceError';
  }
}
