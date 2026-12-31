/**
 * Quy trình duyệt của Kinh doanh (luồng duyệt cấu hình ngay trong phân hệ): sơ đồ "Bắt đầu → điều kiện → bước duyệt →
 * Đã duyệt". Hợp đồng dùng chung giữa giao diện và API; chỉ có kiểu, hằng số và hàm thuần.
 *
 * Mô hình cố ý đơn giản: một dãy nút, mỗi nút là BƯỚC DUYỆT hoặc ĐIỀU KIỆN. Khối điều kiện có các nhánh xét lần lượt từ
 * trên xuống ("Thỏa mãn" thì đi theo nhánh, "Không thỏa mãn" thì xét nhánh kế), nhánh cuối là "Còn lại". Server biên dịch
 * sơ đồ này thành định nghĩa của module Quy trình (bước, rẽ nhánh, thuộc tính) nên người dùng không cần biết thuật ngữ của
 * máy chạy quy trình.
 */

/** Đối tượng có luồng duyệt cấu hình được. Thêm đối tượng mới: thêm vào đây, danh mục trường và nơi gọi `resolveApprovalFlow`. */
export const APPROVAL_FLOW_KINDS = ['QUOTE', 'BUSINESS_PLAN', 'CONTRACT', 'ORDER', 'ORDER_CREDIT'] as const;
export type ApprovalFlowKind = (typeof APPROVAL_FLOW_KINDS)[number];

export const APPROVAL_FLOW_KIND_LABELS: Readonly<Record<ApprovalFlowKind, string>> = {
  QUOTE: 'Báo giá',
  BUSINESS_PLAN: 'Phương án kinh doanh',
  CONTRACT: 'Hợp đồng bán',
  ORDER: 'Đơn bán',
  ORDER_CREDIT: 'Đơn bán vượt hạn mức công nợ',
};

/** Đối tượng "Trình duyệt" được ở chính màn của nó (hợp đồng, đơn); báo giá và đơn vượt hạn mức đã có đường gửi duyệt riêng. */
export const APPROVAL_OBJECT_KINDS = ['CONTRACT', 'ORDER'] as const;
export type ApprovalObjectKind = (typeof APPROVAL_OBJECT_KINDS)[number];

/** Trạng thái duyệt của hợp đồng, đơn: `NONE` chưa trình hoặc đã bị huỷ hiệu lực (sửa sau khi duyệt). */
export const OBJECT_APPROVAL_STATUSES = ['NONE', 'PENDING', 'APPROVED', 'REJECTED'] as const;
export type ObjectApprovalStatus = (typeof OBJECT_APPROVAL_STATUSES)[number];
export const OBJECT_APPROVAL_STATUS_LABELS: Readonly<Record<ObjectApprovalStatus, string>> = {
  NONE: 'Chưa trình duyệt',
  PENDING: 'Chờ duyệt',
  APPROVED: 'Đã duyệt',
  REJECTED: 'Bị từ chối',
};

/** Tình trạng duyệt kèm theo chi tiết hợp đồng, đơn bán (chỉ có khi đối tượng có luồng duyệt Hoạt động hoặc đã từng trình). */
export interface ObjectApprovalInfo {
  /** Có luồng duyệt Hoạt động: Xác nhận phải chờ duyệt xong. */
  readonly required: boolean;
  readonly status: ObjectApprovalStatus;
  readonly flowName: string | null;
  /** Lý do từ chối (khi `REJECTED`). */
  readonly reason: string | null;
  readonly instanceId: string | null;
  readonly instanceCode: string | null;
  readonly submittedAt: string | null;
  readonly decidedAt: string | null;
  /** Người xem trình duyệt được ngay (đúng quyền ghi, đang Nháp, có luồng, chưa chờ duyệt hay đã duyệt). */
  readonly canSubmit: boolean;
}

/** Một người (hoặc chức danh, đơn vị khi không xác định được người) đang phải duyệt. */
export interface ApprovalWaitingApprover {
  /** Có thì màn hình lấy tên theo danh bạ; `label` là tên dự phòng. */
  readonly userId: string | null;
  readonly label: string | null;
}

/** Báo giá, hợp đồng, đơn bán đang chờ ai duyệt (`GET .../approval-waiting`). */
export interface ApprovalWaiting {
  /** `DIRECT`: duyệt trực tiếp trong CRM, `approvers` là cấp trên gần nhất của người trình (người khác có quyền vẫn duyệt được). */
  readonly source: 'PROCEDURE' | 'DIRECT';
  readonly stepName: string | null;
  readonly approvers: readonly ApprovalWaitingApprover[];
  /** Hợp đồng, đơn bán: Quy trình đang giao chính người xem duyệt (báo giá dùng `awaitingMyApproval`). */
  readonly awaitingMe?: boolean;
}

export function isApprovalFlowKind(value: unknown): value is ApprovalFlowKind {
  return typeof value === 'string' && (APPROVAL_FLOW_KINDS as readonly string[]).includes(value);
}

export const APPROVAL_FLOW_STATUSES = ['ACTIVE', 'PAUSED'] as const;
export type ApprovalFlowStatus = (typeof APPROVAL_FLOW_STATUSES)[number];
export const APPROVAL_FLOW_STATUS_LABELS: Readonly<Record<ApprovalFlowStatus, string>> = {
  ACTIVE: 'Hoạt động',
  PAUSED: 'Tạm dừng',
};

// ---------------------------------------------------------------------------
// Trường dùng cho điều kiện
// ---------------------------------------------------------------------------

/**
 * Kiểu trường. Tỷ lệ có thể âm (biên lợi nhuận khi bán lỗ) nên dùng `number` kèm `unit: '%'`, không dùng `percent` của
 * Quy trình (chỉ nhận 0–100).
 */
export type ApprovalFlowFieldType = 'money' | 'number' | 'boolean' | 'select' | 'org';

/** Nguồn danh sách lựa chọn của trường kiểu `select`. */
export type ApprovalFlowOptionSource = 'person' | 'customerGroup' | 'quoteType' | 'contractType' | 'orderSource';

/** Lựa chọn cố định của các trường danh sách không lấy từ danh mục. */
export const APPROVAL_FLOW_STATIC_OPTIONS: Readonly<Record<'contractType' | 'orderSource', readonly { readonly id: string; readonly name: string }[]>> = {
  contractType: [
    { id: 'SALE', name: 'Hợp đồng mua bán' },
    { id: 'FRAMEWORK', name: 'Hợp đồng khung' },
    { id: 'PRINCIPLE', name: 'Hợp đồng nguyên tắc' },
  ],
  orderSource: [
    { id: 'QUOTE', name: 'Từ báo giá' },
    { id: 'CONTRACT', name: 'Từ hợp đồng' },
    { id: 'DIRECT', name: 'Lập trực tiếp' },
  ],
};

/**
 * Trường kiểu `org` ("Người tạo thuộc", "Người phụ trách thuộc"): giá trị là đơn vị hoặc chức danh trong sơ đồ tổ chức; người
 * thuộc nếu giữ chức danh đó hoặc làm trong đơn vị đó (kể cả đơn vị cha). Một dòng chọn tối đa chừng này mục.
 */
export const APPROVAL_FLOW_ORG_LIMIT = 12;
/** Mã thuộc tính "thuộc nút tổ chức" của máy chạy: tiền tố theo trường + 32 ký tự của mã nút. */
export const ORG_ATTRIBUTE_PREFIX: Readonly<Record<string, string>> = { nguoi_tao_thuoc: 'ntt_', nguoi_phu_trach_thuoc: 'pht_' };

export interface ApprovalFlowFieldDef {
  /** Mã thuộc tính gửi sang Quy trình; chỉ gồm chữ thường, số và gạch dưới. */
  readonly code: string;
  readonly label: string;
  readonly type: ApprovalFlowFieldType;
  readonly options?: ApprovalFlowOptionSource;
  /** Đơn vị hiển thị cạnh ô nhập. */
  readonly unit?: '%' | 'đ';
  readonly hint?: string;
}

const PEOPLE_FIELDS: readonly ApprovalFlowFieldDef[] = [
  { code: 'nguoi_tao', label: 'Người tạo', type: 'select', options: 'person' },
  { code: 'nguoi_tao_thuoc', label: 'Người tạo thuộc đơn vị/chức danh', type: 'org', hint: 'Đơn vị gồm cả các đơn vị con.' },
  { code: 'nguoi_phu_trach', label: 'Người phụ trách', type: 'select', options: 'person' },
  { code: 'nguoi_phu_trach_thuoc', label: 'Người phụ trách thuộc đơn vị/chức danh', type: 'org', hint: 'Đơn vị gồm cả các đơn vị con.' },
];
const GROUP_FIELD: ApprovalFlowFieldDef = { code: 'nhom_khach_hang', label: 'Nhóm khách hàng', type: 'select', options: 'customerGroup' };

export const APPROVAL_FLOW_FIELDS: Readonly<Record<ApprovalFlowKind, readonly ApprovalFlowFieldDef[]>> = {
  QUOTE: [
    { code: 'gia_tri_chua_vat', label: 'Giá trị báo giá (chưa VAT)', type: 'money', unit: 'đ', hint: 'Tiền hàng sau chiết khấu cộng phí vận chuyển, chưa thuế (cùng cách tính với biên lợi nhuận).' },
    { code: 'tong_gia_tri', label: 'Giá trị báo giá (sau VAT)', type: 'money', unit: 'đ', hint: 'Tổng cộng đã gồm thuế.' },
    { code: 'bien_loi_nhuan', label: 'Biên lợi nhuận', type: 'number', unit: '%', hint: 'Để trống khi không tính được; rơi vào nhánh "Còn lại".' },
    { code: 'chiet_khau_binh_quan', label: 'Chiết khấu bình quân', type: 'number', unit: '%' },
    { code: 'chiet_khau_dong_cao_nhat', label: 'Chiết khấu dòng cao nhất', type: 'number', unit: '%' },
    { code: 'loai_bao_gia', label: 'Loại báo giá', type: 'select', options: 'quoteType' },
    GROUP_FIELD,
    ...PEOPLE_FIELDS,
    { code: 'co_dong_tu_do', label: 'Có dòng hàng tự do', type: 'boolean' },
    { code: 'co_ghi_de_gia', label: 'Có ghi đè giá hoặc chiết khấu', type: 'boolean' },
    { code: 'thieu_gia_von', label: 'Có dòng chưa có giá vốn', type: 'boolean' },
    { code: 'vuot_nguong_chinh_sach', label: 'Vượt ngưỡng duyệt hiện hành', type: 'boolean', hint: 'Theo hạn mức chiết khấu và biên tối thiểu đang cấu hình.' },
    { code: 'co_pakd', label: 'Có phương án kinh doanh', type: 'boolean' },
    { code: 'ty_suat_pakd', label: 'Tỷ suất lợi nhuận theo phương án kinh doanh', type: 'number', unit: '%', hint: 'Sau mọi chi phí của phương án; để trống khi chưa có phương án.' },
    { code: 'pakd_dat_toi_thieu', label: 'Phương án đảm bảo lợi nhuận tối thiểu', type: 'boolean', hint: 'So với mức tối thiểu ở Cấu hình → Quy trình bán hàng; để trống khi chưa đặt mức hoặc chưa nhập chi phí nào.' },
  ],
  BUSINESS_PLAN: [
    { code: 'doanh_thu', label: 'Doanh thu (chưa VAT)', type: 'money', unit: 'đ', hint: 'Tiền hàng sau chiết khấu cộng phí vận chuyển, chưa thuế.' },
    { code: 'loi_nhuan', label: 'Lợi nhuận', type: 'number', unit: 'đ', hint: 'Doanh thu trừ giá vốn và mọi chi phí của phương án; có thể âm.' },
    { code: 'ty_suat_pakd', label: 'Tỷ suất lợi nhuận', type: 'number', unit: '%', hint: 'Lợi nhuận trên doanh thu; để trống khi không tính được, rơi vào nhánh "Còn lại".' },
    { code: 'pakd_dat_toi_thieu', label: 'Đảm bảo lợi nhuận tối thiểu', type: 'boolean', hint: 'So với mức tối thiểu ở Cấu hình → Quy trình bán hàng; để trống khi chưa đặt mức hoặc chưa nhập chi phí nào.' },
    { code: 'tong_chi_phi_pakd', label: 'Tổng chi phí của phương án', type: 'money', unit: 'đ', hint: 'Các dòng chi phí, chưa gồm giá vốn hàng.' },
    { code: 'chi_phi_doi_ngoai', label: 'Chi phí đối ngoại', type: 'money', unit: 'đ', hint: 'Tổng các loại chi phí tính là đối ngoại.' },
    { code: 'ty_le_doi_ngoai', label: 'Chi phí đối ngoại trên doanh thu', type: 'number', unit: '%' },
    { code: 'ty_le_chiet_khau', label: 'Tỷ lệ chiết khấu', type: 'number', unit: '%', hint: 'Chiết khấu của báo giá cộng chiết khấu, giảm giá trong phương án.' },
    { code: 'thieu_gia_von', label: 'Có dòng chưa có giá vốn', type: 'boolean' },
    { code: 'loai_bao_gia', label: 'Loại báo giá', type: 'select', options: 'quoteType' },
    GROUP_FIELD,
    ...PEOPLE_FIELDS,
  ],
  CONTRACT: [
    { code: 'gia_tri_hop_dong', label: 'Giá trị hợp đồng', type: 'money', unit: 'đ' },
    { code: 'loai_hop_dong', label: 'Loại hợp đồng', type: 'select', options: 'contractType' },
    GROUP_FIELD,
    ...PEOPLE_FIELDS,
    { code: 'so_dot_thanh_toan', label: 'Số đợt thanh toán', type: 'number' },
    { code: 'thoi_han_ngay', label: 'Thời hạn hợp đồng', type: 'number', hint: 'Số ngày từ ngày hiệu lực đến ngày kết thúc; để trống khi không có thời hạn.' },
    { code: 'co_bao_gia_nguon', label: 'Lập từ báo giá', type: 'boolean' },
  ],
  ORDER: [
    { code: 'gia_tri_don_chua_vat', label: 'Giá trị đơn bán (chưa VAT)', type: 'money', unit: 'đ', hint: 'Tiền hàng sau chiết khấu cộng phí vận chuyển, chưa thuế.' },
    { code: 'gia_tri_don', label: 'Giá trị đơn bán (sau VAT)', type: 'money', unit: 'đ', hint: 'Tổng cộng đã gồm thuế.' },
    { code: 'nguon_don', label: 'Nguồn đơn', type: 'select', options: 'orderSource' },
    GROUP_FIELD,
    ...PEOPLE_FIELDS,
    { code: 'cong_no_hien_tai', label: 'Công nợ hiện tại của khách', type: 'money', unit: 'đ' },
    { code: 'vuot_han_muc', label: 'Vượt hạn mức công nợ', type: 'boolean', hint: 'Công nợ cộng giá trị đơn vượt hạn mức của khách (khách có đặt hạn mức).' },
  ],
  ORDER_CREDIT: [
    { code: 'gia_tri_don', label: 'Giá trị đơn bán', type: 'money', unit: 'đ' },
    { code: 'cong_no_hien_tai', label: 'Công nợ hiện tại của khách', type: 'money', unit: 'đ' },
    { code: 'han_muc_cong_no', label: 'Hạn mức công nợ', type: 'money', unit: 'đ' },
    { code: 'so_tien_vuot_han_muc', label: 'Số tiền vượt hạn mức', type: 'money', unit: 'đ' },
    GROUP_FIELD,
    ...PEOPLE_FIELDS,
  ],
};

export function approvalFlowField(kind: ApprovalFlowKind, code: string): ApprovalFlowFieldDef | undefined {
  return APPROVAL_FLOW_FIELDS[kind].find((field) => field.code === code);
}

// ---------------------------------------------------------------------------
// Toán tử
// ---------------------------------------------------------------------------

/** Mã trùng với toán tử của máy chạy quy trình để biên dịch 1:1. */
export const APPROVAL_FLOW_OPERATORS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'is', 'is_not', 'in', 'not_in'] as const;
export type ApprovalFlowOperator = (typeof APPROVAL_FLOW_OPERATORS)[number];

export const APPROVAL_FLOW_OPERATOR_LABELS: Readonly<Record<ApprovalFlowOperator, string>> = {
  eq: '=',
  neq: '≠',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  between: 'trong khoảng (từ … đến dưới)',
  is: 'là',
  is_not: 'không là',
  in: 'thuộc',
  not_in: 'không thuộc',
};

export const APPROVAL_FLOW_OPERATORS_BY_TYPE: Readonly<Record<ApprovalFlowFieldType, readonly ApprovalFlowOperator[]>> = {
  money: ['gt', 'gte', 'lt', 'lte', 'eq', 'neq', 'between'],
  number: ['gt', 'gte', 'lt', 'lte', 'eq', 'neq', 'between'],
  select: ['in', 'not_in', 'is', 'is_not'],
  org: ['in', 'not_in'],
  boolean: ['is'],
};

// ---------------------------------------------------------------------------
// Sơ đồ
// ---------------------------------------------------------------------------

export const APPROVER_TYPES = ['user', 'position', 'unit', 'manager'] as const;
export type ApproverType = (typeof APPROVER_TYPES)[number];
export const APPROVER_TYPE_LABELS: Readonly<Record<ApproverType, string>> = {
  user: 'Người cụ thể',
  position: 'Chức danh',
  unit: 'Trưởng đơn vị',
  manager: 'Quản lý trực tiếp của người lập',
};

export interface ApprovalFlowFallback {
  readonly type: 'user' | 'position' | 'unit';
  readonly id: string;
  readonly label: string;
}

export interface ApprovalFlowApprover {
  readonly type: ApproverType;
  /** Mã người, chức danh hoặc đơn vị; vắng với `manager`. */
  readonly id?: string;
  /** Tên hiển thị lúc lưu (sơ đồ đọc được dù danh mục đổi tên về sau). */
  readonly label: string;
  /** Chỉ với `manager`: người thay thế khi người lập không có quản lý; bắt buộc để kích hoạt. */
  readonly fallback?: ApprovalFlowFallback;
}

/** `any`: một trong những người duyệt duyệt là đủ; `all`: tất cả phải duyệt. */
export type ApprovalFlowStepMode = 'any' | 'all';

export interface ApprovalFlowStepNode {
  readonly type: 'step';
  readonly id: string;
  readonly name: string;
  readonly approvers: readonly ApprovalFlowApprover[];
  readonly mode: ApprovalFlowStepMode;
}

export interface ApprovalFlowCondition {
  readonly id: string;
  readonly field: string;
  readonly op: ApprovalFlowOperator;
  /** Số, `true/false`, một mã lựa chọn hoặc danh sách mã (`in`). */
  readonly value?: number | boolean | string | readonly string[];
  /** Cận trên của `between`. */
  readonly valueTo?: number;
  /** Nhãn của các lựa chọn đã chọn (mã → tên) để hiển thị, không dùng để so sánh. */
  readonly valueLabels?: Readonly<Record<string, string>>;
}

/** Nhóm điều kiện: mọi dòng trong nhóm phải đúng (VÀ) — "Đồng thời thỏa mãn các điều kiện sau". */
export interface ApprovalFlowConditionGroup {
  readonly id: string;
  readonly conditions: readonly ApprovalFlowCondition[];
}

/** Một điều kiện của khối: thỏa MỘT trong các nhóm (HOẶC giữa các nhóm) thì đi theo các bước của nhánh. */
export interface ApprovalFlowBranch {
  readonly id: string;
  readonly name: string;
  readonly groups: readonly ApprovalFlowConditionGroup[];
  /** Bước duyệt khi điều kiện thỏa mãn; rỗng là không cần duyệt thêm. */
  readonly steps: readonly ApprovalFlowStepNode[];
}

export interface ApprovalFlowDecisionNode {
  readonly type: 'decision';
  readonly id: string;
  readonly branches: readonly ApprovalFlowBranch[];
  /** Bước duyệt khi không nhánh nào thỏa mãn; rỗng là không cần duyệt thêm. */
  readonly otherwise: readonly ApprovalFlowStepNode[];
}

export type ApprovalFlowNode = ApprovalFlowStepNode | ApprovalFlowDecisionNode;

export interface ApprovalFlowSpec {
  readonly nodes: readonly ApprovalFlowNode[];
}

export const APPROVAL_FLOW_LIMITS = {
  nodes: 12,
  branches: 8,
  groups: 5,
  conditions: 8,
  stepsPerBranch: 6,
  approversPerStep: 10,
  followers: 30,
  name: 120,
} as const;

// ---------------------------------------------------------------------------
// Luồng đã lưu
// ---------------------------------------------------------------------------

export interface ApprovalFlowHistoryEntry {
  readonly at: string;
  readonly by: string | null;
  readonly action: 'created' | 'saved' | 'activated' | 'paused' | 'cloned' | 'settings';
  readonly version: number;
  readonly note?: string;
}

export interface ApprovalFlowSummary {
  readonly id: string;
  readonly kind: ApprovalFlowKind;
  readonly name: string;
  readonly status: ApprovalFlowStatus;
  readonly version: number;
  readonly showDiagram: boolean;
  readonly followerUserIds: readonly string[];
  /** Số bước duyệt (cả trong các nhánh). */
  readonly stepCount: number;
  readonly updatedAt: string;
  readonly updatedBy: string | null;
  /** Lỗi cần sửa trước khi kích hoạt được; rỗng là sẵn sàng. */
  readonly problems: readonly string[];
}

export interface ApprovalFlow extends ApprovalFlowSummary {
  readonly description: string;
  readonly spec: ApprovalFlowSpec;
  readonly createdAt: string;
  readonly createdBy: string | null;
  /** Định nghĩa đang dùng ở module Quy trình khi luồng Hoạt động. */
  readonly definitionId: string | null;
  /** Các định nghĩa đã công bố trước đó (hồ sơ đang chạy còn dùng); tối đa 20, mới nhất trước. */
  readonly previousDefinitionIds?: readonly string[];
  readonly history: readonly ApprovalFlowHistoryEntry[];
}

export interface SaveApprovalFlowRequest {
  readonly kind?: ApprovalFlowKind;
  readonly name: string;
  readonly description?: string;
  readonly spec: ApprovalFlowSpec;
  readonly showDiagram?: boolean;
  readonly followerUserIds?: readonly string[];
  /** Phiên bản đang sửa; lệch với bản đã lưu thì 409 (có người vừa sửa). */
  readonly expectedVersion?: number;
}

export interface ApprovalFlowOptions {
  readonly people: readonly { readonly id: string; readonly name: string }[];
  readonly positions: readonly { readonly id: string; readonly name: string; readonly unitName: string; readonly unitId: string | null }[];
  readonly units: readonly { readonly id: string; readonly name: string; readonly parentId: string | null }[];
  readonly customerGroups: readonly { readonly id: string; readonly name: string }[];
  readonly quoteTypes: readonly { readonly id: string; readonly name: string }[];
}

/** Tiến trình duyệt hiển thị trong chi tiết báo giá/đơn. */
export type ApprovalProgressState = 'done' | 'current' | 'waiting' | 'rejected' | 'skipped';

export interface ApprovalProgressStep {
  readonly name: string;
  readonly assignee: string;
  readonly state: ApprovalProgressState;
}

export interface ApprovalProgress {
  readonly flowName: string;
  readonly flowId?: string;
  readonly instanceCode: string | null;
  /** `running`, `completed`, `rejected`, `cancelled`, `reversed` hoặc `starting` (hồ sơ chưa tạo xong). */
  readonly status: string;
  readonly steps: readonly ApprovalProgressStep[];
  /** Nhánh điều kiện đã chọn, nếu có. */
  readonly branchLabel: string | null;
}

/** Tên luồng mặc định khi tạo mới. */
export function defaultApprovalFlowName(kind: ApprovalFlowKind): string {
  return `Quy trình duyệt ${APPROVAL_FLOW_KIND_LABELS[kind].toLowerCase()}`;
}

// ---------------------------------------------------------------------------
// Kiểm tra (hàm thuần, dùng chung giao diện và server)
// ---------------------------------------------------------------------------

export interface ApprovalFlowIssue {
  readonly message: string;
  /** Mã nút gây lỗi để giao diện đánh dấu. */
  readonly nodeId?: string;
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function stepIssues(step: ApprovalFlowStepNode, where: string, issues: ApprovalFlowIssue[]): void {
  if (!step.name?.trim()) issues.push({ message: `${where}: chưa đặt tên bước duyệt.`, nodeId: step.id });
  if (!step.approvers?.length) {
    issues.push({ message: `${where} “${step.name?.trim() || '…'}”: chưa chọn người duyệt.`, nodeId: step.id });
  } else if (step.approvers.length > APPROVAL_FLOW_LIMITS.approversPerStep) {
    issues.push({ message: `${where} “${step.name}”: tối đa ${APPROVAL_FLOW_LIMITS.approversPerStep} người duyệt.`, nodeId: step.id });
  }
  const seen = new Set<string>();
  for (const approver of step.approvers ?? []) {
    if (!APPROVER_TYPES.includes(approver.type)) {
      issues.push({ message: `${where} “${step.name}”: kiểu người duyệt không hợp lệ.`, nodeId: step.id });
      continue;
    }
    if (approver.type !== 'manager' && !approver.id) {
      issues.push({ message: `${where} “${step.name}”: có người duyệt chưa chọn.`, nodeId: step.id });
    }
    if (approver.type === 'manager' && !approver.fallback?.id) {
      issues.push({
        message: `${where} “${step.name}”: chọn người duyệt thay thế khi người lập không có quản lý trực tiếp.`,
        nodeId: step.id,
      });
    }
    const key = `${approver.type}:${approver.id ?? ''}`;
    if (seen.has(key)) issues.push({ message: `${where} “${step.name}”: có người duyệt bị chọn hai lần.`, nodeId: step.id });
    seen.add(key);
  }
}

/** Lỗi của một điều kiện; rỗng là hợp lệ. */
export function approvalConditionIssue(kind: ApprovalFlowKind, condition: ApprovalFlowCondition): string | null {
  const field = approvalFlowField(kind, condition.field);
  if (!field) return 'Trường điều kiện không còn dùng được.';
  if (!APPROVAL_FLOW_OPERATORS_BY_TYPE[field.type].includes(condition.op)) {
    return `Phép so sánh không dùng được với “${field.label}”.`;
  }
  switch (field.type) {
    case 'money':
    case 'number':
      if (!isNumber(condition.value)) return `“${field.label}”: nhập một số.`;
      if (condition.op === 'between') {
        if (!isNumber(condition.valueTo)) return `“${field.label}”: nhập cận trên.`;
        if (condition.value >= condition.valueTo) return `“${field.label}”: cận dưới phải nhỏ hơn cận trên.`;
      }
      return null;
    case 'boolean':
      return typeof condition.value === 'boolean' ? null : `“${field.label}”: chọn Có hoặc Không.`;
    case 'org':
      if (!Array.isArray(condition.value) || condition.value.length === 0) return `“${field.label}”: chọn ít nhất một đơn vị hoặc chức danh.`;
      return condition.value.length > APPROVAL_FLOW_ORG_LIMIT ? `“${field.label}”: chọn tối đa ${APPROVAL_FLOW_ORG_LIMIT} đơn vị hoặc chức danh mỗi dòng.` : null;
    case 'select':
      if (condition.op === 'in' || condition.op === 'not_in') {
        return Array.isArray(condition.value) && condition.value.length > 0 ? null : `“${field.label}”: chọn ít nhất một giá trị.`;
      }
      return typeof condition.value === 'string' && condition.value ? null : `“${field.label}”: chọn một giá trị.`;
  }
}

/**
 * Kiểm sơ đồ trước khi lưu hoặc kích hoạt. Trả mọi lỗi một lần để giao diện liệt kê. Luật cấu trúc: khối điều kiện phải
 * đứng ngay sau một bước duyệt hoặc ngay sau "Bắt đầu" (người lập), và hai khối điều kiện không đứng liền nhau.
 */
export function validateApprovalFlowSpec(kind: ApprovalFlowKind, spec: ApprovalFlowSpec): ApprovalFlowIssue[] {
  const issues: ApprovalFlowIssue[] = [];
  const nodes = spec?.nodes ?? [];
  if (nodes.length > APPROVAL_FLOW_LIMITS.nodes) {
    issues.push({ message: `Sơ đồ có tối đa ${APPROVAL_FLOW_LIMITS.nodes} nút.` });
  }
  const ids = new Set<string>();
  const remember = (id: string, nodeId?: string) => {
    if (!id || ids.has(id)) issues.push({ message: 'Sơ đồ có mã nút trùng hoặc trống.', ...(nodeId ? { nodeId } : {}) });
    ids.add(id);
  };
  let approvalSteps = 0;
  nodes.forEach((node, index) => {
    remember(node.id, node.id);
    if (node.type === 'step') {
      approvalSteps += 1;
      stepIssues(node, 'Bước duyệt', issues);
      return;
    }
    if (node.type !== 'decision') {
      issues.push({ message: 'Nút không hợp lệ.', nodeId: (node as { id?: string }).id });
      return;
    }
    if (nodes[index - 1]?.type === 'decision') {
      issues.push({ message: 'Hai khối điều kiện không được đứng liền nhau; thêm một bước duyệt ở giữa.', nodeId: node.id });
    }
    if (!node.branches?.length) issues.push({ message: 'Khối điều kiện cần ít nhất một điều kiện.', nodeId: node.id });
    if ((node.branches?.length ?? 0) > APPROVAL_FLOW_LIMITS.branches) {
      issues.push({ message: `Một khối điều kiện có tối đa ${APPROVAL_FLOW_LIMITS.branches} điều kiện.`, nodeId: node.id });
    }
    for (const branch of node.branches ?? []) {
      remember(branch.id, node.id);
      const title = branch.name || 'Điều kiện';
      if (!branch.groups?.length || !branch.groups.some((group) => group.conditions?.length)) {
        issues.push({ message: `“${title}”: chưa có điều kiện nào.`, nodeId: node.id });
      }
      if ((branch.groups?.length ?? 0) > APPROVAL_FLOW_LIMITS.groups) {
        issues.push({ message: `“${title}”: tối đa ${APPROVAL_FLOW_LIMITS.groups} nhóm điều kiện.`, nodeId: node.id });
      }
      for (const group of branch.groups ?? []) {
        if (!group.conditions?.length) issues.push({ message: `“${title}”: có nhóm điều kiện trống.`, nodeId: node.id });
        if ((group.conditions?.length ?? 0) > APPROVAL_FLOW_LIMITS.conditions) {
          issues.push({ message: `“${title}”: mỗi nhóm tối đa ${APPROVAL_FLOW_LIMITS.conditions} điều kiện.`, nodeId: node.id });
        }
        for (const condition of group.conditions ?? []) {
          const problem = approvalConditionIssue(kind, condition);
          if (problem) issues.push({ message: `“${title}”: ${problem}`, nodeId: node.id });
        }
      }
      if ((branch.steps?.length ?? 0) > APPROVAL_FLOW_LIMITS.stepsPerBranch) {
        issues.push({ message: `“${branch.name}”: tối đa ${APPROVAL_FLOW_LIMITS.stepsPerBranch} bước.`, nodeId: node.id });
      }
      for (const step of branch.steps ?? []) {
        remember(step.id, node.id);
        approvalSteps += 1;
        stepIssues(step, `“${branch.name || 'Điều kiện'}”, bước duyệt`, issues);
      }
    }
    for (const step of node.otherwise ?? []) {
      remember(step.id, node.id);
      approvalSteps += 1;
      stepIssues(step, 'Nhánh “Còn lại”, bước duyệt', issues);
    }
  });
  if (!nodes.length) issues.push({ message: 'Sơ đồ chưa có bước nào.' });
  else if (approvalSteps === 0) issues.push({ message: 'Sơ đồ chưa có bước duyệt nào.' });
  return issues;
}

/** Đếm bước duyệt (cả trong nhánh). */
export function countApprovalSteps(spec: ApprovalFlowSpec): number {
  let count = 0;
  for (const node of spec?.nodes ?? []) {
    if (node.type === 'step') count += 1;
    else {
      for (const branch of node.branches) count += branch.steps.length;
      count += node.otherwise.length;
    }
  }
  return count;
}
