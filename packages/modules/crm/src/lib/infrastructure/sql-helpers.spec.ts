import { SqlConditions, nameSearchCondition, pagedList, prefixPattern, prefixTsQuery, resolveSort, textSort } from './sql-helpers.js';

describe('SQL tìm kiếm', () => {
  it('mẫu LIKE thoát ký tự đại diện người dùng gõ', () => {
    expect(prefixPattern('KH%_\\')).toBe('KH\\%\\_\\\\%');
  });

  it('truy vấn full-text chỉ giữ chữ và số, khớp đầu từ', () => {
    expect(prefixTsQuery('Minh  Anh')).toBe('minh:* & anh:*');
    expect(prefixTsQuery("' OR 1=1 --")).toBe('or:* & 1:* & 1:*');
    expect(prefixTsQuery('Đông Á & | ! :*')).toBe('đông:* & á:*');
    expect(prefixTsQuery('%%%')).toBeUndefined();
  });

  it('tìm theo tên: có chữ thì full-text, chỉ ký tự đặc biệt thì LIKE đã thoát (BUG-CRM-001)', () => {
    const words = new SqlConditions();
    expect(nameSearchCondition(words, 'o.name', 'máy phát')).toBe(
      "to_tsvector('simple'::regconfig, o.name) @@ to_tsquery('simple'::regconfig, $1)",
    );
    expect(words.params).toEqual(['máy:* & phát:*']);

    for (const [q, pattern] of [
      ['%', '\\%%'],
      ['_', '\\_%'],
    ]) {
      const where = new SqlConditions();
      expect(nameSearchCondition(where, 'o.name', q)).toBe('o.name ILIKE $1');
      expect(where.params).toEqual([pattern]);
    }
  });

  it('điều kiện phạm vi dùng một tham số cho nhiều cột, đánh số nối tiếp', () => {
    const where = new SqlConditions();
    where.add(`x = ${where.param('a')}`);
    where.scope({ kind: 'users', userIds: ['u1'] }, 'c.owner_user_id', 'o.owner_user_id');
    expect(where.where()).toBe('WHERE x = $1 AND (c.owner_user_id = ANY($2::uuid[]) OR o.owner_user_id = ANY($2::uuid[]))');
    expect(where.params).toEqual(['a', ['u1']]);
  });

  it('phạm vi toàn bộ không thêm điều kiện', () => {
    const where = new SqlConditions();
    where.scope({ kind: 'all' }, 'c.owner_user_id');
    expect(where.where()).toBe('');
  });
});

describe('sắp xếp danh sách theo cột', () => {
  const columns = { name: textSort('c.name'), updatedAt: 'c.updated_at' };

  it('`key` tăng dần, `-key` giảm dần, id cùng chiều làm thứ tự ổn định', () => {
    expect(resolveSort('name', columns, 'c.id')).toBe('lower(c.name) ASC NULLS LAST, c.id ASC');
    expect(resolveSort('-updatedAt', columns, 'c.id')).toBe('c.updated_at DESC NULLS LAST, c.id DESC');
  });

  it.each([undefined, '', '-', 'unknown', '-unknown', 'name;drop table x', '-name--', 'toString', '__proto__', 'Name'])(
    'khoá lạ hoặc rỗng giữ thứ tự mặc định: %s',
    (sort) => expect(resolveSort(sort, columns, 'c.id')).toBeUndefined(),
  );

  it('store không khai cột sắp xếp thì bỏ qua `sort`', () => {
    expect(resolveSort('name', undefined, 'c.id')).toBeUndefined();
  });

  const query = {
    columns: 'c.id',
    from: 'FROM t c',
    orderBy: 'c.updated_at DESC, c.id DESC',
    atColumn: 'c.updated_at',
    idColumn: 'c.id',
    sortColumns: columns,
  };
  const fakePool = () => {
    const sql: string[] = [];
    const pool = {
      query: async (text: string) => {
        sql.push(text);
        return { rows: [{ id: 'x', cursor_at: '2026-01-01T00:00:00.000000Z', page_total: 1 }] };
      },
    };
    return { sql, pool: pool as never };
  };

  it('phân trang theo số trang dùng `sort`, khoá lạ thì về thứ tự mặc định', async () => {
    const sorted = fakePool();
    await pagedList(sorted.pool, new SqlConditions(), query, { page: 1, limit: 10, sort: '-name' }, (row) => row);
    expect(sorted.sql[0]).toContain('ORDER BY lower(c.name) DESC NULLS LAST, c.id DESC');

    const unknown = fakePool();
    await pagedList(unknown.pool, new SqlConditions(), query, { page: 1, limit: 10, sort: 'name;drop' }, (row) => row);
    expect(unknown.sql[0]).toContain('ORDER BY c.updated_at DESC, c.id DESC');
  });

  it('phân trang keyset bỏ qua `sort`', async () => {
    const keyset = fakePool();
    await pagedList(keyset.pool, new SqlConditions(), query, { limit: 10, sort: 'name' }, (row) => row);
    expect(keyset.sql[0]).toContain('ORDER BY c.updated_at DESC, c.id DESC');
  });
});
