import { parseSendPlatformAnnouncement, PLATFORM_ANNOUNCEMENT_BODY_MAX, PLATFORM_ANNOUNCEMENT_TITLE_MAX } from './platform-announcement.js';

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT = '11111111-1111-4111-8111-111111111111';
const valid = { id: ID, kind: 'maintenance', title: 'Bảo trì', body: 'Tạm dừng 22:00.', scope: 'all' };

describe('parseSendPlatformAnnouncement', () => {
  it('chuẩn hoá tiêu đề một dòng, nội dung giữ xuống dòng, phạm vi tất cả không mang danh sách doanh nghiệp', () => {
    expect(parseSendPlatformAnnouncement({ ...valid, title: '  Bảo   trì\nhệ thống ', body: ' Dòng 1\r\nDòng 2 ', tenantIds: [TENANT] })).toEqual({
      ok: true,
      value: { id: ID, kind: 'maintenance', title: 'Bảo trì hệ thống', body: 'Dòng 1\nDòng 2', scope: 'all' },
    });
  });

  it('chọn doanh nghiệp: bắt buộc ít nhất một, bỏ trùng', () => {
    expect(parseSendPlatformAnnouncement({ ...valid, scope: 'tenants', tenantIds: [] })).toEqual({ ok: false, message: 'Chọn ít nhất một doanh nghiệp.' });
    expect(parseSendPlatformAnnouncement({ ...valid, scope: 'tenants', tenantIds: ['x'] })).toMatchObject({ ok: false });
    expect(parseSendPlatformAnnouncement({ ...valid, scope: 'tenants', tenantIds: [TENANT, TENANT.toUpperCase()] })).toMatchObject({
      ok: true,
      value: { scope: 'tenants', tenantIds: [TENANT] },
    });
  });

  it('từ chối dữ liệu thiếu hoặc quá dài', () => {
    expect(parseSendPlatformAnnouncement(null)).toMatchObject({ ok: false });
    expect(parseSendPlatformAnnouncement({ ...valid, id: 'abc' })).toMatchObject({ ok: false });
    expect(parseSendPlatformAnnouncement({ ...valid, kind: 'khac' })).toMatchObject({ ok: false });
    expect(parseSendPlatformAnnouncement({ ...valid, title: '   ' })).toEqual({ ok: false, message: 'Nhập tiêu đề.' });
    expect(parseSendPlatformAnnouncement({ ...valid, body: '' })).toEqual({ ok: false, message: 'Nhập nội dung.' });
    expect(parseSendPlatformAnnouncement({ ...valid, title: 'a'.repeat(PLATFORM_ANNOUNCEMENT_TITLE_MAX + 1) })).toMatchObject({ ok: false });
    expect(parseSendPlatformAnnouncement({ ...valid, body: 'a'.repeat(PLATFORM_ANNOUNCEMENT_BODY_MAX + 1) })).toMatchObject({ ok: false });
    expect(parseSendPlatformAnnouncement({ ...valid, scope: 'some' })).toMatchObject({ ok: false });
  });
});
