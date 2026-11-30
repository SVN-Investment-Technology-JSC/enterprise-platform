import { CRM_NO_CAPABILITIES } from '@enterprise-platform/contracts-crm';
import { adjustmentActions, adjustmentFlow, allocationError, allocationRequests, autoAllocate, receiptActions, receiptFinanceSteps, receiptSteps } from './receivables.model';

const items = [
  { entryId: 'b', dueDate: '2026-11-10', entryDate: '2026-10-10', allocatableAmount: 2_000_000, orderCode: 'DH2' },
  { entryId: 'a', dueDate: '2026-10-01', entryDate: '2026-09-01', allocatableAmount: 3_000_000, orderCode: 'DH1' },
];

describe('phân bổ lần thu', () => {
  it('TC-AR-03: thu 4.000.000 chia hạn sớm trước: A 3.000.000, B 1.000.000', () => {
    expect(autoAllocate(items, 4_000_000)).toEqual({ a: 3_000_000, b: 1_000_000 });
  });

  it('TC-AR-04: vượt số còn nợ hoặc vượt số thu thì báo lỗi', () => {
    expect(allocationError(2_000_000, { a: 3_500_000 }, items)).toBe('Số phân bổ vào khoản nợ đơn DH1 vượt số còn nợ.');
    expect(allocationError(1_000_000, { a: 1_200_000 }, items)).toBe('Tổng số tiền phân bổ vượt số tiền thu.');
    expect(allocationError(0, {}, items)).toBe('Số tiền thu phải lớn hơn 0.');
    expect(allocationError(4_000_000, { a: 3_000_000, b: 1_000_000 }, items)).toBeUndefined();
  });

  it('bỏ dòng 0 khi gửi', () => {
    expect(allocationRequests({ a: 10, b: 0 })).toEqual([{ entryId: 'a', amount: 10 }]);
  });
});

describe('thao tác theo quyền', () => {
  const writer = { ...CRM_NO_CAPABILITIES, canWriteReceivable: true };
  const manager = { ...CRM_NO_CAPABILITIES, canApproveReceivableAdjustment: true };

  it('lần thu bị trả lại hoặc bị từ chối thì sửa gửi lại, huỷ', () => {
    expect(receiptActions({ status: 'RETURNED', voucherError: null }, writer)).toEqual(['resend', 'cancel']);
    expect(receiptActions({ status: 'PENDING_VOUCHER', voucherError: 'Sai' }, writer)).toEqual(['resend', 'cancel']);
    expect(receiptActions({ status: 'POSTED', voucherError: null }, writer)).toEqual([]);
    expect(receiptActions({ status: 'RETURNED', voucherError: null }, CRM_NO_CAPABILITIES)).toEqual([]);
  });

  it('điều chỉnh: người lập không tự duyệt', () => {
    expect(adjustmentActions({ status: 'DRAFT', createdBy: 'u1' }, manager, 'u1')).toEqual(['cancel']);
    expect(adjustmentActions({ status: 'DRAFT', createdBy: 'u1' }, manager, 'u2')).toEqual(['approve', 'cancel']);
    expect(adjustmentActions({ status: 'DRAFT', createdBy: 'u1' }, writer, 'u1')).toEqual(['cancel']);
    expect(adjustmentActions({ status: 'APPROVED', createdBy: 'u1' }, manager, 'u2')).toEqual([]);
  });
});

describe('các bước lần thu, luồng duyệt điều chỉnh', () => {
  const states = (steps: { id: string; state: string }[]) => steps.map((step) => `${step.id}:${step.state}`);

  it('lần thu theo trạng thái phiếu thu Tài chính', () => {
    expect(states(receiptSteps({ status: 'VOUCHER_DRAFT', voucherError: null }))).toEqual(['PENDING_VOUCHER:done', 'VOUCHER_DRAFT:current', 'POSTED:pending']);
    expect(states(receiptSteps({ status: 'POSTED', voucherError: null }))).toEqual(['PENDING_VOUCHER:done', 'VOUCHER_DRAFT:done', 'POSTED:done']);
    expect(states(receiptSteps({ status: 'RETURNED', voucherError: null }))).toEqual(['PENDING_VOUCHER:done', 'VOUCHER_DRAFT:done', 'RETURNED:rejected']);
    expect(receiptSteps({ status: 'PENDING_VOUCHER', voucherError: 'Sai tài khoản' })[0]).toMatchObject({ state: 'rejected', sub: 'Tài chính từ chối' });
  });

  it('điều chỉnh: người lập, chờ duyệt, đã duyệt, đã huỷ kèm lý do', () => {
    const base = {
      id: 'a1',
      direction: 'DECREASE' as const,
      amount: 100,
      reason: 'Chiết khấu cuối năm',
      createdBy: 'u1',
      createdAt: '2026-11-01',
      approvedBy: null,
      approvedAt: null,
      cancelReason: null,
    };
    const name = (id: string) => (id === 'u1' ? 'Lan' : 'Minh');
    const at = (value: string) => value;
    const pending = adjustmentFlow({ ...base, status: 'DRAFT' }, name, at);
    expect(pending[0]).toMatchObject({ title: 'Lập giảm trừ công nợ', meta: 'Lan · 2026-11-01', note: 'Chiết khấu cuối năm', tone: 'done' });
    expect(pending[1].tone).toBe('current');
    expect(adjustmentFlow({ ...base, status: 'APPROVED', approvedBy: 'u2', approvedAt: '2026-11-02' }, name, at)[1]).toMatchObject({ meta: 'Minh · 2026-11-02', tone: 'done' });
    expect(adjustmentFlow({ ...base, status: 'CANCELLED', cancelReason: 'Lập nhầm' }, name, at)[1]).toMatchObject({ note: 'Lập nhầm', tone: 'rejected' });
  });
});

describe('tiến độ phiếu thu bên Tài chính trên lần thu', () => {
  const entry = (action: string, at: string, extra: Record<string, unknown> = {}) => ({
    id: `${action}-${at}`,
    at,
    action,
    fromStatus: null,
    toStatus: null,
    actorId: 'kt1',
    reason: null,
    ...extra,
  });

  it('ai ghi sổ, trả lại, đảo phiếu và lúc nào, kèm lý do; lấy lần gần nhất của mỗi loại, xếp theo thời gian', () => {
    const history = [
      entry('reverse', '2026-11-23T01:00:00.000Z', { reason: 'Khách chuyển nhầm', actorId: null }),
      entry('post', '2026-11-22T01:00:00.000Z', { actorName: 'Kế toán Lan' }),
      entry('resend', '2026-11-21T05:00:00.000Z', { actorId: 'nv1' }),
      entry('return', '2026-11-21T01:00:00.000Z', { reason: 'Sai số tài khoản', actorName: 'Kế toán Lan' }),
      entry('return', '2026-11-20T01:00:00.000Z', { reason: 'Lần trả cũ' }),
      entry('create', '2026-11-19T01:00:00.000Z', { actorId: 'nv1' }),
    ];
    expect(receiptFinanceSteps({ history })).toEqual([
      { action: 'return', label: 'Trả lại', actorId: 'kt1', actorName: 'Kế toán Lan', at: '2026-11-21T01:00:00.000Z', reason: 'Sai số tài khoản' },
      { action: 'post', label: 'Ghi sổ', actorId: 'kt1', actorName: 'Kế toán Lan', at: '2026-11-22T01:00:00.000Z', reason: null },
      { action: 'reverse', label: 'Đảo phiếu', actorId: null, actorName: null, at: '2026-11-23T01:00:00.000Z', reason: 'Khách chuyển nhầm' },
    ]);
  });

  it('chưa qua Tài chính thì không có bước nào', () => {
    expect(receiptFinanceSteps({ history: [entry('create', '2026-11-19T01:00:00.000Z')] })).toEqual([]);
  });
});
