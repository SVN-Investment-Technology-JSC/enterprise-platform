import { bulkAssignTargets } from './opportunity-view.model';

describe('bulkAssignTargets (giao nhanh người đảm nhận)', () => {
  const items = [
    { id: 'moi', status: 'DONE', assigneeUserId: null },
    { id: 'khao-sat', status: 'ACTIVE', assigneeUserId: 'u-tho' },
    { id: 'bao-gia', status: 'PENDING', assigneeUserId: null },
    { id: 'dam-phan', status: 'PENDING', assigneeUserId: 'u-hai' },
    { id: 'bo-qua', status: 'SKIPPED', assigneeUserId: null },
  ];

  it('mặc định chỉ giao cho giai đoạn chưa xong và chưa có người', () => {
    expect(bulkAssignTargets(items, 'u-tho', false).map((item) => item.id)).toEqual(['bao-gia']);
  });

  it('ghi đè thì giao cả giai đoạn đã có người khác, bỏ qua giai đoạn đã là người đó', () => {
    expect(bulkAssignTargets(items, 'u-tho', true).map((item) => item.id)).toEqual(['bao-gia', 'dam-phan']);
  });

  it('chưa chọn người thì không có giai đoạn nào', () => {
    expect(bulkAssignTargets(items, '', true)).toEqual([]);
  });
});
