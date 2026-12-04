import { FINANCE_VOUCHER_SORT_KEYS } from '@enterprise-platform/contracts-finance';
import { FinanceError } from '../domain/finance.error.js';
import { bulkSkipReason } from '../application/finance.application.js';
import type { Db } from './finance.database.js';
import { PAYROLL_PATTERN, listVouchers, voucherListOrderBy, voucherMissingFields, type Row } from './vouchers.store.js';

describe('sắp xếp danh sách phiếu', () => {
  it('không chọn cột thì giữ thứ tự mặc định: mới nhất trước', () => {
    expect(voucherListOrderBy(undefined, undefined)).toBe('v.voucher_date DESC, v.created_at DESC, v.id DESC');
    expect(voucherListOrderBy('', 'desc')).toBe('v.voucher_date DESC, v.created_at DESC, v.id DESC');
  });

  it('mọi cột trong danh sách trắng đều có biểu thức; ô trống xuống cuối, dòng bằng nhau giữ thứ tự mặc định', () => {
    for (const key of FINANCE_VOUCHER_SORT_KEYS) expect(voucherListOrderBy(key, 'asc')).toMatch(/ ASC NULLS LAST, v\.voucher_date DESC/);
    expect(voucherListOrderBy('amount', 'desc')).toBe('v.total_amount DESC NULLS LAST, v.voucher_date DESC, v.created_at DESC, v.id DESC');
    expect(voucherListOrderBy('created-by', undefined)).toMatch(/^v\.created_by_name ASC/);
    expect(voucherListOrderBy('account', 'asc')).toMatch(/^a\.name ASC/);
  });

  it('mã cột hoặc chiều lạ bị từ chối, không chuỗi nào của người dùng lọt vào SQL', () => {
    for (const bad of ['v.code; DROP TABLE x', 'created_by', 'CODE', 1, ['code']])
      expect(() => voucherListOrderBy(bad, 'asc')).toThrow(FinanceError);
    expect(() => voucherListOrderBy('code', 'sideways')).toThrow(/Chiều sắp xếp/);
  });
});

it('danh sách phiếu cho Trợ lý: đọc được 500 phiếu một lượt, bỏ phiếu lương, tìm theo cả mã và tên dự án', async () => {
  const query = jest.fn<Promise<{ rows: [] }>, [string, unknown[]]>(async () => ({ rows: [] }));
  const actor = { tenantId: 't', userId: 'u', displayName: 'U', permissions: ['finance.read'] };
  const list = await listVouchers({ query } as unknown as Db, 't', actor, { kind: 'PAYMENT', excludePayroll: true, search: 'DA001', pageSize: 500 }, false);
  expect(list.pageSize).toBe(500);
  const [sql, values] = query.mock.calls[1];
  expect(sql).toContain("concat_ws(' ', v.content, r.name) !~ $3");
  expect(sql).toMatch(/alloc_project_code ILIKE \$4 OR v\.alloc_project_name ILIKE \$4/);
  expect(values).toEqual(['t', 'PAYMENT', PAYROLL_PATTERN, '%DA001%', 500, 0]);
});

it.each([
  ['Chi lương tháng 3', true],
  ['CHI LƯƠNG THÁNG 3', true],
  ['Lương tháng 13', true],
  ['Ứng lương Chi Khác', true],
  ['Thanh toán Lương văn phòng', true],
  ['Công ty trả bù Lương T11', true],
  ['Quyết toán: Lương khoán', true],
  ['Vật tư dự án Sông Lương Chi Dự Án', false],
  ['Chi cho Lương Văn A', false],
  ['Nâng cao chất lượng', false],
])('phiếu lương: %s → %s', (text, expected) => {
  expect(new RegExp(PAYROLL_PATTERN).test(text)).toBe(expected);
});

describe('trường còn thiếu của phiếu đã lưu', () => {
  const row = (over: Partial<Row> = {}): Row => ({
    kind: 'PAYMENT',
    status: 'DRAFT',
    voucher_date: '2026-10-14',
    posting_date: '2026-10-14',
    content: 'Thanh toán dịch vụ',
    total_amount: '500000',
    reason_id: 'r1',
    account_id: 'a1',
    account_type_ref: 'BANK',
    counterparty_group_id: 'g1',
    counterparty_name: 'Công ty X',
    counterparty_account_no: null,
    counterparty_bank: null,
    alloc_type: null,
    reason_require_project: false,
    ...over,
  });

  it('thiếu thông tin người nhận không bị báo; dự án bắt buộc theo cài đặt hoặc theo lý do', () => {
    expect(voucherMissingFields(row({ counterparty_name: null }), false)).toEqual([]);
    expect(voucherMissingFields(row({ account_type_ref: 'CASH' }), true)).toEqual(['allocation']);
    expect(voucherMissingFields(row({ account_type_ref: 'CASH', reason_require_project: true }), false)).toEqual(['allocation']);
    expect(voucherMissingFields(row({ account_type_ref: 'CASH', alloc_type: 'PROJECT' }), true)).toEqual([]);
  });

  it('phiếu đã ghi sổ hoặc đã huỷ không bị báo thiếu', () => {
    expect(voucherMissingFields(row({ status: 'APPROVED', counterparty_name: null }), false)).toEqual([]);
    expect(voucherMissingFields(row({ status: 'CANCELLED', counterparty_name: null }), false)).toEqual([]);
    expect(voucherMissingFields(row({ status: 'REJECTED', account_type_ref: 'CASH', reason_id: null }), false)).toEqual(['reason']);
  });
});

describe('nhóm lý do bỏ qua của duyệt hàng loạt', () => {
  it('suy từ mã lỗi của lần duyệt một phiếu', () => {
    expect(bulkSkipReason(new FinanceError('FINANCE_SUBMIT_INVALID', 'Còn thiếu: Lý do chi.', 422))).toBe('INCOMPLETE');
    expect(bulkSkipReason(new FinanceError('FINANCE_FORBIDDEN', 'Không được tự duyệt phiếu do mình lập.', 403))).toBe('FORBIDDEN');
    expect(bulkSkipReason(new FinanceError('FINANCE_NOT_FOUND', 'Không tìm thấy phiếu.', 404))).toBe('FORBIDDEN');
    expect(bulkSkipReason(new FinanceError('FINANCE_PROCEDURE_MANAGED', 'x', 409))).toBe('PROCEDURE');
    expect(bulkSkipReason(new FinanceError('FINANCE_VOUCHER_STATE', 'x', 409))).toBe('STATE');
    expect(bulkSkipReason(new FinanceError('FINANCE_INSUFFICIENT_BALANCE', 'x', 409))).toBe('OTHER');
    expect(bulkSkipReason(new Error('lỗi lạ'))).toBe('OTHER');
  });
});
