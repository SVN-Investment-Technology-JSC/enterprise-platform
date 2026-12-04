import { defineAssistantBriefs } from '@enterprise-platform/contracts-assistant';

/**
 * Bản tóm tắt Trợ lý của HRM. Quyền là `hrm.read`, không phải `hrm.request.approve`: người được giao duyệt theo tổ chức
 * không giữ khoá duyệt, và `read` chỉ trả đơn người gọi được duyệt.
 */
export const HRM_ASSISTANT_BRIEFS = defineAssistantBriefs('hrm', {
  otQueue: {
    key: 'hrm.ot-queue.brief',
    title: 'Đơn làm thêm giờ chờ duyệt',
    permission: 'hrm.read',
    read: '/api/hrm/v1/ot-requests?forApproval=1&status=PENDING',
    model: {
      workDate: 'Ngày làm',
      singleRangeMinutes: 'Số phút đăng ký',
      description: 'Việc ghi trong đơn',
    },
    rule: 'Gom theo công việc thật sự đang làm; cùng một việc viết khác nhau vẫn vào một nhóm.',
    checks: {
      // Đơn nhiều khoảng thường chỉ ghi giờ của một buổi nên không đối chiếu: `singleRangeMinutes` là null.
      'hours-mismatch': {
        read: 'thời lượng hoặc khoảng giờ làm người gửi tự ghi trong phần chữ, đổi ra phút (17h đến 19h là 120)',
        field: 'singleRangeMinutes',
        tolerance: 30,
        text: 'Giờ ghi trong đơn khác giờ đăng ký',
      },
    },
    minRows: 8,
    maxRows: 150,
  },
});
