import type { ApprovalFlow, ApprovalFlowKind } from '@enterprise-platform/contracts-crm';

/** Luồng như lưu trong kho: không có phần tính lúc đọc (`stepCount`, `problems`). */
export type StoredApprovalFlow = Omit<ApprovalFlow, 'stepCount' | 'problems'>;

/** Token DI của `ApprovalFlowStore`. */
export const CRM_APPROVAL_FLOW_STORE = Symbol('CRM_APPROVAL_FLOW_STORE');

/**
 * Kho luồng duyệt của Kinh doanh. Mỗi luồng là một dòng `crm_schema.settings` (khoá `approval.flow.<id>`), nên không cần
 * migration. Luồng lưu nguyên dạng `ApprovalFlow` (gồm sơ đồ và lịch sử).
 */
export interface ApprovalFlowStore {
  list(tenantId: string): Promise<StoredApprovalFlow[]>;
  get(tenantId: string, id: string): Promise<StoredApprovalFlow | undefined>;
  /** Ghi nhiều luồng trong một giao dịch (kích hoạt một luồng thì các luồng cùng đối tượng khác tạm dừng). */
  saveMany(tenantId: string, flows: readonly StoredApprovalFlow[], actorId: string): Promise<void>;
  remove(tenantId: string, id: string): Promise<boolean>;
  /** Luồng Hoạt động của đối tượng; chưa có là `undefined`. */
  active(tenantId: string, kind: ApprovalFlowKind): Promise<StoredApprovalFlow | undefined>;
  /** Luồng đã sinh ra định nghĩa này (bản hiện hành hoặc bản trước). */
  byDefinition(tenantId: string, definitionId: string): Promise<StoredApprovalFlow | undefined>;
}

/** Luồng đã công bố ở Quy trình đang áp cho một đối tượng. */
export interface ActiveApprovalFlowRef {
  readonly flowId: string;
  readonly name: string;
  readonly version: number;
  readonly definitionId: string;
  readonly showDiagram: boolean;
  readonly followerUserIds: readonly string[];
}

/** Việc Bán hàng cần từ module Quy trình cho luồng duyệt (ngoài `ProcedureClient` cũ). */
export interface ManagedDefinitionRequest {
  readonly source: 'crm';
  readonly ref: string;
  readonly version: number;
  readonly definition: unknown;
}

export type { ProcedureStepOverview } from '../domain/approval-flow-progress.js';
