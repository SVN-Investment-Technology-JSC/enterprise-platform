import { notificationDeepLink } from './notification-deep-link.js';

describe('notification routes', () => {
  it.each([
    ['/procedures/instances/instance-a', '/modules/procedure#workspace/instance-a'],
    ['/workspace/work-items/task-a', '/modules/workspace#my-work/work-item/task-a'],
    ['/workspace/calendar/event-a', '/modules/workspace#my-work/calendar/event-a'],
    ['/workspace/projects/project-a', '/modules/workspace?project=project-a#projects'],
    ['/hrm/requests/request-a', '/modules/hrm/requests?request=request-a'],
    ['/modules/finance/payments/voucher-a', '/modules/finance/payments/voucher-a'],
    ['/modules/crm/quotes/quote-a', '/modules/crm/quotes/quote-a'],
    ['/modules/crm?tab=orders', '/modules/crm?tab=orders'],
    ['/hrm/payslips/payslip-a', '/modules/hrm/profile?view=payslips&selected=payslip-a'],
    // Thông báo phiếu lương tạo trước khi đổi đường dẫn vẫn hợp lệ (trang cũ chuyển hướng, giữ `selected`).
    ['/modules/hrm/payslips?selected=payslip-a', '/modules/hrm/payslips?selected=payslip-a'],
    ['/maintenance/occurrences/occurrence-a', '/modules/maintenance#history/occurrence-a'],
    ['/inventory/materials/material-a', '/modules/inventory#stock/material-a'],
    ['/modules/crm#tasks/adjustment-a', '/modules/crm#tasks/adjustment-a'],
    ['/calendar?dispatch=d1&at=2026-12-02T01:00:00.000Z', '/calendar?dispatch=d1&at=2026-12-02T01:00:00.000Z'],
    ['/calendar?fleetRequest=r1', '/calendar?fleetRequest=r1'],
    ['/mail?account=a1&uid=42', '/mail?account=a1&uid=42'],
    ['/connect/3f2a9c1e-0000-4000-8000-000000000001', '/customers?conversation=3f2a9c1e-0000-4000-8000-000000000001'],
    ['/customers?conversation=abc', '/customers?conversation=abc'],
    // Lời mời vào nhóm của doanh nghiệp khác (đồng nghiệp đang là khách ở đó mời): trang nhận lời mời, giữ phần `#`.
    ['/connect/nhan-loi-moi#poso/nhom/Ab3_x-Yz9KqLmN0p', '/connect/nhan-loi-moi#poso/nhom/Ab3_x-Yz9KqLmN0p'],
    // Báo cáo tuỳ biến (ứng dụng lõi như Lịch) và liên kết Kho NAS (đường dẫn tiếng Việt mã hoá %): giữ nguyên truy vấn.
    ['/reports?r=report-a', '/reports?r=report-a'],
    ['/modules/shared/nas?share=SAVINA&path=H%C4%90%2001.pdf', '/modules/shared/nas?share=SAVINA&path=H%C4%90%2001.pdf'],
    ['/chat/conversation-a', '/dashboard#chat/conversation-a'],
    ['/meet/k3m9x2tq7d4h', '/meet/k3m9x2tq7d4h'],
    ['/calendar?event=e1&at=2026-12-02T01:00:00.000Z', '/calendar?event=e1&at=2026-12-02T01:00:00.000Z'],
  ])('resolves %s to the installed module route', (value, expected) => {
    expect(notificationDeepLink(value)).toBe(expected);
  });
  it.each(['https://attacker.test', '//attacker.test', '/\\attacker.test', '/platform', '/unknown-module', '/modules/crmx', 'javascript:alert(1)', '/meet/a/b', '/meet/', '/connect/nhan-loi-moi?next=//attacker.test#poso/nhom/abcd'])('rejects links outside the notification route allow-list: %s', (value) => {
    expect(notificationDeepLink(value)).toBeUndefined();
  });
  it.each([
    '/modules/social/posts/p1',
    '/modules/social/posts/p1/comments/c1',
    '/modules/social/groups/g1/requests',
    '/modules/social/groups/g1/reports?report=r1',
    '/modules/social/pending?tab=reports&report=r1',
    // Thông báo tạo trước khi đổi sang đường dẫn vẫn mang liên kết hash cũ và vẫn phải hợp lệ.
    '/modules/social#posts/p1',
    '/modules/social#posts/p1/comment/c1',
    '/modules/social#groups/g1',
  ])('keeps the social route %s as is', (value) => {
    expect(notificationDeepLink(value)).toBe(value);
  });
  it('keeps an allowed module route with its query and fragment', () => {
    expect(notificationDeepLink('/modules/workspace?project=p#projects/work-item/t')).toBe('/modules/workspace?project=p#projects/work-item/t');
  });
});
