import {
  CONNECT_DEFAULT_PERSONAL_SPACE_SETTINGS,
  CONNECT_PERSONAL_SPACE_NAME,
} from '@enterprise-platform/contracts-connect';
import { buildPersonalCallTarget } from './connect-call.service.js';
import { patchPersonalSettings, personalSettingsOf } from './connect-personal-space.js';

/**
 * Gọi trong VÙNG CÁ NHÂN (khách ↔ khách, phần "fix gọi cá nhân"), phần thuần logic: dựng "ai gọi được ai" (dạng group để đổ chuông khách), tôn trọng "Nhận cuộc gọi
 * đến", trần theo cài đặt vùng cá nhân, và cấu hình Super admin (callsEnabled/callMax). Không chạm DB.
 */

const A = 'cccccccc-0000-4000-8000-00000000000a';
const B = 'cccccccc-0000-4000-8000-00000000000b';
const C = 'cccccccc-0000-4000-8000-00000000000c';
const members = [
  { id: A, name: 'An' },
  { id: B, name: 'Bình' },
  { id: C, name: 'Cúc' },
];

describe('buildPersonalCallTarget — ai gọi được ai trong vùng cá nhân', () => {
  it('nhóm cá nhân: dạng group, mọi thành viên là khách đổ chuông, không nhân viên nào, cờ personal', () => {
    const t = buildPersonalCallTarget({ members, ringOff: new Set(), callerId: A, tenantCode: 'ca-nhan', isDirect: false, conversationTitle: 'Nhóm lớp', callMax: 8 });
    if (!t.ok) throw new Error('mong đợi ok');
    expect(t).toMatchObject({ ok: true, personal: true, group: true, customerId: A, staffIds: [], tenantCode: 'ca-nhan', businessName: 'Nhóm lớp', conversationTitle: 'Nhóm lớp', maxParticipants: 8 });
    expect(t.customers?.map((c) => c.id)).toEqual([A, B, C]);
    expect(t.staffNames).toEqual({});
  });

  it('chat bạn bè 1-1: vẫn dạng group 2 người (để đổ chuông bạn kia), tên vùng là "Cá nhân", không có tên nhóm', () => {
    const t = buildPersonalCallTarget({ members: [members[0]!, members[1]!], ringOff: new Set(), callerId: A, tenantCode: 'ca-nhan', isDirect: true, conversationTitle: null, callMax: 8 });
    if (!t.ok) throw new Error('mong đợi ok');
    expect(t.group).toBe(true);
    expect(t.customers?.map((c) => c.id)).toEqual([A, B]);
    expect(t.businessName).toBe(CONNECT_PERSONAL_SPACE_NAME);
    expect(t.conversationTitle).toBeNull();
  });

  it('tôn trọng "Nhận cuộc gọi đến": người tắt chuông không đổ chuông; người GỌI luôn giữ dù tự tắt', () => {
    // Bình tắt chuông → bị loại; An (người gọi) tự tắt chuông nhưng vẫn là người gọi nên vẫn trong cuộc.
    const t = buildPersonalCallTarget({ members, ringOff: new Set([A, B]), callerId: A, tenantCode: 'ca-nhan', isDirect: false, conversationTitle: 'Nhóm', callMax: 8 });
    if (!t.ok) throw new Error('mong đợi ok');
    expect(t.customers?.map((c) => c.id)).toEqual([A, C]);
  });

  it('trần số người theo callMax của vùng cá nhân (kẹp 2–50)', () => {
    const big = Array.from({ length: 10 }, (_, i) => ({ id: `cccccccc-0000-4000-8000-0000000000${(i + 10).toString(16)}`, name: `N${i}` }));
    const caller = big[0]!.id;
    const t = buildPersonalCallTarget({ members: big, ringOff: new Set(), callerId: caller, tenantCode: 'ca-nhan', isDirect: false, conversationTitle: 'To', callMax: 4 });
    if (!t.ok) throw new Error('mong đợi ok');
    expect(t.customers).toHaveLength(4);
    expect(t.maxParticipants).toBe(4);
    // callMax lạ bị kẹp.
    expect((buildPersonalCallTarget({ members, ringOff: new Set(), callerId: A, tenantCode: 'ca-nhan', isDirect: false, conversationTitle: null, callMax: 999 }) as { maxParticipants: number }).maxParticipants).toBe(50);
  });

  it('người gọi không ở trong hội thoại: không gọi được (không lộ gì)', () => {
    const t = buildPersonalCallTarget({ members: [members[1]!, members[2]!], ringOff: new Set(), callerId: A, tenantCode: 'ca-nhan', isDirect: false, conversationTitle: 'Nhóm', callMax: 8 });
    expect(t).toMatchObject({ ok: false, reason: 'not_supported' });
  });
});

describe('cấu hình Super admin vùng cá nhân: bật/tắt gọi, trần số người', () => {
  it('mặc định: bật gọi, trần 8 người', () => {
    expect(CONNECT_DEFAULT_PERSONAL_SPACE_SETTINGS.callsEnabled).toBe(true);
    expect(CONNECT_DEFAULT_PERSONAL_SPACE_SETTINGS.callMax).toBe(8);
  });

  it('đọc thông số đã lưu: callsEnabled (boolean), callMax kẹp 2–50', () => {
    expect(personalSettingsOf({ callsEnabled: false, callMax: 99 })).toMatchObject({ callsEnabled: false, callMax: 8 });
    expect(personalSettingsOf({ callMax: 12 })).toMatchObject({ callsEnabled: true, callMax: 12 });
  });

  it('bản vá Super admin: callsEnabled phải boolean, callMax trong 2–50', () => {
    expect(patchPersonalSettings(CONNECT_DEFAULT_PERSONAL_SPACE_SETTINGS, { callsEnabled: false }).settings.callsEnabled).toBe(false);
    expect(patchPersonalSettings(CONNECT_DEFAULT_PERSONAL_SPACE_SETTINGS, { callMax: 20 }).settings.callMax).toBe(20);
    expect(patchPersonalSettings(CONNECT_DEFAULT_PERSONAL_SPACE_SETTINGS, { callMax: 1 }).problem).toMatch(/callMax/);
    expect(patchPersonalSettings(CONNECT_DEFAULT_PERSONAL_SPACE_SETTINGS, { callsEnabled: 'có' }).problem).toMatch(/callsEnabled/);
  });
});
