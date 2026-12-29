import type { CrmContractFacts } from '../domain/project-proposal.rules.js';

/** Cổng đọc hợp đồng Kinh doanh của "Tạo dự án từ hợp đồng"; nối với HTTP ở `workspace.module.ts`. */
export const CRM_CONTRACT_SOURCE = Symbol('CRM_CONTRACT_SOURCE');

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
  /** Tổng giá trị (VND); chỉ dùng điền sẵn, không gửi cho Trợ lý. */
  readonly value?: number;
  readonly facts: CrmContractFacts;
}

export interface CrmContractSource {
  contract(viewer: CrmViewer, contractId: string): Promise<CrmContractRecord>;
}
