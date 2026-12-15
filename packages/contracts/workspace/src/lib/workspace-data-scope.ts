/**
 * Khu vực dữ liệu của Dự án & Công việc xem được theo nhánh sơ đồ tổ chức (cấu hình ở màn Phân quyền → Phạm vi xem).
 *
 * Phân hệ tự khai báo ở đây; Platform gom vào danh mục chung. Chỉ khai báo khu vực máy chủ Workspace ĐÃ lọc theo nhánh.
 * Không đổi `key` đã có (`workspace.project` đang được lưu trong dữ liệu phạm vi).
 */
export const WORKSPACE_DATA_SCOPE = {
  module: 'workspace',
  label: 'Dự án & Công việc',
  areas: [
    {
      key: 'workspace.project',
      label: 'Dự án',
      description: 'Dự án do đơn vị trong nhánh phụ trách và mọi công việc của dự án đó; chỉ xem, không sửa',
    },
    {
      key: 'workspace.task',
      label: 'Công việc ngoài dự án',
      description: 'Việc giao lẻ do người trong nhánh giao, phụ trách hoặc thực hiện (tab "Trong nhánh"); chỉ xem',
    },
  ],
} as const;

export type WorkspaceDataScopeArea = (typeof WORKSPACE_DATA_SCOPE.areas)[number]['key'];
