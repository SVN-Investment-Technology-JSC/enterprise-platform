import { assertReturnWithinIssued, remainingReturnLines } from './sales-return-policy.js';

const lines = [
  { id: 'l1', lineNo: 1, materialCode: 'CAP', direction: 'OUT' as const, quantity: 5, serials: undefined, lotNo: 'L01' },
  { id: 'l2', lineNo: 2, materialCode: 'MAY', direction: 'OUT' as const, quantity: 2, serials: ['SN1', 'SN2'], lotNo: undefined },
];

describe('nhập trả theo chứng từ xuất', () => {
  it('phần còn lại: số đã xuất trừ các dòng nhập trả cùng dòng gốc, serial cũng trừ (không phân biệt hoa thường)', () => {
    expect(remainingReturnLines(lines, [])).toEqual([
      { sourceLineId: 'l1', lineNo: 1, materialCode: 'CAP', quantity: 5, serials: [], lotNo: 'L01' },
      { sourceLineId: 'l2', lineNo: 2, materialCode: 'MAY', quantity: 2, serials: ['SN1', 'SN2'], lotNo: undefined },
    ]);
    const left = remainingReturnLines(lines, [
      { sourceLineId: 'l1', quantity: 1.5, serials: [] },
      { sourceLineId: 'l1', quantity: 1.2, serials: [] },
      { sourceLineId: 'l2', quantity: 1, serials: [' sn1 '] },
    ]);
    expect(left).toEqual([
      expect.objectContaining({ sourceLineId: 'l1', quantity: 2.3 }),
      expect.objectContaining({ sourceLineId: 'l2', quantity: 1, serials: ['SN2'] }),
    ]);
    expect(remainingReturnLines(lines, [{ sourceLineId: 'l1', quantity: 5, serials: [] }, { sourceLineId: 'l2', quantity: 2, serials: ['SN1', 'SN2'] }])).toEqual([]);
  });

  it('dòng nhập (chứng từ đảo) không tính; serial lệch số lượng thì để thủ kho chọn', () => {
    expect(remainingReturnLines([{ ...lines[0], direction: 'IN' }], [])).toEqual([]);
    expect(remainingReturnLines([lines[1]], [{ sourceLineId: 'l2', quantity: 1, serials: [] }])).toEqual([
      expect.objectContaining({ quantity: 1, serials: [] }),
    ]);
  });

  it('ghi sổ: tổng nhập trả không vượt số đã xuất của dòng gốc', () => {
    const sources = [{ lineId: 'l1', documentCode: 'PX-1', lineNo: 1, materialCode: 'CAP', quantity: 5 }];
    expect(() => assertReturnWithinIssued(sources, new Map([['l1', 3]]), new Map([['l1', 2]]))).not.toThrow();
    let caught: unknown;
    try {
      assertReturnWithinIssued(sources, new Map([['l1', 3]]), new Map([['l1', 2.5]]));
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: 'RETURN_EXCEEDS_ISSUED', statusCode: 409, details: { sourceLineId: 'l1', remaining: 2 } });
  });
});
