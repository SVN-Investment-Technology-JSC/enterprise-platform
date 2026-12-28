import type { ChatConversationView } from '@enterprise-platform/contracts-chat';
import { inviteTokenFromHash, inviteUrl, mayEditGroupInfo, mayPinInGroup, mayPostInGroup, mayRemoveMember, pollDeadline, pollPercent, roleLabel, sortMembers } from './group-model';

type Part = Pick<ChatConversationView, 'kind' | 'myRole' | 'groupSettings'>;
const settings = (over: Partial<NonNullable<ChatConversationView['groupSettings']>>) => ({ membersEditInfo: true, membersPin: true, membersPost: true, joinApproval: false, ...over });

describe('quyền trong nhóm (phía giao diện)', () => {
  it('mặc định thành viên làm được hết, như trước khi có phó nhóm', () => {
    const member: Part = { kind: 'group', myRole: 'member' };
    expect(mayEditGroupInfo(member)).toBe(true);
    expect(mayPinInGroup(member)).toBe(true);
    expect(mayPostInGroup(member)).toBe(true);
  });

  it('thiết lập nhóm khoá quyền thành viên nhưng không khoá trưởng/phó nhóm', () => {
    const locked = settings({ membersEditInfo: false, membersPin: false, membersPost: false });
    for (const role of ['owner', 'deputy'] as const) {
      const part: Part = { kind: 'group', myRole: role, groupSettings: locked };
      expect([mayEditGroupInfo(part), mayPinInGroup(part), mayPostInGroup(part)]).toEqual([true, true, true]);
    }
    const member: Part = { kind: 'group', myRole: 'member', groupSettings: locked };
    expect([mayEditGroupInfo(member), mayPinInGroup(member), mayPostInGroup(member)]).toEqual([false, false, false]);
  });

  it('1-1 và cuộc chung không bị luật nhóm chặn ghim/gửi', () => {
    expect(mayPostInGroup({ kind: 'direct', myRole: 'member' })).toBe(true);
    expect(mayPinInGroup({ kind: 'company', myRole: null })).toBe(true);
    expect(mayEditGroupInfo({ kind: 'direct', myRole: 'member' })).toBe(false);
  });

  it('nhóm chung công ty: đổi tên/ảnh theo canManage của máy chủ, không theo thiết lập nhóm', () => {
    const base = { kind: 'group' as const, companyWide: true, groupSettings: settings({ membersEditInfo: true }) };
    expect(mayEditGroupInfo({ ...base, myRole: 'member', canManage: false })).toBe(false);
    expect(mayEditGroupInfo({ ...base, myRole: 'deputy', canManage: false })).toBe(false);
    expect(mayEditGroupInfo({ ...base, myRole: 'deputy', canManage: true })).toBe(true);
    expect(mayEditGroupInfo({ ...base, myRole: 'owner', canManage: true })).toBe(true);
    // Vẫn gửi tin/ghim theo luật nhóm thường.
    expect(mayPostInGroup({ ...base, myRole: 'member' })).toBe(true);
  });

  it('mời ra theo cấp bậc', () => {
    expect(mayRemoveMember('owner', 'deputy')).toBe(true);
    expect(mayRemoveMember('owner', 'owner')).toBe(false);
    expect(mayRemoveMember('deputy', 'member')).toBe(true);
    expect(mayRemoveMember('deputy', 'deputy')).toBe(false);
    expect(mayRemoveMember('deputy', 'owner')).toBe(false);
    expect(mayRemoveMember('member', 'member')).toBe(false);
    expect(mayRemoveMember(null, 'member')).toBe(false);
  });
});

describe('hiển thị', () => {
  it('nhãn vai trò: thành viên thường không có nhãn', () => {
    expect([roleLabel('owner'), roleLabel('deputy'), roleLabel('member')]).toEqual(['Trưởng nhóm', 'Phó nhóm', null]);
  });

  it('sắp thành viên: trưởng nhóm, phó nhóm, rồi theo tên', () => {
    const names: Record<string, string> = { a: 'Lê Văn Tâm', b: 'Ân', c: 'Bình', d: 'Cường' };
    const sorted = sortMembers(
      [
        { userId: 'a', role: 'member' as const },
        { userId: 'b', role: 'member' as const },
        { userId: 'c', role: 'owner' as const },
        { userId: 'd', role: 'deputy' as const },
      ],
      (id) => names[id],
    );
    expect(sorted.map((member) => member.userId)).toEqual(['c', 'd', 'b', 'a']);
  });

  it('liên kết mời và mã trong #chat/join/<mã>', () => {
    expect(inviteUrl('abcdefghijklmnop1234', 'https://erp.test')).toBe('https://erp.test/dashboard#chat/join/abcdefghijklmnop1234');
    expect(inviteTokenFromHash('#chat/join/abcdefghijklmnop1234')).toBe('abcdefghijklmnop1234');
    expect(inviteTokenFromHash('#chat/join/ngan')).toBeNull();
    expect(inviteTokenFromHash('#chat/aaaaaaaa-0000-4000-8000-000000000001')).toBeNull();
  });

  it('tỉ lệ phiếu và hạn bình chọn', () => {
    expect(pollPercent({ voterCount: 4 }, 1)).toBe(25);
    expect(pollPercent({ voterCount: 0 }, 0)).toBe(0);
    const now = new Date('2026-12-15T08:00:00Z');
    expect(pollDeadline({ closed: true, endsAt: null }, now)).toBe('Đã khoá');
    expect(pollDeadline({ closed: false, endsAt: null }, now)).toBeNull();
    expect(pollDeadline({ closed: false, endsAt: '2026-12-15T08:30:00Z' }, now)).toBe('Còn 30 phút');
    expect(pollDeadline({ closed: false, endsAt: '2026-12-15T11:00:00Z' }, now)).toBe('Còn 3 giờ');
    expect(pollDeadline({ closed: false, endsAt: '2026-12-18T08:00:00Z' }, now)).toBe('Còn 3 ngày');
  });
});
