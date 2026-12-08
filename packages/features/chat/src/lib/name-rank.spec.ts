import { bestNameRank, nameRank, rankByName } from './name-rank';

describe('nameRank', () => {
  it('từ cuối của tên lên đầu, rồi đầu từ khác, rồi khớp giữa', () => {
    expect(nameRank('Nguyễn Văn Tuyển', 'tuyển')).toBe(0);
    expect(nameRank('Tuyển Dụng Nhân Sự', 'tuyển')).toBe(2);
    expect(nameRank('Lê Tuyển Anh', 'tuyển')).toBe(2);
    expect(nameRank('Nguyễn Tuyển', 'tuy')).toBe(0);
    expect(nameRank('Xtuyển Anh', 'tuyển')).toBe(4);
    expect(nameRank('Hoàng Minh', 'tuyển')).toBe(Number.POSITIVE_INFINITY);
  });

  it('khớp đúng dấu cao hơn khớp bỏ dấu cùng hạng; gõ không dấu vẫn khớp', () => {
    expect(nameRank('Nguyễn Văn Tuyển', 'tuyển')).toBeLessThan(
      nameRank('Nguyen Van Tuyen', 'tuyển'),
    );
    expect(nameRank('Nguyễn Văn Tuyển', 'tuyen')).toBe(1);
    expect(nameRank('Văn Đạt', 'dat')).toBe(1);
    expect(nameRank('Văn Đạt', 'đạt')).toBe(0);
  });

  it('không phân biệt hoa thường; từ khoá nhiều từ; từ khoá rỗng', () => {
    expect(nameRank('NGUYỄN VĂN TUYỂN', 'Tuyển')).toBe(0);
    expect(nameRank('Nguyễn Văn Tuyển', 'văn tuyển')).toBe(0);
    expect(nameRank('Nguyễn Văn Tuyển', '  ')).toBe(0);
  });

  it('bestNameRank lấy tên tốt nhất (tên gợi nhớ hoặc tên thật)', () => {
    expect(bestNameRank(['Tuyển Dụng', 'Anh Tuyển'], 'tuyển')).toBe(0);
    expect(bestNameRank([null, undefined], 'x')).toBe(Number.POSITIVE_INFINITY);
  });

  it('rankByName: ổn định theo thứ tự đưa vào trong cùng hạng, không khớp xuống cuối', () => {
    const people = [
      'Tuyển Dụng',
      'Phạm Quang Tuyển',
      'Trần Tuyển Văn',
      'Đỗ Văn Tuyển',
      'Hoa Mai',
    ];
    expect(rankByName(people, 'tuyển', (name) => [name])).toEqual([
      'Phạm Quang Tuyển',
      'Đỗ Văn Tuyển',
      'Tuyển Dụng',
      'Trần Tuyển Văn',
      'Hoa Mai',
    ]);
    expect(rankByName(people, '', (name) => [name])).toEqual(people);
  });
});
