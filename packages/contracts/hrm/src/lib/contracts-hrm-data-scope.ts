/**
 * Khu vực dữ liệu của Nhân sự xem được theo nhánh sơ đồ tổ chức (cấu hình ở màn Phân quyền → Phạm vi xem).
 *
 * Phân hệ tự khai báo ở đây; Platform gom vào danh mục chung (`platform-identity` → `data-scope-registry`) và hộp thoại
 * cấu hình tự hiện mục mới. Chỉ khai báo khu vực mà máy chủ HRM ĐÃ lọc theo nhánh. Không đổi `key` của mục đã có: dữ
 * liệu phạm vi đang lưu theo khoá. Phạm vi chỉ mở quyền XEM; lương, thu nhập không bao giờ nằm trong phạm vi.
 */
export const HRM_DATA_SCOPE = {
  module: 'hrm',
  label: 'Nhân sự',
  areas: [
    {
      key: 'hrm.employee',
      label: 'Hồ sơ cơ bản',
      description: 'Danh sách nhân viên: đơn vị, chức danh, liên hệ, trạng thái; không có lương, giấy tờ',
    },
    {
      key: 'hrm.contract',
      label: 'Hợp đồng lao động',
      description: 'Hợp đồng trong hồ sơ nhân viên (loại, số, thời hạn); không có mức lương',
      requires: ['hrm.employee'],
    },
    {
      key: 'hrm.decision',
      label: 'Quyết định nhân sự',
      description: 'Bổ nhiệm, điều chuyển, khen thưởng, kỷ luật…; không có lương, tiền thưởng, tiền phạt',
    },
    {
      key: 'hrm.request',
      label: 'Đơn từ và lịch công tác',
      description: 'Nghỉ phép, tăng ca, công tác, vắng mặt, giải trình công, đơn khác; lịch công tác và lịch vắng',
    },
    {
      key: 'hrm.attendance',
      label: 'Chấm công',
      description: 'Bảng công, giờ vào/ra, theo dõi chấm công trong ngày',
    },
  ],
} as const;

export type HrmDataScopeArea = (typeof HRM_DATA_SCOPE.areas)[number]['key'];
