import type { ProjectMember } from '@enterprise-platform/contracts-workspace';
import {
  applyMention,
  extractMentions,
  findMentionQuery,
  mentionHandles,
  nextActiveIndex,
  scanMentions,
  splitByMentions,
  suggestMembers,
} from './mention.model';

const member = (userId: string): ProjectMember => ({
  id: `m-${userId}`,
  projectId: 'p1',
  userId,
  role: 'member',
  joinedAt: '2026-09-01T00:00:00.000Z',
});

const MEMBERS = [member('an'), member('binh'), member('an-nguyen')];

describe('findMentionQuery', () => {
  it('bắt được lượt nhắc đang gõ dở', () => {
    expect(findMentionQuery('chào @bi', 8)).toEqual({ start: 5, term: 'bi' });
  });

  it('`@` ngay đầu dòng vẫn tính', () => {
    expect(findMentionQuery('@an', 3)).toEqual({ start: 0, term: 'an' });
  });

  it('`@` vừa gõ, chưa có chữ nào', () => {
    expect(findMentionQuery('chào @', 6)).toEqual({ start: 5, term: '' });
  });

  it('`@` dính vào từ khác không phải lượt nhắc', () => {
    // Địa chỉ thư không được biến thành gợi ý.
    expect(findMentionQuery('gui toi a@b', 11)).toBeUndefined();
  });

  it('có khoảng trắng sau `@` thì lượt nhắc đã kết thúc', () => {
    expect(findMentionQuery('chào @an ban', 12)).toBeUndefined();
  });

  it('không có `@` nào thì không gợi ý', () => {
    expect(findMentionQuery('chào bạn', 8)).toBeUndefined();
  });

  it('chỉ xét phần trước con trỏ', () => {
    // Con trỏ ở đầu dòng, `@` nằm sau nó — chưa gõ tới thì chưa gợi ý.
    expect(findMentionQuery('chào @an', 2)).toBeUndefined();
  });
});

describe('suggestMembers', () => {
  it('lọc theo phần đã gõ, không phân biệt hoa thường', () => {
    expect(suggestMembers(MEMBERS, 'AN').map((entry) => entry.userId)).toEqual([
      'an',
      'an-nguyen',
    ]);
  });

  it('từ khoá rỗng thì gợi ý toàn bộ thành viên', () => {
    expect(suggestMembers(MEMBERS, '')).toHaveLength(3);
  });

  it('cắt theo giới hạn', () => {
    expect(suggestMembers(MEMBERS, '', undefined, 2)).toHaveLength(2);
  });
});

describe('applyMention', () => {
  it('thay phần đang gõ bằng lượt nhắc đầy đủ kèm khoảng trắng', () => {
    const result = applyMention('chào @bi', { start: 5, term: 'bi' }, 8, 'binh');
    expect(result.text).toBe('chào @binh ');
    expect(result.caret).toBe(11);
  });

  it('giữ nguyên phần văn bản sau con trỏ', () => {
    const result = applyMention('chào @bi nhé', { start: 5, term: 'bi' }, 8, 'binh');
    expect(result.text).toBe('chào @binh  nhé');
  });
});

describe('extractMentions', () => {
  it('chỉ nhận id trùng với thành viên thật', () => {
    expect(extractMentions('@an và @khong-ton-tai', MEMBERS)).toEqual(['an']);
  });

  it('không nhận `@` dính vào từ khác', () => {
    expect(extractMentions('gui toi a@an', MEMBERS)).toEqual([]);
  });

  it('nhắc trùng một người chỉ tính một lần', () => {
    expect(extractMentions('@an @an', MEMBERS)).toEqual(['an']);
  });

  it('không có lượt nhắc nào thì trả mảng rỗng', () => {
    expect(extractMentions('chào cả nhà', MEMBERS)).toEqual([]);
  });
});

describe('nhắc bằng họ tên đầy đủ', () => {
  const people: Record<string, string> = {
    'u-mai': 'Nguyễn Thị Mai',
    'u-hung': 'Lê Văn Hùng',
    'u-mai2': 'Nguyễn Thị Mai',
    'u-cuong': 'Nguyễn Vũ Bảo Cường',
    'u-an': 'Nguyễn Văn An',
    'u-anh': 'Nguyễn Văn Anh',
  };
  const nameOf = (userId: string) => people[userId] ?? userId;
  const team = [member('u-mai'), member('u-hung')];

  it('tag là họ tên đầy đủ có dấu, có khoảng trắng', () => {
    const handles = mentionHandles([member('u-cuong')], nameOf);
    expect(handles.get('u-cuong')).toBe('Nguyễn Vũ Bảo Cường');
  });

  it('chọn người thì chèn "@Họ Và Tên " rồi không mở lại hộp gợi ý', () => {
    const handles = mentionHandles([member('u-cuong')], nameOf);
    const query = findMentionQuery('Nhờ @ng', 7);
    expect(query).toEqual({ start: 4, term: 'ng' });
    const result = applyMention('Nhờ @ng', query!, 7, handles.get('u-cuong')!);
    expect(result.text).toBe('Nhờ @Nguyễn Vũ Bảo Cường ');
    expect(findMentionQuery(result.text, result.caret)).toBeUndefined();
  });

  it('tô màu đúng toàn bộ họ tên và rút đúng id', () => {
    const people2 = [member('u-cuong'), member('u-hung')];
    const handles = mentionHandles(people2, nameOf);
    const text = 'Nhờ @Nguyễn Vũ Bảo Cường và @Lê Văn Hùng xem';
    const spans = scanMentions(text, people2, handles);
    expect(spans.map((s) => text.slice(s.start, s.end))).toEqual([
      '@Nguyễn Vũ Bảo Cường',
      '@Lê Văn Hùng',
    ]);
    expect(extractMentions(text, people2, handles)).toEqual(['u-cuong', 'u-hung']);
  });

  it('ranh giới: "@Nguyễn Văn An" không ăn nhầm "@Nguyễn Văn Anh"', () => {
    const both = [member('u-an'), member('u-anh')];
    const handles = mentionHandles(both, nameOf);
    expect(extractMentions('@Nguyễn Văn Anh xem giúp', both, handles)).toEqual(['u-anh']);
    expect(extractMentions('@Nguyễn Văn An xem giúp', both, handles)).toEqual(['u-an']);
    // Chỉ có An trong dự án: "@Nguyễn Văn Anh" không được tính là An.
    const onlyAn = [member('u-an')];
    expect(extractMentions('@Nguyễn Văn Anh', onlyAn, mentionHandles(onlyAn, nameOf))).toEqual([]);
    expect(extractMentions('@Nguyễn Văn Anhh', both, handles)).toEqual([]);
  });

  it('dấu câu liền sau họ tên vẫn tính', () => {
    const one = [member('u-hung')];
    const handles = mentionHandles(one, nameOf);
    for (const tail of [',', '.', ':', '!', ')']) {
      expect(scanMentions(`@Lê Văn Hùng${tail} ok`, one, handles)).toHaveLength(1);
    }
    expect(scanMentions('@Lê Văn Hùng', one, handles)).toEqual([
      { start: 0, end: 12, userId: 'u-hung' },
    ]);
  });

  it('không phân biệt hoa thường khi gõ tay, nhưng `@` dính chữ khác thì không tính', () => {
    const one = [member('u-hung')];
    const handles = mentionHandles(one, nameOf);
    expect(extractMentions('@lê văn hùng ơi', one, handles)).toEqual(['u-hung']);
    expect(extractMentions('mail a@Lê Văn Hùng', one, handles)).toEqual([]);
  });

  it('vẫn nhận tin cũ: tên gọn bỏ dấu dính liền và id trần', () => {
    const handles = mentionHandles(team, nameOf);
    expect(extractMentions('Nhờ @LeVanHung xem giúp', team, handles)).toEqual(['u-hung']);
    expect(extractMentions('Nhờ @u-hung xem giúp', team, handles)).toEqual(['u-hung']);
    const text = 'Nhờ @LeVanHung, xem';
    expect(scanMentions(text, team, handles)).toEqual([{ start: 4, end: 14, userId: 'u-hung' }]);
    expect(scanMentions('@LeVanHungXyz', team, handles)).toHaveLength(0);
  });

  it('tin cũ của hai người trùng tên: tên gọn có đuôi id vẫn trỏ đúng người', () => {
    const two = [member('u-mai'), member('u-mai2')];
    const handles = mentionHandles(two, nameOf);
    expect(extractMentions('@NguyenThiMai-u-mai2 ơi', two, handles)).toEqual(['u-mai2']);
    expect(extractMentions('@NguyenThiMai-u-mai ơi', two, handles)).toEqual(['u-mai']);
    // Tên gọn trần không nói được là ai: không nhắc ai cả.
    expect(extractMentions('@NguyenThiMai ơi', two, handles)).toEqual([]);
  });

  it('trùng họ tên thì phân biệt bằng đơn vị', () => {
    const two = [member('u-mai'), member('u-mai2')];
    const units: Record<string, string> = { 'u-mai': 'Phòng Kinh doanh', 'u-mai2': 'Phòng Kế toán' };
    const handles = mentionHandles(two, nameOf, (id) => units[id]);
    expect(handles.get('u-mai')).toBe('Nguyễn Thị Mai (Phòng Kinh doanh)');
    expect(handles.get('u-mai2')).toBe('Nguyễn Thị Mai (Phòng Kế toán)');
    const text = '@Nguyễn Thị Mai (Phòng Kế toán), xem giúp';
    expect(extractMentions(text, two, handles)).toEqual(['u-mai2']);
    expect(scanMentions(text, two, handles).map((s) => text.slice(s.start, s.end))).toEqual([
      '@Nguyễn Thị Mai (Phòng Kế toán)',
    ]);
  });

  it('trùng họ tên và cùng đơn vị (hoặc không có đơn vị) thì dùng đầu id, dài dần', () => {
    const two = [member('u-mai'), member('u-mai2')];
    const sameUnit = mentionHandles(two, nameOf, () => 'Phòng A');
    expect(sameUnit.get('u-mai')).toBe('Nguyễn Thị Mai (u-mai)');
    const none = mentionHandles(two, nameOf);
    // Hai id chung 4 ký tự đầu: đuôi 4 ký tự vẫn trùng, phải lên 8.
    expect(none.get('u-mai')).toBe('Nguyễn Thị Mai (u-mai)');
    expect(none.get('u-mai2')).toBe('Nguyễn Thị Mai (u-mai2)');
    expect(extractMentions('@Nguyễn Thị Mai (u-mai2)', two, none)).toEqual(['u-mai2']);
    expect(extractMentions('@Nguyễn Thị Mai (u-mai) ơi', two, none)).toEqual(['u-mai']);
  });

  it('gợi ý khớp tên không dấu và có dấu, từ đầu từ xếp trước', () => {
    const all = [member('u-cuong'), member('u-hung'), member('u-an')];
    expect(suggestMembers(all, 'hung', nameOf).map((entry) => entry.userId)).toEqual(['u-hung']);
    expect(suggestMembers(all, 'Cường', nameOf).map((entry) => entry.userId)).toEqual(['u-cuong']);
    expect(suggestMembers(all, 'nguyen', nameOf).map((entry) => entry.userId)).toEqual([
      'u-cuong',
      'u-an',
    ]);
    expect(suggestMembers(all, 'ung', nameOf).map((entry) => entry.userId)).toEqual(['u-hung']);
  });
});

describe('scanMentions / splitByMentions (tô màu)', () => {
  const people: Record<string, string> = { 'u-kien': 'Đậu Bá Kiên', 'u-tai': 'Tài Búa' };
  const nameOf = (userId: string) => people[userId] ?? userId;
  const team = [member('u-kien'), member('u-tai')];
  const handles = mentionHandles(team, nameOf);

  it('chỉ nhận họ tên của thành viên thật, kèm vị trí cả dấu @', () => {
    const text = 'Nhờ @Đậu Bá Kiên và @Người Lạ xem';
    expect(scanMentions(text, team, handles)).toEqual([{ start: 4, end: 16, userId: 'u-kien' }]);
  });

  it('`@` dính vào từ khác không tô màu', () => {
    expect(scanMentions('gui a@Đậu Bá Kiên', team, handles)).toEqual([]);
  });

  it('cắt đoạn: phần thường xen kẽ phần nhắc, ghép lại đúng nguyên văn', () => {
    const text = 'Nhờ @Đậu Bá Kiên và @Tài Búa xem';
    const parts = splitByMentions(text, scanMentions(text, team, handles));
    expect(parts.filter((p) => p.mention).map((p) => p.text)).toEqual(['@Đậu Bá Kiên', '@Tài Búa']);
    expect(parts.map((p) => p.text).join('')).toBe(text);
  });

  it('không có lượt nhắc thì chỉ một đoạn thường; chuỗi rỗng thì không có đoạn', () => {
    expect(splitByMentions('xin chào', [])).toEqual([{ text: 'xin chào', mention: false }]);
    expect(splitByMentions('', [])).toEqual([]);
  });

  it('extractMentions và tô màu luôn khớp nhau, kể cả trộn tag cũ và mới', () => {
    const text = '@Đậu Bá Kiên, cảm ơn @TaiBua. @Người Lạ';
    expect(extractMentions(text, team, handles)).toEqual(['u-kien', 'u-tai']);
    expect(scanMentions(text, team, handles).map((s) => s.userId)).toEqual(['u-kien', 'u-tai']);
  });
});

describe('nextActiveIndex (phím lên/xuống)', () => {
  it('đi xuống và vòng về đầu', () => {
    expect(nextActiveIndex(0, 'ArrowDown', 3)).toBe(1);
    expect(nextActiveIndex(2, 'ArrowDown', 3)).toBe(0);
  });

  it('đi lên và vòng xuống cuối', () => {
    expect(nextActiveIndex(1, 'ArrowUp', 3)).toBe(0);
    expect(nextActiveIndex(0, 'ArrowUp', 3)).toBe(2);
  });

  it('danh sách rỗng thì giữ 0', () => {
    expect(nextActiveIndex(0, 'ArrowDown', 0)).toBe(0);
  });
});
