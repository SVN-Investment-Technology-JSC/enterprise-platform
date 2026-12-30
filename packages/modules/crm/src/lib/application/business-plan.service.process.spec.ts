import {
  BUSINESS_PLAN_APPROVAL_REASON,
  CRM_NO_CAPABILITIES,
  DEFAULT_BUSINESS_PLAN_DEVIATION_SETTINGS,
  DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS,
  type BusinessPlanProcessSettings,
  type BusinessPlanStatus,
  type QuoteVersion,
} from '@enterprise-platform/contracts-crm';
import type { BusinessPlanRecord } from './business-plan-store.port.js';
import { BusinessPlanService } from './business-plan.service.js';
import type { CrmActor } from './crm-actor.js';

const QUOTE_ID = '40000000-0000-4000-8000-000000000001';
const TYPE_ID = '50000000-0000-4000-8000-000000000001';
const OTHER_TYPE_ID = '50000000-0000-4000-8000-000000000002';
const actor = (extra: Partial<CrmActor> = {}): CrmActor => ({
  ...CRM_NO_CAPABILITIES,
  tenantId: 't1',
  userId: 'u1',
  displayName: 'U1',
  canWriteQuote: true,
  canViewQuoteCost: true,
  ...extra,
});

const version = {
  id: 'v1',
  versionNo: 1,
  status: 'DRAFT',
  lines: [],
  form: { quoteTypeId: TYPE_ID },
  totals: { grossAmount: 1000, discountAmount: 0, netAmount: 1000, shippingAmount: 0, estCost: 600 },
} as unknown as QuoteVersion;

const figures = {
  grossAmount: 1000,
  revenue: 1000,
  goodsCost: 600,
  discountAmount: 0,
  extraCostTotal: 0,
  totalCost: 600,
  profit: 400,
  marginPercent: 40,
  discountPercent: 0,
};

const record = (status: BusinessPlanStatus) =>
  ({ id: 'p1', quoteId: QUOTE_ID, quoteVersionNo: 1, status, version: 3, lines: [], figures, currentRoundVia: null }) as unknown as BusinessPlanRecord;

interface Options {
  settings?: Partial<BusinessPlanProcessSettings> | Error;
  plan?: BusinessPlanStatus | null;
  /** Luồng duyệt PAKD Hoạt động. */
  flow?: boolean;
  binding?: string;
}

function setup(options: Options = {}) {
  const plan = options.plan ? record(options.plan) : undefined;
  const plans = {
    processSettings: jest.fn(async () => {
      if (options.settings instanceof Error) throw options.settings;
      return { ...DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS, ...options.settings };
    }),
    saveProcessSettings: jest.fn(),
    findByVersion: jest.fn(async () => plan),
    latestApproved: jest.fn(async () => undefined),
    listRounds: jest.fn(async () => []),
    deviationSettings: jest.fn(async () => DEFAULT_BUSINESS_PLAN_DEVIATION_SETTINGS),
    submit: jest.fn(async () => 'link-1'),
    create: jest.fn(),
    update: jest.fn(),
    reopen: jest.fn(),
  };
  const settings = {
    activeFlow: jest.fn(async () => (options.flow ? { flowId: 'f1', name: 'Duyệt PAKD', definitionId: 'def-flow', showDiagram: true } : undefined)),
    binding: jest.fn(async () => ({ mode: options.binding ? 'PROCEDURE' : 'DIRECT', procedureDefinitionId: options.binding ?? null })),
  };
  const links = { start: jest.fn(async () => undefined) };
  const quotes = { loadForEdit: jest.fn(async () => ({ head: { code: 'BG1', customerName: 'KH' }, version })) };
  const service = new BusinessPlanService(
    plans as never,
    quotes as never,
    { resolve: async () => ({ kind: 'all' as const }) },
    settings as never,
    links as never,
  );
  return { service, plans, links };
}

describe('BusinessPlanService: quy định của công ty', () => {
  it('chưa cấu hình: PAKD đang soạn đi kèm báo giá như trước', async () => {
    const { service } = setup({ plan: 'DRAFT' });
    const check = await service.check('t1', QUOTE_ID, version, true);
    expect(check.reasons.map((reason) => reason.code)).toEqual([BUSINESS_PLAN_APPROVAL_REASON]);
    expect(check.attachment).toMatchObject({ planId: 'p1', expectedVersion: 3 });
    expect(check.approvedPlan).toBeUndefined();
  });

  it('bắt buộc: chưa có PAKD thì gửi duyệt 409, xem thì không ném; đã duyệt thì qua và ghim bản đã duyệt', async () => {
    const required = { mode: 'REQUIRED' as const };
    await expect(setup({ settings: required }).service.check('t1', QUOTE_ID, version, true)).rejects.toMatchObject({ statusCode: 409, code: 'PLAN_REQUIRED' });
    await expect(setup({ settings: required }).service.check('t1', QUOTE_ID, version, false)).resolves.toMatchObject({ attachment: null });
    await expect(setup({ settings: required, plan: 'APPROVED' }).service.check('t1', QUOTE_ID, version, true)).resolves.toMatchObject({
      reasons: [],
      approvedPlan: { planId: 'p1', expectedVersion: 3 },
    });
  });

  it('bắt buộc theo loại báo giá: đọc đúng loại đang chọn trên phiên bản', async () => {
    const only = (id: string) => setup({ settings: { mode: 'REQUIRED', requiredQuoteTypeIds: [id] } }).service;
    await expect(only(TYPE_ID).check('t1', QUOTE_ID, version, true)).rejects.toMatchObject({ code: 'PLAN_REQUIRED' });
    await expect(only(OTHER_TYPE_ID).check('t1', QUOTE_ID, version, true)).resolves.toMatchObject({ reasons: [] });
  });

  it('gate: câu vướng không kèm số giá vốn, có tên luồng, chỉ chặn phiên bản còn gửi được', async () => {
    const { service } = setup({ settings: { mode: 'REQUIRED' }, flow: true });
    const gate = await service.gate('t1', QUOTE_ID, version, true);
    expect(gate).toMatchObject({ mode: 'REQUIRED', required: true, flowName: 'Duyệt PAKD' });
    expect(gate.blocker).not.toMatch(/\d/);
    expect((await service.gate('t1', QUOTE_ID, version, false)).blocker).toBeNull();
  });

  it('gate: cho biết PAKD đã duyệt đang áp dụng nằm ở phiên bản nào', async () => {
    const own = setup({ settings: { mode: 'REQUIRED' }, plan: 'APPROVED' });
    expect((await own.service.gate('t1', QUOTE_ID, version, true)).approvedVersionNo).toBe(1);
    const later = setup({ settings: { mode: 'REQUIRED' } });
    expect((await later.service.gate('t1', QUOTE_ID, version, true)).approvedVersionNo).toBeNull();
    later.plans.latestApproved.mockResolvedValue(record('APPROVED') as never);
    expect((await later.service.gate('t1', QUOTE_ID, { ...version, versionNo: 2 }, false)).approvedVersionNo).toBe(1);
  });

  it('có luồng riêng: PAKD đang soạn không đi kèm báo giá', async () => {
    const { service } = setup({ plan: 'DRAFT', flow: true });
    await expect(service.check('t1', QUOTE_ID, version, true)).rejects.toMatchObject({ code: 'PLAN_OWN_FLOW' });
    await expect(service.check('t1', QUOTE_ID, version, false)).resolves.toMatchObject({ reasons: [], attachment: null });
  });

  it('không đọc được cấu hình: gửi duyệt ném lỗi, xem thì coi như mặc định', async () => {
    const { service } = setup({ settings: new Error('db'), plan: 'DRAFT' });
    await expect(service.check('t1', QUOTE_ID, version, true)).rejects.toThrow('db');
    await expect(service.check('t1', QUOTE_ID, version, false)).resolves.toMatchObject({ attachment: { planId: 'p1' } });
  });

  it('không dùng: không lý do, không chặn, không tạo hay trình được; bản cũ vẫn xem được', async () => {
    const { service, plans } = setup({ settings: { mode: 'OFF' }, plan: 'DRAFT' });
    await expect(service.check('t1', QUOTE_ID, version, true)).resolves.toEqual({ reasons: [], attachment: null });
    await expect(service.save(actor(), QUOTE_ID, 1, { version: 3 })).rejects.toMatchObject({ code: 'PLAN_DISABLED' });
    await expect(service.submit(actor(), QUOTE_ID, 1, { version: 3 })).rejects.toMatchObject({ code: 'PLAN_DISABLED' });
    await expect(service.get(actor(), QUOTE_ID, 1)).resolves.toMatchObject({ editable: false, reopenable: false });
    expect(plans.update).not.toHaveBeenCalled();
    expect(plans.submit).not.toHaveBeenCalled();
  });

  it('trình: luồng Hoạt động trước, rồi cách duyệt đã gắn, không có thì duyệt trực tiếp', async () => {
    for (const [options, definitionId] of [
      [{ flow: true, binding: 'def-old' }, 'def-flow'],
      [{ binding: 'def-old' }, 'def-old'],
      [{}, null],
    ] as const) {
      const { service, plans } = setup({ ...options, plan: 'DRAFT' });
      await service.submit(actor(), QUOTE_ID, 1, { version: 3 });
      expect(plans.submit).toHaveBeenCalledWith('t1', 'p1', 3, expect.anything(), 'u1', definitionId ? expect.objectContaining({ definitionId }) : null);
    }
  });

  it('lập lại: cần quyền, đúng version, đã duyệt, có lý do', async () => {
    const { service, plans } = setup({ plan: 'APPROVED' });
    await expect(service.reopen(actor({ canViewQuoteCost: false }), QUOTE_ID, 1, { version: 3, reason: 'x' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.reopen(actor({ canWriteQuote: false }), QUOTE_ID, 1, { version: 3, reason: 'x' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.reopen(actor(), QUOTE_ID, 1, { version: 2, reason: 'x' })).rejects.toMatchObject({ code: 'STALE_VERSION' });
    await expect(service.reopen(actor(), QUOTE_ID, 1, { version: 3, reason: ' ' })).rejects.toMatchObject({ code: 'REASON_REQUIRED' });
    expect(plans.reopen).not.toHaveBeenCalled();
    await expect(service.reopen(actor(), QUOTE_ID, 1, { version: 3, reason: 'Đổi thầu phụ' })).resolves.toMatchObject({ reopenable: true });
    expect(plans.reopen).toHaveBeenCalledWith('t1', 'p1', 3, 'Đổi thầu phụ', 'u1');
    await expect(setup({ plan: 'DRAFT' }).service.reopen(actor(), QUOTE_ID, 1, { version: 3, reason: 'x' })).rejects.toMatchObject({
      code: 'PLAN_NOT_APPROVED',
    });
  });

  it('cấu hình: chỉ quản trị bán hàng sửa được', async () => {
    const { service, plans } = setup();
    await expect(service.saveProcessSettings(actor(), DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS)).rejects.toMatchObject({ statusCode: 403 });
    await service.saveProcessSettings(actor({ canManage: true }), { ...DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS, mode: 'OFF' });
    expect(plans.saveProcessSettings).toHaveBeenCalledWith('t1', expect.objectContaining({ mode: 'OFF' }), 'u1');
  });
});
