import { nextAmendmentCode } from '@enterprise-platform/contracts-hrm';
import {
  amendmentContextErrors,
  amendmentFromDecision,
  amendmentRowEffectiveTo,
  decisionAmendmentErrors,
  normalizeAmendmentDraft,
} from './contract-amendment';

const ITEM = '11111111-1111-4111-8111-111111111111';

describe('số phụ lục tự sinh theo hợp đồng gốc', () => {
  it('PL01 khi chưa có, tăng theo số lớn nhất (kể cả đã huỷ), bỏ qua số tự đặt khác dạng', () => {
    expect(nextAmendmentCode('HD-01', [])).toBe('HD-01/PL01');
    expect(nextAmendmentCode('HD-01', ['HD-01/PL01', 'HD-01/PL03', 'PL-HD-01', 'HD-02/PL09'])).toBe('HD-01/PL04');
    expect(nextAmendmentCode(' hd-01 ', ['HD-01/pl02'])).toBe('hd-01/PL03');
  });
});

describe('chuẩn hoá nội dung thay đổi của phụ lục', () => {
  it('chỉ giữ phần được chọn trong "Thay đổi gì"', () => {
    const { draft, errors } = normalizeAmendmentDraft({
      kinds: ['SALARY'],
      salary: { baseSalary: '15000000.4', allowances: [{ payItemId: ITEM, amount: 500000 }] },
      position: { workplace: 'Hà Nội' },
      otherTerms: 'bỏ qua',
    });
    expect(errors).toEqual([]);
    expect(draft).toEqual({
      kinds: ['SALARY'],
      salary: { baseSalary: 15000000, allowances: [{ payItemId: ITEM, amount: 500000 }] },
      position: null,
      term: null,
      otherTerms: null,
    });
  });

  it('báo lỗi theo từng phần', () => {
    expect(normalizeAmendmentDraft({ kinds: [] }).errors).toContain('Chọn ít nhất một nội dung thay đổi của phụ lục.');
    expect(normalizeAmendmentDraft({ kinds: ['SALARY'], salary: {} }).errors).toContain('Nhập mức lương mới hoặc phụ cấp thay đổi.');
    expect(normalizeAmendmentDraft({ kinds: ['SALARY'], salary: { baseSalary: -1 } }).errors).toContain('Mức lương mới không hợp lệ.');
    expect(
      normalizeAmendmentDraft({ kinds: ['SALARY'], salary: { allowances: [{ payItemId: ITEM, amount: 1 }, { payItemId: ITEM, amount: 2 }] } })
        .errors,
    ).toContain('Mỗi khoản phụ cấp chỉ một dòng.');
    expect(normalizeAmendmentDraft({ kinds: ['POSITION'], position: {} }).errors).toContain(
      'Nhập ít nhất một thông tin vị trí thay đổi.',
    );
    expect(normalizeAmendmentDraft({ kinds: ['TERM'], term: { contractType: 'INDEFINITE', effectiveTo: '2027-01-01' } }).errors).toContain(
      'Hợp đồng không xác định thời hạn không có ngày hết hạn.',
    );
    expect(normalizeAmendmentDraft({ kinds: ['TERM'], term: { contractType: 'DEFINITE' } }).errors).toContain(
      'Nhập ngày hết hạn của hợp đồng mới.',
    );
    expect(normalizeAmendmentDraft({ kinds: ['OTHER'], otherTerms: '  ' }).errors).toContain('Nhập nội dung điều khoản thay đổi.');
    expect(normalizeAmendmentDraft({ kinds: ['XYZ', 'OTHER'], otherTerms: 'a' }).errors).toContain('Loại thay đổi không hợp lệ.');
  });

  it('bỏ khoản phụ cấp (amount null) là hợp lệ', () => {
    const { draft, errors } = normalizeAmendmentDraft({ kinds: ['SALARY'], salary: { allowances: [{ payItemId: ITEM, amount: null }] } });
    expect(errors).toEqual([]);
    expect(draft.salary).toEqual({ baseSalary: null, allowances: [{ payItemId: ITEM, amount: null }] });
  });
});

describe('phụ lục theo hợp đồng gốc', () => {
  const parent = { parentFrom: '2026-01-01', parentTo: '2026-12-31', parentType: 'DEFINITE' };
  const draft = (body: Record<string, unknown>) => normalizeAmendmentDraft(body).draft;

  it('không hiệu lực trước hợp đồng gốc, không quá hạn trừ khi gia hạn', () => {
    expect(amendmentContextErrors(draft({ kinds: ['OTHER'], otherTerms: 'x' }), { ...parent, effectiveFrom: '2025-12-31' })).toContain(
      'Phụ lục không được có hiệu lực trước hợp đồng gốc.',
    );
    expect(
      amendmentContextErrors(draft({ kinds: ['OTHER'], otherTerms: 'x' }), { ...parent, effectiveFrom: '2027-01-01' })[0],
    ).toMatch(/trong thời hạn hợp đồng/);
    expect(
      amendmentContextErrors(draft({ kinds: ['TERM'], term: { effectiveTo: '2027-12-31' } }), { ...parent, effectiveFrom: '2027-01-01' }),
    ).toEqual([]);
  });

  it('gia hạn phải đổi thời hạn hoặc loại; ngày hết hạn không trước hiệu lực phụ lục', () => {
    expect(
      amendmentContextErrors(draft({ kinds: ['TERM'], term: { effectiveTo: '2026-12-31' } }), { ...parent, effectiveFrom: '2026-06-01' }),
    ).toContain('Thời hạn và loại hợp đồng không đổi so với hiện tại.');
    expect(
      amendmentContextErrors(draft({ kinds: ['TERM'], term: { effectiveTo: '2026-05-01' } }), { ...parent, effectiveFrom: '2026-06-01' }),
    ).toContain('Ngày hết hạn mới không được trước ngày hiệu lực của phụ lục.');
    // Đổi sang không xác định thời hạn: không cần ngày hết hạn.
    expect(
      amendmentContextErrors(draft({ kinds: ['TERM'], term: { contractType: 'INDEFINITE' } }), { ...parent, effectiveFrom: '2026-06-01' }),
    ).toEqual([]);
  });

  it('dòng phụ lục hết hạn theo thời hạn mới, không thì theo hợp đồng gốc', () => {
    expect(amendmentRowEffectiveTo(draft({ kinds: ['TERM'], term: { effectiveTo: '2027-06-30' } }), '2026-12-31')).toBe('2027-06-30');
    expect(amendmentRowEffectiveTo(draft({ kinds: ['OTHER'], otherTerms: 'x' }), '2026-12-31')).toBe('2026-12-31');
  });
});

describe('quyết định → phụ lục', () => {
  const base = {
    decisionType: 'APPOINT',
    record: false,
    contractAmendment: 'SIGNED',
    amendmentContractType: null,
    amendmentEffectiveTo: null,
    effectiveDate: '2026-03-01',
  };
  it('chỉ loại điều chỉnh lương / bổ nhiệm / thăng chức / điều chuyển, không ở chế độ ghi nhận', () => {
    expect(decisionAmendmentErrors(base)).toEqual([]);
    expect(decisionAmendmentErrors({ ...base, decisionType: 'REWARD' })[0]).toMatch(/Chỉ quyết định điều chỉnh lương/);
    expect(decisionAmendmentErrors({ ...base, record: true })[0]).toMatch(/chỉ ghi nhận/);
    expect(decisionAmendmentErrors({ ...base, contractAmendment: null })).toEqual([]);
  });
  it('đổi loại hợp đồng chỉ với bổ nhiệm / thăng chức, đúng cặp loại – ngày hết hạn', () => {
    expect(decisionAmendmentErrors({ ...base, amendmentContractType: 'DEFINITE', amendmentEffectiveTo: '2028-02-29' })).toEqual([]);
    expect(decisionAmendmentErrors({ ...base, amendmentContractType: 'DEFINITE' })).toContain('Nhập ngày hết hạn của hợp đồng mới.');
    expect(
      decisionAmendmentErrors({ ...base, decisionType: 'SALARY_ADJUST', amendmentContractType: 'INDEFINITE' }),
    ).toContain('Chỉ quyết định bổ nhiệm, thăng chức mới đổi loại hợp đồng.');
    expect(decisionAmendmentErrors({ ...base, contractAmendment: null, amendmentContractType: 'INDEFINITE' })).toContain(
      'Chọn "Tạo phụ lục hợp đồng" để đổi loại hợp đồng.',
    );
  });
  it('dựng nội dung phụ lục từ quyết định', () => {
    const body = amendmentFromDecision({
      decisionType: 'APPOINT',
      salaryChanged: true,
      toBaseSalary: 20_000_000,
      allowanceChanges: [{ payItemId: ITEM, toAmount: null }],
      toPositionName: 'Trưởng phòng',
      toUnitName: 'Kỹ thuật',
      amendmentContractType: 'INDEFINITE',
      amendmentEffectiveTo: null,
    });
    expect(body).toEqual({
      kinds: ['SALARY', 'POSITION', 'TERM'],
      salary: { baseSalary: 20_000_000, allowances: [{ payItemId: ITEM, amount: null }] },
      position: { positionName: 'Trưởng phòng', unitName: 'Kỹ thuật' },
      term: { contractType: 'INDEFINITE', effectiveTo: null },
    });
    expect(normalizeAmendmentDraft(body).errors).toEqual([]);
  });
});
