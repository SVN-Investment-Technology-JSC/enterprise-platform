import { cycleOf, describeFirstDue, describeRepeat, firstOfNextMonth, nextMonday, quickStartDates, weekdayName } from './matrix-start-date';

describe('Ngày đến hạn đầu tiên của chu kỳ', () => {
  it('nói đúng thứ trong tuần', () => {
    expect(weekdayName('2026-12-04')).toBe('Thứ Sáu');
    expect(weekdayName('2026-11-29')).toBe('Chủ nhật');
    expect(weekdayName('không phải ngày')).toBe('');
    expect(weekdayName('2026-02-31')).toBe('');
  });

  it('chọn nhanh: hôm nay, thứ Hai tuần sau, mùng 1 tháng sau', () => {
    // 29/11/2026 là Chủ nhật.
    expect(quickStartDates('2026-11-29').map((entry) => entry.value)).toEqual(['2026-11-29', '2026-11-30', '2026-12-01']);
    // Thứ Hai hôm nay thì lấy thứ Hai kế tiếp, không phải chính hôm nay.
    expect(nextMonday('2026-11-30')).toBe('2026-12-07');
    expect(nextMonday('2026-12-04')).toBe('2026-12-07');
    expect(firstOfNextMonth('2026-12-31')).toBe('2027-01-01');
  });

  it('chu kỳ lấy từ danh mục, thiếu thì theo mã dựng sẵn, lạ thì một tháng như máy chủ', () => {
    expect(cycleOf({ id: 'x', intervalUnit: 'week', intervalCount: 2 })).toEqual({ unit: 'week', count: 2 });
    expect(cycleOf({ id: 'quarter' })).toEqual({ unit: 'month', count: 3 });
    expect(cycleOf({ id: 'khong-co' })).toEqual({ unit: 'month', count: 1 });
  });

  it('câu mở đầu nói rõ khi nào phiếu đầu tiên được tạo', () => {
    expect(describeFirstDue('2026-12-04', '2026-11-29')).toBe('Phiếu đầu tiên: Thứ Sáu 04/12/2026 (tạo khi tới ngày)');
    expect(describeFirstDue('2026-11-29', '2026-11-29')).toContain('hôm nay, tạo ngay sau khi lưu');
    // Ngày đã qua: bỏ các kỳ đã qua, nói mốc đầu tiên từ hôm nay (01/11 hằng tháng → 01/12).
    expect(describeFirstDue('2026-11-01', '2026-11-29', { unit: 'month', count: 1 })).toBe('Phiếu đầu tiên: Thứ Ba 01/12/2026 (các kỳ đã qua được bỏ qua)');
    expect(describeFirstDue('2026-11-01', '2026-11-29')).toContain('các kỳ đã qua sẽ được bỏ qua');
    expect(describeFirstDue('', '2026-11-29')).toBe('');
  });

  it('tuần: cộng 7 ngày kể từ chính ngày đó, không theo thứ Hai', () => {
    const week = describeRepeat('2026-12-04', { unit: 'week', count: 1 }, '2026-11-29');
    expect(week?.brief).toBe('Thứ Sáu hằng tuần');
    expect(week?.repeat).toBe('Sau đó mỗi tuần vào Thứ Sáu: 11/12, 18/12, 25/12…');
    expect(week?.warnings).toEqual([]);
    expect(describeRepeat('2026-12-04', { unit: 'week', count: 2 }, '2026-11-29')?.repeat).toBe('Sau đó cứ 2 tuần một lần vào Thứ Sáu: 18/12, 01/01/2027, 15/01/2027…');
  });

  it('tháng: cùng ngày hằng tháng; ngày 29 đến 31 có lời trấn an, quý là mỗi 3 tháng', () => {
    const month = describeRepeat('2026-12-04', { unit: 'month', count: 1 }, '2026-11-29');
    expect(month?.brief).toBe('Ngày 4 hằng tháng');
    expect(month?.repeat).toBe('Sau đó vào ngày 4 hằng tháng: 04/01/2027, 04/02/2027, 04/03/2027…');
    expect(month?.warnings).toEqual([]);

    const risky = describeRepeat('2026-12-31', { unit: 'month', count: 1 }, '2026-11-29');
    expect(risky?.warnings).toHaveLength(1);
    expect(risky?.warnings[0].tone).toBe('info');
    expect(risky?.warnings[0].short).toBe('Tháng nào ngắn hơn sẽ lấy ngày cuối tháng, tháng sau trở lại ngày 31.');
    expect(risky?.warnings[0].long).toContain('Ngày 31 không có ở mọi tháng');
    expect(risky?.warnings[0].long).not.toMatch(/lệch theo|tràn/);
    // 31/12 → 31/01 → 28/02 → 31/03: giữ ngày neo, không tràn sang đầu tháng sau.
    expect(risky?.repeat).toBe('Sau đó vào ngày 31 hằng tháng: 31/01/2027, 28/02/2027, 31/03/2027…');

    const quarter = describeRepeat('2026-12-04', { unit: 'month', count: 3 }, '2026-11-29');
    expect(quarter?.brief).toBe('Ngày 4, cứ 3 tháng một lần');
  });

  it('năm: cùng ngày hằng năm, ngày 29/02 có cảnh báo', () => {
    expect(describeRepeat('2026-12-04', { unit: 'year', count: 1 }, '2026-11-29')?.brief).toBe('Ngày 04/12 hằng năm');
    const leap = describeRepeat('2028-02-29', { unit: 'year', count: 1 }, '2026-11-29');
    expect(leap?.warnings).toHaveLength(1);
    expect(leap?.warnings[0].short).toContain('năm thường sẽ lấy 28/02');
    expect(leap?.repeat).toBe('Sau đó mỗi năm vào ngày 29/02: 28/02/2029, 28/02/2030, 28/02/2031…');
  });

  it('ngày đã qua: các kỳ đã qua được bỏ qua (không tạo bù), hôm nay hoặc tương lai thì không cảnh báo', () => {
    expect(describeRepeat('2026-11-29', { unit: 'week', count: 1 }, '2026-11-29')?.warnings).toEqual([]);
    expect(describeRepeat('2026-12-04', { unit: 'week', count: 1 }, '2026-11-29')?.warnings).toEqual([]);
    // 25/11 hằng tuần: mốc đầu tiên từ hôm nay là 02/12.
    const late = describeRepeat('2026-11-25', { unit: 'week', count: 1 }, '2026-11-29');
    expect(late?.warnings[0].short).toBe('Ngày đã qua: các kỳ đã qua sẽ được bỏ qua, phiếu đầu tiên vào Thứ Tư 02/12/2026.');
    expect(late?.warnings[0].long).toContain('không tạo phiếu bù');
    expect(late?.repeat).toBe('Sau đó mỗi tuần vào Thứ Tư: 09/12, 16/12, 23/12…');
    const backlog = describeRepeat('2026-01-01', { unit: 'month', count: 1 }, '2026-11-29');
    expect(backlog?.warnings[0].long).toContain('Phiếu đầu tiên vào Thứ Ba 01/12/2026');
    expect(JSON.stringify(backlog?.warnings)).not.toMatch(/bù \d|tạo bù \d/);
  });

  it('ngày không hợp lệ thì không mô tả', () => {
    expect(describeRepeat('', { unit: 'week', count: 1 }, '2026-11-29')).toBeUndefined();
  });
});
