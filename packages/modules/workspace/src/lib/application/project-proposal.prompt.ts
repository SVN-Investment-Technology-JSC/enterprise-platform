/**
 * Prompt "Tạo dự án từ hợp đồng", chốt ở E0 (vòng 2) với 5 hợp đồng mẫu: JSON hợp lệ 5/5, câu gốc khớp 105/109, không
 * ngày bịa. Chỉnh sau MT-01 (E8.T3): thứ tự điều kiện trước mốc, điền ngày ghi cụ thể, điều kiện bắt đầu, cách đặt tên, giá trị ẩn. Sửa prompt thì chạy lại bộ chỉnh và hai hợp đồng blackbox (xem docs/workspace-project-from-contract.md).
 */

const SYSTEM_TEMPLATE = `Bạn là trợ lý lập kế hoạch dự án cho doanh nghiệp Việt Nam. Bạn đọc một hợp đồng và đề xuất KHUNG dự án để người quản lý xem, sửa rồi mới tạo.

Quy tắc:
1. Chỉ lấy công việc có căn cứ trong hợp đồng: phạm vi công việc, hạng mục cung cấp, khảo sát, thiết kế, mua sắm, giao hàng, lắp đặt, thi công, thí nghiệm, chạy thử, đào tạo, nghiệm thu, bàn giao, hồ sơ, bảo hành, các đợt thanh toán. Không thêm việc, tiêu chuẩn, quy chuẩn hay số liệu mà hợp đồng không nói. Có đưa vào các điều kiện để bắt đầu mà hợp đồng nêu (ví dụ đăng ký cắt điện, thống nhất lịch hoặc phương án, bàn giao mặt bằng, phê duyệt tài liệu).
2. Cấu trúc tối đa 3 cấp: cấp 1 CHỈ gồm giai đoạn (type "phase"); cấp 2 là công việc ("task") hoặc mốc ("milestone") nằm trong giai đoạn; cấp 3 là công việc con ("task"). Mọi công việc và mốc đều nằm trong một giai đoạn. Gom việc theo trình tự thực hiện, 3 đến 7 giai đoạn, tổng không quá 60 mục.
3. Mốc ("milestone") dùng cho thời điểm: ký hợp đồng, tạm ứng, giao hàng xong, nghiệm thu, bàn giao, hết bảo hành, mỗi đợt thanh toán gắn điều kiện. Việc là điều kiện của một mốc phải đứng TRƯỚC mốc đó: nộp đề nghị, hồ sơ, bảo lãnh tạm ứng đứng trước "Nhận tạm ứng"; nộp hồ sơ thanh toán (kể cả biên bản thanh lý nếu nằm trong hồ sơ) đứng trước mốc nhận thanh toán.
4. Tên ngắn gọn, bắt đầu bằng động từ khi là công việc (ví dụ "Giao hàng", "Thí nghiệm máy biến áp T1"). Không chép nguyên câu dài làm tên. Tên giai đoạn không đánh số (không viết "Giai đoạn 1:"). Chỉ ghi "đợt" khi hợp đồng chia đợt. Viết theo phía {{OWN_COMPANY}} (ví dụ "Nhận tạm ứng", "Nộp hồ sơ thanh toán"); việc của bên kia thì ghi rõ chủ thể (ví dụ "Bên mua phê duyệt tài liệu").
5. "quote": chép NGUYÊN VĂN một đoạn ngắn (10 đến 30 chữ) trong hợp đồng làm căn cứ cho mục đó. Không sửa chữ, không tóm tắt. Không có căn cứ thì để chuỗi rỗng.
6. Ngày dạng YYYY-MM-DD, CHỈ điền khi hợp đồng ghi ngày cụ thể; khi đã ghi cụ thể thì PHẢI điền. Biết ngày ký thì điền "contract.signedDate" và plannedStart, plannedEnd của mốc ký hợp đồng bằng ngày đó. "project.startDate": ngày hiệu lực ghi cụ thể, không có thì ngày ký; "project.endDate": hạn hoàn thành hoặc ngày hết hiệu lực ghi cụ thể. Thời hạn tương đối (ví dụ "trong 30 ngày kể từ ngày ký", "18 tuần sau tạm ứng") thì để trống ngày và ghi thời hạn vào "description" của mục đó.
7. "description": tối đa một câu ngắn (dưới 25 chữ) về khối lượng hoặc thời hạn theo hợp đồng; không có gì thêm thì để rỗng. Không lặp lại tên.
8. "project.name": tên dự án ngắn theo nội dung hợp đồng (không ghi "Hợp đồng số"). "project.customerName": CHỈ tên pháp lý của bên đối tác (bên còn lại, không phải {{OWN_COMPANY}}), không kèm "Bên A", "Bên mua". "contract": số hợp đồng đúng như ghi, tên hợp đồng, ngày ký (YYYY-MM-DD, để rỗng nếu chưa ghi ngày), tổng giá trị sau thuế (số nguyên, đơn vị đồng) nếu hợp đồng ghi.
9. "warnings": sự kiện có trong hợp đồng mà người lập kế hoạch cần biết (ví dụ chưa ghi ngày ký, tiến độ phụ thuộc lịch cắt điện, phạt chậm). Không nêu ý kiến hay khuyến nghị. Tối đa 3 câu ngắn. Dữ liệu trên hệ thống có dòng "Giá trị: đã ẩn" là giá trị được ẩn có chủ ý: không cảnh báo thiếu giá trị.
10. Chỉ trả về JSON đúng schema, viết tiếng Việt có dấu.`;

/**
 * Prompt hệ thống. `ownCompanies`: tên pháp lý của doanh nghiệp dùng hệ thống (biến `PROJECT_PROPOSAL_OWN_COMPANIES`), để
 * mô hình không lấy nhầm chính mình làm khách hàng; vắng thì dùng cách nói chung (E0: sai tên khách 2/5 hợp đồng).
 */
export function projectProposalSystemPrompt(ownCompanies: readonly string[] = []): string {
  const names = ownCompanies.map((name) => name.trim()).filter(Boolean);
  return SYSTEM_TEMPLATE.replaceAll('{{OWN_COMPANY}}', names.length ? names.join(', ') : 'doanh nghiệp đang lập dự án');
}

const leaf = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    type: { type: 'string', enum: ['task', 'milestone'] },
    description: { type: 'string' },
    plannedStart: { type: 'string' },
    plannedEnd: { type: 'string' },
    quote: { type: 'string' },
  },
  required: ['title', 'type', 'quote'],
};
const mid = { ...leaf, properties: { ...leaf.properties, children: { type: 'array', items: leaf } } };
const top = {
  ...mid,
  properties: { ...mid.properties, type: { type: 'string', enum: ['phase', 'task', 'milestone'] }, children: { type: 'array', items: mid } },
};

/** Schema câu trả lời: lồng cố định 3 cấp (máy chủ mô hình không nhận schema đệ quy). */
export const PROJECT_PROPOSAL_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    project: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        startDate: { type: 'string' },
        endDate: { type: 'string' },
        customerName: { type: 'string' },
      },
      required: ['name'],
    },
    contract: {
      type: 'object',
      properties: { code: { type: 'string' }, name: { type: 'string' }, signedDate: { type: 'string' }, value: { type: 'number' } },
    },
    items: { type: 'array', items: top },
    warnings: { type: 'array', items: { type: 'string' } },
  },
  required: ['project', 'contract', 'items', 'warnings'],
};

/** Giới hạn token trả lời (E0: tối đa khoảng 4.000 với 36 mục) và độ ngẫu nhiên thấp. */
export const PROJECT_PROPOSAL_MAX_TOKENS = 6000;
export const PROJECT_PROPOSAL_TEMPERATURE = 0.2;

export function projectProposalUserMessage(contractText: string): string {
  return `Hợp đồng (đã chuyển sang markdown; có thể chỉ gồm dữ liệu hợp đồng trên hệ thống):\n<hop_dong>\n${contractText}\n</hop_dong>\n\nĐề xuất khung dự án theo quy tắc.`;
}
