import { loginUrlForCurrentPage } from './shared-api';

describe('loginUrlForCurrentPage', () => {
  afterEach(() => window.history.pushState({}, '', '/'));

  it('đang mở liên kết Kho NAS thì đăng nhập xong quay lại đúng liên kết', () => {
    const search = '?share=SAVINA&path=01.%20H%E1%BB%A2P%20%C4%90%E1%BB%92NG/H%C4%90%2001.pdf';
    window.history.pushState({}, '', `/modules/shared/nas${search}`);
    expect(loginUrlForCurrentPage()).toBe(`/login?next=${encodeURIComponent(`/modules/shared/nas${search}`)}`);
  });

  it('trang khác, hoặc trang Kho NAS không có tham số thì về trang chủ như cũ', () => {
    window.history.pushState({}, '', '/modules/shared#nas');
    expect(loginUrlForCurrentPage()).toBe('/');
    window.history.pushState({}, '', '/modules/shared/nas');
    expect(loginUrlForCurrentPage()).toBe('/');
  });
});
