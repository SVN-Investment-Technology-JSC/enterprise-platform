import { formatSignedVnd, groupPayslipLines, orderPayslips, signedLineAmount } from './payslip-view';

const slip = (id: string, issuedAt: string, adjusts?: string) => ({
  id,
  issuedAt,
  kind: adjusts ? ('ADJUSTMENT' as const) : ('REGULAR' as const),
  adjustsPayslipId: adjusts ?? null,
});

describe('orderPayslips', () => {
  it('phiếu điều chỉnh đứng ngay sau phiếu gốc, cũ trước mới sau; phiếu không có gốc giữ chỗ', () => {
    const rows = [
      slip('a2', '2026-12-09', 'p12'),
      slip('lost', '2026-12-08', 'khong-co'),
      slip('a1', '2026-12-07', 'p12'),
      slip('p12', '2026-12-01'),
      slip('p11', '2026-11-01'),
    ];
    expect(orderPayslips(rows).map((r) => r.id)).toEqual(['lost', 'p12', 'a1', 'a2', 'p11']);
  });

  it('phiếu cũ không có kind vẫn giữ thứ tự', () => {
    const rows = [{ id: 'x', issuedAt: '2026-01-01' }, { id: 'y', issuedAt: '2025-12-01' }];
    expect(orderPayslips(rows).map((r) => r.id)).toEqual(['x', 'y']);
  });
});

describe('groupPayslipLines', () => {
  const lines = [
    { name: 'Lương', type: 'EARNING', amount: 10_000_000, explanation: '' },
    { name: 'Tăng ca', type: 'OVERTIME', amount: 500_000, explanation: '' },
    { name: 'Bảo hiểm', type: 'STATUTORY_DEDUCTION', amount: 1_050_000, explanation: '' },
    { name: 'Thuế', type: 'TAX_DEDUCTION', amount: 200_000, explanation: '' },
  ];

  it('phiếu thường: thu nhập và khấu trừ theo loại, tổng dương', () => {
    const g = groupPayslipLines(lines);
    expect(g.earnings.map((l) => l.name)).toEqual(['Lương', 'Tăng ca']);
    expect(g.deductions.map((l) => l.name)).toEqual(['Bảo hiểm', 'Thuế']);
    expect(g.totalEarnings).toBe(10_500_000);
    expect(g.totalDeductions).toBe(1_250_000);
  });

  it('phiếu điều chỉnh: tổng là chênh lệch có dấu', () => {
    const g = groupPayslipLines(
      [
        { name: 'Thưởng', type: 'EARNING', amount: 300_000, explanation: '', change: 'DECREASE', delta: -300_000 },
        { name: 'Lương', type: 'EARNING', amount: 100_000, explanation: '', change: 'INCREASE', delta: 100_000 },
        { name: 'Thuế', type: 'TAX_DEDUCTION', amount: 20_000, explanation: '', change: 'DECREASE', delta: -20_000 },
      ],
      true,
    );
    expect(g.totalEarnings).toBe(-200_000);
    expect(g.totalDeductions).toBe(-20_000);
  });

  it('số có dấu', () => {
    expect(signedLineAmount(lines[2])).toBe(-1_050_000);
    expect(formatSignedVnd(1_500_000)).toBe('+1.500.000 đ');
    expect(formatSignedVnd(-20_000)).toBe('−20.000 đ');
    expect(formatSignedVnd(0)).toBe('0 đ');
  });
});
