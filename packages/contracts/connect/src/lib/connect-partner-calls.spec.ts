import { connectPartnerCallRestPath, connectPartnerCallRestRoot, connectPartnerMeetingJoinPath, parsePartnerNotice, partnerNoticeLink } from './connect-partner-calls.js';

const U = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const C = '1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b';
const E = '2c2c2c2c-2c2c-4c2c-8c2c-2c2c2c2c2c2c';

describe('Cầu nối tài khoản ERP: gọi/họp và thông báo', () => {
  it('đường REST cuộc gọi phía khách qua cầu nối (realtime-api, phiên ERP)', () => {
    expect(connectPartnerCallRestRoot('cty-b')).toBe('/api/realtime/v1/connect-partner/cty-b/calls');
    expect(connectPartnerCallRestPath('cty-b', 'call 1', 'accept')).toBe('/api/realtime/v1/connect-partner/cty-b/calls/call%201/accept');
    expect(connectPartnerMeetingJoinPath('cty-b', C)).toBe(`/api/realtime/v1/connect-partner/cty-b/calls/meetings/${C}/join`);
  });

  it('thông báo cho người dùng ERP: đọc thân, bỏ sai dạng; đường mở đúng mục p~<mã-dn>~<id>', () => {
    const ok = parsePartnerNotice({ userId: U.toUpperCase(), tenantCode: 'cty-b', tenantName: 'Công ty B', conversationId: C, sourceEventId: E, kind: 'message', title: 'Công ty B', body: 'An: Chào' });
    expect(ok).toEqual({ userId: U, tenantCode: 'cty-b', tenantName: 'Công ty B', conversationId: C, sourceEventId: E, kind: 'message', title: 'Công ty B', body: 'An: Chào' });
    expect(parsePartnerNotice({ ...ok, kind: 'notice' })?.kind).toBe('notice');
    for (const bad of [null, 'x', { ...ok, userId: 'x' }, { ...ok, tenantCode: 'CTY B' }, { ...ok, conversationId: '' }, { ...ok, sourceEventId: 1 }, { ...ok, title: '' }]) expect(parsePartnerNotice(bad)).toBeNull();
    expect(partnerNoticeLink('cty-b', C.toUpperCase())).toBe(`/dashboard#chat/khach/p~cty-b~${C}`);
  });
});
