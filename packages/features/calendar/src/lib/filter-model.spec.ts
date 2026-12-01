import { SCOPE_MANAGER } from '../test-support/fixtures';
import { effectiveUserIds, groupPeople, isChecked, peopleFilterLabel, toggleAmong, toggleMany, toggleSource } from './filter-model';

describe('bộ lọc', () => {
  const all = ['a', 'b', 'c'];

  it('toggleAmong: rỗng là tất cả; bỏ một mục thì còn các mục khác; chọn đủ thì về rỗng', () => {
    expect(isChecked([], 'a')).toBe(true);
    expect(toggleAmong(all, [], 'b')).toEqual(['a', 'c']);
    expect(toggleAmong(all, ['a', 'c'], 'b')).toEqual([]);
    expect(toggleAmong(all, ['a', 'c'], 'a')).toEqual(['c']);
  });

  it('toggleSource luôn giữ ít nhất một nguồn', () => {
    expect(toggleSource(['EVENT', 'LEAVE'], 'LEAVE')).toEqual(['EVENT']);
    expect(toggleSource(['EVENT'], 'EVENT', ['EVENT', 'LEAVE'])).toEqual(['EVENT', 'LEAVE']);
  });

  it('người đang xem: bỏ id ngoài phạm vi, rỗng thì chỉ mình', () => {
    expect(effectiveUserIds(['u-an', 'u-lạ'], SCOPE_MANAGER.people, 'u-me')).toEqual(['u-an']);
    expect(effectiveUserIds(['u-lạ'], SCOPE_MANAGER.people, 'u-me')).toEqual(['u-me']);
    // Chưa chọn ai: xem mọi người trong phạm vi (mình và cấp dưới); không có danh sách phạm vi thì chỉ mình.
    expect(effectiveUserIds([], SCOPE_MANAGER.people, 'u-me')).toEqual(SCOPE_MANAGER.people.map((person) => person.userId));
    expect(effectiveUserIds([], [], 'u-me')).toEqual(['u-me']);
  });

  it('nhãn bộ lọc người', () => {
    const people = SCOPE_MANAGER.people;
    expect(peopleFilterLabel(['u-me'], people, 'u-me')).toBe('Lịch của tôi');
    expect(peopleFilterLabel(['u-me', 'u-an', 'u-binh'], people, 'u-me')).toBe('Tất cả lịch');
    expect(peopleFilterLabel(['u-me', 'u-an'], people, 'u-me')).toBe('2 người');
    expect(peopleFilterLabel(['u-an'], people, 'u-me')).toBe('Nguyễn Văn An');
  });

  it('nhóm người: Tôi, Cấp dưới; tích cả nhóm', () => {
    const groups = groupPeople(SCOPE_MANAGER.people);
    expect(groups.map((group) => [group.label, group.people.length])).toEqual([['Tôi', 1], ['Cấp dưới', 2]]);
    expect(toggleMany(['u-me'], ['u-an', 'u-binh'])).toEqual(['u-me', 'u-an', 'u-binh']);
    expect(toggleMany(['u-me', 'u-an', 'u-binh'], ['u-an', 'u-binh'])).toEqual(['u-me']);
  });
});
