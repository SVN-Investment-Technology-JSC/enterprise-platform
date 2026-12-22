import { compileSearch, searchMatches, searchScore } from './search-match.js';

const q = (text: string) => compileSearch(text)!;

describe('search-match: luật khớp chung của ô tìm Dự án / Công việc', () => {
  it('chữ trống thì không tìm', () => {
    expect(compileSearch('   ')).toBeUndefined();
    expect(compileSearch(undefined)).toBeUndefined();
  });

  it('mỗi từ khớp ĐẦU một từ: "hong" không khớp "phòng", "không"', () => {
    expect(searchMatches(q('hong phong'), [{ text: 'Phòng Kinh doanh không dùng' }])).toBe(false);
    expect(searchMatches(q('hong phong'), [{ text: 'Nhà máy Hồng Phong' }])).toBe(true);
    expect(searchMatches(q('phon'), [{ text: 'Hồng Phong' }])).toBe(true);
  });

  it('gõ có dấu thì so dấu, không dấu thì bỏ qua dấu', () => {
    expect(searchMatches(q('hồng'), [{ text: 'Kho hông sau' }])).toBe(false);
    expect(searchMatches(q('hong'), [{ text: 'Kho hông sau' }])).toBe(true);
    expect(searchMatches(q('HỒNG'), [{ text: 'hồng phong' }])).toBe(true);
    expect(searchMatches(q('dich vu'), [{ text: 'Dịch vụ kỹ thuật' }])).toBe(true);
    expect(searchMatches(q('đức'), [{ text: 'Nguyễn Văn Đức' }])).toBe(true);
    expect(searchMatches(q('duc'), [{ text: 'Nguyễn Văn Đức' }])).toBe(true);
  });

  it('trường mã khớp bất kỳ đoạn nào; đủ mọi từ ở bất kỳ trường nào', () => {
    expect(searchMatches(q('024'), [{ text: 'DA-2024-01', substring: true }])).toBe(true);
    expect(searchMatches(q('024'), [{ text: 'DA-2024-01' }])).toBe(false);
    expect(searchMatches(q('tan an dien'), [{ text: 'Nhà máy Tân An' }, { text: 'Điện mặt trời' }])).toBe(true);
    expect(searchMatches(q('tan an gio'), [{ text: 'Nhà máy Tân An' }, { text: 'Điện mặt trời' }])).toBe(false);
  });

  it('xếp hạng: cụm liền nhau ở trường chính > cụm ở trường khác > rải rác; trùng hẳn tên cao nhất', () => {
    const search = q('hồng phong');
    const exact = searchScore(search, [{ text: 'Hồng Phong', primary: true }]);
    const inName = searchScore(search, [{ text: 'Nhà máy Hồng Phong', primary: true }]);
    const inDesc = searchScore(search, [{ text: 'Bảo trì', primary: true }, { text: 'Trạm Hồng Phong' }]);
    const scattered = searchScore(search, [{ text: 'Hồng Lĩnh', primary: true }, { text: 'Phòng Kỹ thuật' }]);
    expect(scattered).toBeGreaterThan(0);
    expect(exact).toBeGreaterThan(inName);
    expect(inName).toBeGreaterThan(inDesc);
    expect(inDesc).toBeGreaterThan(scattered);
  });
});
