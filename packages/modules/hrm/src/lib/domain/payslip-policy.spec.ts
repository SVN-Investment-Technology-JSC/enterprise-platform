import { HRM_PAYSLIP_POLICY_DEFAULTS } from '@enterprise-platform/contracts-hrm';
import {
  buildFinalizeWarnings,
  feedbackDeadline,
  feedbackOpen,
  keepRecentMonths,
  parsePayslipPolicy,
  PayslipPolicyError,
  reopenWindowExpired,
  salaryRankExempt,
  salaryRankHides,
  withoutHiddenItems,
  type FinalizeWarningRow,
} from './payslip-policy';

const U1 = '11111111-1111-4111-8111-111111111111';

describe('parsePayslipPolicy', () => {
  it('thiếu trường thì lấy mặc định', () => {
    expect(parsePayslipPolicy({})).toEqual(HRM_PAYSLIP_POLICY_DEFAULTS);
  });

  it('nhận đủ cài đặt, bỏ trùng danh sách', () => {
    const parsed = parsePayslipPolicy({
      salaryRankRestrict: true,
      salaryRankExemptUserIds: [U1, U1],
      reopenWindowDays: 5,
      payslipFeedbackDays: 0,
      payslipHistoryMonths: 3,
      payslipHiddenItemCodes: [' AN_CA ', 'AN_CA'],
      finalizeWarnings: { negativeNet: false, changePercent: 50 },
    });
    expect(parsed).toMatchObject({
      salaryRankRestrict: true,
      salaryRankExemptUserIds: [U1],
      reopenWindowDays: 5,
      payslipFeedbackDays: 0,
      payslipHistoryMonths: 3,
      payslipHiddenItemCodes: ['AN_CA'],
      finalizeWarnings: { negativeNet: false, missingBank: true, changePercent: 50 },
    });
  });

  it('null = không giới hạn cho trao đổi, số tháng, hạn mở điều chỉnh', () => {
    const parsed = parsePayslipPolicy({ payslipFeedbackDays: null, payslipHistoryMonths: null, reopenWindowDays: null });
    expect(parsed.payslipFeedbackDays).toBeNull();
    expect(parsed.payslipHistoryMonths).toBeNull();
    expect(parsed.reopenWindowDays).toBeNull();
  });

  it.each([
    [{ reopenWindowDays: -1 }],
    [{ payslipFeedbackDays: 1.5 }],
    [{ payslipHistoryMonths: 0 }],
    [{ salaryRankExemptUserIds: ['không-phải-uuid'] }],
    [{ payslipHiddenItemCodes: [''] }],
    [{ finalizeWarnings: { changePercent: 0 } }],
  ])('từ chối giá trị sai %j', (input) => {
    expect(() => parsePayslipPolicy(input)).toThrow(PayslipPolicyError);
  });
});

describe('luật chức vụ thấp hơn không xem lương chức vụ cao hơn', () => {
  it('thứ tự lớn hơn (thấp hơn) không xem được thứ tự nhỏ hơn', () => {
    expect(salaryRankHides(3, 1)).toBe(true);
  });
  it('cùng thứ tự vẫn xem được, cao hơn xem được thấp hơn', () => {
    expect(salaryRankHides(2, 2)).toBe(false);
    expect(salaryRankHides(1, 5)).toBe(false);
  });
  it('một trong hai chưa có thứ tự thì không giới hạn', () => {
    expect(salaryRankHides(null, 1)).toBe(false);
    expect(salaryRankHides(4, null)).toBe(false);
  });
  it('luật tắt, quản trị HRM, người được chỉ định: được miễn', () => {
    const on = { salaryRankRestrict: true, salaryRankExemptUserIds: [U1] };
    expect(salaryRankExempt(['hrm.salary.read'], 'x', { ...on, salaryRankRestrict: false })).toBe(true);
    expect(salaryRankExempt(['hrm.manage'], 'x', on)).toBe(true);
    expect(salaryRankExempt(['tenant.manage'], 'x', on)).toBe(true);
    expect(salaryRankExempt(['hrm.salary.read'], U1, on)).toBe(true);
    expect(salaryRankExempt(['hrm.salary.read'], 'x', on)).toBe(false);
  });
});

describe('hạn trao đổi trên phiếu và hạn mở điều chỉnh', () => {
  const published = '2026-12-01T03:00:00.000Z';
  it('trong N ngày thì gửi được, quá hạn thì không', () => {
    expect(feedbackOpen(published, 7, new Date('2026-12-08T02:59:00.000Z'))).toBe(true);
    expect(feedbackOpen(published, 7, new Date('2026-12-08T03:01:00.000Z'))).toBe(false);
    expect(feedbackDeadline(published, 7)?.toISOString()).toBe('2026-12-08T03:00:00.000Z');
  });
  it('0 = tắt, null = không giới hạn', () => {
    expect(feedbackOpen(published, 0, new Date(published))).toBe(false);
    expect(feedbackDeadline(published, 0)).toBeNull();
    expect(feedbackOpen(published, null, new Date('2030-01-01'))).toBe(true);
    expect(feedbackDeadline(published, null)).toBeNull();
  });
  it('phiếu chưa phát hành thì không trao đổi', () => {
    expect(feedbackOpen(null, 7)).toBe(false);
  });
  it('mở điều chỉnh: quá N ngày từ lần chốt đầu tiên thì hết hạn; null không giới hạn', () => {
    const finalized = new Date('2026-12-01T00:00:00Z');
    expect(reopenWindowExpired(finalized, 3, new Date('2026-12-03T23:00:00Z'))).toBe(false);
    expect(reopenWindowExpired(finalized, 3, new Date('2026-12-04T00:00:01Z'))).toBe(true);
    expect(reopenWindowExpired(finalized, null, new Date('2030-01-01'))).toBe(false);
    expect(reopenWindowExpired(null, 3)).toBe(false);
  });
});

describe('phiếu nhân viên xem', () => {
  it('giữ N tháng có phiếu gần nhất (phiếu điều chỉnh cùng tháng giữ cùng)', () => {
    const rows = [
      { id: 'a', m: '2026-11' },
      { id: 'a2', m: '2026-11' },
      { id: 'b', m: '2026-10' },
      { id: 'c', m: '2026-08' },
    ];
    expect(keepRecentMonths(rows, 2, (r) => r.m).map((r) => r.id)).toEqual(['a', 'a2', 'b']);
    expect(keepRecentMonths(rows, null, (r) => r.m)).toHaveLength(4);
  });

  it('bỏ khoản bị ẩn khỏi phiếu, giữ nguyên tổng', () => {
    const snapshot = {
      total: { net_salary: 100 },
      items: [
        { item_code: 'LUONG', amount: 120 },
        { item_code: 'AN_CA', amount: 10 },
        { itemCode: 'AN_CA', amount: 5 },
      ],
    };
    const out = withoutHiddenItems(snapshot, ['AN_CA']);
    expect(out.items).toEqual([{ item_code: 'LUONG', amount: 120 }]);
    expect(out.total).toEqual({ net_salary: 100 });
    expect(withoutHiddenItems(snapshot, [])).toBe(snapshot);
  });
});

describe('cảnh báo khi chốt', () => {
  const base: FinalizeWarningRow = {
    employeeId: 'e',
    fullName: 'An',
    employeeCode: 'NV1',
    gross: 10_000_000,
    net: 9_000_000,
    hasBank: true,
    workUnits: 22,
    paidMinutes: 10_560,
    previousNet: 9_000_000,
  };
  const all = HRM_PAYSLIP_POLICY_DEFAULTS.finalizeWarnings;

  it('không vướng quy tắc nào thì không có cảnh báo', () => {
    expect(buildFinalizeWarnings([base], all)).toEqual([]);
  });

  it('thực lĩnh âm', () => {
    const [w] = buildFinalizeWarnings([{ ...base, net: -1_200_000, previousNet: null }], all);
    expect(w).toMatchObject({ code: 'NEGATIVE_NET', label: 'Thực lĩnh âm' });
    expect(w.employees[0].detail).toBe('Thực lĩnh -1.200.000');
  });

  it('thiếu tài khoản ngân hàng (chỉ khi có tiền chi)', () => {
    expect(buildFinalizeWarnings([{ ...base, hasBank: false }], all).map((w) => w.code)).toEqual(['MISSING_BANK']);
    expect(buildFinalizeWarnings([{ ...base, hasBank: false, net: 0, previousNet: 0 }], all)).toEqual([]);
  });

  it('có lương nhưng công = 0', () => {
    const warnings = buildFinalizeWarnings([{ ...base, workUnits: 0, paidMinutes: 0 }], all);
    expect(warnings.map((w) => w.code)).toEqual(['PAY_WITHOUT_WORK']);
  });

  it('chênh lệch so với tháng trước vượt ngưỡng', () => {
    const [w] = buildFinalizeWarnings([{ ...base, net: 13_500_000, previousNet: 9_000_000 }], all);
    expect(w.code).toBe('CHANGE_VS_PREVIOUS');
    expect(w.employees[0].detail).toBe('Tháng trước 9.000.000, tháng này 13.500.000 (+50%)');
    // Dưới ngưỡng 30%: không cảnh báo; tháng trước không có: không so.
    expect(buildFinalizeWarnings([{ ...base, net: 11_000_000 }], all)).toEqual([]);
    expect(buildFinalizeWarnings([{ ...base, net: 20_000_000, previousNet: null }], all)).toEqual([]);
  });

  it('quy tắc tắt thì không cảnh báo', () => {
    const off = { negativeNet: false, missingBank: false, payWithoutWork: false, changeVsPrevious: false, changePercent: 30 };
    expect(buildFinalizeWarnings([{ ...base, net: -1, hasBank: false, workUnits: 0, paidMinutes: 0 }], off)).toEqual([]);
  });
});
