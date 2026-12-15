import type { HrmEmploymentContract } from '@enterprise-platform/contracts-hrm';
import {
  amendmentAllowances,
  amendmentSummary,
  amendmentToForm,
  buildAmendmentPayload,
  emptyAmendmentForm,
  groupContracts,
  toggleKind,
  validateAmendmentForm,
} from './contract-amendment-form';

const ctx = { currentAllowances: [{ payItemId: 'lunch', amount: 500_000 }], parentEffectiveTo: '2026-12-31', parentType: 'DEFINITE' };

describe('form phụ lục chỉ gửi phần đã chọn trong "Thay đổi gì"', () => {
  it('chưa chọn gì thì báo lỗi; chọn Lương thì cần lương hoặc phụ cấp đổi', () => {
    const form = emptyAmendmentForm('2026-03-01');
    expect(validateAmendmentForm(form, ctx)).toContain('Chọn ít nhất một nội dung thay đổi.');
    const salary = toggleKind(form, 'SALARY');
    expect(validateAmendmentForm(salary, ctx)).toContain('Nhập mức lương mới hoặc phụ cấp thay đổi.');
    // Nhập lại đúng mức đang có thì không tính là đổi.
    expect(validateAmendmentForm({ ...salary, allowanceEdits: { lunch: { amount: '500000', remove: false } } }, ctx)).toContain(
      'Nhập mức lương mới hoặc phụ cấp thay đổi.',
    );
    expect(validateAmendmentForm({ ...salary, baseSalary: '12000000' }, ctx)).toEqual([]);
  });

  it('dựng thân request: bỏ phần không chọn, phụ cấp chỉ khoản thật sự đổi', () => {
    let form = { ...emptyAmendmentForm('2026-03-01'), baseSalary: '12000000', workplace: 'Hà Nội', otherTerms: 'bỏ' };
    form = toggleKind(toggleKind(form, 'POSITION'), 'SALARY');
    form.allowanceEdits = { lunch: { amount: '', remove: true }, phone: { amount: '300000', remove: false } };
    expect(form.kinds).toEqual(['SALARY', 'POSITION']);
    expect(buildAmendmentPayload(form, ctx.currentAllowances)).toEqual({
      contractCode: null,
      signDate: '2026-03-01',
      effectiveFrom: '2026-03-01',
      kinds: ['SALARY', 'POSITION'],
      salary: { baseSalary: 12_000_000, allowances: [{ payItemId: 'lunch', amount: null }, { payItemId: 'phone', amount: 300_000 }] },
      position: { positionName: null, unitName: null, workplace: 'Hà Nội', workForm: null, workingHours: null },
      term: null,
      otherTerms: null,
      reason: null,
      fileUrl: null,
    });
    expect(amendmentAllowances({ allowanceEdits: { x: { amount: '1', remove: true } } }, [])).toEqual([]);
  });

  it('thời hạn: phải đổi so với hiện tại; không xác định thời hạn thì không gửi ngày hết hạn', () => {
    const term = toggleKind(emptyAmendmentForm('2026-03-01'), 'TERM');
    expect(validateAmendmentForm({ ...term, effectiveTo: '2026-12-31' }, ctx)).toContain('Thời hạn chưa đổi so với hợp đồng hiện tại.');
    expect(validateAmendmentForm({ ...term, effectiveTo: '2027-12-31' }, ctx)).toEqual([]);
    const indefinite = { ...term, contractType: 'INDEFINITE', effectiveTo: '' };
    expect(validateAmendmentForm(indefinite, ctx)).toEqual([]);
    expect(buildAmendmentPayload(indefinite, []).term).toEqual({ contractType: 'INDEFINITE', effectiveTo: null });
  });
});

describe('tóm tắt phụ lục trong tab Hợp đồng', () => {
  it('dòng "trước → sau" cho lương, phụ cấp, thời hạn, loại; ẩn số khi bị che', () => {
    expect(
      amendmentSummary({
        kinds: ['SALARY', 'TERM', 'OTHER'],
        salary: {
          fromBaseSalary: 10_000_000,
          baseSalary: 12_000_000,
          allowances: [{ payItemId: 'l', payItemName: 'Ăn trưa', fromAmount: null, toAmount: 800_000 }],
        },
        term: { fromEffectiveTo: '2026-02-28', effectiveTo: '2027-02-28', fromContractType: 'PROBATION', contractType: 'DEFINITE' },
        otherTerms: 'Bảo mật',
      }),
    ).toEqual([
      'Lương: 10.000.000 → 12.000.000',
      'Ăn trưa: chưa có → 800.000',
      'Loại HĐ: Thử việc → Xác định thời hạn',
      'Hết hạn: 28/02/2026 → 28/02/2027',
      'Điều khoản: Bảo mật',
    ]);
    expect(
      amendmentSummary({
        kinds: ['SALARY'],
        salary: { fromBaseSalary: null, baseSalary: null, allowances: [{ payItemId: 'l', fromAmount: null, toAmount: null }] },
      }),
    ).toEqual(['Lương, phụ cấp: có thay đổi (bạn không được xem số tiền)']);
    expect(amendmentSummary(null, 'Phụ lục cũ')).toEqual(['Phụ lục cũ']);
  });

  it('phụ lục lồng dưới hợp đồng gốc theo hiệu lực; sửa nháp điền lại form', () => {
    const c = (id: string, parentContractId: string | null, effectiveFrom: string, extra: Partial<HrmEmploymentContract> = {}) =>
      ({ id, parentContractId, effectiveFrom, contractCode: id, contractType: parentContractId ? 'AMENDMENT' : 'DEFINITE', status: 'ACTIVE', ...extra }) as HrmEmploymentContract;
    const groups = groupContracts([c('HD', null, '2026-01-01'), c('PL2', 'HD', '2026-06-01'), c('PL1', 'HD', '2026-03-01'), c('HD2', null, '2025-01-01')]);
    expect(groups.map((g) => [g.contract.id, g.amendments.map((a) => a.id)])).toEqual([
      ['HD', ['PL1', 'PL2']],
      ['HD2', []],
    ]);
    const form = amendmentToForm(
      c('PL3', 'HD', '2026-07-01', {
        status: 'DRAFT',
        note: 'Lý do',
        amendmentChanges: { kinds: ['TERM'], term: { effectiveTo: '2027-06-30', contractType: null } },
      }),
    );
    expect(form).toMatchObject({ kinds: ['TERM'], effectiveTo: '2027-06-30', contractType: '', reason: 'Lý do', effectiveFrom: '2026-07-01' });
  });
});
