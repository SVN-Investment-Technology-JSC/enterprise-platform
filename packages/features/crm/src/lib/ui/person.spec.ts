import type { CrmPerson } from '@enterprise-platform/contracts-crm';
import { peopleOptions } from '../crm-context';
import { initialsOf, personOptions } from './person';

const PEOPLE: CrmPerson[] = [
  { userId: 'u1', displayName: 'Nguyễn Văn An' },
  { userId: 'u2', displayName: 'Trần Thị Bình', inactive: true },
];

describe('người đã nghỉ', () => {
  it('không vào ô chọn người', () => {
    expect(personOptions(PEOPLE).map((option) => option.value)).toEqual(['u1']);
    expect(personOptions(PEOPLE, 'u2').map((option) => option.value)).toEqual(['u1']);
    expect(peopleOptions(PEOPLE).map((option) => option.value)).toEqual(['u1']);
  });

  it('chữ cái đầu bỏ đuôi "(đã nghỉ)"', () => {
    expect(initialsOf('Trần Thị Bình (đã nghỉ)')).toBe('TB');
    expect(initialsOf('Nguyễn Văn An')).toBe('NA');
  });
});
