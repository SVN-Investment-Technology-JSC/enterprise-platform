import type { SocialDirectoryPerson } from '@enterprise-platform/contracts-social';

/** Mọi so khớp đều bỏ dấu tiếng Việt và phân biệt hoa thường: "nguyen" tìm ra "Nguyễn". */
export function foldText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

/**
 * Chữ số của một số điện thoại để so sánh: bỏ khoảng trắng, dấu chấm, gạch, ngoặc; mã nước `+84`/`84` đổi về `0` đầu
 * nên "+84 901 234 567" và "0901.234.567" là cùng một số.
 */
export function phoneDigits(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (/^84\d{8,10}$/.test(digits)) return `0${digits.slice(2)}`;
  return digits;
}

/** Liên kết `tel:` giữ dấu `+` đầu và bỏ mọi ký tự trình bày. */
export function telHref(phone: string): string {
  const trimmed = phone.trim();
  const digits = trimmed.replace(/\D/g, '');
  return `tel:${trimmed.startsWith('+') ? '+' : ''}${digits}`;
}

const PHONE_LIKE = /^[\d\s.+\-()]+$/;

interface Indexed {
  readonly person: SocialDirectoryPerson;
  readonly haystack: string;
  readonly digits: string;
}

const indexCache = new WeakMap<readonly SocialDirectoryPerson[], readonly Indexed[]>();

/** Dựng chỉ mục tìm kiếm một lần cho cả danh sách (danh sách đổi thì dựng lại). */
function indexOf(people: readonly SocialDirectoryPerson[]): readonly Indexed[] {
  const hit = indexCache.get(people);
  if (hit) return hit;
  const built = people.map((person) => ({
    person,
    haystack: foldText(
      [person.displayName, person.unitName, person.position, person.employeeCode, person.email, person.phone]
        .filter(Boolean)
        .join(' '),
    ),
    digits: person.phone ? phoneDigits(person.phone) : '',
  }));
  indexCache.set(people, built);
  return built;
}

function matchesText(entry: Indexed, query: string): boolean {
  const folded = foldText(query.trim());
  if (!folded) return true;
  // Gõ số điện thoại: so theo chữ số (bỏ khoảng trắng/dấu), vẫn cho khớp cả trong mã nhân viên, tên...
  if (PHONE_LIKE.test(folded)) {
    const digits = phoneDigits(folded);
    if (digits.length >= 2 && entry.digits.includes(digits)) return true;
    if (entry.haystack.includes(folded)) return true;
    return false;
  }
  return folded.split(/\s+/).every((token) => entry.haystack.includes(token));
}

export const NO_UNIT = '__none__';

export interface DirectoryFilter {
  readonly query?: string;
  /** Tên phòng ban cần lọc, hoặc `NO_UNIT` cho người chưa có phòng ban. Vắng là tất cả. */
  readonly unit?: string;
}

const unitKey = (person: SocialDirectoryPerson): string => person.unitName ?? NO_UNIT;

/** Lọc theo từ khoá và phòng ban; giữ nguyên thứ tự đầu vào. */
export function filterDirectory(people: readonly SocialDirectoryPerson[], filter: DirectoryFilter): SocialDirectoryPerson[] {
  const query = filter.query ?? '';
  return indexOf(people)
    .filter((entry) => (!filter.unit || unitKey(entry.person) === filter.unit) && matchesText(entry, query))
    .map((entry) => entry.person);
}

export interface UnitOption {
  /** Tên phòng ban, hoặc `NO_UNIT`. */
  readonly value: string;
  readonly label: string;
  /** Số người khớp từ khoá hiện tại thuộc phòng này. */
  readonly count: number;
}

/**
 * Các phòng ban để lọc, kèm số người khớp từ khoá hiện tại (không tính bộ lọc phòng ban nên đổi phòng không làm số nhảy).
 * Phòng nhiều người nhất đứng trước; "Chưa có phòng ban" đứng cuối và chỉ hiện khi có người.
 */
export function unitOptions(people: readonly SocialDirectoryPerson[], query = ''): UnitOption[] {
  const counts = new Map<string, number>();
  for (const entry of indexOf(people)) {
    if (!matchesText(entry, query)) continue;
    const key = unitKey(entry.person);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const collator = new Intl.Collator('vi');
  const named = [...counts.entries()]
    .filter(([key]) => key !== NO_UNIT)
    .map(([key, count]) => ({ value: key, label: key, count }))
    .sort((a, b) => b.count - a.count || collator.compare(a.label, b.label));
  const none = counts.get(NO_UNIT);
  return none ? [...named, { value: NO_UNIT, label: 'Chưa có phòng ban', count: none }] : named;
}

/** Mọi phòng ban có trong danh sách (kể cả khi từ khoá làm số đếm về 0), để chip đang chọn không biến mất. */
export function allUnitOptions(people: readonly SocialDirectoryPerson[]): UnitOption[] {
  return unitOptions(people, '');
}

export type DirectorySortKey = 'name' | 'unit' | 'position' | 'phone' | 'email';
export type SortDirection = 'asc' | 'desc';

const collator = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });

function sortValue(person: SocialDirectoryPerson, key: DirectorySortKey): string {
  switch (key) {
    case 'name':
      return person.displayName;
    case 'unit':
      return person.unitName ?? '';
    case 'position':
      return person.position ?? '';
    case 'phone':
      return person.phone ? phoneDigits(person.phone) : '';
    case 'email':
      return person.email ?? '';
  }
}

/** Sắp xếp bản sao; ô trống luôn nằm cuối dù tăng hay giảm; bằng nhau thì theo tên. */
export function sortDirectory(
  people: readonly SocialDirectoryPerson[],
  key: DirectorySortKey,
  direction: SortDirection,
): SocialDirectoryPerson[] {
  const sign = direction === 'asc' ? 1 : -1;
  return [...people].sort((a, b) => {
    const left = sortValue(a, key);
    const right = sortValue(b, key);
    if (!left && right) return 1;
    if (left && !right) return -1;
    return sign * collator.compare(left, right) || collator.compare(a.displayName, b.displayName);
  });
}

/** "N người" hoặc "M / N người" khi đang lọc. */
export function countLabel(shown: number, total: number): string {
  return shown === total ? `${total} người` : `${shown} / ${total} người`;
}

export type DirectoryView = 'cards' | 'table';
export const DIRECTORY_VIEW_KEY = 'ep.social.directory.view';

export function readStoredView(storage: Pick<Storage, 'getItem'> | undefined): DirectoryView {
  try {
    return storage?.getItem(DIRECTORY_VIEW_KEY) === 'table' ? 'table' : 'cards';
  } catch {
    return 'cards';
  }
}
