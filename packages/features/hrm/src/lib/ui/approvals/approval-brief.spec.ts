import { groupFirst, overtimeBriefItems } from './approval-brief';
import type { ActionAbility, Row } from './approvals-model';

const row = (id: string, extra: Record<string, unknown> = {}): Row =>
  ({ id, key: `OT:${id}`, status: 'PENDING', source: { kind: 'OT' }, employeeName: `Người ${id}`, ...extra }) as unknown as Row;

describe('overtimeBriefItems', () => {
  it('chỉ lấy đơn làm thêm giờ đang chờ chính người dùng, duyệt trực tiếp hoặc qua quy trình', () => {
    const ability: ActionAbility = {
      eligible: (r) => r.id !== 'other' && r.id !== 'procedure',
      procedureActionable: (r) => r.id === 'procedure',
    };
    const rows = [
      row('direct'),
      row('procedure'),
      row('other'),
      row('done', { status: 'APPROVED' }),
      row('leave', { source: { kind: 'LEAVE' } }),
    ];
    expect(overtimeBriefItems(rows, ability).map((item) => item.id)).toEqual(['direct', 'procedure']);
  });

  it('số phút là của cả đơn; API cũ chưa có totalMinutes thì dùng plannedMinutes', () => {
    const ability: ActionAbility = { eligible: () => true, procedureActionable: () => false };
    const rows = [row('a', { plannedMinutes: 120, totalMinutes: 480 }), row('b', { plannedMinutes: 120 }), row('c')];
    expect(overtimeBriefItems(rows, ability)).toEqual([
      { id: 'a', minutes: 480, label: 'Người a' },
      { id: 'b', minutes: 120, label: 'Người b' },
      { id: 'c', minutes: 0, label: 'Người c' },
    ]);
  });
});

describe('groupFirst', () => {
  it('đưa nhóm vừa chọn lên đầu, giữ thứ tự sẵn có', () => {
    const rows = ['a', 'b', 'c', 'd'].map((id) => row(id));
    expect(groupFirst(rows, ['d', 'b']).map((r) => r.id)).toEqual(['b', 'd', 'a', 'c']);
    expect(groupFirst(rows, [])).toEqual(rows);
  });
});
