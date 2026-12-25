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
