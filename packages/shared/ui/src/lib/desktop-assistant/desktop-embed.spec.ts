/**
 * @jest-environment jsdom
 */
import { classifyEmbedLink, isDesktopEmbed, isEmbeddablePage } from './desktop-embed';

const ORIGIN = 'https://erp.svndts.com';
const ID = '6e62ba50-1fee-405e-8e12-6eaee0603849';

describe('trang phân hệ nhúng trong khung xử lý của trợ lý (desktop-embed)', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('data-ep-desktop');
    delete (window as unknown as { chrome?: unknown }).chrome;
  });

  it('chỉ bật khi app gắn dấu VÀ có cầu nối WebView2', () => {
    expect(isDesktopEmbed()).toBe(false);
    document.documentElement.setAttribute('data-ep-desktop', '1');
    expect(isDesktopEmbed()).toBe(false);
    (window as unknown as { chrome: unknown }).chrome = {
      webview: { postMessage: jest.fn(), addEventListener: jest.fn(), removeEventListener: jest.fn() },
    };
    expect(isDesktopEmbed()).toBe(true);
    document.documentElement.removeAttribute('data-ep-desktop');
    expect(isDesktopEmbed()).toBe(false);
  });

  it('trang phân hệ, lịch, ứng dụng vẽ được ở chế độ nhúng', () => {
    for (const path of ['/modules/hrm/approvals', '/modules/crm', '/modules/finance/payments/x', '/calendar', '/reports', '/reports/x', '/mail', '/customers', '/applications']) {
      expect(isEmbeddablePage(path)).toBe(true);
    }
    for (const path of ['/dashboard', '/login', '/account/security', '/modulesx', '/modules/', '/calendarx', '/reportsx', '/customersx', '/customer']) {
      expect(isEmbeddablePage(path)).toBe(false);
    }
  });

  it('liên kết trang phân hệ cùng gốc ở lại khung; chat và trang ERP khác nhờ app; ngoài ERP nhờ app mở trình duyệt', () => {
    expect(classifyEmbedLink('/modules/hrm/requests?request=1', ORIGIN)).toEqual({ kind: 'ignore' });
    expect(classifyEmbedLink(`${ORIGIN}/modules/inventory#stock`, ORIGIN)).toEqual({ kind: 'ignore' });
    expect(classifyEmbedLink('#letters/1', ORIGIN)).toEqual({ kind: 'ignore' });
    expect(classifyEmbedLink('/calendar?event=1', ORIGIN)).toEqual({ kind: 'ignore' });
    expect(classifyEmbedLink('/reports?r=1', ORIGIN)).toEqual({ kind: 'ignore' });
    expect(classifyEmbedLink(`/dashboard#chat/${ID}`, ORIGIN)).toEqual({ kind: 'chat', target: { tab: 'internal', conversation: ID } });
    expect(classifyEmbedLink('/dashboard', ORIGIN)).toEqual({ kind: 'external', url: '/dashboard' });
    expect(classifyEmbedLink('https://example.com/a', ORIGIN)).toEqual({ kind: 'external', url: 'https://example.com/a' });
    expect(classifyEmbedLink('/api/files/v1/x/download', ORIGIN)).toEqual({ kind: 'ignore' });
    expect(classifyEmbedLink('https://evil.test/modules/hrm', ORIGIN)).toEqual({ kind: 'external', url: 'https://evil.test/modules/hrm' });
  });
});
