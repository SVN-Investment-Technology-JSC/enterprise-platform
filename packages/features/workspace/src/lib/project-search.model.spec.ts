import {
  EMPTY_PROJECT_SEARCH,
  PROJECT_SEARCH_FIELDS,
  matchProjectSearch,
  parseProjectSearch,
  projectSearchScore,
  type ProjectSearchContext,
  type SearchableProject,
} from './project-search.model';

const project: SearchableProject = {
  code: 'DA-2026-014',
  name: 'Dịch vụ kỹ thuật nhà máy Tân An',
  description: 'Bảo trì định kỳ hệ thống điện mặt trời',
  customerId: 'c1',
  ownerUserId: 'u1',
  tagIds: ['t1', 't2'],
};
const context: ProjectSearchContext = {
  customerName: (id) => (id === 'c1' ? 'Công ty Cổ phần Tân An Phát' : ''),
  personName: (id) => (id === 'u1' ? 'Nguyễn Văn Đức' : ''),
  tagName: (id) => ({ t1: 'Ưu tiên', t2: 'Điện mặt trời' })[id] ?? '',
};
const search = (q: string, fields = PROJECT_SEARCH_FIELDS) => ({ q, fields });

describe('matchProjectSearch', () => {
  it('ô trống khớp mọi dự án', () => {
    expect(matchProjectSearch(project, EMPTY_PROJECT_SEARCH, context)).toBe(true);
    expect(matchProjectSearch(project, search('   '), context)).toBe(true);
  });

  it('không phân biệt hoa thường và dấu', () => {
    expect(matchProjectSearch(project, search('dich vu ky thuat'), context)).toBe(true);
    expect(matchProjectSearch(project, search('DỊCH VỤ'), context)).toBe(true);
    expect(matchProjectSearch(project, search('da-2026-014'), context)).toBe(true);
    expect(matchProjectSearch(project, search('nguyen van duc'), context)).toBe(true);
  });

  it('nhiều từ: dự án phải chứa tất cả, mỗi từ ở trường nào cũng được', () => {
    expect(matchProjectSearch(project, search('tan an dien'), context)).toBe(true);
    expect(matchProjectSearch(project, search('tan an khong-co'), context)).toBe(false);
  });

  it('chỉ tìm trong các trường đã chọn ("Tìm theo")', () => {
    expect(matchProjectSearch(project, search('phat', ['customer']), context)).toBe(true);
    expect(matchProjectSearch(project, search('phat', ['name', 'code']), context)).toBe(false);
    expect(matchProjectSearch(project, search('uu tien', ['tag']), context)).toBe(true);
    expect(matchProjectSearch(project, search('duc', ['owner']), context)).toBe(true);
    expect(matchProjectSearch(project, search('bao tri', ['description']), context)).toBe(true);
    expect(matchProjectSearch(project, search('bao tri', ['name']), context)).toBe(false);
  });

  it('thiếu mô tả, khách hàng, nhãn thì không lỗi', () => {
    const bare: SearchableProject = { code: 'X1', name: 'Dự án trống', ownerUserId: 'u9' };
    expect(matchProjectSearch(bare, search('trong'), context)).toBe(true);
    expect(matchProjectSearch(bare, search('khach'), context)).toBe(false);
  });
});

describe('parseProjectSearch', () => {
  it('giá trị hỏng về mặc định, trường lạ bị bỏ, cắt chữ quá dài', () => {
    expect(parseProjectSearch(undefined)).toEqual(EMPTY_PROJECT_SEARCH);
    expect(parseProjectSearch('x')).toEqual(EMPTY_PROJECT_SEARCH);
    expect(parseProjectSearch({ q: 5, fields: 'x' })).toEqual(EMPTY_PROJECT_SEARCH);
    expect(parseProjectSearch({ q: 'abc', fields: ['name', 'la'] })).toEqual({ q: 'abc', fields: ['name'] });
    expect(parseProjectSearch({ q: 'abc', fields: ['la'] }).fields).toEqual(PROJECT_SEARCH_FIELDS);
    expect(parseProjectSearch({ q: 'a'.repeat(500) }).q).toHaveLength(120);
  });
});

describe('độ chính xác: khớp đầu từ, so dấu khi gõ có dấu, xếp theo liên quan', () => {
  const make = (code: string, name: string, description = ''): SearchableProject => ({ code, name, description, ownerUserId: 'u1' });
  const hongPhong = make('DA-01', 'Nhà máy Hồng Phong', 'Lắp đặt trạm biến áp');
  const phongBan = make('DA-02', 'Cải tạo phòng họp', 'Phòng Kinh doanh không dùng nữa');
  const hongPhongRai = make('DA-03', 'Bảo trì Hồng Lĩnh', 'Bàn giao cho Phòng Kỹ thuật');
  const hongKhac = make('DA-04', 'Kho hông sau', 'Phong thủy');

  it('"hong" không còn khớp giữa từ ("phòng", "không")', () => {
    expect(matchProjectSearch(phongBan, search('hong phong'), context)).toBe(false);
    expect(matchProjectSearch(hongPhong, search('hong phong'), context)).toBe(true);
  });

  it('gõ có dấu thì so cả dấu: "hồng" không khớp "hông"', () => {
    expect(matchProjectSearch(hongKhac, search('hồng phong'), context)).toBe(false);
    expect(matchProjectSearch(hongKhac, search('hong phong'), context)).toBe(true);
    expect(matchProjectSearch(hongPhong, search('hồng phong'), context)).toBe(true);
  });

  it('mã dự án vẫn khớp bất kỳ đoạn nào', () => {
    expect(matchProjectSearch(hongPhong, search('a-01'), context)).toBe(true);
  });

  it('cụm từ liền nhau trong tên xếp trên khớp rải rác', () => {
    const exact = projectSearchScore(hongPhong, search('hồng phong'), context);
    const scattered = projectSearchScore(hongPhongRai, search('hồng phong'), context);
    expect(scattered).toBeGreaterThan(0);
    expect(exact).toBeGreaterThan(scattered);
  });
});
