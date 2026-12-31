import type {
  MaterialProposal,
  MaterialProposalListQuery,
  MaterialProposalStatus,
} from '@enterprise-platform/contracts-inventory';

import type {
  ProcedureInstanceRef,
  ProcedureOutcomeKind,
  PurchaseApprovalContext,
  PurchaseDecisionInput,
} from './purchasing-store.port.js';

export const MATERIAL_PROPOSAL_STORE = Symbol('MATERIAL_PROPOSAL_STORE');

export interface NewMaterialProposalLine {
  readonly materialCode: string;
  readonly warehouseCode: string | null;
  readonly quantity: number;
  /** Ngày cần hàng YYYY-MM-DD. */
  readonly neededOn?: string | null;
}

export interface NewMaterialProposal {
  readonly idempotencyKey: string;
  /** Dấu nội dung yêu cầu: cùng khoá khác dấu là 409. */
  readonly requestHash: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly sourceCode: string | null;
  readonly note: string | null;
  readonly createdBy: string | null;
  readonly lines: readonly NewMaterialProposalLine[];
  /**
   * Trạng thái lúc tạo: `OPEN` khi tenant không duyệt đề xuất (như trước), `PENDING_APPROVAL` khi cách duyệt đang bật
   * (người tạo là người gửi duyệt).
   */
  readonly initialStatus?: 'OPEN' | 'PENDING_APPROVAL';
}

export interface MaterialProposalStore {
  /** Tạo phiếu; cùng khoá cùng nội dung trả phiếu đã có. Vật tư hoặc kho không có thì ném lỗi 404. */
  create(tenantId: string, input: NewMaterialProposal): Promise<MaterialProposal>;
  list(tenantId: string, query: MaterialProposalListQuery): Promise<MaterialProposal[]>;
  get(tenantId: string, id: string): Promise<MaterialProposal | null>;
  /**
   * Chuyển phiếu sang `to`; phiếu không ở trạng thái cho phép thì trả nguyên trạng. `CLOSED` chỉ từ Chờ xử lý; `CANCELLED`
   * từ Chờ duyệt, Bị từ chối hoặc Chờ xử lý. `null` nếu không có phiếu.
   */
  settle(
    tenantId: string,
    id: string,
    to: Extract<MaterialProposalStatus, 'CLOSED' | 'CANCELLED'>,
    actorId: string | null,
    note: string | null,
  ): Promise<MaterialProposal | null>;
  /** Gắn hồ sơ mua vào phiếu Chờ xử lý. Hồ sơ đã gắn vào phiếu khác thì 409; phiếu không Chờ xử lý thì 409; không có phiếu thì `null`. */
  linkPurchase(tenantId: string, id: string, instanceId: string, orderCode: string, actorId: string | null): Promise<MaterialProposal | null>;
  /** Bỏ hồ sơ mua khỏi phiếu Chờ xử lý; không có phiếu thì `null`. */
  unlinkPurchase(tenantId: string, id: string, instanceId: string): Promise<MaterialProposal | null>;
  /** Các phiếu Chờ xử lý đang gắn hồ sơ mua `instanceId`. */
  findOpenByPurchase(tenantId: string, instanceId: string): Promise<MaterialProposal[]>;
  /**
   * Đóng phiếu Chờ xử lý vì đã nhập đủ (người đóng để trống) và ghi sự kiện `inventory.material-proposal.fulfilled` vào outbox
   * trong cùng transaction. Phiếu không còn Chờ xử lý thì trả `null`.
   */
  settleFulfilled(tenantId: string, id: string, note: string): Promise<MaterialProposal | null>;
  /**
   * Bị từ chối hoặc Chờ duyệt chưa có hồ sơ -> Chờ duyệt (vòng duyệt mới nếu vừa bị từ chối), hoặc thẳng Chờ xử lý khi tenant
   * không còn duyệt (`to = 'OPEN'`). Phiếu ở trạng thái khác thì 409; `null` nếu không có phiếu.
   */
  submit(
    tenantId: string,
    id: string,
    actorId: string | null,
    to: 'PENDING_APPROVAL' | 'OPEN',
    instance?: ProcedureInstanceRef,
  ): Promise<MaterialProposal | null>;
  /** Gắn hồ sơ Quy trình vào phiếu Chờ duyệt chưa có hồ sơ (mở lại sau khi Quy trình lỗi lúc tạo). `null` nếu không có phiếu. */
  attachProcedure(tenantId: string, id: string, instance: ProcedureInstanceRef): Promise<MaterialProposal | null>;
  /** Ghi một quyết định của người duyệt (phiếu phải Chờ duyệt): Bị từ chối hoặc Chờ xử lý khi đủ suất. */
  decide(tenantId: string, id: string, input: PurchaseDecisionInput): Promise<MaterialProposal | null>;
  /**
   * Thay ghi chú và toàn bộ dòng của đề xuất Bị từ chối, trong một transaction. Trạng thái khác thì 409; vật tư hoặc kho
   * không có thì 404; `null` nếu không có phiếu.
   */
  update(tenantId: string, id: string, input: { readonly note: string | null; readonly lines: readonly NewMaterialProposalLine[] }): Promise<MaterialProposal | null>;
  /** Chờ duyệt -> Bị từ chối (ghi "đã thu hồi"), sang vòng duyệt mới; gỡ hồ sơ Quy trình. `null` nếu không có phiếu. */
  withdraw(tenantId: string, id: string): Promise<MaterialProposal | null>;
  approvalContexts(tenantId: string, ids: readonly string[]): Promise<Map<string, PurchaseApprovalContext>>;
  /** Áp kết quả hồ sơ Quy trình vào phiếu Chờ duyệt có đúng hồ sơ này; không còn khớp thì `null`. */
  applyProcedureOutcome(tenantId: string, id: string, instanceId: string, outcome: ProcedureOutcomeKind): Promise<MaterialProposal | null>;
  listPendingProcedure(tenantId: string): Promise<{ id: string; instanceId: string }[]>;
  /** Huỷ mọi phiếu chưa đóng (Chờ duyệt, Bị từ chối, Chờ xử lý) của một nguồn (đơn bán bị huỷ); trả số phiếu đã huỷ. */
  cancelBySource(tenantId: string, sourceType: string, sourceId: string, actorId: string | null, note: string): Promise<number>;
}
