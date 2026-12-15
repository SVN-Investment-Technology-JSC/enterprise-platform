/**
 * Khu vực dữ liệu của Quy trình xem được theo nhánh sơ đồ tổ chức (cấu hình ở màn Phân quyền → Phạm vi xem).
 *
 * Phân hệ tự khai báo ở đây; Platform gom vào danh mục chung. Chỉ khai báo khu vực máy chủ Quy trình ĐÃ lọc theo nhánh.
 * Không đổi `key` đã có.
 */
export const PROCEDURE_DATA_SCOPE = {
  module: 'procedure-engine',
  label: 'Quy trình',
  areas: [
    {
      key: 'procedure.instance',
      label: 'Hồ sơ quy trình',
      description: 'Hồ sơ do người trong nhánh khởi tạo hoặc đang xử lý; chỉ xem, không duyệt, không trao đổi',
    },
  ],
} as const;

export type ProcedureDataScopeArea = (typeof PROCEDURE_DATA_SCOPE.areas)[number]['key'];
