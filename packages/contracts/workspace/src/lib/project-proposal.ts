import type { CreateProjectRequest, ProjectCreatedResponse } from './contracts-workspace.js';

/**
 * Tạo dự án từ hợp đồng: máy chủ đọc hợp đồng (tệp tải lên, tệp hoặc dữ liệu hợp đồng Kinh doanh), nhờ mô hình ngôn ngữ
 * đề xuất khung dự án, trả về BẢN NHÁP. Người dùng xem, sửa rồi mới gửi `CreateProjectFromProposalRequest` để tạo; không
 * đường nào tạo thẳng. Máy chủ không lưu tệp hay bản nháp.
 */

export const PROJECT_PROPOSAL_LIMITS = {
  /** Dung lượng tệp tối đa. */
  maxFileBytes: 20 * 1024 * 1024,
  /** Số ký tự văn bản (đã nén khoảng trắng) tối đa gửi cho mô hình; vượt thì báo lỗi, không cắt ngầm. */
  maxTextChars: 90_000,
  /** Tổng số mục của cây. */
  maxItems: 150,
  /** Số cấp của cây: giai đoạn → công việc/mốc → công việc con. */
  maxDepth: 3,
  titleMax: 200,
  descriptionMax: 2000,
  quoteMax: 500,
  warningsMax: 10,
} as const;

export const PROJECT_PROPOSAL_ACCEPTED_EXTENSIONS = ['.docx', '.doc', '.pdf'] as const;
export type ProjectProposalFileFormat = 'docx' | 'doc' | 'pdf';

/** Loại mục trong cây đề xuất; trùng `WorkItemType`. `phase` chỉ ở cấp 1. */
export type ProposalItemType = 'phase' | 'task' | 'milestone';

export interface ProposalItem {
  /** Định danh tạm trong bản nháp (máy chủ sinh), không phải mã công việc. */
  readonly key: string;
  readonly title: string;
  readonly itemType: ProposalItemType;
  readonly description?: string;
  /** YYYY-MM-DD, chỉ có khi hợp đồng ghi ngày cụ thể. */
  readonly plannedStart?: string;
  readonly plannedEnd?: string;
  /** Câu gốc trong hợp đồng làm căn cứ (mô hình chép); rỗng khi không có. */
  readonly quote?: string;
  /**
   * Câu gốc có thật trong văn bản hợp đồng (máy chủ đối chiếu). `false`: có câu gốc mà không tìm thấy, giao diện gắn nhãn
   * cảnh báo. Vắng: mục không có câu gốc.
   */
  readonly grounded?: boolean;
  /** Nhóm khung dự án do máy chủ dựng theo Cài đặt (không phải AI đề xuất); hộp thoại không cho xoá, vẫn đổi tên được. */
  readonly frame?: boolean;
  readonly children: readonly ProposalItem[];
}

export interface ProjectProposalSource {
  readonly kind: 'upload' | 'crm';
  readonly fileName?: string;
  readonly format?: ProjectProposalFileFormat;
  /** Số ký tự văn bản đã gửi cho mô hình. */
  readonly chars?: number;
  readonly crmContractId?: string;
  readonly crmContractCode?: string;
  readonly crmDocumentId?: string;
}

export interface ProjectProposal {
  readonly project: {
    readonly name: string;
    readonly description?: string;
    readonly startDate?: string;
    readonly endDate?: string;
    /** Tên bên đối tác theo hợp đồng (chỉ để gợi ý chọn khách hàng). */
    readonly customerName?: string;
    /** Khách hàng Kinh doanh của hợp đồng (nguồn `crm`); tạo dự án sẽ gắn bản sao cục bộ của khách này. */
    readonly crmCustomerId?: string;
    /** Nhóm dự án gợi ý, luôn có trong danh mục Nhóm dự án (máy chủ đã đối chiếu). */
    readonly projectType?: string;
  };
  readonly contract: {
    readonly code?: string;
    readonly name?: string;
    /** VND; vắng khi người gọi không có quyền xem tài chính hoặc hợp đồng không ghi. */
    readonly value?: number;
    readonly signedDate?: string;
  };
  readonly items: readonly ProposalItem[];
  readonly warnings: readonly string[];
  readonly source: ProjectProposalSource;
}

/** Trường của `POST /v1/project-proposals` (multipart) ngoài tệp `file`. */
export interface ProjectProposalFormFields {
  readonly crmContractId?: string;
  readonly crmDocumentId?: string;
}

/** Một mục của cây gửi lên khi xác nhận tạo (đã qua sửa của người dùng). */
export interface ProposalItemInput {
  readonly title: string;
  readonly itemType: ProposalItemType;
  readonly description?: string;
  readonly plannedStart?: string;
  readonly plannedEnd?: string;
  readonly children?: readonly ProposalItemInput[];
}

export type ProposalContractInput =
  | { readonly mode: 'none' }
  /** Gắn dự án với hợp đồng Kinh doanh (đối tượng liên quan `crm.contract`). */
  | { readonly mode: 'crm'; readonly crmContractId: string }
  /** Lưu hợp đồng vào khách hàng của dự án (Hợp đồng của Không gian làm việc), gắn dự án mới. */
  | {
      readonly mode: 'create';
      readonly code: string;
      readonly name: string;
      readonly value?: number;
      readonly signedDate?: string;
    };

export interface CreateProjectFromProposalRequest {
  /** Thông tin dự án; `initialTasks` bị bỏ qua (máy chủ không tạo việc mặc định). */
  readonly project: Omit<CreateProjectRequest, 'initialTasks'> & {
    /** Khách hàng Kinh doanh: dùng khi chưa có `customerId`, máy chủ tạo hoặc gắn bản sao cục bộ. */
    readonly crmCustomerId?: string;
  };
  readonly items: readonly ProposalItemInput[];
  readonly contract: ProposalContractInput;
}

export interface ProposalContractResult {
  readonly status: 'linked' | 'created' | 'skipped' | 'failed';
  readonly contractId?: string;
  readonly message?: string;
}

export type ProjectFromProposalResponse = ProjectCreatedResponse & {
  readonly tasks: { readonly created: number; readonly failed: number };
  readonly contract: ProposalContractResult;
};

/** Bản nháp nhận từ Trợ lý cho thao tác `workspace.project.create-from-contract` (không phải request API). */
export interface ProjectFromContractDraft {
  readonly crmContractId?: string;
}

export const PROJECT_PROPOSAL_ERRORS = {
  CONTRACT_SCANNED_UNSUPPORTED:
    'Tệp là bản scan (ảnh chụp). Tính năng chưa hỗ trợ bản scan và sẽ được cập nhật sau. Vui lòng dùng bản Word (.docx) của hợp đồng.',
  CONTRACT_FORMAT_UNSUPPORTED: 'Định dạng tệp không được hỗ trợ. Chỉ nhận .docx, .doc hoặc PDF có chữ.',
  CONTRACT_TOO_LARGE: 'Tệp lớn hơn 20 MB.',
  CONTRACT_TOO_LONG: 'Hợp đồng quá dài để đọc một lần. Vui lòng bỏ bớt phụ lục không cần thiết rồi thử lại.',
  CONTRACT_EMPTY: 'Chưa có nội dung hợp đồng để đọc. Vui lòng chọn tệp hoặc hợp đồng.',
  CONTRACT_DOCUMENT_MISMATCH: 'Tệp đã chọn không thuộc hợp đồng này.',
  CRM_CONTRACT_NOT_ACTIVE: 'Chỉ tạo dự án được từ hợp đồng đang hiệu lực.',
  CRM_UNAVAILABLE: 'Không đọc được hợp đồng ở phân hệ Kinh doanh. Vui lòng thử lại.',
  AI_DISABLED: 'Tính năng tạo dự án từ hợp đồng chưa được bật.',
  AI_BUSY: 'Hệ thống AI đang bận. Vui lòng thử lại sau ít phút.',
  AI_UNAVAILABLE: 'Không kết nối được hệ thống AI. Vui lòng thử lại sau.',
  AI_INVALID_OUTPUT: 'Hệ thống AI chưa đọc được hợp đồng này. Vui lòng thử lại.',
} as const;
export type ProjectProposalErrorCode = keyof typeof PROJECT_PROPOSAL_ERRORS;

/** Ngưỡng nhận diện bản scan (chốt bằng 13 hợp đồng mẫu: văn bản thường 27–29% chữ có dấu, bản scan 0%). */
export const SCAN_DETECTION = {
  minLetters: 200,
  minLettersPerPdfPage: 100,
  minVietnameseRatio: 0.1,
} as const;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Ngày dạng YYYY-MM-DD và có thật (không nhận 2027-02-30). */
export function isValidDateOnly(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_ONLY.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** Đếm mọi mục của cây (cả mục con). */
export function countProposalItems(items: readonly { readonly children?: readonly unknown[] }[]): number {
  let total = 0;
  const walk = (list: readonly { readonly children?: readonly unknown[] }[]) => {
    for (const item of list) {
      total += 1;
      if (item.children?.length) walk(item.children as readonly { readonly children?: readonly unknown[] }[]);
    }
  };
  walk(items);
  return total;
}

/* ------------------------------------------------------------------ Cài đặt */

/**
 * Vai trò của một nhóm khung: phần nào của đề xuất được đặt vào nhóm. `signing`: ký kết, tạm ứng; `execution`: các giai
 * đoạn thực hiện; `payment`: nghiệm thu, thanh toán, bảo hành, thanh lý; `none`: nhóm để trống (ví dụ chi phí).
 */
export type ProposalFrameRole = 'signing' | 'execution' | 'payment' | 'none';
export const PROPOSAL_FRAME_ROLES: readonly ProposalFrameRole[] = ['signing', 'execution', 'payment', 'none'];
export const PROPOSAL_FRAME_ROLE_LABELS: Readonly<Record<ProposalFrameRole, string>> = {
  signing: 'Ký kết, tạm ứng',
  execution: 'Giai đoạn thực hiện',
  payment: 'Nghiệm thu, thanh toán, bảo hành',
  none: 'Để trống',
};

export interface ProposalFrameGroup {
  readonly name: string;
  readonly role: ProposalFrameRole;
}

/**
 * Cài đặt "Tạo dự án từ hợp đồng" của tenant (`GET/PUT /v1/project-proposal-settings`). Mọi tuỳ chọn đều sửa được; chưa
 * lưu thì dùng `PROJECT_PROPOSAL_SETTINGS_DEFAULTS`.
 */
export interface ProjectProposalSettings {
  /** Nhóm khung theo thứ tự; rỗng là không dùng khung (giai đoạn AI nằm ở cấp 1). Mỗi vai trò (trừ `none`) tối đa một nhóm. */
  readonly groups: readonly ProposalFrameGroup[];
  /** Đánh số tên nhóm khung: "1. Ký kết hợp đồng". */
  readonly numberGroups: boolean;
  /** Dùng mốc; tắt thì mốc AI đề xuất thành công việc. */
  readonly useMilestones: boolean;
  /** Số mục gợi ý tối đa cho AI (không tính nhóm khung); máy chủ không cắt theo số này. */
  readonly maxItems: number;
  /** Mẫu tên dự án; biến: `{ten}`, `{khach}`, `{gia_tri}`, `{so_hd}`. Phần (cách nhau " - ") có biến trống bị bỏ. */
  readonly nameTemplate: string;
  /** AI chọn nhóm dự án trong danh mục Nhóm dự án. */
  readonly suggestProjectGroup: boolean;
  /** Tên pháp lý doanh nghiệp mình (không bao giờ là khách hàng). */
  readonly ownCompanies: readonly string[];
  /** Hướng dẫn thêm cho AI, nối vào cuối quy tắc. */
  readonly extraInstructions: string;
}

export interface ProjectProposalSettingsResponse {
  readonly settings: ProjectProposalSettings;
  /** Đã lưu lần nào chưa (chưa thì `settings` là mặc định). */
  readonly saved: boolean;
  readonly canEdit: boolean;
}

export const PROJECT_PROPOSAL_SETTINGS_LIMITS = {
  groupsMax: 10,
  groupNameMax: 80,
  maxItemsMin: 5,
  maxItemsMax: 100,
  nameTemplateMax: 200,
  ownCompaniesMax: 10,
  ownCompanyMax: 200,
  extraInstructionsMax: 2000,
} as const;

export const PROJECT_PROPOSAL_NAME_VARIABLES = ['ten', 'khach', 'gia_tri', 'so_hd'] as const;
export type ProjectProposalNameVariable = (typeof PROJECT_PROPOSAL_NAME_VARIABLES)[number];
export const PROJECT_PROPOSAL_NAME_VARIABLE_LABELS: Readonly<Record<ProjectProposalNameVariable, string>> = {
  ten: 'tên dự án AI gợi ý',
  khach: 'tên khách hàng',
  gia_tri: 'giá trị hợp đồng (chỉ khi được xem tiền)',
  so_hd: 'số hợp đồng',
};

/** Mặc định theo cách đội đang dùng dự án trên hệ thống (khảo sát 12/2026). */
export const PROJECT_PROPOSAL_SETTINGS_DEFAULTS: ProjectProposalSettings = {
  groups: [
    { name: 'KÝ KẾT HỢP ĐỒNG', role: 'signing' },
    { name: 'TRIỂN KHAI CÔNG VIỆC', role: 'execution' },
    { name: 'CHI PHÍ LIÊN QUAN CỦA DỰ ÁN', role: 'none' },
    { name: 'HỒ SƠ THANH TOÁN', role: 'payment' },
  ],
  numberGroups: true,
  useMilestones: true,
  maxItems: 25,
  nameTemplate: '{ten} - {khach} - {gia_tri} VND',
  suggestProjectGroup: true,
  ownCompanies: [],
  extraInstructions: '',
};

/** Lỗi đầu tiên của cài đặt (máy chủ và giao diện dùng chung); `undefined` là hợp lệ. */
export function projectProposalSettingsError(settings: ProjectProposalSettings): string | undefined {
  const limits = PROJECT_PROPOSAL_SETTINGS_LIMITS;
  if (settings.groups.length > limits.groupsMax) return `Khung dự án có tối đa ${limits.groupsMax} nhóm.`;
  const names = new Set<string>();
  const roles = new Set<ProposalFrameRole>();
  for (const group of settings.groups) {
    const name = group.name.trim();
    if (!name) return 'Tên nhóm không được để trống.';
    if (name.length > limits.groupNameMax) return `Tên nhóm dài tối đa ${limits.groupNameMax} ký tự.`;
    if (names.has(name.toLocaleLowerCase('vi'))) return `Nhóm "${name}" bị trùng.`;
    names.add(name.toLocaleLowerCase('vi'));
    if (!PROPOSAL_FRAME_ROLES.includes(group.role)) return `Vai trò của nhóm "${name}" không hợp lệ.`;
    if (group.role !== 'none' && roles.has(group.role)) {
      return `Chỉ một nhóm được nhận "${PROPOSAL_FRAME_ROLE_LABELS[group.role]}".`;
    }
    roles.add(group.role);
  }
  if (!Number.isInteger(settings.maxItems) || settings.maxItems < limits.maxItemsMin || settings.maxItems > limits.maxItemsMax) {
    return `Số mục gợi ý tối đa từ ${limits.maxItemsMin} đến ${limits.maxItemsMax}.`;
  }
  const template = settings.nameTemplate.trim();
  if (!template) return 'Mẫu tên dự án không được để trống.';
  if (template.length > limits.nameTemplateMax) return `Mẫu tên dự án dài tối đa ${limits.nameTemplateMax} ký tự.`;
  const unknown = [...template.matchAll(/\{([^{}]*)\}/g)]
    .map((match) => match[1] ?? '')
    .find((name) => !(PROJECT_PROPOSAL_NAME_VARIABLES as readonly string[]).includes(name));
  if (unknown !== undefined) return `Mẫu tên dự án có biến không hỗ trợ: {${unknown}}.`;
  if (settings.ownCompanies.length > limits.ownCompaniesMax) return `Tối đa ${limits.ownCompaniesMax} tên doanh nghiệp.`;
  if (settings.ownCompanies.some((name) => name.trim().length > limits.ownCompanyMax)) {
    return `Tên doanh nghiệp dài tối đa ${limits.ownCompanyMax} ký tự.`;
  }
  if (settings.extraInstructions.length > limits.extraInstructionsMax) {
    return `Hướng dẫn thêm dài tối đa ${limits.extraInstructionsMax} ký tự.`;
  }
  return undefined;
}

/**
 * Tên dự án theo mẫu. Mẫu chia phần theo " - "; phần có biến mà mọi biến đều trống thì bỏ cả phần (ví dụ không được xem
 * tiền thì bỏ "{gia_tri} VND"). Kết quả rỗng thì dùng `{ten}`.
 */
export function buildProposalProjectName(
  template: string,
  values: Partial<Record<ProjectProposalNameVariable, string>>,
): string {
  const fill = (part: string) => part.replace(/\{([^{}]*)\}/g, (_all, name: string) => (values[name as ProjectProposalNameVariable] ?? '').trim());
  const parts = template.split(' - ').flatMap((part) => {
    const variables = [...part.matchAll(/\{([^{}]*)\}/g)].map((match) => match[1] ?? '');
    if (variables.length && variables.every((name) => !(values[name as ProjectProposalNameVariable] ?? '').trim())) return [];
    const filled = fill(part).replace(/\s+/g, ' ').trim();
    return filled ? [filled] : [];
  });
  return parts.join(' - ') || (values.ten ?? '').trim();
}

/** Giá trị VND kiểu "223.877.520" cho mẫu tên. */
export function formatProposalValue(value: number | undefined): string {
  return value === undefined || !Number.isFinite(value) || value <= 0 ? '' : Math.round(value).toLocaleString('vi-VN');
}

