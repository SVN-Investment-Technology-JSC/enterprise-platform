import { BadRequestException } from '@nestjs/common';
import { loadMyCompOff, parseMyCompOffPaging, parseMyLeaveYear } from './hrm-my-leave.js';

describe('Phép của tôi: tham số truy vấn', () => {
  it('năm: trống là năm hiện tại, số nguyên hợp lý được nhận, còn lại bị từ chối', () => {
    expect(parseMyLeaveYear(undefined)).toBe(Number(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).slice(0, 4)));
    expect(parseMyLeaveYear('2026')).toBe(2026);
    for (const bad of ['abc', '2026.5', '1999', '2101', '-1'])
      expect(() => parseMyLeaveYear(bad)).toThrow(BadRequestException);
  });

  it('phân trang: mặc định trang 1 và 20 dòng, trần 100 dòng, giá trị sai bị từ chối', () => {
    expect(parseMyCompOffPaging(undefined, undefined)).toEqual({ page: 1, pageSize: 20 });
    expect(parseMyCompOffPaging('3', '50')).toEqual({ page: 3, pageSize: 50 });
    expect(parseMyCompOffPaging('1', '5000')).toEqual({ page: 1, pageSize: 100 });
    for (const [page, size] of [['0', undefined], ['-2', undefined], ['x', undefined], [undefined, '0'], [undefined, '1.5']] as const)
      expect(() => parseMyCompOffPaging(page, size)).toThrow(BadRequestException);
  });
});

describe('Phép của tôi: quỹ nghỉ bù khi quy tắc tắt', () => {
  it('trả enabled=false và không truy vấn sổ quỹ', async () => {
    const query = jest.fn(async () => ({ rows: [], rowCount: 0 }));
    const data = await loadMyCompOff({ query } as never, 'tenant', 'employee', { page: 2, pageSize: 10 }, '2026-12-01');
    expect(data).toMatchObject({
      enabled: false,
      employeeId: 'employee',
      asOf: '2026-12-01',
      available: 0,
      reserved: 0,
      lots: [],
      entries: [],
      pagination: { page: 2, pageSize: 10, total: 0 },
    });
    expect((query.mock.calls as unknown[][]).some(([sql]) => String(sql).includes('comp_off_ledger'))).toBe(false);
  });
});
