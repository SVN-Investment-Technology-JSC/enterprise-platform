import { parseConnectInviteInput, parsePartnerAcceptHash, parsePartnerItemId, partnerAcceptHash, partnerItemId, partnerRouteAllowed } from './connect-partner.js';

describe('Tài khoản ERP làm khách: hợp đồng chung', () => {
  it('trang nhận lời mời: dựng và đọc phần # (mã doanh nghiệp, loại link, mã, lối vào)', () => {
    const hash = partnerAcceptHash('cty-b', 'moi', 'Abc_123-xyz', 'qr');
    expect(hash).toBe('#cty-b/moi/Abc_123-xyz/qr');
    expect(parsePartnerAcceptHash(hash)).toEqual({ tenantCode: 'cty-b', kind: 'moi', invitationCode: 'Abc_123-xyz', via: 'qr' });
    expect(parsePartnerAcceptHash('#cty-b/nhom/ABC-7K2Q')).toEqual({ tenantCode: 'cty-b', kind: 'nhom', invitationCode: 'ABC-7K2Q', via: 'link' });
    for (const bad of ['', '#', '#cty-b', '#CTY B/moi/abcd', '#cty-b/khac/abcd', '#cty-b/moi/<script>', '#cty-b/moi/abcd/xyz', '#cty-b/moi/abcd/qr/thua']) expect(parsePartnerAcceptHash(bad)).toBeNull();
  });

  it('ô dán link / nhập mã: link cổng khách (có ?v=qr), đường tương đối, mã gõ tay; sai dạng thì null', () => {
    expect(parseConnectInviteInput('https://connect.svndts.com/cty-b/chung/AbCdEf123?v=qr')).toEqual({ tenantCode: 'cty-b', kind: 'chung', invitationCode: 'AbCdEf123', via: 'qr' });
    expect(parseConnectInviteInput(' cty-b/moi/AbCdEf123 ')).toEqual({ tenantCode: 'cty-b', kind: 'moi', invitationCode: 'AbCdEf123', via: 'link' });
    expect(parseConnectInviteInput('abc7k2q')).toEqual({ code: 'ABC-7K2Q' });
    expect(parseConnectInviteInput('ABC-7K2Q')).toEqual({ code: 'ABC-7K2Q' });
    for (const bad of ['', 'xin chào', 'https://connect.svndts.com/cty-b', 'https://connect.svndts.com/cty-b/chat/123', 'javascript:alert(1)']) expect(parseConnectInviteInput(bad)).toBeNull();
  });

  it('danh sách route của cầu nối: chat, nhóm, mời đồng nghiệp, hồ sơ, thiết bị; không có đăng nhập, tài khoản, danh tính, vùng Cá nhân', () => {
    for (const ok of ['chat/conversations', 'chat/conversations/abc/messages', 'chat/attachments/uploads', 'chat/reminders/conversations/0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a', 'chat/reminders/0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a', 'chat/conversations/abc/messages/def/location', 'chat/conversations/abc/messages/def/location/trail', 'chat/saved-messages', 'me', 'me/notifications', 'push/config', 'devices', 'devices/remove', 'colleague-invites', 'colleague-invites/options', 'colleague-requests/mine', 'colleagues', 'groups', 'groups/new-options', 'meetings', 'meetings/config', 'meetings/0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a', 'meetings/0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a/cancel', 'me/call-prefs'])
      expect(partnerRouteAllowed(ok)).toBe(true);
    for (const denied of ['', 'account/me', 'account/companies', 'auth/otp/request', 'auth/refresh', 'guest/start', 'identity/tenants', 'pairing/start', 'personal/home', 'sessions', 'upgrade/request', 'portal/cty-b', 'orders', 'meetings/khong-phai-uuid', 'meetings/0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a/session', 'calls', 'me/password', 'chat/../account/me', 'chat//x'])
      expect(partnerRouteAllowed(denied)).toBe(false);
  });

  it('mã mục danh sách chat của hội thoại ở doanh nghiệp khác', () => {
    const id = partnerItemId('cty-b', '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a');
    expect(parsePartnerItemId(id)).toEqual({ tenantCode: 'cty-b', conversationId: '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a' });
    expect(parsePartnerItemId('0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a')).toBeNull();
    expect(parsePartnerItemId('p~cty-b~khong-phai-uuid')).toBeNull();
  });
});
