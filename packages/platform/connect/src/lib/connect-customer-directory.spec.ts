import { customerDirectoryUserIds, directoryOptions, directoryPeople } from './connect-customer-directory.js';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const UNIT = '33333333-3333-4333-8333-333333333333';

describe('Danh bạ hiển thị cho khách (đợt 3)', () => {
  it('gộp người chọn thẳng và người của phòng ban (cả nhánh), không trùng', async () => {
    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('WITH RECURSIVE tree')) return { rows: [{ id: UNIT }] };
        if (sql.includes('organization_node_assignments')) return { rows: [{ employee_id: null, user_id: U2 }, { employee_id: null, user_id: U1 }] };
        return { rows: [] };
      }),
    };
    expect((await customerDirectoryUserIds(db as never, { unitIds: [UNIT], userIds: [U1] })).sort()).toEqual([U1, U2].sort());
    expect(await customerDirectoryUserIds(db as never, { unitIds: [], userIds: [] })).toEqual([]);
  });

  it('tên + chức danh + phòng ban, theo tên; DB chưa có sơ đồ tổ chức thì chỉ tên; không trả email riêng', async () => {
    const rows = [
      { id: U2, name: 'Trần Bình', job_title: ' Kế toán công nợ ', unit_name: 'Kế toán' },
      { id: U1, name: 'An Nguyễn', job_title: null, unit_name: null },
    ];
    const db = { query: jest.fn(async () => ({ rows })) };
    expect(await directoryPeople(db as never, [U1, U2, null, U1])).toEqual([
      { id: U1, displayName: 'An Nguyễn', jobTitle: null, unitName: null },
      { id: U2, displayName: 'Trần Bình', jobTitle: 'Kế toán công nợ', unitName: 'Kế toán' },
    ]);
    expect((db.query.mock.calls[0] as unknown[])[1]).toEqual([[U1, U2]]);
    const noOrg = { query: jest.fn().mockRejectedValueOnce(Object.assign(new Error('missing'), { code: '42P01' })).mockResolvedValueOnce({ rows: [{ id: U1, name: 'An', job_title: null, unit_name: null }] }) };
    expect(await directoryPeople(noOrg as never, [U1])).toEqual([{ id: U1, displayName: 'An', jobTitle: null, unitName: null }]);
    expect(await directoryPeople({ query: jest.fn() } as never, [])).toEqual([]);
  });

  it('lựa chọn cho quản trị: phòng ban và nhân viên đang hoạt động', async () => {
    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes("category = 'unit'")) return { rows: [{ id: UNIT, name: 'Kinh doanh', parent_id: null }] };
        if (sql.includes('SELECT id FROM core_schema.users')) return { rows: [{ id: U1 }] };
        return { rows: [{ id: U1, name: 'An', job_title: 'Sale', unit_name: 'Kinh doanh' }] };
      }),
    };
    expect(await directoryOptions(db as never)).toEqual({ units: [{ id: UNIT, name: 'Kinh doanh', parentId: null }], people: [{ id: U1, displayName: 'An', jobTitle: 'Sale', unitName: 'Kinh doanh' }] });
  });
});
