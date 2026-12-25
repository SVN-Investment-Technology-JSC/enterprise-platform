import type { CrmContractFacts } from '../domain/project-proposal.rules.js';

/**
 * Cổng của "Tạo dự án từ hợp đồng". Tầng ứng dụng chỉ biết các giao diện này; bộ đọc tệp, mô hình ngôn ngữ (adapter
 * `adapter-ai`) và Kinh doanh (HTTP) được nối ở `workspace.module.ts`.
 */

export const CONTRACT_TEXT_READER = Symbol('CONTRACT_TEXT_READER');
export const PROPOSAL_MODEL = Symbol('PROPOSAL_MODEL');
export const CRM_CONTRACT_SOURCE = Symbol('CRM_CONTRACT_SOURCE');

/**
 * Lỗi của cổng mang `code` thuộc `PROJECT_PROPOSAL_ERRORS` (ví dụ `CONTRACT_SCANNED_UNSUPPORTED`, `AI_BUSY`); service đổi
 * sang `WorkspaceError` có câu tiếng Việt và mã HTTP.
 */
export interface ContractTextReader {
  extract(buffer: Uint8Array, fileName: string): Promise<{ readonly format: 'docx' | 'doc' | 'pdf'; readonly markdown: string; readonly pages?: number }>;
}

export interface ProposalModelMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

/** Mô hình ngôn ngữ kèm bộ giới hạn số lượt cùng lúc. Vắng (không cấu hình `LLM_*`) là tính năng tắt. */
export interface ProposalModel {
  /** Giữ một lượt; `false` khi đã đủ số lượt cùng lúc (báo bận, không xếp hàng). */
  tryAcquire(): boolean;
  release(): void;
  chat(
    messages: readonly ProposalModelMessage[],
    options: {
      readonly jsonSchema: { readonly name: string; readonly schema: Record<string, unknown> };
      readonly maxTokens: number;
      readonly temperature: number;
    },
  ): Promise<{ readonly content: string; readonly finishReason?: string }>;
}

/** Người dùng gọi sang Kinh doanh bằng chính phiên của họ (Kinh doanh tự kiểm quyền và phạm vi). */
export interface CrmViewer {
  readonly tenantId: string;
  readonly userId: string;
  readonly accessToken: string;
}

export interface CrmContractRecord {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  /** Mã trạng thái của Kinh doanh (`ACTIVE` là Hiệu lực). */
  readonly status: string;
  readonly customerId: string;
  readonly customerName: string;
  readonly validFrom?: string;
  readonly validTo?: string;
  readonly signedDate?: string;
  /** Tổng giá trị (VND); chỉ dùng điền sẵn, không gửi cho mô hình. */
  readonly value?: number;
  readonly facts: CrmContractFacts;
}

export interface CrmDocumentContent {
  readonly body: Uint8Array;
  readonly fileName: string;
  readonly entityType: string;
  readonly entityId: string;
}

export interface CrmContractSource {
  contract(viewer: CrmViewer, contractId: string): Promise<CrmContractRecord>;
  documentContent(viewer: CrmViewer, documentId: string, maxBytes: number): Promise<CrmDocumentContent>;
}
