import { createHash, randomUUID } from 'node:crypto';
import type {
  CloseMaterialProposalRequest,
  CreateWarehouseMaterialProposalRequest,
  InternalMaterialProposalRequest,
  LinkMaterialProposalPurchaseRequest,
  MaterialProposal,
  MaterialProposalListQuery,
  MaterialProposalStatus,
  RejectPurchaseOrderRequest,
  StockDocument,
  UpdateMaterialProposalRequest,
} from '@enterprise-platform/contracts-inventory';
import {
  INVENTORY_PROCEDURE_SOURCE_TYPES,
  MATERIAL_PROPOSAL_STATUSES,
  PROCEDURE_PURCHASE_SOURCE_TYPE,
  PURCHASE_ORDER_SOURCE_TYPE,
  WAREHOUSE_ISSUE_REQUEST_PROPOSAL_SOURCE,
  WAREHOUSE_MANUAL_PROPOSAL_SOURCE,
} from '@enterprise-platform/contracts-inventory';
import { InventoryError } from '../domain/inventory.error.js';
import { ApprovalEngine, type ApprovalSubjectRef } from './approval-engine.js';
import type { InventoryActor } from './inventory.application.js';
import type { InventoryStore } from './inventory-store.port.js';
import type { InventoryOrganizationPort } from './organization.port.js';
import type { ProcedureApprovalPort } from './procedure-approval.port.js';
import { proposalProgress, type LinkedPurchaseQuantities } from './material-proposal-progress.js';
import type { MaterialProposalStore, NewMaterialProposalLine } from './material-proposal-store.port.js';
import type { ProcedureInstanceReader, ProcedurePurchaseOrder } from './procedure-instance-reader.port.js';
import type { ProposalPurchaseSummary, PurchasingStore } from './purchasing-store.port.js';
import { orderedByMaterial, receivedByMaterial } from './purchase-receipt.service.js';
import { receiptProgress, receivedByMaterialOfOrder, tracksReceipts } from './purchase-order-receipt.js';
import type { StockDocumentStore } from './stock-document-store.port.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LINES = 200;
const QUANTITY_MAX = 999_999_999;
const NOT_FOUND = 'Không tìm thấy đề xuất vật tư.';
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
/** Hồ sơ mua đã đóng ở Quy trình: số đặt không còn tính vào đề xuất. */
const CLOSED_PROCEDURE_STATUSES = new Set(['cancelled', 'rejected', 'reversed']);

const invalid = (code: string, message: string) => new InventoryError(code, message, 400);

/** Thành phần cho duyệt đề xuất; thiếu thì đề xuất luôn vào thẳng Chờ xử lý (như trước khi có bước duyệt). */
export interface MaterialProposalApprovalDeps {
  /** Đọc cài đặt `proposal.approval`. */
  readonly inventory: Pick<InventoryStore, 'settings'>;
  readonly organization?: InventoryOrganizationPort;
  readonly procedures?: ProcedureApprovalPort;
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

/** Kiểm và chuẩn hoá các dòng đề xuất (dùng chung cho tạo mới và sửa). */
function normalizeProposalLines(rawLines: unknown): NewMaterialProposalLine[] {
  if (!Array.isArray(rawLines) || rawLines.length === 0) throw invalid('LINES_REQUIRED', 'Đề xuất vật tư phải có ít nhất một dòng.');
  if (rawLines.length > MAX_LINES) throw invalid('TOO_MANY_LINES', `Mỗi đề xuất tối đa ${MAX_LINES} dòng.`);
  return rawLines.map((raw: Record<string, unknown>, index) => {
    const materialCode = text(raw?.['materialCode'], 100);
    const quantity = Number(raw?.['quantity']);
    if (!materialCode) throw invalid('MATERIAL_REQUIRED', `Dòng ${index + 1}: thiếu mã vật tư.`);
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > QUANTITY_MAX) {
      throw invalid('INVALID_QUANTITY', `Dòng ${index + 1}: số lượng phải lớn hơn 0.`);
    }
    const neededOn = typeof raw?.['neededOn'] === 'string' && DATE_PATTERN.test(raw['neededOn'].trim()) ? raw['neededOn'].trim() : null;
    return {
      materialCode,
      warehouseCode: text(raw?.['warehouseCode'], 50),
      quantity: Math.round(quantity * 1000) / 1000,
      ...(neededOn ? { neededOn } : {}),
    };
  });
}

/**
 * Đề xuất vật tư (Kho). Bán hàng tạo qua API nội bộ khi đơn xác nhận mà tồn không đủ; thủ kho xem danh sách, đánh dấu
 * đã xử lý hoặc huỷ. Phiếu chỉ ghi nhu cầu, không giữ hay xuất hàng.
 *
 * Đọc: `inventory.read`. Xử lý, huỷ: quyền ghi phát sinh kho (`canWriteTransactions`, mặc định theo `canManage`).
 */
export class MaterialProposalService {
  /**
   * `procedures` và `documents` dùng để tính tiến độ mua và nhập từ hồ sơ mua đã gắn; thiếu thì đề xuất chỉ có phần ghi nhận.
   */
  constructor(
    private readonly store: MaterialProposalStore,
    private readonly procedures?: ProcedureInstanceReader,
    private readonly documents?: StockDocumentStore,
    /** Đơn mua nội bộ của Kho: tính số đã đặt và liệt kê đơn trên từng đề xuất; thiếu thì chỉ theo hồ sơ mua Quy trình. */
    private readonly purchasing?: PurchasingStore,
    approval?: MaterialProposalApprovalDeps,
  ) {
    this.engine = approval ? new ApprovalEngine(approval.inventory, approval.organization, approval.procedures) : undefined;
  }

  private readonly engine?: ApprovalEngine;

  /** Tạo phiếu từ phân hệ nguồn; gọi lại cùng khoá cùng nội dung trả phiếu cũ. */
  async createFromSource(actor: InventoryActor, request: InternalMaterialProposalRequest): Promise<MaterialProposal> {
    const idempotencyKey = text(request?.idempotencyKey, 200);
    if (!idempotencyKey) throw invalid('IDEMPOTENCY_KEY_REQUIRED', 'Thiếu khoá chống lặp.');
    const sourceType = text(request?.sourceType, 50);
    const sourceId = typeof request?.sourceId === 'string' ? request.sourceId.trim().toLowerCase() : '';
    if (!sourceType || !UUID_PATTERN.test(sourceId)) throw invalid('SOURCE_REQUIRED', 'Thiếu nguồn của đề xuất vật tư.');
    const lines = normalizeProposalLines(request?.lines);
    const sourceCode = text(request?.sourceCode, 100);
    const note = text(request?.note, 2000);
    const requestHash = createHash('sha256')
      .update(JSON.stringify({ sourceType, sourceId, sourceCode, note, lines }))
      .digest('hex');
    const createdBy = typeof request?.actorUserId === 'string' && UUID_PATTERN.test(request.actorUserId) ? request.actorUserId : null;
    const policy = this.engine ? await this.engine.policy(actor.tenantId, 'material-proposal') : undefined;
    const needsApproval = Boolean(policy && policy.mode !== 'NOT_APPLICABLE');
    const created = await this.store.create(actor.tenantId, {
      idempotencyKey,
      requestHash,
      sourceType,
      sourceId,
      sourceCode,
      note,
      createdBy,
      lines,
      initialStatus: needsApproval ? 'PENDING_APPROVAL' : 'OPEN',
    });
    if (policy?.mode === 'PROCEDURE' && created.status === 'PENDING_APPROVAL') {
      // Mở hồ sơ duyệt ngay. Quy trình lỗi thì đề xuất vẫn được ghi (Chờ duyệt, chưa có hồ sơ) để gửi lại sau.
      return (await this.tryStartProcedure(actor.tenantId, policy, created)) ?? created;
    }
    return created;
  }

  /**
   * Thủ kho tạo đề xuất vật tư: từ phiếu yêu cầu xuất đang thiếu hàng (`sourceId` là id phiếu), hoặc tự lập khi không có
   * phiếu. Dùng chung kiểm tra dòng với `createFromSource`. Gửi lại đúng nội dung của cùng phiếu trả đề xuất đã tạo;
   * đổi dòng thì tạo đề xuất mới (không bị 409 như phân hệ nguồn).
   */
  async createFromWarehouse(actor: InventoryActor, request: CreateWarehouseMaterialProposalRequest): Promise<MaterialProposal> {
    this.assertCanWrite(actor);
    const given = typeof request?.sourceId === 'string' ? request.sourceId.trim().toLowerCase() : '';
    if (given && !UUID_PATTERN.test(given)) throw invalid('SOURCE_REQUIRED', 'Mã phiếu yêu cầu xuất không hợp lệ.');
    const lines = Array.isArray(request?.lines) ? request.lines : [];
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(lines.map((line) => [line?.materialCode, line?.quantity, line?.warehouseCode ?? null, line?.neededOn ?? null])))
      .digest('hex')
      .slice(0, 32);
    const sourceId = given || randomUUID();
    return this.createFromSource(actor, {
      idempotencyKey: `warehouse:${sourceId}:${fingerprint}`,
      sourceType: given ? WAREHOUSE_ISSUE_REQUEST_PROPOSAL_SOURCE : WAREHOUSE_MANUAL_PROPOSAL_SOURCE,
      sourceId,
      sourceCode: request?.sourceCode,
      note: request?.note,
      actorUserId: actor.userId,
      lines,
    });
  }

  async list(actor: InventoryActor, query: MaterialProposalListQuery): Promise<MaterialProposal[]> {
    const status = MATERIAL_PROPOSAL_STATUSES.find((value) => value === query?.status);
    const awaitingMe = query?.awaitingMe === true || String(query?.awaitingMe) === 'true';
    await this.syncProcedure(actor.tenantId);
    const proposals = await this.store.list(actor.tenantId, { status: awaitingMe ? 'PENDING_APPROVAL' : status, search: text(query?.search, 100) ?? undefined });
    const decorated = await this.withApproval(actor, await this.withProgress(actor.tenantId, proposals));
    return awaitingMe ? decorated.filter((proposal) => proposal.approval?.canApprove || proposal.approval?.procedure?.actionable) : decorated;
  }

  // ------------------------------------------------------------------ Duyệt

  /** Gửi (lại) duyệt đề xuất Bị từ chối, hoặc đề xuất Chờ duyệt chưa có hồ sơ Quy trình. */
  async submit(actor: InventoryActor, id: string): Promise<MaterialProposal> {
    this.assertCanWrite(actor);
    const engine = this.requireEngine();
    const current = await this.getOrThrow(actor.tenantId, id);
    const policy = await engine.policy(actor.tenantId, 'material-proposal');
    let instance: { id: string; code: string | null } | undefined;
    if (policy.mode === 'PROCEDURE') {
      const round = (await this.store.approvalContexts(actor.tenantId, [id])).get(id)?.round ?? 1;
      instance = await this.startProcedure(actor.tenantId, policy, current, actor.userId, round);
    }
    const proposal = await this.store.submit(
      actor.tenantId,
      id,
      this.userId(actor),
      policy.mode === 'NOT_APPLICABLE' ? 'OPEN' : 'PENDING_APPROVAL',
      instance,
    );
    if (!proposal) throw this.notFound();
    return this.present(actor, proposal);
  }

  approve(actor: InventoryActor, id: string): Promise<MaterialProposal> {
    return this.decide(actor, id, 'APPROVED', null);
  }

  async reject(actor: InventoryActor, id: string, request: RejectPurchaseOrderRequest): Promise<MaterialProposal> {
    const note = text(request?.note, 2000);
    if (!note || note.length < 5) throw invalid('REJECT_NOTE_REQUIRED', 'Ghi lý do từ chối từ 5 ký tự trở lên.');
    return this.decide(actor, id, 'REJECTED', note);
  }

  /**
   * Sửa nội dung đề xuất (ghi chú, các dòng) khi đề xuất đang Bị từ chối, gồm cả trường hợp người gửi vừa thu hồi. Chỉ
   * người lập (hoặc người quản lý Kho) sửa, và chỉ đề xuất do Kho lập (tự lập hoặc từ phiếu yêu cầu xuất): đề xuất của
   * đơn bán lấy dòng theo đơn nên sửa ở đơn bán. Đề xuất Bị từ chối chưa gắn hồ sơ mua hay đơn mua nào.
   */
  async update(actor: InventoryActor, id: string, request: UpdateMaterialProposalRequest): Promise<MaterialProposal> {
    this.assertCanWrite(actor);
    const current = await this.getOrThrow(actor.tenantId, id);
    if (current.createdBy !== actor.userId && !actor.canManage) {
      throw new InventoryError('FORBIDDEN', 'Chỉ người lập đề xuất hoặc người quản lý Kho mới sửa được đề xuất.', 403);
    }
    if (current.sourceType !== WAREHOUSE_MANUAL_PROPOSAL_SOURCE && current.sourceType !== WAREHOUSE_ISSUE_REQUEST_PROPOSAL_SOURCE) {
      throw new InventoryError('PROPOSAL_NOT_EDITABLE', 'Đề xuất tạo từ đơn bán lấy dòng theo đơn, hãy sửa ở đơn bán.', 409);
    }
    if (current.status !== 'REJECTED') {
      throw new InventoryError('PROPOSAL_STATE', `Chỉ sửa được đề xuất Bị từ chối (hoặc vừa thu hồi); đề xuất ${current.code} đang ở trạng thái ${current.status}.`, 409);
    }
    const lines = normalizeProposalLines(request?.lines);
    const proposal = await this.store.update(actor.tenantId, id, { note: text(request?.note, 2000), lines });
    if (!proposal) throw this.notFound();
    return this.present(actor, proposal);
  }

  /** Người gửi (hoặc người quản lý Kho) thu hồi đề xuất đang Chờ duyệt; đề xuất về Bị từ chối để gửi lại. */
  async withdraw(actor: InventoryActor, id: string): Promise<MaterialProposal> {
    this.assertCanWrite(actor);
    const engine = this.requireEngine();
    const current = await this.getOrThrow(actor.tenantId, id);
    await this.syncProcedure(actor.tenantId);
    const context = (await this.store.approvalContexts(actor.tenantId, [id])).get(id);
    if (!engine.isOwner(actor, this.refOf(current), context) && !actor.canManage) {
      throw new InventoryError('FORBIDDEN', 'Chỉ người gửi đề xuất hoặc người quản lý Kho mới thu hồi được đề xuất đang chờ duyệt.', 403);
    }
    if (context?.procedureInstanceId) {
      await engine.cancelProcedure(actor.tenantId, context.procedureInstanceId, actor.userId, `Người gửi thu hồi đề xuất ${current.code}.`);
    }
    const proposal = await this.store.withdraw(actor.tenantId, id);
    if (!proposal) throw this.notFound();
    return this.present(actor, proposal);
  }

  /**
   * Đối soát các đề xuất đang duyệt theo Quy trình với Quy trình (Hoàn thành là Chờ xử lý, Từ chối là Bị từ chối). Gọi trước
   * mỗi lần đọc danh sách và trước khi tính nhu cầu cần mua; lỗi Quy trình thì bỏ qua, lần đọc sau đối soát lại.
   */
  async syncProcedure(tenantId: string): Promise<void> {
    if (!this.engine) return;
    const pending = await this.store.listPendingProcedure(tenantId);
    for (const outcome of await this.engine.reconcile(tenantId, pending)) {
      await this.store.applyProcedureOutcome(tenantId, outcome.id, outcome.instanceId, outcome.outcome).catch(() => null);
    }
  }

  private async decide(actor: InventoryActor, id: string, decision: 'APPROVED' | 'REJECTED', note: string | null): Promise<MaterialProposal> {
    if (!(actor.canApproveDocuments ?? actor.canManage)) {
      throw new InventoryError('FORBIDDEN', 'Bạn không có quyền duyệt đề xuất vật tư.', 403);
    }
    const engine = this.requireEngine();
    const current = await this.getOrThrow(actor.tenantId, id);
    await this.syncProcedure(actor.tenantId);
    const policy = await engine.policy(actor.tenantId, 'material-proposal');
    const context = (await this.store.approvalContexts(actor.tenantId, [id])).get(id);
    if (current.status === 'PENDING_APPROVAL' && (policy.mode === 'PROCEDURE' || context?.procedureInstanceId)) {
      throw new InventoryError('APPROVAL_VIA_PROCEDURE', 'Đề xuất này duyệt theo quy trình: người duyệt thực hiện ở Quy trình.', 409);
    }
    const held = await engine.heldPositions(actor, policy);
    const verdict = engine.evaluate(actor, 'material-proposal', this.refOf(current), context, policy, held);
    if ('reason' in verdict) {
      const state = current.status !== 'PENDING_APPROVAL';
      throw new InventoryError(state ? 'PROPOSAL_STATE' : 'APPROVER_NOT_ASSIGNED', verdict.reason, state ? 409 : 403);
    }
    const proposal = await this.store.decide(actor.tenantId, id, {
      userId: actor.userId,
      decision,
      note,
      slot: verdict.slot,
      completesOn: engine.completesOn(policy),
    });
    if (!proposal) throw this.notFound();
    return this.present(actor, proposal);
  }

  /** Mở hồ sơ Quy trình cho đề xuất; trả về `undefined` khi không mở được (đề xuất vẫn Chờ duyệt, gửi lại sau). */
  private async tryStartProcedure(
    tenantId: string,
    policy: Parameters<ApprovalEngine['startProcedure']>[1],
    proposal: MaterialProposal,
  ): Promise<MaterialProposal | undefined> {
    if (!proposal.createdBy) return undefined;
    try {
      const round = (await this.store.approvalContexts(tenantId, [proposal.id])).get(proposal.id)?.round ?? 1;
      const instance = await this.startProcedure(tenantId, policy, proposal, proposal.createdBy, round);
      return (await this.store.attachProcedure(tenantId, proposal.id, instance)) ?? undefined;
    } catch {
      return undefined;
    }
  }

  private startProcedure(
    tenantId: string,
    policy: Parameters<ApprovalEngine['startProcedure']>[1],
    proposal: MaterialProposal,
    initiatedBy: string,
    round: number,
  ): Promise<{ id: string; code: string | null }> {
    return this.requireEngine().startProcedure(tenantId, policy, {
      subject: 'material-proposal',
      sourceType: INVENTORY_PROCEDURE_SOURCE_TYPES['material-proposal'],
      sourceId: proposal.id,
      // Vòng duyệt nằm trong khoá chống lặp: gửi lại sau khi bị từ chối là hồ sơ mới.
      round,
      title: `Duyệt đề xuất vật tư ${proposal.code}${proposal.sourceCode ? ` (đơn bán ${proposal.sourceCode})` : ''}`,
      initiatedBy,
      summary: {
        title: `Đề xuất vật tư ${proposal.code}`,
        items: [
          ...(proposal.sourceCode ? [{ label: 'Đơn bán nguồn', value: proposal.sourceCode }] : []),
          ...proposal.lines.slice(0, 25).map((line, index) => ({
            label: `Vật tư ${index + 1}`,
            value: `${line.materialCode} - ${line.materialName}: cần ${line.quantity} ${line.unit}`.trim().slice(0, 1000),
          })),
        ],
        url: '/modules/inventory#stock/proposals',
        urlLabel: 'Mở đề xuất vật tư trong Kho',
      },
    });
  }

  private requireEngine(): ApprovalEngine {
    if (!this.engine) throw new InventoryError('APPROVAL_UNAVAILABLE', 'Chưa bật duyệt đề xuất vật tư.', 503);
    return this.engine;
  }

  private refOf(proposal: MaterialProposal): ApprovalSubjectRef {
    return { id: proposal.id, status: proposal.status, createdBy: proposal.createdBy };
  }

  private userId(actor: InventoryActor): string | null {
    return UUID_PATTERN.test(actor.userId) ? actor.userId : null;
  }

  private notFound(): InventoryError {
    return new InventoryError('PROPOSAL_NOT_FOUND', NOT_FOUND, 404);
  }

  private async getOrThrow(tenantId: string, id: string): Promise<MaterialProposal> {
    const proposal = UUID_PATTERN.test(String(id ?? '')) ? await this.store.get(tenantId, id) : null;
    if (!proposal) throw this.notFound();
    return proposal;
  }

  /** Điền tiến độ rồi tình trạng duyệt cho một đề xuất vừa đổi. */
  private async present(actor: InventoryActor, proposal: MaterialProposal): Promise<MaterialProposal> {
    return (await this.withApproval(actor, await this.withProgress(actor.tenantId, [proposal])))[0];
  }

  private async withApproval(actor: InventoryActor, proposals: MaterialProposal[]): Promise<MaterialProposal[]> {
    if (!this.engine || !proposals.length) return proposals;
    const contexts = await this.store.approvalContexts(actor.tenantId, proposals.map((proposal) => proposal.id));
    const states = await this.engine.states(actor, 'material-proposal', proposals.map((proposal) => this.refOf(proposal)), contexts);
    return proposals.map((proposal) => (states.has(proposal.id) ? { ...proposal, approval: states.get(proposal.id) } : proposal));
  }

  /** Gắn hồ sơ mua của Quy trình vào đề xuất để theo dõi phần đã mua và đã nhập. */
  async linkPurchase(actor: InventoryActor, id: string, request: LinkMaterialProposalPurchaseRequest): Promise<MaterialProposal> {
    this.assertCanWrite(actor);
    if (!UUID_PATTERN.test(String(id ?? ''))) throw new InventoryError('PROPOSAL_NOT_FOUND', NOT_FOUND, 404);
    const instanceId = typeof request?.instanceId === 'string' ? request.instanceId.trim().toLowerCase() : '';
    const orderCode = text(request?.orderCode, 150);
    if (!UUID_PATTERN.test(instanceId) || !orderCode) throw invalid('PURCHASE_REQUIRED', 'Thiếu hồ sơ mua cần gắn.');
    if (!this.procedures) throw new InventoryError('PROCEDURE_UNAVAILABLE', 'Chưa kết nối được với Quy trình để đọc hồ sơ mua.', 503);
    const proposal = await this.store.get(actor.tenantId, id);
    if (!proposal) throw new InventoryError('PROPOSAL_NOT_FOUND', NOT_FOUND, 404);
    const orders = await this.procedures.listPurchaseOrders(actor.tenantId);
    const order = orders.find((item) => item.orderCode === orderCode && item.instanceId?.toLowerCase() === instanceId);
    if (!order) throw new InventoryError('PURCHASE_ORDER_NOT_FOUND', `Không tìm thấy hồ sơ mua ${orderCode} ở Quy trình.`, 404);
    if (CLOSED_PROCEDURE_STATUSES.has(order.instanceStatus ?? '')) {
      throw new InventoryError('PROCEDURE_CLOSED', `Hồ sơ mua ${orderCode} đã đóng ở Quy trình nên không gắn được.`, 409);
    }
    const ordered = orderedByMaterial(order);
    if (!proposal.lines.some((line) => ordered.has(line.materialCode))) {
      throw new InventoryError('PURCHASE_NO_MATCH', `Hồ sơ mua ${orderCode} không có vật tư nào của đề xuất ${proposal.code}.`, 409);
    }
    const linked = await this.store.linkPurchase(actor.tenantId, id, instanceId, orderCode, UUID_PATTERN.test(actor.userId) ? actor.userId : null);
    if (!linked) throw new InventoryError('PROPOSAL_NOT_FOUND', NOT_FOUND, 404);
    return (await this.withProgress(actor.tenantId, [linked]))[0];
  }

  async unlinkPurchase(actor: InventoryActor, id: string, instanceId: string): Promise<MaterialProposal> {
    this.assertCanWrite(actor);
    if (!UUID_PATTERN.test(String(id ?? ''))) throw new InventoryError('PROPOSAL_NOT_FOUND', NOT_FOUND, 404);
    const unlinked = await this.store.unlinkPurchase(actor.tenantId, id, String(instanceId ?? '').toLowerCase());
    if (!unlinked) throw new InventoryError('PROPOSAL_NOT_FOUND', NOT_FOUND, 404);
    return (await this.withProgress(actor.tenantId, [unlinked]))[0];
  }

  /**
   * Hàng của hồ sơ mua vừa nhập kho: đề xuất nào đã nhập đủ thì tự đóng và phát `inventory.material-proposal.fulfilled`
   * để Bán hàng giữ thêm hàng cho đơn nguồn. Trả mã các đề xuất đã đóng.
   */
  async settleFulfilledByPurchase(tenantId: string, instanceId: string): Promise<string[]> {
    const open = await this.store.findOpenByPurchase(tenantId, instanceId.toLowerCase());
    if (!open.length) return [];
    const enriched = await this.withProgress(tenantId, open);
    const closed: string[] = [];
    for (const proposal of enriched) {
      if (proposal.progress?.stage !== 'RECEIVED') continue;
      const codes = proposal.purchases.map((purchase) => purchase.orderCode).join(', ');
      const settled = await this.store.settleFulfilled(tenantId, proposal.id, `Đã nhập đủ theo hồ sơ mua ${codes}`);
      if (settled) closed.push(settled.code);
    }
    return closed;
  }

  /**
   * Hàng của đơn mua Kho vừa nhập: đề xuất phục vụ đơn đã nhập đủ thì tự đóng và phát `inventory.material-proposal.fulfilled`
   * như đường hồ sơ mua. Trả mã các đề xuất đã đóng.
   */
  async settleFulfilledByOrder(tenantId: string, orderId: string): Promise<string[]> {
    if (!this.purchasing) return [];
    const closed: string[] = [];
    for (const proposalId of await this.purchasing.proposalIdsOfOrder(tenantId, orderId.toLowerCase())) {
      const proposal = await this.store.get(tenantId, proposalId);
      if (!proposal || proposal.status !== 'OPEN') continue;
      const [enriched] = await this.withProgress(tenantId, [proposal]);
      if (enriched?.progress?.stage !== 'RECEIVED') continue;
      const codes = (enriched.purchaseOrders ?? []).map((order) => order.code).join(', ');
      const settled = await this.store.settleFulfilled(tenantId, proposal.id, `Đã nhập đủ theo đơn mua ${codes}`);
      if (settled) closed.push(settled.code);
    }
    return closed;
  }

  async close(actor: InventoryActor, id: string, request: CloseMaterialProposalRequest): Promise<MaterialProposal> {
    return this.settle(actor, id, 'CLOSED', request);
  }

  async cancel(actor: InventoryActor, id: string, request: CloseMaterialProposalRequest): Promise<MaterialProposal> {
    return this.settle(actor, id, 'CANCELLED', request);
  }

  /** Đơn bán bị huỷ: huỷ các đề xuất còn Chờ xử lý của đơn. */
  cancelBySource(actor: InventoryActor, sourceType: string, sourceId: string, note?: string): Promise<number> {
    if (!UUID_PATTERN.test(String(sourceId ?? ''))) throw invalid('SOURCE_REQUIRED', 'Thiếu nguồn của đề xuất vật tư.');
    return this.store.cancelBySource(actor.tenantId, String(sourceType), String(sourceId).toLowerCase(), actor.userId, note ?? 'Chứng từ nguồn đã huỷ');
  }

  private async settle(
    actor: InventoryActor,
    id: string,
    to: Extract<MaterialProposalStatus, 'CLOSED' | 'CANCELLED'>,
    request: CloseMaterialProposalRequest,
  ): Promise<MaterialProposal> {
    this.assertCanWrite(actor);
    if (!UUID_PATTERN.test(String(id ?? ''))) throw new InventoryError('PROPOSAL_NOT_FOUND', NOT_FOUND, 404);
    if (to === 'CANCELLED' && this.engine) {
      // Huỷ đề xuất đang duyệt theo Quy trình: huỷ luôn hồ sơ duyệt (hồ sơ đã kết thúc thì bỏ qua, đối soát sẽ đồng bộ).
      const context = (await this.store.approvalContexts(actor.tenantId, [id])).get(id);
      const current = context?.procedureInstanceId ? await this.store.get(actor.tenantId, id) : null;
      if (context?.procedureInstanceId && current?.status === 'PENDING_APPROVAL') {
        await this.engine.cancelProcedure(actor.tenantId, context.procedureInstanceId, actor.userId, 'Đề xuất vật tư đã bị huỷ.').catch((error: unknown) => {
          if (error instanceof InventoryError && error.code === 'PROCEDURE_FINISHED') throw error;
        });
      }
    }
    const settled = await this.store.settle(actor.tenantId, id, to, UUID_PATTERN.test(actor.userId) ? actor.userId : null, text(request?.note, 2000));
    if (!settled) throw new InventoryError('PROPOSAL_NOT_FOUND', NOT_FOUND, 404);
    return settled;
  }

  /**
   * Số đã nhập theo mã vật tư của từng đề xuất, từ các đơn mua Kho đã duyệt. Số nhập của một dòng đơn chia cho các nguồn
   * đề xuất theo tỉ lệ số lượng nguồn trên số đặt của dòng. Không đọc được thì coi như chưa nhập (không làm hỏng danh sách).
   */
  private async nativeReceived(
    tenantId: string,
    summaries: ReadonlyMap<string, ProposalPurchaseSummary>,
  ): Promise<Map<string, Map<string, number>>> {
    const result = new Map<string, Map<string, number>>();
    if (!this.purchasing || !this.documents) return result;
    const orderIds = [
      ...new Set([...summaries.values()].flatMap((summary) => summary.orders.filter((order) => tracksReceipts(order.status as never)).map((order) => order.id))),
    ];
    if (!orderIds.length) return result;
    try {
      const documents: StockDocument[] = [];
      for (let start = 0; start < orderIds.length; start += 100) {
        documents.push(...(await this.documents.listBySources(tenantId, PURCHASE_ORDER_SOURCE_TYPE, orderIds.slice(start, start + 100))));
      }
      for (const orderId of orderIds) {
        const order = await this.purchasing.getOrder(tenantId, orderId);
        if (!order) continue;
        const own = documents.filter((document) => document.sourceId?.toLowerCase() === orderId.toLowerCase());
        const progress = receiptProgress(order.lines, receivedByMaterialOfOrder(own, orderId));
        for (const line of order.lines) {
          const got = progress.find((item) => item.id === line.id)?.received ?? 0;
          if (got <= 0 || line.quantity <= 0) continue;
          for (const source of line.sources) {
            const byMaterial = result.get(source.proposalId) ?? new Map<string, number>();
            byMaterial.set(line.materialCode, (byMaterial.get(line.materialCode) ?? 0) + (got * source.quantity) / line.quantity);
            result.set(source.proposalId, byMaterial);
          }
        }
      }
    } catch {
      return new Map();
    }
    return result;
  }

  private assertCanWrite(actor: InventoryActor): void {
    if (!(actor.canWriteTransactions ?? actor.canManage)) {
      throw new InventoryError('FORBIDDEN', 'Bạn không có quyền xử lý đề xuất vật tư.', 403);
    }
  }

  /**
   * Gắn tiến độ cho các đề xuất còn Chờ xử lý. Quy trình không trả lời được thì danh sách vẫn trả về, các đề xuất có hồ
   * sơ mua đánh dấu `progressUnavailable`.
   */
  private async withProgress(tenantId: string, proposals: readonly MaterialProposal[]): Promise<MaterialProposal[]> {
    const open = proposals.filter((proposal) => proposal.status === 'OPEN');
    const instanceIds = [...new Set(open.flatMap((proposal) => proposal.purchases.map((purchase) => purchase.instanceId.toLowerCase())))];
    let orders: readonly ProcedurePurchaseOrder[] = [];
    let documents: readonly StockDocument[] = [];
    let unavailable = false;
    if (instanceIds.length) {
      if (!this.procedures || !this.documents) {
        unavailable = true;
      } else {
        try {
          orders = await this.procedures.listPurchaseOrders(tenantId);
          const found: StockDocument[] = [];
          for (let start = 0; start < instanceIds.length; start += 100) {
            found.push(...(await this.documents.listBySources(tenantId, PROCEDURE_PURCHASE_SOURCE_TYPE, instanceIds.slice(start, start + 100))));
          }
          documents = found;
        } catch {
          unavailable = true;
        }
      }
    }
    let internal = new Map<string, ProposalPurchaseSummary>();
    if (this.purchasing && proposals.length) {
      try {
        internal = await this.purchasing.proposalSummaries(tenantId, proposals.map((proposal) => proposal.id));
      } catch {
        // Đơn mua nội bộ không đọc được: danh sách vẫn trả về, chỉ thiếu phần đơn mua.
      }
    }
    const nativeReceived = await this.nativeReceived(tenantId, internal);
    return proposals.map((base) => {
      const summary = internal.get(base.id);
      const proposal = summary ? { ...base, purchaseOrders: summary.orders } : base;
      if (proposal.status !== 'OPEN') return proposal;
      if (proposal.purchases.length && unavailable) return { ...proposal, progress: null, progressUnavailable: true };
      const linked: LinkedPurchaseQuantities[] = proposal.purchases.map((purchase) => {
        const instanceId = purchase.instanceId.toLowerCase();
        const order = orders.find((item) => item.instanceId?.toLowerCase() === instanceId && !CLOSED_PROCEDURE_STATUSES.has(item.instanceStatus ?? ''));
        const own = documents.filter((document) => document.sourceId?.toLowerCase() === instanceId);
        return {
          ordered: order ? new Map([...orderedByMaterial(order)].map(([code, value]) => [code, value.quantity])) : new Map(),
          received: receivedByMaterial(own, instanceId),
        };
      });
      if (summary) linked.push({ ordered: summary.orderedByMaterial, received: nativeReceived.get(base.id) ?? new Map() });
      return { ...proposal, progress: proposalProgress(proposal.lines, linked) };
    });
  }
}
