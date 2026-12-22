import { DESKTOP_CHAT_PATH, safeDesktopNext } from './desktop-devices';

const ID = '6e62ba50-1fee-405e-8e12-6eaee0603849';

describe('safeDesktopNext (đường dẫn đích của phiên web trợ lý)', () => {
  it.each([
    '/desktop/chat',
    '/desktop/chat?tab=work&work=abc',
    `/modules/procedure/desktop/xu-ly/${ID}?embed=1`,
    `/modules/workspace/desktop/cong-viec/${ID}`,
    `/modules/workspace/desktop/cong-viec/${ID}?embed=1`,
    `/modules/workspace/desktop/cong-viec/${ID}#x`,
    // Khung xử lý chung: trang của web ở chế độ nhúng (`desktop=1`).
    `/modules/hrm/approvals?request=${ID}&desktop=1`,
    `/modules/finance/payments/${ID}?desktop=1`,
    `/modules/correspondence?desktop=1#letters/${ID}`,
    `/modules/crm?desktop=1#receivables/${ID}?receipt=${ID}`,
    `/calendar?event=${ID}&desktop=1`,
    // Lịch điều xe, đăng ký xe và Báo cáo tuỳ biến (ứng dụng lõi).
    `/calendar?dispatch=${ID}&at=2026-12-01T01%3A00%3A00.000Z&desktop=1`,
    `/calendar?fleetRequest=${ID}&desktop=1`,
    `/reports?r=${ID}&desktop=1`,
    '/reports?desktop=1',
    // Khách hàng (SVN Connect): khu của trợ lý và thông báo "khách nhắn" mở đúng hội thoại.
    '/customers?desktop=1&tabs=1',
    `/customers?conversation=${ID}&desktop=1`,
    `/modules/crm?desktop=1#quotes/${ID}`,
    `/modules/hrm/secondments?order=${ID}&desktop=1`,
    '/applications?desktop=1',
    // Liên kết Kho NAS: đường dẫn tiếng Việt mã hoá % dài quá 300 ký tự vẫn qua (trần riêng 1500).
    `/modules/shared/nas?share=SAVINA&path=${'%E1%BB%A2'.repeat(70)}&desktop=1`,
  ])('cho qua %s', (value) => {
    expect(safeDesktopNext(value)).toBe(value);
  });

  it.each([
    undefined,
    null,
    'https://evil.test',
    '//evil.test/desktop/chat',
    '/dashboard',
    '/desktop/chatx',
    '/desktop/cong-viec/6e62ba50-1fee-405e-8e12-6eaee0603849',
    '/modules/workspace/desktop/cong-viec/',
    '/modules/workspace/desktop/cong-viec/x',
    `/modules/workspace/desktop/cong-viec/${ID}/../../account`,
    `/modules/workspace/desktop/cong-viec/${ID}x/y`,
    '/modules/workspace/desktop/cong-viec/..%2F..',
    '/modules/workspace/other',
    `/modules/workspace/desktop/cong-viec/${ID}\\x`,
    `/modules/workspace/desktop/cong-viec/${ID}\n`,
    `/modules/workspace/desktop/cong-viec/${ID}?${'a'.repeat(300)}`,
    // Trang phân hệ không đánh dấu, hoặc đường dẫn lạ.
    '/modules/hrm/approvals?request=1',
    '/modules/hrm/approvals?xdesktop=1',
    '/modules/hrm/../../account?desktop=1',
    '/modules/HRM?desktop=1',
    '/calendarx?desktop=1',
    '/reportsx?desktop=1',
    '/reports?r=1',
    '/reports/../account?desktop=1',
    '/customers?conversation=1',
    '/customersx?desktop=1',
    '/dashboard?desktop=1',
    '/account/security?desktop=1',
    '/modules/hrm#x?desktop=1',
    // Liên kết Kho NAS quá trần, có ký tự không phải ASCII, hoặc thiếu dấu desktop=1.
    `/modules/shared/nas?share=SAVINA&path=${'a'.repeat(1500)}&desktop=1`,
    '/modules/shared/nas?share=SAVINA&path=HỢP ĐỒNG&desktop=1',
    '/modules/shared/nas?share=SAVINA&path=A',
    `/modules/workspace?desktop=1&${'a'.repeat(400)}`,
  ])('đưa về trang chat với %p', (value) => {
    expect(safeDesktopNext(value)).toBe(DESKTOP_CHAT_PATH);
  });
});
