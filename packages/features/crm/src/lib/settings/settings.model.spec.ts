import { filterBySearch, foldSearch, matchesSearch, numberText, SETTINGS_GROUPS, settingsGroupOf, settingsTab, settingsTabInfo, validityText } from './settings.model';

describe('Mục lục Cấu hình', () => {
  it('mỗi mục có tên; tra được mục và nhóm', () => {
    for (const tab of SETTINGS_GROUPS.flatMap((group) => group.tabs)) expect(tab.label.length).toBeGreaterThan(2);
    expect(settingsTab('approval')).toBe('approval-flows');
    expect(settingsTabInfo('approval-flows').label).toBe('Quy trình duyệt');
    expect(settingsGroupOf('price-lists').label).toBe('Giá và khuyến mãi');
  });
});

describe('Tìm không dấu', () => {
  it('bỏ dấu, đ thành d, gộp khoảng trắng', () => {
    expect(foldSearch('  Đại   Lý Hà Nội ')).toBe('dai ly ha noi');
  });

  it('mọi từ phải có trong một trong các trường', () => {
    expect(matchesSearch('bang gia', 'BG-01', 'Bảng giá đại lý')).toBe(true);
    expect(matchesSearch('gia bg-01', 'BG-01', 'Bảng giá đại lý')).toBe(true);
    expect(matchesSearch('gia le', 'BG-01', 'Bảng giá đại lý')).toBe(false);
    expect(matchesSearch('', null)).toBe(true);
  });

  it('lọc danh sách; ô tìm trống giữ nguyên', () => {
    const rows = [{ code: 'A', name: 'Khách lẻ' }, { code: 'B', name: 'Đại lý' }];
    expect(filterBySearch(rows, 'dai', (row) => [row.code, row.name])).toEqual([rows[1]]);
    expect(filterBySearch(rows, '  ', (row) => [row.code, row.name])).toEqual(rows);
  });
});

describe('Chữ hiển thị', () => {
  it('hiệu lực theo ngày Việt Nam', () => {
    expect(validityText('2026-01-01', '2026-12-31')).toBe('01/01/2026 – 31/12/2026');
    expect(validityText('2026-01-01', null)).toBe('Từ 01/01/2026');
    expect(validityText(null, '2026-12-31')).toBe('Đến 31/12/2026');
    expect(validityText(null, undefined)).toBe('Không giới hạn');
  });

  it('số cho ô số: rỗng khi không có', () => {
    expect(numberText(12.5)).toBe('12.5');
    expect(numberText(0)).toBe('0');
    expect(numberText(null)).toBe('');
    expect(numberText(Number.NaN)).toBe('');
  });
});
