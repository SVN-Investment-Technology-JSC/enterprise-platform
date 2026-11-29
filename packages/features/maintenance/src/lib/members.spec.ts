import { uniqueMembers } from './members';

describe('uniqueMembers', () => {
  it('cùng một người xuất hiện nhiều lần (nhiều đơn vị, kiêm nhiệm) chỉ còn một dòng, không phân biệt hoa thường của mã', () => {
    const list = uniqueMembers([
      { userId: 'U-1', displayName: 'Nguyễn Văn An' },
      { userId: 'u-1', displayName: 'Nguyễn Văn An' },
      { userId: 'u-2', displayName: 'Bùi Thị Bình' },
      { userId: 'u-1', displayName: 'Nguyễn Văn An (Phòng Kỹ thuật)' },
    ]);
    expect(list.map((member) => member.userId)).toEqual(['u-2', 'U-1']);
  });

  it('bỏ dòng thiếu mã hoặc tên; xếp theo tên tiếng Việt', () => {
    const list = uniqueMembers([{ userId: 'a', displayName: 'Ăn' }, { userId: 'b' }, { displayName: 'Không mã' }, { userId: 'c', displayName: 'An' }, { userId: 'd', displayName: '  ' }]);
    expect(list.map((member) => member.displayName)).toEqual(['An', 'Ăn']);
    expect(uniqueMembers(undefined)).toEqual([]);
  });
});
