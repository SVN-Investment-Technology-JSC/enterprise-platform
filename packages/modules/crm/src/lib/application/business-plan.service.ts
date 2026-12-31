import {
  BUSINESS_PLAN_APPROVAL_REASON,
  BUSINESS_PLAN_DEVIATION_REASON,
  DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS,
  type BusinessPlanCostLine,
  type BusinessPlanDecisionRequest,
  type BusinessPlanDetail,
  type BusinessPlanDeviation,
  type BusinessPlanDeviationSettings,
  type BusinessPlanFigures,
  type BusinessPlanProcessSettings,
  type BusinessPlanReopenRequest,
  type BusinessPlanStatus,
  type BusinessPlanVersionRequest,
  type QuoteApprovalReason,
  type QuoteBusinessPlanGate,
  type QuoteVersion,
  type SaveBusinessPlanRequest,
} from '@enterprise-platform/contracts-crm';
import {
  assertPlanEditable,
  assertPlanSubmittable,
  computeBusinessPlan,
  normalizeDeviationSettings,
  normalizePlanLines,
  type PlanBasis,
} from '../domain/business-plan.js';
import { normalizeBusinessPlanProcessSettings, resolveBusinessPlanGate, type BusinessPlanGate } from '../domain/business-plan-process.js';
import { CrmConflictError, CrmForbiddenError, CrmNotFoundError, CrmValidationError } from '../domain/crm.error.js';
import { isUuid, optionalText } from '../domain/fields.js';
import { evaluatePlanApproval } from '../domain/quote-approval-policy.js';
import { isCostMissing } from '../domain/quote-version.js';
import type { BusinessPlanRecord, BusinessPlanStore, PlanAttachment, PlanLineRecord, PlanRoundLink } from './business-plan-store.port.js';
import { canViewQuoteCost, requireSalesManager, requireThresholdEditor } from './crm-access.js';
import type { CrmActor } from './crm-actor.js';
import type { CrmDataScopeService } from './data-scope.js';
import type { ApprovalLinks, EditableQuote, QuoteSettingsStore, QuoteStore } from './quote-store.port.js';

const QUOTE_NOT_FOUND = 'Không tìm thấy báo giá.';

/** Kết quả kiểm PAKD khi gửi duyệt báo giá: lý do thêm và PAKD cần đính vào hồ sơ. */
export interface PlanSubmissionCheck {
  readonly reasons: QuoteApprovalReason[];
  readonly attachment: PlanAttachment | null;
  /** Báo giá bắt buộc PAKD: PAKD đã duyệt của chính phiên bản, store kiểm lại khi ghi. */
  readonly approvedPlan?: { readonly planId: string; readonly expectedVersion: number };
}

/** Vòng duyệt đang xem của PAKD, cho khối "đang chờ ai" và tiến trình duyệt. */
export interface PlanApprovalState {
  readonly status: BusinessPlanStatus;
  readonly via: 'STANDALONE' | 'QUOTE' | null;
  readonly submittedBy: string | null;
  readonly link: PlanRoundLink | null;
}

/** Phần QuoteService dùng của PAKD (cổng hẹp để QuoteService không phụ thuộc cả service này). */
export interface QuoteBusinessPlans {
  /** PAKD của phiên bản đang xem, theo quyền của người xem; rỗng khi chưa lập. */
  detail(actor: CrmActor, quoteId: string, version: QuoteVersion): Promise<BusinessPlanDetail | null>;
  /**
   * Lý do cần duyệt do PAKD (đang soạn thì cần duyệt, lệch PAKD đã duyệt gần nhất thì buộc trình lại).
   * `forSubmit`: PAKD đang chờ duyệt hoặc bị từ chối thì 409 thay vì bỏ qua.
   */
  check(tenantId: string, quoteId: string, version: QuoteVersion, forSubmit: boolean): Promise<PlanSubmissionCheck>;
  /** Quy định PAKD áp cho phiên bản đang xem; `submittable`: phiên bản còn trình duyệt được (bản hiện tại, Nháp). */
  gate?(tenantId: string, quoteId: string, version: QuoteVersion, submittable: boolean): Promise<QuoteBusinessPlanGate>;
}

const basisOf = (version: QuoteVersion): PlanBasis => ({
  grossAmount: version.totals.grossAmount,
  quoteDiscountAmount: version.totals.discountAmount,
  revenue: version.totals.netAmount + version.totals.shippingAmount,
  goodsCost: version.totals.estCost,
  costMissing: !version.costHidden && version.lines.some(isCostMissing),
});

const costLinesOf = (lines: readonly { kind: BusinessPlanCostLine['kind']; amount: number }[]) =>
  lines.map((line) => ({ kind: line.kind, amount: line.amount }));

function versionNoOf(value: unknown): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) throw new CrmNotFoundError('Không tìm thấy phiên bản báo giá.');
  return number;
}

function planVersionOf(value: unknown): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new CrmValidationError('VERSION_REQUIRED', 'Thiếu số lần sửa của phương án kinh doanh; vui lòng tải lại.');
  }
  return number;
}

function requireWriter(actor: CrmActor): void {
  if (!actor.canWriteQuote) throw new CrmForbiddenError('Bạn không có quyền lập phương án kinh doanh.');
}

function requireApprover(actor: CrmActor): void {
  if (!actor.canApproveQuote) throw new CrmForbiddenError('Bạn không có quyền duyệt phương án kinh doanh.');
}

/**
 * Phương án kinh doanh (PAKD, GĐ D): lập, sửa, trình, duyệt, từ chối, và nối vào duyệt báo giá.
 *
 * - Mỗi phiên bản báo giá có tối đa một PAKD; lập và sửa khi phiên bản còn Nháp; trình duyệt thì khoá.
 * - Gửi duyệt báo giá kèm PAKD đang soạn thì PAKD đi cùng hồ sơ duyệt (trực tiếp và qua Quy trình), được duyệt
 *   hay bị từ chối cùng báo giá; có thể trình, duyệt PAKD riêng khi báo giá chưa gửi.
 * - Người trình không tự duyệt. Bị từ chối thì sửa lại (về đang soạn) rồi trình lại, mỗi lần trình là một vòng
 *   và lịch sử các vòng được giữ.
 * - PAKD trình riêng duyệt theo loại `BUSINESS_PLAN` (D3-30): trực tiếp trong CRM, hoặc qua Quy trình
 *   (`crm_business_plan`, kết quả áp từ sự kiện của Quy trình; đang chờ thì duyệt tay bị chặn 409).
 * - Công ty quy định ở `BusinessPlanProcessSettings`: không dùng, tuỳ chọn hay bắt buộc duyệt trước báo giá, loại chi phí.
 * - Quyền xem giá vốn, lợi nhuận (`crm.quote.cost.read`) kiểm ở đây; người không có chỉ thấy doanh thu.
 * - Báo giá ngoài phạm vi dữ liệu trả 404 như báo giá.
 */
export class BusinessPlanService implements QuoteBusinessPlans {
  constructor(
    private readonly plans: BusinessPlanStore,
    private readonly quotes: Pick<QuoteStore, 'loadForEdit'>,
    private readonly scopes: Pick<CrmDataScopeService, 'resolve'>,
    /** Cách duyệt loại `BUSINESS_PLAN` (D3-30); rỗng thì PAKD trình riêng luôn duyệt trực tiếp như phase 2. */
    private readonly settings?: Pick<QuoteSettingsStore, 'binding' | 'activeFlow'>,
    /** Tạo phiên Quy trình sau khi trình (PAKD trình riêng qua Quy trình). */
    private readonly links?: ApprovalLinks,
  ) {}

  async get(actor: CrmActor, quoteId: string, versionNo: unknown): Promise<BusinessPlanDetail | null> {
    const quote = await this.require(actor, quoteId, versionNoOf(versionNo));
    const plan = await this.plans.findByVersion(actor.tenantId, quoteId, quote.version.versionNo);
    return plan ? this.toDetail(actor, quote.version, plan) : null;
  }

  detail(actor: CrmActor, quoteId: string, version: QuoteVersion): Promise<BusinessPlanDetail | null> {
    return this.plans.findByVersion(actor.tenantId, quoteId, version.versionNo).then((plan) => (plan ? this.toDetail(actor, version, plan) : null));
  }

  /** Tạo PAKD (chưa có) hoặc sửa PAKD (đã có, cần `version`). */
  async save(actor: CrmActor, quoteId: string, versionNo: unknown, request: SaveBusinessPlanRequest): Promise<BusinessPlanDetail> {
    requireWriter(actor);
    // Nội dung PAKD là chi phí, giá vốn: người không xem được chúng nhận danh sách rỗng, nên lưu lại sẽ xoá mất dữ liệu thật.
    if (!canViewQuoteCost(actor)) {
      throw new CrmForbiddenError('Bạn không có quyền xem giá vốn, lợi nhuận nên không lập hay sửa được phương án kinh doanh.');
    }
    const quote = await this.require(actor, quoteId, versionNoOf(versionNo));
    const { costKinds } = await this.requireEnabled(actor.tenantId);
    const existing = await this.plans.findByVersion(actor.tenantId, quoteId, quote.version.versionNo);
    const note = optionalText(request?.note, 2000, 'ghi chú');
    if (!existing) {
      let lines: PlanLineRecord[] = [];
      let copiedNote: string | null = null;
      let kept = new Set<string>();
      if (request?.copyFromVersionNo !== undefined && request.copyFromVersionNo !== null) {
        const source = await this.plans.findByVersion(actor.tenantId, quoteId, versionNoOf(request.copyFromVersionNo));
        if (!source) throw new CrmNotFoundError('Phiên bản báo giá nguồn chưa có phương án kinh doanh để chép.');
        lines = source.lines.map((line) => ({ kind: line.kind, description: line.description, amount: line.amount }));
        copiedNote = source.note;
        kept = new Set(source.lines.map((line) => line.kind));
      }
      if (request?.lines !== undefined) lines = normalizePlanLines(request.lines, costKinds, kept);
      const figures = computeBusinessPlan(basisOf(quote.version), costLinesOf(lines), costKinds);
      await this.plans.create(actor.tenantId, { quoteId, quoteVersionId: quote.version.id, note: note ?? copiedNote, lines, figures }, actor.userId);
    } else {
      const expected = planVersionOf(request?.version);
      if (expected !== existing.version) throw this.stale();
      assertPlanEditable(existing.status);
      this.assertQuoteDraft(quote);
      const lines =
        request?.lines === undefined
          ? existing.lines.map(toRecord)
          : normalizePlanLines(request.lines, costKinds, new Set(existing.lines.map((line) => line.kind)));
      const figures = computeBusinessPlan(basisOf(quote.version), costLinesOf(lines), costKinds);
      await this.plans.update(
        actor.tenantId,
        existing.id,
        expected,
        { note: request?.note === undefined ? existing.note : note, lines, figures },
        actor.userId,
      );
    }
    return this.reload(actor, quoteId, quote);
  }

  async submit(actor: CrmActor, quoteId: string, versionNo: unknown, request: BusinessPlanVersionRequest): Promise<BusinessPlanDetail> {
    requireWriter(actor);
    const { quote, plan } = await this.requirePlan(actor, quoteId, versionNo);
    const expected = planVersionOf(request?.version);
    if (expected !== plan.version) throw this.stale();
    const { costKinds } = await this.requireEnabled(actor.tenantId);
    assertPlanSubmittable(plan.status);
    this.assertQuoteDraft(quote);
    const figures = computeBusinessPlan(basisOf(quote.version), costLinesOf(plan.lines), costKinds);
    // Luồng duyệt Hoạt động quyết định; chưa có thì theo cách duyệt đã gắn (D3-30), không gắn thì duyệt trực tiếp.
    // Qua Quy trình: cùng transaction tạo liên kết cho vòng mới.
    const definitionId = await this.approvalDefinition(actor.tenantId);
    const procedure = definitionId
      ? {
          definitionId,
          title: `Duyệt PAKD báo giá ${quote.head.code} v${quote.version.versionNo} - ${quote.head.customerName}`.slice(0, 255),
        }
      : null;
    const linkId = await this.plans.submit(actor.tenantId, plan.id, expected, figures, actor.userId, procedure);
    // Tạo phiên Quy trình ngay sau khi commit; lỗi đã ghi vào liên kết và worker thử lại.
    if (linkId && this.links) await this.links.start(actor.tenantId, linkId).catch(() => undefined);
    return this.reload(actor, quoteId, quote);
  }

  approve(actor: CrmActor, quoteId: string, versionNo: unknown, request: BusinessPlanDecisionRequest): Promise<BusinessPlanDetail> {
    return this.decide(actor, quoteId, versionNo, request, 'APPROVED');
  }

  reject(actor: CrmActor, quoteId: string, versionNo: unknown, request: BusinessPlanDecisionRequest): Promise<BusinessPlanDetail> {
    return this.decide(actor, quoteId, versionNo, request, 'REJECTED');
  }

  /** Lập lại PAKD đã duyệt khi báo giá còn Nháp: về đang soạn để sửa rồi trình lại (vòng mới). */
  async reopen(actor: CrmActor, quoteId: string, versionNo: unknown, request: BusinessPlanReopenRequest): Promise<BusinessPlanDetail> {
    requireWriter(actor);
    if (!canViewQuoteCost(actor)) {
      throw new CrmForbiddenError('Bạn không có quyền xem giá vốn, lợi nhuận nên không lập lại được phương án kinh doanh.');
    }
    const { quote, plan } = await this.requirePlan(actor, quoteId, versionNo);
    await this.requireEnabled(actor.tenantId);
    if (planVersionOf(request?.version) !== plan.version) throw this.stale();
    if (plan.status !== 'APPROVED') {
      throw new CrmConflictError('PLAN_NOT_APPROVED', 'Chỉ lập lại được phương án kinh doanh đã duyệt.');
    }
    this.assertQuoteDraft(quote);
    const reason = optionalText(request?.reason, 2000, 'lý do');
    if (!reason) throw new CrmValidationError('REASON_REQUIRED', 'Phải ghi lý do lập lại phương án kinh doanh.');
    await this.plans.reopen(actor.tenantId, plan.id, plan.version, reason, actor.userId);
    return this.reload(actor, quoteId, quote);
  }

  /** Vòng duyệt của PAKD; quyền xem kiểm ở nơi gọi (đọc báo giá trước). */
  async approvalState(tenantId: string, quoteId: string, versionNo: number): Promise<PlanApprovalState | null> {
    const plan = await this.plans.findByVersion(tenantId, quoteId, versionNo);
    if (!plan) return null;
    const link = (await this.plans.currentRoundLink(tenantId, plan.id)) ?? null;
    return { status: plan.status, via: plan.currentRoundVia, submittedBy: plan.submittedBy, link };
  }

  // -------------------------------------------------------------------------
  // Quy định của công ty về PAKD (Cấu hình → Quy trình bán hàng)
  // -------------------------------------------------------------------------

  processSettings(actor: CrmActor): Promise<BusinessPlanProcessSettings> {
    return this.plans.processSettings(actor.tenantId);
  }

  async saveProcessSettings(actor: CrmActor, request: unknown): Promise<BusinessPlanProcessSettings> {
    requireSalesManager(actor);
    const settings = normalizeBusinessPlanProcessSettings(request, await this.plans.processSettings(actor.tenantId));
    await this.plans.saveProcessSettings(actor.tenantId, settings, actor.userId);
    return this.plans.processSettings(actor.tenantId);
  }

  // -------------------------------------------------------------------------
  // Cấu hình so lệch (Cài đặt CRM)
  // -------------------------------------------------------------------------

  deviationSettings(actor: CrmActor): Promise<BusinessPlanDeviationSettings> {
    return this.plans.deviationSettings(actor.tenantId);
  }

  async saveDeviationSettings(actor: CrmActor, request: unknown): Promise<BusinessPlanDeviationSettings> {
    requireThresholdEditor(actor);
    const settings = normalizeDeviationSettings(request);
    await this.plans.saveDeviationSettings(actor.tenantId, settings, actor.userId);
    return this.plans.deviationSettings(actor.tenantId);
  }

  // -------------------------------------------------------------------------
  // Nối vào duyệt báo giá
  // -------------------------------------------------------------------------

  async check(tenantId: string, quoteId: string, version: QuoteVersion, forSubmit: boolean): Promise<PlanSubmissionCheck> {
    const evaluated = await this.evaluateGate(tenantId, quoteId, version, forSubmit);
    if (!evaluated) return { reasons: [], attachment: null };
    const { plan, current, reasons, gate } = evaluated;
    if (forSubmit && gate.blocker) throw new CrmConflictError(gate.blocker.code, gate.blocker.message);
    const attachment: PlanAttachment | null =
      gate.draftAttachable && plan?.status === 'DRAFT' && current
        ? { planId: plan.id, expectedVersion: plan.version, figures: current }
        : null;
    return {
      reasons: gate.draftAttachable ? reasons : reasons.filter((reason) => reason.code !== BUSINESS_PLAN_APPROVAL_REASON),
      attachment,
      ...(gate.required && plan?.status === 'APPROVED' ? { approvedPlan: { planId: plan.id, expectedVersion: plan.version } } : {}),
    };
  }

  async gate(tenantId: string, quoteId: string, version: QuoteVersion, submittable: boolean): Promise<QuoteBusinessPlanGate> {
    const process = await this.plans.processSettings(tenantId);
    const [evaluated, flow] = await Promise.all([
      this.evaluateGate(tenantId, quoteId, version, false, process),
      process.mode === 'OFF' ? undefined : this.settings?.activeFlow?.(tenantId, 'BUSINESS_PLAN'),
    ]);
    return {
      mode: process.mode,
      required: evaluated?.gate.required ?? false,
      blocker: submittable ? (evaluated?.gate.blocker?.message ?? null) : null,
      flowName: flow?.name ?? null,
      approvedVersionNo: evaluated?.approvedVersionNo ?? null,
    };
  }

  // -------------------------------------------------------------------------

  /**
   * PAKD nhìn từ lúc gửi duyệt báo giá; `null` khi công ty không dùng PAKD. Lệnh gửi (`strict`) ném lỗi khi không đọc được
   * cấu hình; màn xem thì coi như mặc định để báo giá cũ vẫn mở được.
   */
  private async evaluateGate(
    tenantId: string,
    quoteId: string,
    version: QuoteVersion,
    strict: boolean,
    known?: BusinessPlanProcessSettings,
  ): Promise<{ plan: BusinessPlanRecord | undefined; current: BusinessPlanFigures | null; reasons: QuoteApprovalReason[]; gate: BusinessPlanGate; approvedVersionNo: number | null } | null> {
    const process =
      known ??
      (await this.plans.processSettings(tenantId).catch((error: unknown) => {
        if (strict) throw error;
        return DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS;
      }));
    if (process.mode === 'OFF') return null;
    const [plan, earlierApproved, settings] = await Promise.all([
      this.plans.findByVersion(tenantId, quoteId, version.versionNo),
      this.plans.latestApproved(tenantId, quoteId, version.versionNo),
      this.plans.deviationSettings(tenantId),
    ]);
    // PAKD của chính phiên bản này đã duyệt (trình riêng) là mốc mới nhất: sửa báo giá sau đó vẫn phải so lệch với nó.
    const baseline = plan?.status === 'APPROVED' ? plan : earlierApproved;
    // Phiên bản chưa có PAKD riêng thì giữ chi phí của PAKD đã duyệt gần nhất để so cho công bằng.
    const lines = plan ? plan.lines : (baseline?.lines ?? []);
    const current = plan || baseline ? computeBusinessPlan(basisOf(version), costLinesOf(lines), process.costKinds) : null;
    const { reasons } = evaluatePlanApproval({
      plan: plan ?? null,
      current,
      baseline: baseline ? baseline.figures : null,
      settings,
    });
    // PAKD đang soạn không được đi kèm báo giá khi công ty có luồng duyệt riêng cho PAKD (nếu không sẽ lách luồng đó).
    const ownFlow =
      plan?.status === 'DRAFT'
        ? await this.settings?.activeFlow?.(tenantId, 'BUSINESS_PLAN')?.catch((error: unknown) => {
            if (strict) throw error;
            return undefined;
          })
        : undefined;
    const gate = resolveBusinessPlanGate({
      settings: process,
      quoteTypeId: version.form.quoteTypeId,
      amountBeforeVat: version.totals.netAmount + version.totals.shippingAmount,
      planStatus: plan?.status ?? null,
      hasApprovedBaseline: !!baseline,
      deviationExceeded: reasons.some((reason) => reason.code === BUSINESS_PLAN_DEVIATION_REASON),
      hasOwnFlow: !!ownFlow,
    });
    return { plan, current, reasons, gate, approvedVersionNo: baseline?.quoteVersionNo ?? null };
  }

  private async approvalDefinition(tenantId: string): Promise<string | null> {
    if (!this.settings || !this.links) return null;
    const flow = await this.settings.activeFlow?.(tenantId, 'BUSINESS_PLAN');
    if (flow) return flow.definitionId;
    const binding = await this.settings.binding(tenantId, 'BUSINESS_PLAN');
    return binding.mode === 'PROCEDURE' ? binding.procedureDefinitionId : null;
  }

  private async requireEnabled(tenantId: string): Promise<BusinessPlanProcessSettings> {
    const process = await this.plans.processSettings(tenantId);
    if (process.mode === 'OFF') {
      throw new CrmConflictError('PLAN_DISABLED', 'Công ty đang không dùng phương án kinh doanh (Cấu hình → Quy trình bán hàng).');
    }
    return process;
  }

  // -------------------------------------------------------------------------

  private async decide(
    actor: CrmActor,
    quoteId: string,
    versionNo: unknown,
    request: BusinessPlanDecisionRequest,
    decision: 'APPROVED' | 'REJECTED',
  ): Promise<BusinessPlanDetail> {
    requireApprover(actor);
    const { quote, plan } = await this.requirePlan(actor, quoteId, versionNo);
    const expected = planVersionOf(request?.version);
    if (expected !== plan.version) throw this.stale();
    if (plan.status !== 'PENDING') {
      throw new CrmConflictError('PLAN_NOT_PENDING', 'Phương án kinh doanh không ở trạng thái chờ duyệt.');
    }
    if (plan.currentRoundVia === 'QUOTE') {
      throw new CrmConflictError('PLAN_IN_QUOTE_APPROVAL', 'Phương án kinh doanh đang được duyệt cùng báo giá; vui lòng duyệt ở báo giá.');
    }
    if (plan.submittedBy === actor.userId) {
      throw new CrmForbiddenError('Không được tự duyệt phương án kinh doanh do mình trình.');
    }
    // Đang duyệt qua Quy trình: kết quả đến từ Quy trình. Chỉ duyệt tay khi Quy trình không tạo được phiên.
    const link = await this.plans.currentRoundLink(actor.tenantId, plan.id);
    if (link && !(link.status === 'FAILED' && !link.instanceId) && link.status !== 'CLOSED') {
      throw new CrmConflictError(
        'PLAN_IN_PROCEDURE',
        'Phương án kinh doanh đang được duyệt qua Quy trình; vui lòng thao tác trên hồ sơ Quy trình.',
      );
    }
    const reason = optionalText(request?.reason, 2000, 'lý do');
    if (decision === 'REJECTED' && !reason) throw new CrmValidationError('REASON_REQUIRED', 'Phải ghi lý do từ chối.');
    await this.plans.decide(actor.tenantId, plan.id, expected, decision, reason, actor.userId);
    return this.reload(actor, quoteId, quote);
  }

  private stale(): CrmConflictError {
    return new CrmConflictError('STALE_VERSION', 'Phương án kinh doanh vừa được người khác cập nhật. Vui lòng tải lại rồi thao tác lại.');
  }

  private assertQuoteDraft(quote: EditableQuote): void {
    if (quote.version.status !== 'DRAFT') {
      throw new CrmConflictError(
        'QUOTE_NOT_DRAFT',
        'Chỉ lập, sửa và trình phương án kinh doanh khi phiên bản báo giá còn ở Nháp. Hãy sửa báo giá để tạo phiên bản mới rồi chép phương án sang.',
      );
    }
  }

  private async require(actor: CrmActor, quoteId: string, versionNo: number): Promise<EditableQuote> {
    if (!isUuid(quoteId)) throw new CrmNotFoundError(QUOTE_NOT_FOUND);
    const scope = await this.scopes.resolve(actor);
    const quote = await this.quotes.loadForEdit(actor.tenantId, scope, quoteId, versionNo);
    if (!quote) throw new CrmNotFoundError('Không tìm thấy phiên bản báo giá.');
    return quote;
  }

  private async requirePlan(actor: CrmActor, quoteId: string, versionNo: unknown): Promise<{ quote: EditableQuote; plan: BusinessPlanRecord }> {
    const quote = await this.require(actor, quoteId, versionNoOf(versionNo));
    const plan = await this.plans.findByVersion(actor.tenantId, quoteId, quote.version.versionNo);
    if (!plan) throw new CrmNotFoundError('Phiên bản báo giá này chưa có phương án kinh doanh.');
    return { quote, plan };
  }

  private async reload(actor: CrmActor, quoteId: string, quote: EditableQuote): Promise<BusinessPlanDetail> {
    const plan = await this.plans.findByVersion(actor.tenantId, quoteId, quote.version.versionNo);
    if (!plan) throw new CrmNotFoundError('Không tìm thấy phương án kinh doanh.');
    // Số liệu sau khi ghi: lấy lại báo giá để phản ánh đúng phiên bản hiện có.
    return this.toDetail(actor, quote.version, plan);
  }

  private async toDetail(actor: CrmActor, version: QuoteVersion, plan: BusinessPlanRecord): Promise<BusinessPlanDetail> {
    const costVisible = canViewQuoteCost(actor);
    const { mode, costKinds } = await this.plans.processSettings(actor.tenantId);
    const open = mode !== 'OFF' && version.status === 'DRAFT';
    const editable = open && (plan.status === 'DRAFT' || plan.status === 'REJECTED');
    // Đang soạn thì số liệu theo báo giá hiện tại; đã trình hoặc duyệt thì dùng bản chụp lúc trình.
    // Đang tắt PAKD thì bản đang soạn vẫn xem theo báo giá hiện tại (chỉ là không sửa được).
    const live = version.status === 'DRAFT' && (plan.status === 'DRAFT' || plan.status === 'REJECTED');
    const figures: BusinessPlanFigures = live ? computeBusinessPlan(basisOf(version), costLinesOf(plan.lines), costKinds) : plan.figures;
    const [rounds, baseline, settings] = await Promise.all([
      this.plans.listRounds(actor.tenantId, plan.quoteId),
      costVisible ? this.plans.latestApproved(actor.tenantId, plan.quoteId, plan.quoteVersionNo) : Promise.resolve(undefined),
      this.plans.deviationSettings(actor.tenantId),
    ]);
    let deviation: BusinessPlanDeviation | null = null;
    if (baseline) {
      const result = evaluatePlanApproval({ plan: null, current: figures, baseline: baseline.figures, settings }).result;
      if (result) {
        deviation = {
          baselinePlanId: baseline.id,
          baselineVersionNo: baseline.quoteVersionNo,
          mode: settings.mode,
          thresholdPercent: settings.thresholdPercent,
          deviationPercent: result.deviationPercent,
          exceeded: result.exceeded,
        };
      }
    }
    return {
      id: plan.id,
      quoteId: plan.quoteId,
      quoteVersionId: plan.quoteVersionId,
      quoteVersionNo: plan.quoteVersionNo,
      status: plan.status,
      version: plan.version,
      note: plan.note,
      costVisible,
      figures: costVisible ? figures : null,
      visibleFigures: {
        grossAmount: figures.grossAmount,
        revenue: figures.revenue,
        discountAmount: figures.discountAmount,
        discountPercent: figures.discountPercent,
      },
      lines: costVisible ? plan.lines : [],
      currentRoundNo: plan.currentRoundNo,
      submittedAt: plan.submittedAt,
      submittedBy: plan.submittedBy,
      decidedAt: plan.decidedAt,
      decidedBy: plan.decidedBy,
      decisionReason: plan.decisionReason,
      rounds: rounds.map((round) => ({ ...round, figures: costVisible ? round.figures : null })),
      editable,
      reopenable: open && plan.status === 'APPROVED' && actor.canWriteQuote && costVisible,
      deviation,
      createdAt: plan.createdAt,
      updatedAt: plan.updatedAt,
    };
  }
}

const toRecord = (line: BusinessPlanCostLine): PlanLineRecord => ({ kind: line.kind, description: line.description, amount: line.amount });
