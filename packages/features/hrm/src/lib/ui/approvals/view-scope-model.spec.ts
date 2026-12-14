import { APPROVAL_SOURCES } from '../../hrm-approval-kinds';
import { buildScopeRows } from './view-scope-model';
import type { Raw } from './approvals-model';

const leave = APPROVAL_SOURCES.find((s) => s.kind === 'LEAVE')!;
const ot = APPROVAL_SOURCES.find((s) => s.kind === 'OT')!;
const people = new Map([['e1', { name: 'Nguyễn Minh Ý', department: 'VP Miền Nam' }]]);

describe('buildScopeRows', () => {
  it('gộp nghỉ phép và tăng ca, mới nhất trước, kèm tên và phòng ban', () => {
    const rows = buildScopeRows(
      [
        { source: leave, items: [{ id: 'a', employeeId: 'e1', status: 'PENDING', createdAt: '2026-12-10T08:00:00Z', fromAt: '2026-12-24T08:00:00', toAt: '2026-12-24T17:00:00' } as Raw] },
        { source: ot, items: [{ id: 'b', employeeId: 'e1', status: 'APPROVED', createdAt: '2026-12-12T08:00:00Z' } as Raw] },
      ],
      people,
    );
    expect(rows.map((r) => r.key)).toEqual(['OT:b', 'LEAVE:a']);
    expect(rows[0]).toMatchObject({ employeeName: 'Nguyễn Minh Ý', department: 'VP Miền Nam', kindLabel: 'Tăng ca' });
  });

  it('ẩn đơn đã rút hoặc hủy', () => {
    const rows = buildScopeRows(
      [{ source: leave, items: [{ id: 'a', employeeId: 'e1', status: 'CANCELLED' } as Raw] }],
      people,
    );
    expect(rows).toEqual([]);
  });
});

describe('filterScopeRows', () => {
  const base = { department: '', period: '', reason: '', description: '', created: '' };
  const rows = [
    { ...base, key: 'a', kind: 'LEAVE', kindLabel: 'Nghỉ phép', employeeName: 'Nguyễn Đức', department: 'VP Miền Nam', status: 'PENDING' },
    { ...base, key: 'b', kind: 'OT', kindLabel: 'Tăng ca', employeeName: 'Lê Hoa', department: 'Kinh doanh', status: 'APPROVED', reason: 'Chạy dự án' },
  ];
  it('lọc theo từ khoá không phân biệt dấu, loại đơn, trạng thái, phòng ban', async () => {
    const { filterScopeRows, EMPTY_SCOPE_FILTER } = await import('./view-scope-model');
    expect(filterScopeRows(rows, EMPTY_SCOPE_FILTER)).toHaveLength(2);
    expect(filterScopeRows(rows, { ...EMPTY_SCOPE_FILTER, search: 'duc' }).map((r) => r.key)).toEqual(['a']);
    expect(filterScopeRows(rows, { ...EMPTY_SCOPE_FILTER, search: 'du an' }).map((r) => r.key)).toEqual(['b']);
    expect(filterScopeRows(rows, { ...EMPTY_SCOPE_FILTER, kind: 'OT' }).map((r) => r.key)).toEqual(['b']);
    expect(filterScopeRows(rows, { ...EMPTY_SCOPE_FILTER, status: 'PENDING' }).map((r) => r.key)).toEqual(['a']);
    expect(filterScopeRows(rows, { ...EMPTY_SCOPE_FILTER, department: 'Kinh doanh' }).map((r) => r.key)).toEqual(['b']);
  });
});
