import { defineAssistantReads } from '@enterprise-platform/contracts-assistant';
import { CUSTOMER_RECORD_LABELS } from './documents.js';
import { ACTIVITY_STATUS_LABELS, ACTIVITY_TYPE_LABELS, STAGE_SEMANTIC_LABELS } from './opportunities.js';

/** Danh sách phân trang theo số trang (`CrmPage`), lấy trang lớn nhất để cộng và gộp trên đủ dòng. */
const list = (path: string) =>
  ({
    permission: 'crm.read',
    path: `/api/crm/v1/${path}${path.includes('?') ? '&' : '?'}page=1&limit=1000`,
    rows: 'items',
    total: 'total',
  }) as const;

/** Nguồn số liệu của Bán hàng cho Trợ lý. API chỉ cần `crm.read` và tự lọc theo phạm vi dữ liệu. */
export const CRM_ASSISTANT_READS = defineAssistantReads('crm', {
  customers: {
    ...list('customers'),
    key: 'crm.customer',
    title: 'Khách hàng',
    describe: 'Mỗi dòng một khách hàng: phân loại, khu vực, người liên hệ, người phụ trách.',
    page: '/modules/crm#customers',
    columns: {
      code: 'Mã khách',
      name: 'Khách hàng',
      kindName: 'Phân loại',
      groupName: 'Nhóm khách',
      province: 'Tỉnh thành',
      region: 'Khu vực',
      primaryContactName: 'Người liên hệ',
      ownerName: 'Người phụ trách',
    },
  },
  opportunities: {
    ...list('opportunities'),
    key: 'crm.opportunity',
    title: 'Dự án bán hàng',
    describe: 'Mỗi dòng một dự án (cơ hội) bán hàng: khách, giai đoạn, giá trị dự kiến, người phụ trách. Việc tiếp theo của dự án ở crm.activity.',
    page: '/modules/crm#opportunities',
    columns: {
      name: 'Dự án',
      customerName: 'Khách hàng',
      'pipeline.name': 'Luồng',
      'stageInfo.name': 'Giai đoạn',
      'stageInfo.semantic': { label: 'Tình trạng', values: STAGE_SEMANTIC_LABELS },
      expectedValue: { label: 'Giá trị dự kiến', type: 'number' },
      expectedCloseDate: { label: 'Ngày chốt dự kiến', type: 'date' },
      ownerName: 'Người phụ trách',
      updatedAt: { label: 'Cập nhật', type: 'date' },
    },
  },
  records: {
    key: 'crm.record',
    title: 'Hồ sơ của khách',
    describe: 'Báo giá, hợp đồng và tệp tài liệu của từng khách. Hợp đồng, báo giá trước khi dùng ERP là tệp, loại ghi đầu tên tệp.',
    permission: 'crm.read',
    path: '/api/crm/v1/customer-records',
    rows: 'items',
    total: 'total',
    page: '/modules/crm#customers',
    columns: {
      customerName: 'Khách hàng',
      kind: { label: 'Loại', values: CUSTOMER_RECORD_LABELS },
      name: 'Hồ sơ',
      status: 'Trạng thái',
      quoteAmount: { label: 'Tiền báo giá', type: 'number' },
      contractValue: { label: 'Giá trị hợp đồng', type: 'number' },
      date: { label: 'Ngày cập nhật báo giá, tạo tệp', type: 'date' },
      validFrom: { label: 'Hợp đồng hiệu lực từ', type: 'date' },
      validTo: { label: 'Hợp đồng hiệu lực đến', type: 'date' },
    },
  },
  activities: {
    ...list('activities?sort=dueAt'),
    key: 'crm.activity',
    title: 'Hoạt động chăm sóc khách',
    describe: 'Mỗi dòng một cuộc gọi, buổi gặp hay việc với khách, hạn sớm nhất trước.',
    page: '/modules/crm#activities',
    columns: {
      subject: 'Việc',
      type: { label: 'Loại', values: ACTIVITY_TYPE_LABELS },
      customerName: 'Khách hàng',
      opportunityName: 'Dự án',
      dueAt: { label: 'Hạn', type: 'datetime' },
      status: { label: 'Trạng thái', values: ACTIVITY_STATUS_LABELS },
      result: 'Kết quả',
    },
    params: {
      assigneeUserId: { describe: 'Chỉ việc giao cho người hỏi.', type: 'choice', values: { me: 'Của tôi' } },
      status: { describe: 'Trạng thái; việc cần làm là đang mở.', type: 'choice', values: ACTIVITY_STATUS_LABELS },
      dueTo: { describe: 'Hạn tới hết ngày này.', type: 'date' },
    },
    report: {
      label: 'Việc bán hàng đến hạn',
      unit: 'việc',
      params: { assigneeUserId: 'me', status: 'OPEN', dueTo: 'today' },
      id: 'id',
      name: 'subject',
      due: 'dueAt',
      link: '/modules/crm#activities/{id}',
    },
  },
  prices: {
    key: 'crm.price',
    title: 'Bảng giá bán',
    describe: 'Giá bán từng mặt hàng, dịch vụ trong bảng giá mặc định, chưa gồm thuế.',
    // Trên màn hình chỉ người lập báo giá thấy giá bán của mọi mặt hàng.
    permission: 'crm.quote.write',
    path: '/api/crm/v1/price-lists/default',
    rows: 'items',
    page: '/modules/crm#quotes',
    columns: {
      materialCode: 'Mã hàng',
      materialName: 'Mặt hàng',
      unit: 'ĐVT',
      price: 'Đơn giá',
      vatRate: 'Thuế suất %',
    },
  },
});
