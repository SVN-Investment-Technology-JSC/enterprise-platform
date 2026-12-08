import { buildGroup, channelsOf, flattenGroups, groupPreview, mergeGroups, normalizeGroup, orderChildren, patchChannel, projectOfChannel, removeChannel, visibleChildren } from './work-inbox-groups';
import type { WorkInboxGroup, WorkInboxItem } from './work-chat-types';

const NOW = new Date('2026-12-08T10:00:00.000Z');

function ch(id: string, over: Partial<WorkInboxItem> = {}): WorkInboxItem {
  return {
    channelId: `ch-${id}`,
    kind: 'work_item',
    workItemId: id,
    workItemCode: id.toUpperCase(),
    workItemTitle: `Việc ${id}`,
    projectId: 'p1',
    projectCode: 'DA1',
    projectName: 'Dự án 1',
    lastMessage: null,
    lastMessageAt: '2026-12-01T00:00:00.000Z',
    unread: 0,
    unreadMentions: 0,
    muted: false,
    mutedUntil: null,
    pinnedAt: null,
    markedUnread: false,
    ...over,
  };
}
const base = { projectId: 'p1', projectCode: 'DA1', projectName: 'Dự án 1' };
const general = (over: Partial<WorkInboxItem> = {}) => ch('p1', { kind: 'project', workItemCode: '', workItemTitle: '', ...over });

describe('work-inbox-groups', () => {
  it('orderChildren: ghim, rồi chưa đọc, rồi mới nhất', () => {
    const list = orderChildren([
      ch('a', { lastMessageAt: '2026-12-07T00:00:00.000Z' }),
      ch('b', { lastMessageAt: '2026-12-02T00:00:00.000Z', unread: 2 }),
      ch('c', { lastMessageAt: '2026-12-01T00:00:00.000Z', pinnedAt: '2026-12-01T01:00:00.000Z' }),
      ch('d', { lastMessageAt: '2026-12-03T00:00:00.000Z', markedUnread: true }),
    ]);
    expect(list.map((item) => item.workItemId)).toEqual(['c', 'd', 'b', 'a']);
  });

  it('buildGroup: cộng dồn chưa đọc, kênh tắt thông báo chỉ tính tin nhắc, tin mới nhất và kênh chung', () => {
    const group = buildGroup(
      base,
      [
        ch('a', { unread: 3, unreadMentions: 1, lastMessageAt: '2026-12-05T00:00:00.000Z' }),
        ch('b', { unread: 4, unreadMentions: 2, muted: true }),
        general({ unread: 1, lastMessageAt: '2026-12-06T00:00:00.000Z' }),
      ],
      NOW,
    );
    expect(group?.unread).toBe(3 + 2 + 1);
    expect(group?.unreadMentions).toBe(3);
    expect(group?.lastChannel).toMatchObject({ kind: 'project', workItemId: 'p1' });
    expect(group?.general?.workItemId).toBe('p1');
    expect(group?.items.map((item) => item.workItemId)).toEqual(['a', 'b']);
    expect(group?.channelCount).toBe(3);
    expect(buildGroup(base, [], NOW)).toBeNull();
  });

  it('patchChannel: đọc một kênh thì trừ kênh đó và tổng dự án giảm theo; dự án khác không đổi', () => {
    const g1 = buildGroup(base, [ch('a', { unread: 3 }), ch('b', { unread: 2 })], NOW) as WorkInboxGroup;
    const g2 = buildGroup({ projectId: 'p2', projectCode: 'DA2', projectName: 'Dự án 2' }, [ch('z', { projectId: 'p2', unread: 7 })], NOW) as WorkInboxGroup;
    const after = patchChannel([g1, g2], 'a', (item) => ({ ...item, unread: 0 }), NOW);
    expect(after.find((g) => g.projectId === 'p1')?.unread).toBe(2);
    expect(after.find((g) => g.projectId === 'p1')?.items.find((i) => i.workItemId === 'a')?.unread).toBe(0);
    expect(after.find((g) => g.projectId === 'p2')).toBe(g2);
    expect(patchChannel([g1], 'không-có', (item) => item, NOW)).toEqual([g1]);
  });

  it('patchChannel: ghim một kênh đưa dự án lên đầu', () => {
    const g1 = buildGroup(base, [ch('a', { lastMessageAt: '2026-12-01T00:00:00.000Z' })], NOW) as WorkInboxGroup;
    const g2 = buildGroup({ projectId: 'p2', projectCode: 'DA2', projectName: 'Dự án 2' }, [ch('z', { projectId: 'p2', lastMessageAt: '2026-12-05T00:00:00.000Z' })], NOW) as WorkInboxGroup;
    const after = patchChannel([g2, g1], 'a', (item) => ({ ...item, pinnedAt: '2026-12-08T00:00:00.000Z' }), NOW);
    expect(after.map((g) => g.projectId)).toEqual(['p1', 'p2']);
  });

  it('removeChannel: bỏ kênh, dự án hết kênh thì biến mất', () => {
    const g1 = buildGroup(base, [ch('a', { unread: 1 }), ch('b', { unread: 1 })], NOW) as WorkInboxGroup;
    const g2 = buildGroup({ projectId: 'p2', projectCode: 'DA2', projectName: 'Dự án 2' }, [ch('z', { projectId: 'p2' })], NOW) as WorkInboxGroup;
    const one = removeChannel([g1, g2], 'a', NOW);
    expect(one.find((g) => g.projectId === 'p1')?.unread).toBe(1);
    expect(removeChannel(one, 'z', NOW).map((g) => g.projectId)).toEqual(['p1']);
  });

  it('mergeGroups bỏ dự án trùng; flattenGroups / projectOfChannel / channelsOf', () => {
    const g1 = normalizeGroup(buildGroup(base, [general(), ch('a')], NOW) as WorkInboxGroup);
    const g1again = buildGroup(base, [ch('x')], NOW) as WorkInboxGroup;
    const merged = mergeGroups([g1], [g1again]);
    expect(merged).toHaveLength(1);
    expect(flattenGroups(merged).map((item) => item.workItemId)).toEqual(['p1', 'a']);
    expect(channelsOf(g1)).toHaveLength(2);
    expect(projectOfChannel(merged, 'a')).toBe('p1');
    expect(projectOfChannel(merged, 'p1')).toBe('p1');
    expect(projectOfChannel(merged, 'lạ')).toBeUndefined();
    expect(projectOfChannel(merged, null)).toBeUndefined();
  });

  it('visibleChildren luôn đủ tới kênh đang mở', () => {
    const items = Array.from({ length: 40 }, (_, index) => ch(`c${index}`));
    expect(visibleChildren(items, 15, null)).toHaveLength(15);
    expect(visibleChildren(items, 15, 'c20')).toHaveLength(21);
    expect(visibleChildren(items, 15, 'lạ')).toHaveLength(15);
  });

  it('groupPreview: kênh chung hoặc mã công việc, người gửi, tệp đính kèm', () => {
    const msg = (senderId: string, body: string, hasAttachment = false) => ({ id: 'm', senderId, body, isDeleted: false, hasAttachment, createdAt: '2026-12-08T00:00:00.000Z' });
    const nameOf = (id: string) => (id === 'u2' ? 'Lan' : 'Người dùng');
    const work = buildGroup(base, [ch('a', { workItemCode: 'CV005', lastMessage: msg('me', 'xong rồi') })], NOW) as WorkInboxGroup;
    expect(groupPreview(work, nameOf, 'ME')).toEqual({ from: 'CV005', text: 'Bạn: xong rồi' });
    const gen = buildGroup(base, [general({ lastMessage: msg('u2', '', true) })], NOW) as WorkInboxGroup;
    expect(groupPreview(gen, nameOf, 'me')).toEqual({ from: 'Trao đổi chung', text: 'Lan: Đã gửi tệp đính kèm' });
    const none = buildGroup(base, [ch('a')], NOW) as WorkInboxGroup;
    expect(groupPreview(none, nameOf, 'me').text).toBe('Chưa có tin nhắn');
  });
});

describe('nhãn tiêu đề kênh', () => {
  it('kênh chung chỉ là "Trao đổi chung", kênh công việc là "CVxxx · tên"; bản kèm dự án chỉ cho chỗ cần phân biệt', async () => {
    const { workItemLabel, workItemQualifiedLabel } = await import('./work-chat-types');
    const general = { kind: 'project' as const, workItemCode: '', workItemTitle: 'Trao đổi chung', projectName: 'Lắp đặt máy cắt' };
    const work = { kind: 'work_item' as const, workItemCode: 'CV045', workItemTitle: 'Thanh toán', projectName: 'Lắp đặt máy cắt' };
    expect(workItemLabel(general)).toBe('Trao đổi chung');
    expect(workItemLabel(work)).toBe('CV045 · Thanh toán');
    expect(workItemQualifiedLabel(general)).toBe('Trao đổi chung · Lắp đặt máy cắt');
    expect(workItemQualifiedLabel(work)).toBe('CV045 · Thanh toán');
  });
});

describe('địa chỉ mở dự án / công việc', () => {
  it('cấp dự án → trang dự án; cấp việc con → chi tiết công việc; id được mã hoá', async () => {
    const { projectUrl, workItemUrl } = await import('./work-chat-types');
    expect(projectUrl('p1')).toBe('/modules/workspace?project=p1#projects/project/p1');
    expect(projectUrl('a b/c')).toBe('/modules/workspace?project=a%20b%2Fc#projects/project/a%20b%2Fc');
    expect(workItemUrl({ kind: 'project', projectId: 'p1', workItemId: 'p1' })).toBe(projectUrl('p1'));
    expect(workItemUrl({ kind: 'work_item', projectId: 'p1', workItemId: 'w9' })).toBe('/modules/workspace?project=p1#projects/work-item/w9');
    expect(workItemUrl({ projectId: 'p1', workItemId: 'w9' })).toBe('/modules/workspace?project=p1#projects/work-item/w9');
  });
});
