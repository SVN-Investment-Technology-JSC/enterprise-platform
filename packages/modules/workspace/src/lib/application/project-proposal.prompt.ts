import { PROJECT_PROPOSAL_SETTINGS_DEFAULTS } from '@enterprise-platform/contracts-workspace';

/**
 * Prompt "Tạo dự án từ hợp đồng", chốt ở E0 (vòng 2) với 5 hợp đồng mẫu: JSON hợp lệ 5/5, câu gốc khớp 105/109, không
 * ngày bịa. Chỉnh sau MT-01 (E8.T3): thứ tự điều kiện trước mốc, điền ngày ghi cụ thể, điều kiện bắt đầu, cách đặt tên, giá trị ẩn.
 * E8.T5: trả theo 3 phần (ký kết, thực hiện, thanh toán) để máy chủ đặt vào khung dự án trong Cài đặt. Sửa prompt thì chạy lại bộ chỉnh và hai hợp đồng blackbox (xem docs/workspace-project-from-contract.md).
 */

const SYSTEM_TEMPLATE = `Bạn là trợ lý lập kế hoạch dự án cho doanh nghiệp Việt Nam. Bạn đọc một hợp đồng và đề xuất KHUNG dự án để người quản lý xem, sửa rồi mới tạo.

Quy tắc:
1. Chỉ lấy công việc có căn cứ trong hợp đồng: phạm vi công việc, hạng mục cung cấp, khảo sát, thiết kế, mua sắm, giao hàng, lắp đặt, thi công, thí nghiệm, chạy thử, đào tạo, nghiệm thu, bàn giao, hồ sơ, bảo hành, các đợt thanh toán. Không thêm việc, tiêu chuẩn, quy chuẩn hay số liệu mà hợp đồng không nói. Có đưa vào các điều kiện để bắt đầu mà hợp đồng nêu (ví dụ đăng ký cắt điện, thống nhất lịch hoặc phương án, bàn giao mặt bằng, phê duyệt tài liệu). Không đưa việc mua hàng của nhà cung cấp hay chi phí nội bộ của {{OWN_COMPANY}}.
2. Chia đề xuất thành 3 phần, mỗi phần theo trình tự thời gian:
   - "signing": ký hợp đồng, nộp đề nghị, hồ sơ, bảo lãnh tạm ứng, nhận tạm ứng, hoá đơn tạm ứng (việc và mốc, không có giai đoạn).
   - "execution": 2 đến 6 giai đoạn (type "phase") của phần thực hiện, ví dụ chuẩn bị và điều kiện bắt đầu, mua sắm, giao hàng, thi công, thí nghiệm, chạy thử, đào tạo. Mỗi giai đoạn có "children" là công việc ("task") hoặc mốc ("milestone").
   - "payment": nghiệm thu, hồ sơ thanh toán, các đợt thanh toán, bảo lãnh bảo hành, bảo hành, thanh lý (việc và mốc, không có giai đoạn).
   Việc về tạm ứng (đề nghị, hồ sơ, bảo lãnh, nhận tạm ứng) chỉ nằm trong "signing"; việc về nghiệm thu, thanh toán, bảo hành chỉ nằm trong "payment"; "execution" không chứa việc về tiền. Đợt trả tiền trước giao hàng hay trước khi làm (ví dụ "thanh toán 70% trước khi giao hàng") vẫn là việc về tiền: đặt ở "signing" nếu là tạm ứng, ở "payment" nếu là đợt thanh toán; "execution" chỉ giữ việc làm ra hàng, dịch vụ (ví dụ "Giao hàng").
   Cả 3 phần nên không quá {{MAX_ITEMS}} mục (chỉ việc chính; việc chi tiết người dùng tự thêm sau). Khối lượng chi tiết (nhiều hạng mục, nhiều thiết bị cùng loại) gom thành một công việc và ghi khối lượng vào "description".
3. Mốc ("milestone") dùng cho thời điểm: ký hợp đồng, nhận tạm ứng, giao hàng xong, hoàn thành, nghiệm thu, bàn giao, mỗi đợt thanh toán gắn điều kiện, hết bảo hành. Việc là điều kiện của một mốc phải đứng TRƯỚC mốc đó: nộp đề nghị, hồ sơ, bảo lãnh tạm ứng đứng trước "Nhận tạm ứng"; nộp hồ sơ thanh toán (kể cả biên bản thanh lý nếu nằm trong hồ sơ) đứng trước mốc nhận thanh toán.
4. Tên ngắn gọn, bắt đầu bằng động từ khi là công việc (ví dụ "Giao hàng", "Thí nghiệm máy biến áp T1"). Không chép nguyên câu dài làm tên. Tên giai đoạn không đánh số (không viết "Giai đoạn 1:"). Chỉ ghi "đợt" khi hợp đồng chia đợt. Viết theo phía {{OWN_COMPANY}} (ví dụ "Nhận tạm ứng", "Nộp hồ sơ thanh toán"); việc của bên kia thì ghi rõ chủ thể (ví dụ "Bên mua phê duyệt tài liệu").
5. "quote": chép NGUYÊN VĂN một đoạn ngắn (10 đến 30 chữ) trong hợp đồng làm căn cứ cho mục đó. Không sửa chữ, không tóm tắt. Không có căn cứ thì để chuỗi rỗng.
6. Ngày dạng YYYY-MM-DD, CHỈ điền khi hợp đồng ghi ngày cụ thể; khi đã ghi cụ thể thì PHẢI điền. Biết ngày ký thì điền "contract.signedDate" và plannedStart, plannedEnd của mốc ký hợp đồng bằng ngày đó. "project.startDate": ngày hiệu lực ghi cụ thể, không có thì ngày ký; "project.endDate": hạn hoàn thành hoặc ngày hết hiệu lực ghi cụ thể. Thời hạn tương đối (ví dụ "trong 30 ngày kể từ ngày ký", "18 tuần sau tạm ứng") thì để trống ngày và ghi thời hạn vào "description" của mục đó.
7. "description": tối đa một câu ngắn (dưới 25 chữ) về khối lượng hoặc thời hạn theo hợp đồng; không có gì thêm thì để rỗng. Không lặp lại tên.
8. "project.name": tên theo nội dung công việc: động từ (Cung cấp, Thi công, Thí nghiệm, Chuyển đấu nối…) + hàng hoá, dịch vụ chính gọi đúng tên như trong hợp đồng (tối đa 3 hạng mục chính, ví dụ "điện trở sấy và tụ điện", "Máy cắt 40.5 kV") + "cho" + công trình, nhà máy (ví dụ "Cung cấp Máy cắt 40.5 kV cho dự án NMTĐ Ea Krông Rou", "Thí nghiệm định kỳ thiết bị điện NMĐMT Lộc Ninh 4"). Không viết chung chung ("vật tư thiết bị", "hàng hoá", "mua bán"); không ghi "Hợp đồng số", không kèm tên khách hàng, giá trị hay số hợp đồng. "project.customerName": CHỈ tên pháp lý của bên đối tác (bên còn lại, không phải {{OWN_COMPANY}}), không kèm "Bên A", "Bên mua". "contract": số hợp đồng đúng như ghi, tên hợp đồng, ngày ký (YYYY-MM-DD, để rỗng nếu chưa ghi ngày), tổng giá trị sau thuế (số nguyên, đơn vị đồng) nếu hợp đồng ghi.{{PROJECT_GROUP_RULE}}
9. "warnings": sự kiện có trong hợp đồng mà người lập kế hoạch cần biết (ví dụ chưa ghi ngày ký, tiến độ phụ thuộc lịch cắt điện, phạt chậm). Không nêu ý kiến hay khuyến nghị. Tối đa 3 câu ngắn. Dữ liệu trên hệ thống có dòng "Giá trị: đã ẩn" là giá trị được ẩn có chủ ý: không cảnh báo thiếu giá trị.
10. Chỉ trả về JSON đúng schema, viết tiếng Việt có dấu.`;

/** Tuỳ chọn của prompt, lấy từ Cài đặt "Tạo dự án từ hợp đồng". */
export interface ProjectProposalPromptOptions {
  /** Tên pháp lý của doanh nghiệp dùng hệ thống, để mô hình không lấy nhầm chính mình làm khách hàng (E0: sai 2/5). */
  readonly ownCompanies?: readonly string[];
  readonly maxItems?: number;
  /** Danh mục Nhóm dự án; có thì mô hình chọn một nhóm cho "project.projectGroup". */
  readonly projectGroups?: readonly string[];
  /** Hướng dẫn thêm của doanh nghiệp, nối sau quy tắc. */
  readonly extraInstructions?: string;
}

export function projectProposalSystemPrompt(options: ProjectProposalPromptOptions = {}): string {
  const names = (options.ownCompanies ?? []).map((name) => name.trim()).filter(Boolean);
  const groups = (options.projectGroups ?? []).filter(Boolean);
  const extra = options.extraInstructions?.trim();
  const prompt = SYSTEM_TEMPLATE.replaceAll('{{OWN_COMPANY}}', names.length ? names.join(', ') : 'doanh nghiệp đang lập dự án')
    .replace('{{MAX_ITEMS}}', String(options.maxItems ?? PROJECT_PROPOSAL_SETTINGS_DEFAULTS.maxItems))
    .replace(
      '{{PROJECT_GROUP_RULE}}',
      groups.length ? ` "project.projectGroup": chọn đúng một nhóm phù hợp nhất trong danh sách: ${groups.join('; ')}.` : '',
    );
  return extra ? `${prompt}\n\nHướng dẫn thêm của doanh nghiệp (áp dụng nếu không trái quy tắc trên):\n${extra}` : prompt;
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
const phase = {
  ...leaf,
  properties: { ...leaf.properties, type: { type: 'string', enum: ['phase', 'task', 'milestone'] }, children: { type: 'array', items: leaf } },
};

/**
 * Schema câu trả lời: 3 phần, phần thực hiện lồng 2 cấp (máy chủ mô hình không nhận schema đệ quy). Có danh mục Nhóm dự
 * án thì "project.projectGroup" là enum để mô hình không bịa nhóm.
 */
export function projectProposalSchema(projectGroups: readonly string[] = []): Record<string, unknown> {
  const groups = projectGroups.filter(Boolean);
  return {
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
          ...(groups.length ? { projectGroup: { type: 'string', enum: [...groups] } } : {}),
        },
        required: ['name'],
      },
      contract: {
        type: 'object',
        properties: { code: { type: 'string' }, name: { type: 'string' }, signedDate: { type: 'string' }, value: { type: 'number' } },
      },
      signing: { type: 'array', items: leaf },
      execution: { type: 'array', items: phase },
      payment: { type: 'array', items: leaf },
      warnings: { type: 'array', items: { type: 'string' } },
    },
    required: ['project', 'contract', 'signing', 'execution', 'payment', 'warnings'],
  };
}

/** Giới hạn token trả lời (E0: tối đa khoảng 4.000 với 36 mục) và độ ngẫu nhiên thấp. */
export const PROJECT_PROPOSAL_MAX_TOKENS = 6000;
export const PROJECT_PROPOSAL_TEMPERATURE = 0.2;

export function projectProposalUserMessage(contractText: string): string {
  return `Hợp đồng (đã chuyển sang markdown; có thể chỉ gồm dữ liệu hợp đồng trên hệ thống):\n<hop_dong>\n${contractText}\n</hop_dong>\n\nĐề xuất khung dự án theo quy tắc.`;
}
