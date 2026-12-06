import { approvableKinds, balanceFigures, balanceMessageFor, can, canReadAll, canSeeBalances, creatableKinds, hasAnyFinanceAccess, type FinanceActor } from './finance.access.js';

const actor = (permissions: string[]): FinanceActor => ({ tenantId: 't', userId: 'u', displayName: 'U', permissions });

describe('quyền Tài chính', () => {
  it('finance.manage bao hàm mọi quyền con; tenant.manage có tất cả', () => {
    const manager = actor(['finance.manage']);
    expect(can(manager, 'finance.payment.approve')).toBe(true);
    expect(can(manager, 'finance.settings.manage')).toBe(true);
    expect(approvableKinds(manager)).toEqual(['RECEIPT', 'PAYMENT', 'TRANSFER']);
    expect(can(actor(['tenant.manage']), 'finance.settings.manage')).toBe(true);
  });

  it('người chỉ lập phiếu thu: không duyệt, không xem số dư, không xem phiếu của người khác', () => {
    const creator = actor(['finance.receipt.create']);
    expect(creatableKinds(creator)).toEqual(['RECEIPT']);
    expect(approvableKinds(creator)).toEqual([]);
    expect(canSeeBalances(creator)).toBe(false);
    expect(canReadAll(creator)).toBe(false);
    expect(hasAnyFinanceAccess(creator)).toBe(true);
  });

  it('câu báo không đủ tiền: bỏ đúng phần con số với người không xem được số dư, giữ tên tài khoản, mã phiếu và câu sau', () => {
    for (const [balance, needed] of [[0, 1], [-500, 20_000], [1_234_567.5, 5_000_000], [999_999_999_999, 0.25]]) {
      const text = `Số dư Quỹ 12 không đủ để đảo phiếu PT-2611-0001${balanceFigures(balance, needed)}. Bổ sung số dư.`;
      expect(balanceMessageFor(actor(['finance.receipt.create']), text)).toBe('Số dư Quỹ 12 không đủ để đảo phiếu PT-2611-0001. Bổ sung số dư.');
      expect(balanceMessageFor(actor(['finance.receipt.approve']), text)).toBe(text);
    }
    expect(balanceMessageFor(actor(['finance.receipt.create']), 'Sổ đã khoá đến ngày 2026-11-30.')).toBe('Sổ đã khoá đến ngày 2026-11-30.');
  });

  it('người duyệt phiếu chi thấy số dư; người không có quyền Tài chính không vào được', () => {
    expect(canSeeBalances(actor(['finance.payment.approve']))).toBe(true);
    expect(canSeeBalances(actor(['finance.report.read']))).toBe(true);
    expect(hasAnyFinanceAccess(actor(['hrm.read', 'inventory.read']))).toBe(false);
  });
});
