import { addCycle, anchorDayOf, firstDueDate, isDateOnly, startOfVietnamDay } from './next-due.js';

/** Ngày giờ Việt Nam của một mốc, dạng YYYY-MM-DD. */
const vnDate = (date: Date) => new Date(date.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);

/** Cộng liên tiếp `steps` chu kỳ từ một ngày (00:00 giờ Việt Nam), trả danh sách ngày đã qua. */
function walk(start: string, unit: string, count: number, steps: number, anchorDay?: number): string[] {
  const out: string[] = [];
  let due = startOfVietnamDay(start);
  for (let index = 0; index < steps; index += 1) {
    due = addCycle(due, unit, count, anchorDay);
    out.push(vnDate(due));
  }
  return out;
}

describe('addCycle: cộng tháng giữ ngày neo', () => {
  it('31/01 cộng từng tháng: 28/02, 31/03, 30/04, 31/05 (không tràn sang tháng sau)', () => {
    expect(walk('2026-01-31', 'month', 1, 5, 31)).toEqual(['2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30']);
  });

  it('năm nhuận: 31/01/2028 -> 29/02/2028', () => {
    expect(walk('2028-01-31', 'month', 1, 2, 31)).toEqual(['2028-02-29', '2028-03-31']);
  });

  it('không có ngày neo thì lấy ngày của chính hạn đang cộng', () => {
    expect(vnDate(addCycle(startOfVietnamDay('2026-01-31'), 'month', 1))).toBe('2026-02-28');
    // Không neo: 28/02 + 1 tháng = 28/03 (neo mất ngày 31 vì không được truyền).
    expect(vnDate(addCycle(startOfVietnamDay('2026-02-28'), 'month', 1))).toBe('2026-03-28');
  });

  it('ngày neo được ưu tiên hơn ngày của hạn hiện tại', () => {
    expect(vnDate(addCycle(startOfVietnamDay('2026-02-28'), 'month', 1, 31))).toBe('2026-03-31');
    expect(vnDate(addCycle(startOfVietnamDay('2026-02-28'), 'month', 1, 30))).toBe('2026-03-30');
  });

  it('quý (3 tháng) giữ neo: 30/11 -> 28/02 -> 30/05', () => {
    expect(walk('2026-11-30', 'month', 3, 2, 30)).toEqual(['2027-02-28', '2027-05-30']);
  });

  it('qua năm mới và nhiều tháng một lần', () => {
    expect(walk('2026-11-15', 'month', 2, 2, 15)).toEqual(['2027-01-15', '2027-03-15']);
    expect(vnDate(addCycle(startOfVietnamDay('2026-12-31'), 'month', 1, 31))).toBe('2027-01-31');
  });

  it('năm: neo 29/02 rơi về 28/02 năm thường và trở lại 29/02 năm nhuận', () => {
    expect(walk('2024-02-29', 'year', 1, 4, 29)).toEqual(['2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29']);
    expect(walk('2026-03-15', 'year', 2, 1, 15)).toEqual(['2028-03-15']);
  });

  it('tuần và ngày cộng đúng số ngày, kể cả qua cuối tháng, bỏ qua ngày neo', () => {
    expect(walk('2026-01-28', 'week', 1, 2, 31)).toEqual(['2026-02-04', '2026-02-11']);
    expect(walk('2026-02-27', 'day', 3, 2)).toEqual(['2026-03-02', '2026-03-05']);
    expect(walk('2026-12-30', 'week', 2, 1)).toEqual(['2027-01-13']);
  });

  it('đơn vị lạ và count sai rơi về 1 tháng / 1 chu kỳ', () => {
    expect(vnDate(addCycle(startOfVietnamDay('2026-01-31'), 'fortnight', 1, 31))).toBe('2026-02-28');
    expect(vnDate(addCycle(startOfVietnamDay('2026-01-10'), 'month', 0, 10))).toBe('2026-02-10');
    expect(vnDate(addCycle(startOfVietnamDay('2026-01-10'), 'week', Number.NaN))).toBe('2026-01-17');
  });

  it('tính theo lịch giờ Việt Nam: hạn 00:00 Việt Nam (17:00 UTC hôm trước) không bị lệch ngày', () => {
    const due = new Date('2026-01-30T17:00:00.000Z'); // 31/01 00:00 giờ Việt Nam
    expect(addCycle(due, 'month', 1, 31).toISOString()).toBe('2026-02-27T17:00:00.000Z'); // 28/02 00:00 giờ Việt Nam
  });

  it('giữ nguyên giờ trong ngày của hạn cũ lưu ở 07:00 giờ Việt Nam (nửa đêm UTC)', () => {
    expect(addCycle(new Date('2026-01-31T00:00:00.000Z'), 'month', 1, 31).toISOString()).toBe('2026-02-28T00:00:00.000Z');
  });

  it('ngày neo ngoài 1..31 bị bỏ qua', () => {
    expect(vnDate(addCycle(startOfVietnamDay('2026-01-20'), 'month', 1, 0))).toBe('2026-02-20');
    expect(vnDate(addCycle(startOfVietnamDay('2026-01-20'), 'month', 1, 40))).toBe('2026-02-20');
  });
});

describe('firstDueDate: ngày bắt đầu trong quá khứ', () => {
  it('ngày bắt đầu hôm nay hoặc tương lai: giữ nguyên', () => {
    expect(firstDueDate('2026-11-29', '2026-11-29', 'week', 1)).toBe('2026-11-29');
    expect(firstDueDate('2027-01-05', '2026-11-29', 'month', 1)).toBe('2027-01-05');
  });

  it('tuần: dời tới kỳ sắp tới đúng thứ trong tuần, không sinh bù', () => {
    // 05/10/2026 là thứ Hai; hôm nay 29/11/2026 (Chủ nhật) -> thứ Hai kế tiếp 30/11.
    expect(firstDueDate('2026-10-05', '2026-11-29', 'week', 1)).toBe('2026-11-30');
    // đúng ngày thuộc nhịp thì lấy chính hôm nay
    expect(firstDueDate('2026-10-05', '2026-11-30', 'week', 1)).toBe('2026-11-30');
    // chu kỳ 2 tuần
    expect(firstDueDate('2026-10-05', '2026-11-29', 'week', 2)).toBe('2026-11-30');
    expect(firstDueDate('2026-10-05', '2026-12-01', 'week', 2)).toBe('2026-12-14');
  });

  it('ngày: chu kỳ 3 ngày giữ nhịp', () => {
    expect(firstDueDate('2026-11-20', '2026-11-29', 'day', 3)).toBe('2026-11-29');
    expect(firstDueDate('2026-11-20', '2026-11-30', 'day', 3)).toBe('2026-12-02');
  });

  it('tháng: giữ ngày neo, dời tới tháng sắp tới', () => {
    expect(firstDueDate('2026-01-31', '2026-11-29', 'month', 1)).toBe('2026-11-30');
    expect(firstDueDate('2026-01-31', '2026-12-01', 'month', 1)).toBe('2026-12-31');
    expect(firstDueDate('2026-01-15', '2026-11-29', 'month', 1)).toBe('2026-12-15');
    expect(firstDueDate('2026-01-15', '2026-11-15', 'month', 1)).toBe('2026-11-15');
  });

  it('quý: nhịp 3 tháng từ ngày đã chọn', () => {
    expect(firstDueDate('2026-01-31', '2026-11-29', 'month', 3)).toBe('2027-01-31');
    expect(firstDueDate('2026-02-10', '2026-11-29', 'month', 3)).toBe('2027-02-10');
  });

  it('năm: neo 29/02 và nhiều năm trong quá khứ', () => {
    expect(firstDueDate('2024-02-29', '2026-11-29', 'year', 1)).toBe('2027-02-28');
    expect(firstDueDate('2024-02-29', '2028-01-01', 'year', 1)).toBe('2028-02-29');
    expect(firstDueDate('2000-06-01', '2026-11-29', 'year', 1)).toBe('2027-06-01');
  });

  it('khớp từng bước với cộng tuần tự addCycle (kiểm chéo nhiều tổ hợp)', () => {
    const today = '2026-11-29';
    for (const start of ['2025-01-31', '2025-02-28', '2024-02-29', '2026-03-30', '2026-11-01', '2020-12-31']) {
      for (const [unit, count] of [['day', 1], ['day', 10], ['week', 1], ['week', 3], ['month', 1], ['month', 3], ['month', 5], ['year', 1]] as const) {
        const anchor = Number(start.slice(8, 10));
        let due = startOfVietnamDay(start);
        while (vnDate(due) < today) due = addCycle(due, unit, count, anchor);
        expect(firstDueDate(start, today, unit, count)).toBe(vnDate(due));
      }
    }
  });

  it('lịch bắt đầu từ rất lâu không lặp vô hạn', () => {
    expect(firstDueDate('1900-01-01', '2026-11-29', 'day', 1)).toBe('2026-11-29');
    expect(firstDueDate('1900-01-31', '2026-11-29', 'month', 1)).toBe('2026-11-30');
  });
});

describe('ngày dạng YYYY-MM-DD', () => {
  it('isDateOnly loại ngày không có thật và kiểu sai', () => {
    expect(isDateOnly('2026-02-28')).toBe(true);
    expect(isDateOnly('2024-02-29')).toBe(true);
    expect(isDateOnly('2026-02-29')).toBe(false);
    expect(isDateOnly('2026-13-01')).toBe(false);
    expect(isDateOnly('2026-1-1')).toBe(false);
    expect(isDateOnly('2026-11-10T00:00:00Z')).toBe(false);
    expect(isDateOnly(undefined)).toBe(false);
  });

  it('startOfVietnamDay là 00:00 giờ Việt Nam; anchorDayOf lấy ngày trong tháng', () => {
    expect(startOfVietnamDay('2026-11-20').toISOString()).toBe('2026-11-19T17:00:00.000Z');
    expect(anchorDayOf('2026-01-31')).toBe(31);
    expect(anchorDayOf('rac')).toBeUndefined();
  });
});
