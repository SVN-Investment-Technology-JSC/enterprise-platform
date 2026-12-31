import type { ContractStepProgress, CrmHistoryEntry, ObjectApprovalInfo } from '@enterprise-platform/contracts-crm';
import type { StepItem } from '../ui';
import { contractSteps, creditFlow, daysUntil, deliveryProgress, deliverySteps, historyFlow, historyTone, orderSteps } from './fulfillment-steps';

const entry = (patch: Partial<CrmHistoryEntry>): CrmHistoryEntry => ({
  id: patch.id ?? `h-${patch.at}`,
  at: '2026-11-01T02:00:00Z',
  action: 'confirm',
  fromStatus: null,
  toStatus: null,
  actorId: null,
  reason: null,
  ...patch,
});

const states = (steps: { id: string; state: string }[]) => steps.map((step) => `${step.id}:${step.state}`);

describe('các bước đơn bán', () => {
  it('đơn đã xác nhận: Nháp xong, Đã xác nhận đang ở, còn lại chưa tới', () => {
    expect(states(orderSteps({ status: 'CONFIRMED', history: [] }))).toEqual([
      'DRAFT:done',
      'CONFIRMED:current',
      'DELIVERING:pending',
      'DELIVERED:pending',
      'DONE:pending',
    ]);
  });

  it('đơn có yêu cầu duyệt hạn mức thì thêm bước Duyệt hạn mức, ghi trạng thái duyệt', () => {
    const steps = orderSteps({ status: 'CREDIT_PENDING', history: [], creditRequest: { status: 'PENDING' } });
    expect(states(steps).slice(0, 3)).toEqual(['DRAFT:done', 'CREDIT_PENDING:current', 'CONFIRMED:pending']);
    expect(steps[1].sub).toBe('Chờ duyệt');
  });

  it('đã yêu cầu xuất mà Kho chưa xuất gì: bước Đang giao ghi "Chờ kho xuất"', () => {
    expect(orderSteps({ status: 'DELIVERING', history: [] }).find((step) => step.id === 'DELIVERING')).toMatchObject({ label: 'Đang giao', sub: 'Chờ kho xuất' });
    expect(orderSteps({ status: 'DELIVERING', history: [], anyDelivered: true }).find((step) => step.id === 'DELIVERING')?.sub).toBeUndefined();
  });

  it('giao một phần vẫn ở bước Đang giao, ghi chú "Đã giao một phần"; Hoàn tất thì mọi bước xong', () => {
    const partial = orderSteps({ status: 'PARTIAL', history: [] });
    expect(partial.find((step) => step.id === 'DELIVERING')).toMatchObject({ state: 'current', sub: 'Đã giao một phần' });
    expect(orderSteps({ status: 'DONE', history: [] }).every((step) => step.state === 'done')).toBe(true);
  });

  it('đơn huỷ sau khi xác nhận: bước đã qua xong, bước đỏ Đã huỷ, bước sau bỏ qua', () => {
    const history = [
      entry({ at: '2026-11-01T02:00:00Z', action: 'confirm', fromStatus: 'DRAFT', toStatus: 'CONFIRMED' }),
      entry({ at: '2026-11-03T02:00:00Z', action: 'cancel', fromStatus: 'CONFIRMED', toStatus: 'CANCELLED' }),
    ];
    expect(states(orderSteps({ status: 'CANCELLED', history }))).toEqual([
      'DRAFT:done',
      'CONFIRMED:done',
      'CANCELLED:rejected',
      'DELIVERING:skipped',
      'DELIVERED:skipped',
      'DONE:skipped',
    ]);
  });
});

describe('các bước hợp đồng', () => {
  it('hợp đồng hết hạn: bước cuối ghi Hết hạn', () => {
    const steps = contractSteps({ status: 'EXPIRED', history: [] });
    expect(states(steps)).toEqual(['DRAFT:done', 'ACTIVE:done', 'ENDED:current', 'LIQUIDATED:pending']);
    expect(steps[2].label).toBe('Hết hạn');
  });

  it('thanh lý thì mọi bước xong; huỷ khi còn Nháp thì chỉ Nháp xong', () => {
    expect(contractSteps({ status: 'LIQUIDATED', history: [] }).every((step) => step.state === 'done')).toBe(true);
    const history = [entry({ action: 'cancel', fromStatus: 'DRAFT', toStatus: 'CANCELLED' })];
    expect(states(contractSteps({ status: 'CANCELLED', history }))).toEqual(['DRAFT:done', 'CANCELLED:rejected', 'ACTIVE:skipped', 'ENDED:skipped', 'LIQUIDATED:skipped']);
  });
});

describe('đợt giao', () => {
  const base = { plannedDate: '2026-11-20', requestedAt: null, issuedAt: null };
  it('các bước theo trạng thái đợt', () => {
    expect(states(deliverySteps({ ...base, status: 'PLANNED' }))).toEqual(['PLANNED:current', 'REQUESTED:pending', 'ISSUED:pending']);
    expect(states(deliverySteps({ ...base, status: 'ISSUED' }))).toEqual(['PLANNED:done', 'REQUESTED:done', 'ISSUED:done']);
    expect(states(deliverySteps({ ...base, status: 'CANCELLED' }))).toEqual(['PLANNED:done', 'CANCELLED:rejected']);
    expect(deliverySteps({ ...base, status: 'PLANNED' })[0].sub).toBe('20/11/2026');
  });

  it('nhãn thống nhất: Kế hoạch → Chờ kho xuất (kèm mã chứng từ) → Đã xuất kho; đảo là Đã đảo', () => {
    const requested = deliverySteps({ ...base, status: 'REQUESTED', requestedAt: '2026-11-18T03:00:00Z', issueDocumentCode: 'PX001' });
    expect(requested.map((step) => step.label)).toEqual(['Kế hoạch', 'Chờ kho xuất', 'Đã xuất kho']);
    expect(requested[1]).toMatchObject({ state: 'current', sub: '18/11/2026 · PX001' });
    expect(deliverySteps({ ...base, status: 'REVERSED' }).at(-1)).toMatchObject({ label: 'Đã đảo', state: 'rejected' });
  });

  it('đơn huỷ sau khi xuất: thêm bước nhập trả (chờ Kho, trả một phần, Kho huỷ phiếu); trả hết là "Đã nhập trả" xanh', () => {
    const returning = { ...base, status: 'ISSUED' as const, returnRequestedAt: '2026-11-21T03:00:00Z', returnDocumentCode: 'PN001' };
    expect(deliverySteps({ ...returning, returnStatus: 'REQUESTED' }).at(-1)).toMatchObject({ label: 'Chờ nhập trả', state: 'current', sub: '21/11/2026 · PN001' });
    expect(deliverySteps({ ...returning, returnStatus: 'POSTED' }).at(-1)).toMatchObject({ label: 'Đã nhập trả một phần', state: 'current' });
    expect(deliverySteps({ ...returning, returnStatus: 'CANCELLED' }).at(-1)).toMatchObject({ label: 'Kho huỷ phiếu nhập trả', state: 'rejected' });
    expect(deliverySteps({ ...returning, status: 'REVERSED', returnStatus: 'POSTED' }).at(-1)).toMatchObject({ label: 'Đã nhập trả', state: 'done' });
  });

  it('đợt về Kế hoạch vì Kho huỷ yêu cầu xuất: thêm bước đỏ "Kho đã huỷ"; người bán rút thì "Đã rút yêu cầu"', () => {
    const lastIssueCancel = { at: '2026-11-19T03:00:00Z', documentCode: 'PX001', by: 'INVENTORY' as const, actorId: null, reason: null };
    const steps = deliverySteps({ ...base, status: 'PLANNED', lastIssueCancel });
    expect(states(steps)).toEqual(['PLANNED:current', 'ISSUE_CANCELLED:rejected', 'REQUESTED:pending', 'ISSUED:pending']);
    expect(steps[1]).toMatchObject({ label: 'Kho đã huỷ', sub: '19/11/2026 · PX001' });
    expect(deliverySteps({ ...base, status: 'PLANNED', lastIssueCancel: { ...lastIssueCancel, by: 'SALES' } })[1].label).toBe('Đã rút yêu cầu');
    // Đã yêu cầu xuất lại: không còn bước huỷ.
    expect(states(deliverySteps({ ...base, status: 'REQUESTED', lastIssueCancel }))).toEqual(['PLANNED:done', 'REQUESTED:current', 'ISSUED:pending']);
  });

  it('tiến độ giao chỉ tính hàng tồn kho, không vượt số lượng đơn', () => {
    expect(
      deliveryProgress([
        { materialKind: 'STOCK', quantity: 10, plannedQuantity: 10, deliveredQuantity: 4 },
        { materialKind: 'STOCK', quantity: 5, plannedQuantity: 2, deliveredQuantity: 1 },
        { materialKind: 'SERVICE', quantity: 1, plannedQuantity: 1, deliveredQuantity: 0 },
      ]),
    ).toEqual({ ordered: 15, planned: 12, delivered: 5, percent: 33 });
    expect(deliveryProgress([]).percent).toBe(0);
  });
});

describe('nhật ký', () => {
  it('mới nhất trên cùng, tên người, lý do, màu theo thao tác', () => {
    const flow = historyFlow(
      [
        entry({ id: 'a', at: '2026-11-01T02:00:00Z', action: 'create', toStatus: 'DRAFT' }),
        entry({ id: 'b', at: '2026-11-02T02:00:00Z', action: 'cancel', fromStatus: 'DRAFT', toStatus: 'CANCELLED', actorId: 'u1', reason: 'Khách đổi ý' }),
      ],
      { actionLabels: { create: 'Lập', cancel: 'Huỷ' }, statusLabels: { DRAFT: 'Nháp', CANCELLED: 'Đã huỷ' }, personName: () => 'Lan', formatAt: (at) => at.slice(0, 10) },
    );
    expect(flow.map((item) => item.id)).toEqual(['b', 'a']);
    expect(flow[0]).toMatchObject({ title: 'Huỷ: Đã huỷ', meta: 'Lan · 2026-11-02', note: 'Khách đổi ý', tone: 'rejected' });
    expect(flow[1]).toMatchObject({ title: 'Lập: Nháp', meta: 'Hệ thống · 2026-11-01', tone: 'done' });
    expect(historyTone({ action: 'expire', toStatus: 'EXPIRED' })).toBe('warning');
  });

  it('luồng duyệt vượt hạn mức', () => {
    const credit = {
      id: 'c1',
      mode: 'DIRECT' as const,
      createdAt: '2026-11-01T02:00:00Z',
      decidedBy: null,
      decidedAt: null,
      decisionNote: null,
      procedureInstanceCode: null,
    };
    expect(creditFlow({ ...credit, status: 'PENDING' }, () => 'Lan', (at) => at).map((item) => item.tone)).toEqual(['done', 'current']);
    const rejected = creditFlow({ ...credit, status: 'REJECTED', decidedBy: 'u1', decidedAt: '2026-11-02', decisionNote: 'Nợ cũ' }, () => 'Lan', (at) => at);
    expect(rejected[1]).toMatchObject({ title: 'Từ chối', meta: 'Lan · 2026-11-02', note: 'Nợ cũ', tone: 'rejected' });
  });
});

describe('số ngày còn lại', () => {
  it('tính theo ngày, không theo giờ', () => {
    const now = new Date(2026, 10, 28, 23, 30);
    expect(daysUntil('2026-11-28', now)).toBe(0);
    expect(daysUntil('2026-12-05', now)).toBe(7);
    expect(daysUntil('2026-11-20', now)).toBe(-8);
    expect(daysUntil(null, now)).toBeUndefined();
    expect(daysUntil('28/11/2026', now)).toBeUndefined();
  });
});

describe('các bước hợp đồng có bước chuẩn bị', () => {
  const step = (id: string, extra: Partial<ContractStepProgress> = {}) => ({ stepId: id, name: `Bước ${id}`, gate: 'SUBMIT', done: false, doneAt: null, ...extra }) as ContractStepProgress;
  const view = (steps: StepItem[]) => steps.map((item) => `${item.label}:${item.state}`);
  const base = { status: 'DRAFT' as const, history: [] };

  it('chưa cấu hình, hoặc chỉ có bước theo dõi: như cũ', () => {
    const plain = contractSteps(base);
    expect(plain.map((item) => item.id)).toEqual(['DRAFT', 'ACTIVE', 'ENDED', 'LIQUIDATED']);
    expect(contractSteps({ ...base, processSteps: [] })).toEqual(plain);
    expect(contractSteps({ ...base, processSteps: [step('a', { gate: 'NONE' })] })).toEqual(plain);
  });

  it('bước chặn trình duyệt, Duyệt, bước chặn xác nhận đứng trước Hiệu lực', () => {
    const approval = { status: 'NONE' } as ObjectApprovalInfo;
    expect(view(contractSteps({ ...base, approval, processSteps: [step('c', { gate: 'CONFIRM' }), step('s')] })).slice(0, 5)).toEqual([
      'Nháp:done',
      'Bước s:current',
      'Duyệt:pending',
      'Bước c:pending',
      'Hiệu lực:pending',
    ]);
  });

  it('nhiều hơn 3 bước thì gộp kèm số đã xong', () => {
    const steps = [step('1', { done: true }), step('2'), step('3'), step('4')];
    expect(view(contractSteps({ ...base, processSteps: steps }))[1]).toBe('Chuẩn bị hợp đồng (1/4):current');
  });
});
