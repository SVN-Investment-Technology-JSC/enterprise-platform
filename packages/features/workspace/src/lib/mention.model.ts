import type { ProjectMember } from '@enterprise-platform/contracts-workspace';

/** Trạng thái của ô gợi ý `@`. */
export interface MentionQuery {
  /** Vị trí ký tự `@` trong ô nhập. */
  readonly start: number;
  /** Phần đã gõ sau dấu `@`. */
  readonly term: string;
}

/**
 * Tìm lượt `@` đang gõ dở ngay trước con trỏ.
 *
 * Trả `undefined` khi con trỏ không nằm trong một lượt nhắc — lúc đó ô gợi ý
 * phải đóng. Quy tắc: `@` phải đứng đầu dòng hoặc sau khoảng trắng, và phần
 * sau nó chưa có khoảng trắng nào.
 */
export function findMentionQuery(text: string, caret: number): MentionQuery | undefined {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at < 0) return undefined;

  // `@` dính vào một từ khác, ví dụ trong địa chỉ thư, không phải lượt nhắc.
  const preceding = at === 0 ? ' ' : before[at - 1];
  if (preceding !== ' ' && preceding !== '\n') return undefined;

  const term = before.slice(at + 1);
  if (/\s/.test(term)) return undefined;

  return { start: at, term };
}

/**
 * Thành viên khớp từ khoá đang gõ — theo tên hiển thị (không phân biệt dấu, gõ
 * "nguyen" hay "Nguyễn" đều được; từ khoá dính liền như "nguyenvu" cũng khớp)
 * hoặc theo id. Người có một từ trong tên bắt đầu bằng từ khoá xếp trước người
 * chỉ chứa nó giữa chừng.
 *
 * Chỉ gợi ý người trong dự án. Server vẫn đối chiếu lại danh sách này và loại
 * id lạ, nên gợi ý ở client là tiện lợi chứ không phải hàng rào.
 */
export function suggestMembers(
  members: readonly ProjectMember[],
  term: string,
  nameOf: (userId: string) => string = (userId) => userId,
  limit = 6,
): ProjectMember[] {
  const needle = fold(term.trim());
  if (!needle) return members.slice(0, limit);
  const prefixed: ProjectMember[] = [];
  const inside: ProjectMember[] = [];
  for (const member of members) {
    const name = fold(nameOf(member.userId));
    const id = member.userId.toLowerCase();
    if (name.split(/\s+/).some((word) => word.startsWith(needle)) || id.startsWith(needle)) {
      prefixed.push(member);
    } else if (name.replace(/\s+/g, '').includes(needle) || id.includes(needle)) {
      inside.push(member);
    }
  }
  return [...prefixed, ...inside].slice(0, limit);
}

/** Tên đầy đủ có dấu, gộp khoảng trắng thừa: đúng như người dùng thấy ở mọi nơi. */
function cleanName(name: string): string {
  return name.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/**
 * Tên gọn kiểu cũ: bỏ dấu, bỏ khoảng trắng, viết hoa đầu mỗi từ — "Nguyễn Thị
 * Mai" thành `NguyenThiMai`. Không còn được chèn vào ô nhập, nhưng tin cũ đã lưu
 * theo dạng này nên bộ quét vẫn phải nhận để tô màu đúng.
 */
export function legacyMentionHandle(name: string): string {
  const words = fold(name)
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return words.map((word) => `${word[0]?.toUpperCase() ?? ''}${word.slice(1)}`).join('');
}

/**
 * Chữ nằm sau dấu `@` trong nội dung tin của từng thành viên: chính HỌ VÀ TÊN
 * đầy đủ có dấu, có khoảng trắng — "Nguyễn Thị Mai" cho `@Nguyễn Thị Mai`.
 *
 * Hai thành viên trùng họ tên thì thêm đuôi để người đọc phân biệt được và
 * `scanMentions` không nhầm: ` (tên đơn vị)` nếu danh bạ cho biết đơn vị (và
 * đơn vị đủ phân biệt), nếu không thì ` (4 ký tự đầu của id)`, dài dần 4 → 8 → cả
 * id cho tới khi hết trùng.
 */
export function mentionHandles(
  members: readonly ProjectMember[],
  nameOf: (userId: string) => string,
  unitOf?: (userId: string) => string | undefined,
): Map<string, string> {
  const names = new Map(
    members.map((member) => [member.userId, cleanName(nameOf(member.userId)) || member.userId] as const),
  );
  const counts = new Map<string, number>();
  for (const name of names.values()) counts.set(name.toLowerCase(), (counts.get(name.toLowerCase()) ?? 0) + 1);

  const result = new Map<string, string>();
  const taken = new Set<string>();
  const collided: string[] = [];
  for (const [userId, name] of names) {
    if ((counts.get(name.toLowerCase()) ?? 0) <= 1) {
      result.set(userId, name);
      taken.add(name.toLowerCase());
    } else {
      collided.push(userId);
    }
  }

  const free = (candidates: readonly (readonly [string, string])[]) => {
    const tally = new Map<string, number>();
    for (const [, candidate] of candidates) {
      tally.set(candidate.toLowerCase(), (tally.get(candidate.toLowerCase()) ?? 0) + 1);
    }
    return candidates.filter(
      ([, candidate]) =>
        (tally.get(candidate.toLowerCase()) ?? 0) === 1 && !taken.has(candidate.toLowerCase()),
    );
  };
  const settle = (picked: readonly (readonly [string, string])[]) => {
    for (const [userId, candidate] of picked) {
      result.set(userId, candidate);
      taken.add(candidate.toLowerCase());
    }
  };

  // Bước 1: đuôi là đơn vị — chỉ nhận nếu đủ phân biệt cả nhóm trùng.
  if (unitOf) {
    const withUnit = collided.flatMap((userId) => {
      const unit = cleanName(unitOf(userId) ?? '').replace(/[()]/g, '');
      return unit ? [[userId, `${names.get(userId)} (${unit})`] as const] : [];
    });
    settle(free(withUnit));
  }

  // Bước 2: đuôi là đầu id, dài dần cho tới khi hết trùng (cuối cùng dùng cả id).
  for (const length of [4, 8, Infinity]) {
    const pending = collided.filter((userId) => !result.has(userId));
    if (pending.length === 0) break;
    const suffixed = pending.map(
      (userId) => [userId, `${names.get(userId)} (${userId.slice(0, length)})`] as const,
    );
    settle(length === Infinity ? suffixed : free(suffixed));
  }
  return result;
}

/** Chèn lượt nhắc đã chọn vào ô nhập, trả về văn bản mới và vị trí con trỏ. */
export function applyMention(
  text: string,
  query: MentionQuery,
  caret: number,
  token: string,
): { text: string; caret: number } {
  const inserted = `@${token} `;
  const next = text.slice(0, query.start) + inserted + text.slice(caret);
  return { text: next, caret: query.start + inserted.length };
}

/**
 * Rút các id được nhắc ra khỏi nội dung.
 *
 * Nhận họ tên đầy đủ (`@Nguyễn Thị Mai`, xem `mentionHandles`), tên gọn kiểu cũ
 * (`@NguyenThiMai`) của tin đã lưu và id trần. Chỉ nhận token trùng khớp với một
 * thành viên thật: gõ `@abc` bừa sẽ không tạo ra một lượt nhắc trỏ tới hư không.
 */
export function extractMentions(
  text: string,
  members: readonly ProjectMember[],
  handles: ReadonlyMap<string, string> = new Map(),
): string[] {
  return [...new Set(scanMentions(text, members, handles).map((span) => span.userId))];
}

/** Một lượt nhắc hợp lệ trong văn bản: `[start, end)` gồm cả dấu `@`. */
export interface MentionSpan {
  readonly start: number;
  readonly end: number;
  readonly userId: string;
}

/** Đuôi phân biệt người trùng tên: ` (đơn vị)` hay ` (4 ký tự id)`. */
const DISAMBIGUATOR = /\s*\([^()]*\)$/;

/**
 * Mọi chữ có thể đứng sau `@` để trỏ tới một thành viên, kèm id người đó.
 *
 * Gồm họ tên đầy đủ (dạng hiện hành), tên gọn bỏ dấu dính liền (dạng cũ, để tin
 * đã lưu vẫn tô màu đúng) và id trần. Khoá viết thường vì so khớp không phân biệt
 * hoa thường. Chữ nào trỏ được tới hai người thì bỏ — thà không tô còn hơn nhắc
 * nhầm.
 */
function mentionTokens(
  members: readonly ProjectMember[],
  handles: ReadonlyMap<string, string>,
): Map<string, string> {
  const owners = new Map<string, Set<string>>();
  const claim = (token: string, userId: string) => {
    const key = token.toLowerCase();
    if (!key) return;
    const set = owners.get(key) ?? new Set<string>();
    set.add(userId);
    owners.set(key, set);
  };

  for (const member of members) claim(member.userId, member.userId);

  // Tên gọn kiểu cũ suy ra từ họ tên: người không trùng thì chỉ `NguyenThiMai`;
  // người trùng thì `NguyenThiMai-u-mai` với đuôi id 4 → 8 → cả id, như trước đây.
  const legacyBase = new Map<string, string>();
  const baseCount = new Map<string, number>();
  for (const member of members) {
    const handle = handles.get(member.userId);
    if (!handle) continue;
    const base = legacyMentionHandle(handle.replace(DISAMBIGUATOR, ''));
    if (!base) continue;
    legacyBase.set(member.userId, base);
    baseCount.set(base, (baseCount.get(base) ?? 0) + 1);
  }
  for (const [userId, base] of legacyBase) {
    if ((baseCount.get(base) ?? 0) <= 1) {
      claim(base, userId);
    } else {
      for (const length of [4, 8, userId.length]) claim(`${base}-${userId.slice(0, length)}`, userId);
    }
  }

  // Họ tên đầy đủ đang dùng: người trùng tên đã có đuôi riêng nên không đụng nhau.
  for (const member of members) {
    const handle = handles.get(member.userId);
    if (handle) claim(handle, member.userId);
  }

  const byToken = new Map<string, string>();
  for (const [token, set] of owners) {
    if (set.size === 1) byToken.set(token, [...set][0] as string);
  }
  return byToken;
}

/**
 * Tìm mọi lượt nhắc hợp lệ trong văn bản, theo thứ tự xuất hiện.
 *
 * Dùng chung cho việc tô màu và rút id để hai nơi không bao giờ lệch nhau: chữ
 * hiện màu xanh thì đúng là sẽ được gửi thông báo. `@` phải đứng đầu dòng hoặc
 * sau khoảng trắng; token khớp họ tên dài nhất, và ký tự liền sau không được là
 * chữ/số/gạch (để `@Nguyễn Văn An` không ăn vào `@Nguyễn Văn Anh`), nhưng dấu câu
 * như `,` `.` `:` thì được.
 */
export function scanMentions(
  text: string,
  members: readonly ProjectMember[],
  handles: ReadonlyMap<string, string> = new Map(),
): MentionSpan[] {
  if (!text.includes('@')) return [];
  const byToken = mentionTokens(members, handles);
  // Dài trước ngắn: `Nguyễn Văn Anh` phải thắng `Nguyễn Văn An`.
  const tokens = [...byToken.keys()].sort((a, b) => b.length - a.length);
  const longest = tokens[0]?.length ?? 0;

  const spans: MentionSpan[] = [];
  for (const match of text.matchAll(/(^|\s)@(?=\S)/g)) {
    const start = (match.index ?? 0) + (match[1]?.length ?? 0);
    const rest = text.slice(start + 1, start + 2 + longest).toLowerCase();
    const token = tokens.find(
      (candidate) =>
        rest.startsWith(candidate) &&
        !/^[\p{L}\p{N}_-]/u.test(rest.slice(candidate.length, candidate.length + 1)),
    );
    const userId = token === undefined ? undefined : byToken.get(token);
    if (token !== undefined && userId) {
      spans.push({ start, end: start + 1 + token.length, userId });
    }
  }
  return spans;
}

/** Cắt văn bản thành các đoạn thường và đoạn nhắc, để tô màu đoạn nhắc. */
export function splitByMentions(
  text: string,
  spans: readonly MentionSpan[],
): { readonly text: string; readonly mention: boolean }[] {
  const parts: { text: string; mention: boolean }[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) parts.push({ text: text.slice(cursor, span.start), mention: false });
    parts.push({ text: text.slice(span.start, span.end), mention: true });
    cursor = span.end;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), mention: false });
  return parts;
}

/** Mũi tên lên/xuống chọn người trong danh sách, đi vòng ở hai đầu. */
export function nextActiveIndex(
  current: number,
  key: 'ArrowUp' | 'ArrowDown',
  count: number,
): number {
  if (count <= 0) return 0;
  return key === 'ArrowDown' ? (current + 1) % count : (current - 1 + count) % count;
}

/** Bỏ dấu và viết thường để so khớp tên tiếng Việt. */
function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}
