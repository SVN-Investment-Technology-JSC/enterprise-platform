import { defineAssistantOutlines } from '@enterprise-platform/contracts-assistant';

/**
 * Tài liệu dài của Không gian làm việc cho Trợ lý đọc. Hợp đồng thành khung dự án: Trợ lý chia việc theo ba phần, Không gian làm
 * việc đặt vào khung trong Cài đặt thành bản nháp (`ProjectProposalService`), người dùng xem và sửa rồi mới tạo dự án.
 */
export const WORKSPACE_ASSISTANT_OUTLINES = defineAssistantOutlines('workspace', {
  project: {
    key: 'workspace.project.outline',
    title: 'Đọc hợp đồng, đề xuất khung dự án',
    permission: 'workspace.project.create',
    document:
      'Hợp đồng kinh tế (mua bán, cung cấp, thi công, thí nghiệm, dịch vụ). Dàn ý là khung dự án thực hiện hợp đồng, viết theo phía doanh nghiệp đang lập dự án.',
    // Tệp đính kèm của hợp đồng Kinh doanh; Kinh doanh tự kiểm quyền người xem.
    downloads: ['/api/crm/v1/documents/{fileId}/download'],
    params: {
      ownCompanies: 'Doanh nghiệp đang lập dự án (bên mình, không bao giờ là khách hàng)',
      projectGroups: 'Danh mục nhóm dự án',
      instructions: 'Hướng dẫn thêm của doanh nghiệp, áp dụng nếu không trái các quy tắc trên',
    },
    fields: {
      projectName: {
        type: 'text',
        describe:
          'Tên dự án theo nội dung công việc: động từ (Cung cấp, Thi công, Thí nghiệm…) + hàng hoá, dịch vụ chính gọi đúng tên như trong hợp đồng, tối đa 3 hạng mục + "cho" + công trình, nhà máy. Không viết chung chung ("vật tư thiết bị", "mua bán"), không ghi số hợp đồng, tên khách hàng hay giá trị',
      },
      projectDescription: { type: 'text', describe: 'Một câu về phạm vi công việc' },
      projectGroup: { type: 'choice', choices: 'projectGroups', describe: 'Nhóm dự án phù hợp nhất' },
      customerName: {
        type: 'text',
        describe: 'Tên pháp lý của bên đối tác, không phải doanh nghiệp đang lập dự án; không kèm "Bên A", "Bên mua"',
      },
      startDate: { type: 'date', describe: 'Ngày hiệu lực; không có thì ngày ký' },
      endDate: { type: 'date', describe: 'Hạn hoàn thành hoặc ngày hết hiệu lực' },
      contractCode: { type: 'code', describe: 'Số hợp đồng' },
      contractName: { type: 'text', describe: 'Tên hợp đồng' },
      signedDate: { type: 'date', describe: 'Ngày ký hợp đồng' },
      contractValue: { type: 'money', describe: 'Tổng giá trị hợp đồng sau thuế, đơn vị đồng' },
    },
    kinds: {
      phase: 'Giai đoạn thực hiện, gồm nhiều mục con',
      task: 'Công việc phải làm, tên bắt đầu bằng động từ',
      milestone:
        'Mốc thời điểm: ký hợp đồng, nhận tạm ứng, giao hàng xong, hoàn thành, nghiệm thu, bàn giao, nhận từng đợt thanh toán, hết bảo hành',
    },
    item: {
      title: {
        type: 'text',
        required: true,
        describe:
          'Tên ngắn gọn, không chép nguyên câu dài, không đánh số giai đoạn, chỉ ghi "đợt" khi hợp đồng chia đợt. Viết theo phía doanh nghiệp đang lập dự án ("Nhận tạm ứng", "Nộp hồ sơ thanh toán"); việc của bên kia thì ghi rõ chủ thể ("Bên mua phê duyệt tài liệu")',
      },
      description: {
        type: 'text',
        describe:
          'Tối đa một câu dưới 25 chữ về khối lượng hoặc thời hạn theo hợp đồng, kể cả thời hạn tương đối ("trong 30 ngày kể từ ngày ký"); không lặp lại tên',
      },
      plannedStart: { type: 'date', describe: 'Ngày bắt đầu; mốc thì là ngày của mốc' },
      plannedEnd: { type: 'date', describe: 'Ngày kết thúc; mốc thì là ngày của mốc' },
    },
    sections: {
      signing: {
        kinds: ['task', 'milestone'],
        describe:
          'Ký hợp đồng và tạm ứng: mục đầu là mốc "Ký hợp đồng", rồi nộp đề nghị, hồ sơ, bảo lãnh tạm ứng, nhận tạm ứng, hoá đơn tạm ứng. Việc là điều kiện của một mốc thì đứng trước mốc đó',
      },
      execution: {
        kinds: ['phase', 'task', 'milestone'],
        group: 'phase',
        describe:
          'Chia thành 2 đến 6 giai đoạn (phase), công việc và mốc nằm trong giai đoạn: các điều kiện để bắt đầu mà hợp đồng nêu (đăng ký cắt điện, bàn giao mặt bằng, phê duyệt tài liệu), khảo sát, thiết kế, mua sắm, giao hàng, lắp đặt, thi công, thí nghiệm, chạy thử, đào tạo. Nhiều hạng mục cùng loại gom thành một việc, ghi khối lượng vào description. Không có việc về tiền, việc mua hàng của nhà cung cấp hay chi phí nội bộ',
      },
      payment: {
        kinds: ['task', 'milestone'],
        describe:
          'Nghiệm thu, bàn giao, hồ sơ thanh toán, các đợt thanh toán (kể cả đợt trả trước khi giao hàng nhưng không phải tạm ứng), bảo lãnh bảo hành, bảo hành, thanh lý. Nộp hồ sơ thanh toán đứng trước mốc nhận thanh toán',
      },
    },
    warnings:
      'Tối đa 3 câu ngắn về sự kiện trong hợp đồng mà người lập kế hoạch cần biết (chưa ghi ngày ký, tiến độ phụ thuộc lịch cắt điện, phạt chậm). Không nêu ý kiến hay khuyến nghị',
    maxItems: 150,
  },
});
