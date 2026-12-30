import type { ContractProcessSettings, ContractStatus } from '@enterprise-platform/contracts-crm';
import type { ContractStepCompletion } from '../domain/contract-process.js';

export const CRM_CONTRACT_PROCESS_STORE = Symbol('CRM_CONTRACT_PROCESS_STORE');

export interface CompleteStepRecord {
  readonly stepId: string;
  readonly stepName: string;
  readonly note: string | null;
  readonly actorId: string;
  /** Bản hợp đồng đã đọc: lệch thì 409. */
  readonly revision: number;
  readonly allowedStatuses: readonly ContractStatus[];
}

export interface ReopenStepRecord {
  readonly stepId: string;
  readonly stepName: string;
  readonly reason: string;
  readonly actorId: string;
  readonly allowedStatuses: readonly ContractStatus[];
  /** Đang chờ duyệt thì không cho mở lại (bước có chặn). */
  readonly blockWhilePending: boolean;
}

export interface ContractProcessStore {
  /** `undefined`: công ty chưa từng cấu hình. */
  settings(tenantId: string): Promise<ContractProcessSettings | undefined>;
  saveSettings(tenantId: string, settings: ContractProcessSettings, actorId: string): Promise<void>;
  /** Tên các loại tài liệu có thật trong danh sách `ids`. */
  documentTypeNames(tenantId: string, ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
  completions(tenantId: string, contractId: string): Promise<ContractStepCompletion[]>;
  /** Loại của các tài liệu đã tải lên xong của hợp đồng. */
  uploadedDocumentTypes(tenantId: string, contractId: string): Promise<(string | null)[]>;
  complete(tenantId: string, contractId: string, record: CompleteStepRecord): Promise<void>;
  reopen(tenantId: string, contractId: string, record: ReopenStepRecord): Promise<void>;
}
