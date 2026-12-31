import type { ContractType } from './contracts.js';

/**
 * Các bước chuẩn bị hợp đồng và người ký, cấu hình theo công ty (Cấu hình → Quy trình bán hàng). Mặc định không có bước nào và
 * không ghi người ký: công ty không cấu hình thì hợp đồng chạy như trước.
 */

/**
 * Bước phải xong trước khi: `SUBMIT` trình duyệt (và xác nhận), `CONFIRM` xác nhận hợp đồng; `NONE` chỉ để theo dõi, không chặn
 * (làm được cả sau khi hợp đồng Hiệu lực).
 */
export const CONTRACT_STEP_GATES = ['NONE', 'SUBMIT', 'CONFIRM'] as const;
export type ContractStepGate = (typeof CONTRACT_STEP_GATES)[number];
export const CONTRACT_STEP_GATE_LABELS: Readonly<Record<ContractStepGate, string>> = {
  NONE: 'Chỉ theo dõi, không chặn',
  SUBMIT: 'Phải xong trước khi trình duyệt',
  CONFIRM: 'Phải xong trước khi xác nhận hợp đồng',
};

/** Người được đánh dấu xong bước. `position`: người giữ chức danh; `unit`: người thuộc đơn vị (kể cả đơn vị con). */
export interface ContractStepAssignee {
  readonly type: 'user' | 'position' | 'unit';
  readonly id: string;
  /** Tên lúc lưu, để hiển thị. */
  readonly label: string;
}

export interface ContractProcessStep {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly gate: ContractStepGate;
  /** Phải có tài liệu đã tải lên ở tab Tài liệu của hợp đồng; `documentTypeId` rỗng là loại nào cũng được. */
  readonly requireDocument: boolean;
  readonly documentTypeId: string | null;
  /** Phải ghi nội dung khi đánh dấu xong. */
  readonly requireNote: boolean;
  /** Sửa hợp đồng Nháp sau khi bước đã xong thì phải làm lại bước. */
  readonly resetOnEdit: boolean;
  /** Áp cho các loại hợp đồng này; rỗng là mọi loại. */
  readonly contractTypes: readonly ContractType[];
  /** Rỗng: ai có quyền ghi hợp đồng đều đánh dấu được. */
  readonly assignees: readonly ContractStepAssignee[];
  /** Tắt thì không áp cho hợp đồng nữa; phần đã xong vẫn hiện. */
  readonly active: boolean;
}

export const CONTRACT_SIGNER_MODES = ['OFF', 'OPTIONAL', 'REQUIRED'] as const;
export type ContractSignerMode = (typeof CONTRACT_SIGNER_MODES)[number];
export const CONTRACT_SIGNER_MODE_LABELS: Readonly<Record<ContractSignerMode, string>> = {
  OFF: 'Không ghi',
  OPTIONAL: 'Ghi nếu có',
  REQUIRED: 'Bắt buộc ghi',
};

export interface ContractProcessSettings {
  readonly steps: readonly ContractProcessStep[];
  /** Ghi người ký phía công ty (và căn cứ uỷ quyền) lúc xác nhận hợp đồng. */
  readonly signerMode: ContractSignerMode;
}

export const DEFAULT_CONTRACT_PROCESS_SETTINGS: ContractProcessSettings = { steps: [], signerMode: 'OFF' };

export const CONTRACT_PROCESS_LIMITS = { steps: 12, name: 120, description: 500, assignees: 20, note: 2000 } as const;

/** Một bước trên một hợp đồng cụ thể. */
export interface ContractStepProgress {
  readonly stepId: string;
  readonly name: string;
  readonly description: string | null;
  readonly gate: ContractStepGate;
  readonly requireDocument: boolean;
  readonly documentTypeName: string | null;
  readonly requireNote: boolean;
  readonly assignees: readonly ContractStepAssignee[];
  readonly done: boolean;
  readonly doneBy: string | null;
  readonly doneAt: string | null;
  readonly note: string | null;
  /** Việc còn thiếu để đánh dấu xong được (ví dụ chưa có tài liệu); rỗng là đủ điều kiện hoặc đã xong. */
  readonly blocker: string | null;
  /** Người xem đánh dấu xong được bước này (chưa tính `blocker`). */
  readonly canComplete: boolean;
  /** Người xem mở lại được bước đã xong. */
  readonly canReopen: boolean;
}

export interface CompleteContractStepRequest {
  readonly note?: string | null;
}

export interface ReopenContractStepRequest {
  /** Bắt buộc: vì sao mở lại. */
  readonly reason?: string | null;
}

export interface ContractSigner {
  readonly name: string;
  readonly title: string | null;
  /** Căn cứ uỷ quyền, ví dụ "Giấy uỷ quyền số 12/UQ-2026". */
  readonly authorization: string | null;
}
