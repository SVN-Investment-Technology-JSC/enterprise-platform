import type { SocialDirectoryPerson } from '@enterprise-platform/contracts-social';
import {
  NO_UNIT,
  allUnitOptions,
  countLabel,
  filterDirectory,
  foldText,
  phoneDigits,
  readStoredView,
  sortDirectory,
  telHref,
  unitOptions,
} from './directory.model';

const people: readonly SocialDirectoryPerson[] = [
  { userId: 'a', displayName: 'Nguyễn Văn An', unitName: 'Phòng Kế toán', position: 'Kế toán trưởng', phone: '0901 234 567', employeeCode: 'NV001', email: 'an@svn.vn' },
  { userId: 'b', displayName: 'Đào Thị Bình', unitName: 'Phòng Kế toán', position: 'Kế toán viên', phone: '+84 912.000.111' },
  { userId: 'c', displayName: 'Trần Công Chính', unitName: 'Phòng Kỹ thuật', position: 'Trưởng phòng', phone: '(028) 3822 1234' },
  { userId: 'd', displayName: 'Lê Dung', position: 'Thực tập', email: 'dung@svn.vn' },
];
const names = (list: readonly SocialDirectoryPerson[]) => list.map((person) => person.displayName);

describe('bỏ dấu và chữ số điện thoại', () => {
  it('bỏ dấu tiếng Việt và đổi đ', () => {
    expect(foldText('Nguyễn Đào Đức')).toBe('nguyen dao duc');
  });

  it('chuẩn hoá số: bỏ ký tự trình bày, +84 và 84 về 0', () => {
    expect(phoneDigits('0901 234 567')).toBe('0901234567');
    expect(phoneDigits('+84 901.234.567')).toBe('0901234567');
    expect(phoneDigits('84901234567')).toBe('0901234567');
    expect(phoneDigits('(028) 3822-1234')).toBe('02838221234');
  });

  it('dựng liên kết tel: sạch, giữ dấu + đầu', () => {
    expect(telHref('0901 234 567')).toBe('tel:0901234567');
    expect(telHref(' +84 912.000.111 ')).toBe('tel:+84912000111');
  });
});

describe('filterDirectory', () => {
  it('tìm theo tên không dấu, nhiều từ theo thứ tự bất kỳ', () => {
    expect(names(filterDirectory(people, { query: 'nguyen an' }))).toEqual(['Nguyễn Văn An']);
    expect(names(filterDirectory(people, { query: 'binh dao' }))).toEqual(['Đào Thị Bình']);
  });

  it('tìm theo phòng ban, chức danh, mã nhân viên và email', () => {
    expect(names(filterDirectory(people, { query: 'ky thuat' }))).toEqual(['Trần Công Chính']);
    // Mọi từ phải có ở đâu đó trong hồ sơ: An có "trưởng" (chức danh) và "Phòng" (phòng ban) nên cũng khớp.
    expect(names(filterDirectory(people, { query: 'truong phong' }))).toEqual(['Nguyễn Văn An', 'Trần Công Chính']);
    expect(names(filterDirectory(people, { query: 'thuc tap' }))).toEqual(['Lê Dung']);
    expect(names(filterDirectory(people, { query: 'nv001' }))).toEqual(['Nguyễn Văn An']);
    expect(names(filterDirectory(people, { query: 'dung@svn' }))).toEqual(['Lê Dung']);
  });

  it('tìm số bỏ qua khoảng trắng, dấu chấm, ngoặc và mã nước', () => {
    expect(names(filterDirectory(people, { query: '0901234' }))).toEqual(['Nguyễn Văn An']);
    expect(names(filterDirectory(people, { query: '0901 234 567' }))).toEqual(['Nguyễn Văn An']);
    expect(names(filterDirectory(people, { query: '912-000' }))).toEqual(['Đào Thị Bình']);
    expect(names(filterDirectory(people, { query: '0912000111' }))).toEqual(['Đào Thị Bình']);
    expect(names(filterDirectory(people, { query: '+84901234567' }))).toEqual(['Nguyễn Văn An']);
    expect(names(filterDirectory(people, { query: '028 3822' }))).toEqual(['Trần Công Chính']);
  });

  it('lọc theo phòng ban và người chưa có phòng', () => {
    expect(names(filterDirectory(people, { unit: 'Phòng Kế toán' }))).toEqual(['Nguyễn Văn An', 'Đào Thị Bình']);
    expect(names(filterDirectory(people, { unit: NO_UNIT }))).toEqual(['Lê Dung']);
    expect(names(filterDirectory(people, { unit: 'Phòng Kế toán', query: 'bin' }))).toEqual(['Đào Thị Bình']);
  });

  it('từ khoá trống trả cả danh sách, không khớp trả rỗng', () => {
    expect(filterDirectory(people, { query: '   ' })).toHaveLength(4);
    expect(filterDirectory(people, { query: 'khong co ai' })).toEqual([]);
  });
});

describe('unitOptions', () => {
  it('đếm theo từ khoá, phòng đông nhất trước, "Chưa có phòng ban" cuối', () => {
    expect(unitOptions(people)).toEqual([
      { value: 'Phòng Kế toán', label: 'Phòng Kế toán', count: 2 },
      { value: 'Phòng Kỹ thuật', label: 'Phòng Kỹ thuật', count: 1 },
      { value: NO_UNIT, label: 'Chưa có phòng ban', count: 1 },
    ]);
    expect(unitOptions(people, 'ke toan')).toEqual([{ value: 'Phòng Kế toán', label: 'Phòng Kế toán', count: 2 }]);
  });

  it('allUnitOptions không phụ thuộc từ khoá', () => {
    expect(allUnitOptions(people).map((option) => option.value)).toEqual(['Phòng Kế toán', 'Phòng Kỹ thuật', NO_UNIT]);
  });

  it('không có người thiếu phòng thì không có mục "Chưa có phòng ban"', () => {
    expect(unitOptions(people.slice(0, 3)).some((option) => option.value === NO_UNIT)).toBe(false);
  });
});

describe('sortDirectory', () => {
  it('sắp theo tên tiếng Việt, tăng và giảm, không đổi mảng gốc', () => {
    const before = names(people);
    expect(names(sortDirectory(people, 'name', 'asc'))).toEqual(['Đào Thị Bình', 'Lê Dung', 'Nguyễn Văn An', 'Trần Công Chính']);
    expect(names(sortDirectory(people, 'name', 'desc'))).toEqual(['Trần Công Chính', 'Nguyễn Văn An', 'Lê Dung', 'Đào Thị Bình']);
    expect(names(people)).toEqual(before);
  });

  it('ô trống luôn nằm cuối kể cả khi giảm dần', () => {
    expect(sortDirectory(people, 'phone', 'asc').at(-1)?.displayName).toBe('Lê Dung');
    expect(sortDirectory(people, 'phone', 'desc').at(-1)?.displayName).toBe('Lê Dung');
    expect(names(sortDirectory(people, 'unit', 'asc')).at(-1)).toBe('Lê Dung');
  });

  it('bằng nhau thì theo tên', () => {
    expect(names(sortDirectory(people, 'unit', 'asc')).slice(0, 2)).toEqual(['Đào Thị Bình', 'Nguyễn Văn An']);
  });
});

describe('nhãn và kiểu xem lưu máy', () => {
  it('nhãn đếm', () => {
    expect(countLabel(4, 4)).toBe('4 người');
    expect(countLabel(2, 4)).toBe('2 / 4 người');
  });

  it('đọc kiểu xem đã lưu, mặc định là thẻ và không vỡ khi storage lỗi', () => {
    expect(readStoredView({ getItem: () => 'table' })).toBe('table');
    expect(readStoredView({ getItem: () => 'x' })).toBe('cards');
    expect(readStoredView(undefined)).toBe('cards');
    expect(
      readStoredView({
        getItem: () => {
          throw new Error('blocked');
        },
      }),
    ).toBe('cards');
  });
});
