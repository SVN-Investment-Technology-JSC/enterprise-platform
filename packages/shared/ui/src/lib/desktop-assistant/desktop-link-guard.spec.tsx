import { renderHook } from '@testing-library/react';
import { useDesktopLinkGuard, type DesktopHost } from './desktop-bridge';

const SIGNED = 'https://minio-erp.savinatestinghub.com/erp-documents/a.pdf?X-Amz-Credential=k%2Fs3&X-Amz-Signature=abc&response-content-disposition=inline';

describe('useDesktopLinkGuard: window.open', () => {
  const posted: Array<Record<string, unknown>> = [];
  const host = { postMessage: (message: Record<string, unknown>) => posted.push(message), addEventListener: jest.fn(), removeEventListener: jest.fn() } as unknown as DesktopHost;
  let realOpen: jest.Mock;
  let original: typeof window.open;

  beforeEach(() => {
    posted.length = 0;
    original = window.open;
    realOpen = jest.fn(() => null);
    window.open = realOpen as unknown as typeof window.open;
  });
  afterEach(() => {
    window.open = original;
  });

  it('tệp /api, URL ký của kho và blob của trang: gọi window.open thật (app quyết định), không đẩy ra trình duyệt', () => {
    const { unmount } = renderHook(() => useDesktopLinkGuard(host));
    window.open('/api/files/v1/f-1/preview', '_blank', 'noopener');
    window.open(SIGNED, '_blank', 'noopener,noreferrer');
    window.open(`blob:${window.location.origin}/8c1d`, '_blank');
    expect(realOpen.mock.calls.map((call) => call[0])).toEqual(['/api/files/v1/f-1/preview', SIGNED, `blob:${window.location.origin}/8c1d`]);
    expect(realOpen).toHaveBeenNthCalledWith(1, '/api/files/v1/f-1/preview', '_blank', 'noopener');
    expect(posted).toEqual([]);
    unmount();
    expect(window.open).toBe(realOpen);
  });

  it('trang ERP khác và địa chỉ ngoài: nhờ app mở bằng trình duyệt, không mở cửa sổ WebView; blob lạ và javascript: bị bỏ', () => {
    renderHook(() => useDesktopLinkGuard(host));
    expect(window.open('/modules/workspace?project=p-1', '_blank')).toBeNull();
    expect(window.open('https://example.com/a.pdf?X-Amz-Signature=abc', '_blank')).toBeNull();
    window.open('blob:https://evil.test/1', '_blank');
    window.open('javascript:alert(1)');
    expect(realOpen).not.toHaveBeenCalled();
    expect(posted).toEqual([
      { type: 'open-external', url: '/modules/workspace?project=p-1' },
      { type: 'open-external', url: 'https://example.com/a.pdf?X-Amz-Signature=abc' },
    ]);
  });

  it('không có app (trình duyệt thường): không đụng vào window.open', () => {
    renderHook(() => useDesktopLinkGuard(undefined));
    expect(window.open).toBe(realOpen);
  });
});
