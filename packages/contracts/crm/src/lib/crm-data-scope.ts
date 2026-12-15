/**
 * Khu vực dữ liệu của Kinh doanh (CRM) xem được theo nhánh sơ đồ tổ chức (cấu hình ở màn Phân quyền → Phạm vi xem).
 *
 * Phân hệ tự khai báo ở đây; Platform gom vào danh mục chung. Chỉ khai báo khu vực máy chủ CRM ĐÃ lọc theo nhánh.
 * "Của nhánh" = bản ghi có người phụ trách (`owner_user_id`) là người trong nhánh. Chỉ mở lối đọc: mọi lệnh ghi vẫn theo
 * phạm vi cũ (chính mình và cấp dưới theo "Báo cáo cho"), bản ghi chỉ thấy nhờ nhánh thì ghi trả 403.
 * Không đổi `key` đã có (dữ liệu phạm vi lưu theo khoá).
 */
export const CRM_DATA_SCOPE = {
  module: 'crm',
  label: 'Kinh doanh',
  areas: [
    {
      key: 'crm.customer',
      label: 'Khách hàng & liên hệ',
      description: 'Khách hàng do người trong nhánh phụ trách: thông tin, người liên hệ, hoạt động, dòng thời gian; chỉ xem',
    },
    {
      key: 'crm.opportunity',
      label: 'Cơ hội & báo giá',
      description: 'Cơ hội, báo giá do người trong nhánh phụ trách (kế hoạch giai đoạn, hoạt động của cơ hội); chỉ xem',
    },
    {
      key: 'crm.order',
      label: 'Hợp đồng & đơn hàng bán',
      description: 'Hợp đồng bán, đơn hàng bán do người trong nhánh phụ trách; chỉ xem, không xác nhận, không giao hàng',
    },
  ],
} as const;

export type CrmDataScopeArea = (typeof CRM_DATA_SCOPE.areas)[number]['key'];
