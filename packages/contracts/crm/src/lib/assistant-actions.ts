import { defineAssistantActions, draftOf } from '@enterprise-platform/contracts-assistant';
import type { CreateActivityRequest, CreateLeadRequest } from './opportunities.js';
import type { CreateQuoteRequest } from './quotes.js';

const PEOPLE_LOOKUP = '/api/crm/v1/people';
const CUSTOMER_LOOKUP = '/api/crm/v1/customers?limit=1000';
const OPPORTUNITY_LOOKUP = '/api/crm/v1/opportunities?limit=1000';

/** Thao tác Trợ lý của Bán hàng: mở đúng form của phân hệ với bản nháp điền sẵn. Quyền khớp kiểm tra ở API tạo. */
export const CRM_ASSISTANT_ACTIONS = defineAssistantActions('crm', {
  createLead: {
    key: 'crm.lead.create',
    title: 'Thêm lead',
    hints: ['thêm khách tiềm năng', 'tạo lead', 'có khách mới hỏi hàng'],
    permission: 'crm.opportunity.write',
    page: '/modules/crm#leads',
    draft: draftOf<CreateLeadRequest>({
      name: { describe: 'Tên công ty hoặc cá nhân hỏi hàng.', required: true },
      contactName: 'Người liên hệ phía khách.',
      phone: 'Điện thoại.',
      email: 'Email.',
      taxCode: 'Mã số thuế của công ty khách.',
      source: 'Khách biết tới từ đâu: hội chợ, giới thiệu, website…',
      need: 'Khách cần gì: sản phẩm, số lượng, thời điểm, theo lời người dùng.',
      note: 'Thông tin khác người dùng nói mà không thuộc ô nào ở trên.',
      ownerUserId: {
        describe: 'userId người phụ trách. Không nói thì bỏ trống: là chính người dùng.',
        lookup: PEOPLE_LOOKUP,
      },
    }),
  },
  createActivity: {
    key: 'crm.activity.create',
    title: 'Thêm hoạt động chăm sóc khách',
    hints: ['lên lịch gặp khách', 'lên lịch tiếp khách', 'nhắc gọi lại khách', 'ghi lịch chăm sóc khách hàng'],
    permission: 'crm.opportunity.write',
    page: '/modules/crm#activities',
    draft: draftOf<CreateActivityRequest>({
      type: 'Một trong: CALL (gọi điện, mặc định), EMAIL, MEETING (gặp mặt, tiếp khách), TASK (việc khác).',
      subject: { describe: 'Tiêu đề ngắn, ví dụ "Gặp khách trao đổi báo giá".', required: true },
      description: 'Nội dung cần trao đổi, địa điểm, người cùng đi theo lời người dùng.',
      customerId: {
        describe: 'id khách hàng; hoạt động phải gắn một khách hàng hoặc một dự án. Đã có opportunityId thì bỏ trống.',
        lookup: CUSTOMER_LOOKUP,
      },
      opportunityId: {
        describe: 'id dự án bán hàng, chỉ khi người dùng nói về một dự án.',
        lookup: OPPORTUNITY_LOOKUP,
        columns: ['customerName'],
      },
      assigneeUserId: {
        describe: 'userId người được giao. Không nói thì bỏ trống: là chính người dùng.',
        lookup: PEOPLE_LOOKUP,
      },
      dueAt: 'Ngày giờ hẹn hoặc hạn, ISO 8601 kèm múi giờ, ví dụ 2026-10-20T14:00:00+07:00.',
    }),
  },
  createQuote: {
    key: 'crm.quote.create',
    title: 'Lập báo giá',
    hints: ['tạo báo giá', 'làm báo giá cho khách'],
    permission: 'crm.quote.write',
    page: '/modules/crm#quotes',
    draft: draftOf<CreateQuoteRequest>({
      opportunityId: {
        describe: 'id dự án bán hàng còn đang chạy, khi người dùng nói về một dự án.',
        lookup: OPPORTUNITY_LOOKUP,
        columns: ['customerName'],
      },
      customerId: {
        describe: 'id khách hàng. Đã có opportunityId thì bỏ trống: khách lấy theo dự án.',
        lookup: CUSTOMER_LOOKUP,
      },
      quoteName: { describe: 'Tên báo giá, ví dụ "Báo giá vật tư trạm 110 kV".', required: true },
      quoteDate: 'Ngày báo giá, dạng YYYY-MM-DD. Không nói thì bỏ trống: là hôm nay.',
      validUntil: 'Hiệu lực đến ngày, dạng YYYY-MM-DD.',
      note: 'Ghi chú in trên báo giá. Dòng hàng thêm ở màn báo giá sau khi lập, không ghi vào đây.',
    }),
  },
});
