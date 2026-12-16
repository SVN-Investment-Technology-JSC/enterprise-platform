/** @jest-environment node */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

type Handler = (event: Record<string, unknown>) => void;

interface Harness {
  handlers: Map<string, Handler>;
  shown: Array<{ title: string; options: Record<string, unknown> }>;
  opened: string[];
  clients: Array<{ url: string; visibilityState: string; focused: boolean; navigate: jest.Mock; focus: jest.Mock }>;
  cacheMatch: jest.Mock;
}

/** Nạp `public/connect-sw.js` vào một "service worker" giả để kiểm push và bấm thông báo mà không cần trình duyệt. */
function load(): Harness {
  const handlers = new Map<string, Handler>();
  const shown: Harness['shown'] = [];
  const opened: string[] = [];
  const clients: Harness['clients'] = [];
  const cacheMatch = jest.fn();
  const self = {
    location: { origin: 'https://connect.svndts.com' },
    skipWaiting: jest.fn(),
    addEventListener: (type: string, handler: Handler) => void handlers.set(type, handler),
    registration: { showNotification: async (title: string, options: Record<string, unknown>) => void shown.push({ title, options }) },
    clients: { matchAll: async () => clients, openWindow: async (url: string) => void opened.push(url), claim: async () => undefined },
  };
  const sandbox = { self, caches: { open: async () => ({ add: async () => undefined }), keys: async () => [], delete: async () => true, match: cacheMatch }, fetch: async () => new Response('ok'), URL, Response };
  vm.runInNewContext(readFileSync(join(__dirname, '../public/connect-sw.js'), 'utf8'), sandbox);
  return { handlers, shown, opened, clients, cacheMatch };
}

const waitable = () => {
  const promises: Promise<unknown>[] = [];
  return { promises, waitUntil: (p: Promise<unknown>) => void promises.push(p) };
};
const pushEvent = (data: unknown) => ({ ...waitable(), data: { json: () => (typeof data === 'string' ? JSON.parse(data) : data) } });

describe('service worker của cổng khách (push và bấm thông báo)', () => {
  const message = { type: 'connect.message', tag: 'connect:cty-a:c1', title: 'Công ty A', body: 'Sale: xin chào', tenantCode: 'cty-a', conversationId: 'c1', url: '/cty-a/chat/c1', icon: '/brand-icon-192.png' };

  it('push tin mới: hiện thông báo với tiêu đề, nội dung, thẻ theo hội thoại, mang tenant và hội thoại để bấm mở đúng chỗ', async () => {
    const h = load();
    const event = pushEvent(message);
    h.handlers.get('push')?.(event);
    await Promise.all(event.promises);
    expect(h.shown).toHaveLength(1);
    expect(h.shown[0].title).toBe('Công ty A');
    expect(h.shown[0].options).toMatchObject({ body: 'Sale: xin chào', tag: 'connect:cty-a:c1', renotify: true, data: { url: '/cty-a/chat/c1', tenantCode: 'cty-a', conversationId: 'c1' } });
  });

  it('không hiện khi khách đang nhìn trang (cửa sổ hiện và có tiêu điểm); gói lạ hoặc hỏng bị bỏ qua êm', async () => {
    const h = load();
    h.clients.push({ url: 'https://connect.svndts.com/cty-a/chat/c1', visibilityState: 'visible', focused: true, navigate: jest.fn(), focus: jest.fn() });
    const event = pushEvent(message);
    h.handlers.get('push')?.(event);
    await Promise.all(event.promises);
    expect(h.shown).toHaveLength(0);
    const h2 = load();
    for (const data of [{ type: 'chat.message', title: 'x' }, '{hỏng', null]) {
      const e = { ...waitable(), data: data === null ? null : { json: () => { if (typeof data === 'string') return JSON.parse(data); return data; } } };
      h2.handlers.get('push')?.(e);
      await Promise.all(e.promises);
    }
    expect(h2.shown).toHaveLength(0);
  });

  it('khách nhiều doanh nghiệp: thông báo của hai doanh nghiệp có thẻ và đường mở khác nhau, không lẫn', async () => {
    const h = load();
    for (const tenant of ['cty-a', 'cty-b']) {
      const e = pushEvent({ ...message, tenantCode: tenant, tag: `connect:${tenant}:c1`, url: `/${tenant}/chat/c1` });
      h.handlers.get('push')?.(e);
      await Promise.all(e.promises);
    }
    expect(h.shown.map((s) => s.options.tag)).toEqual(['connect:cty-a:c1', 'connect:cty-b:c1']);
    expect(h.shown.map((s) => (s.options.data as { url: string }).url)).toEqual(['/cty-a/chat/c1', '/cty-b/chat/c1']);
  });

  const click = async (h: Harness, data: unknown) => {
    const close = jest.fn();
    const event = { ...waitable(), notification: { close, data } };
    h.handlers.get('notificationclick')?.(event);
    await Promise.all(event.promises);
    return close;
  };

  it('bấm thông báo: đóng thông báo; có tab của cổng thì chuyển tab đó tới đúng hội thoại và lấy tiêu điểm; chưa có thì mở cửa sổ mới', async () => {
    const h = load();
    expect(await click(h, { url: '/cty-a/chat/c1' })).toHaveBeenCalled();
    expect(h.opened).toEqual(['https://connect.svndts.com/cty-a/chat/c1']);
    const focus = jest.fn();
    const navigate = jest.fn().mockResolvedValue({ focus });
    h.clients.push({ url: 'https://connect.svndts.com/cty-b', visibilityState: 'hidden', focused: false, navigate, focus: jest.fn() });
    await click(h, { url: '/cty-a/chat/c2' });
    expect(navigate).toHaveBeenCalledWith('https://connect.svndts.com/cty-a/chat/c2');
    expect(focus).toHaveBeenCalled();
    expect(h.opened).toHaveLength(1);
  });

  it('đường mở từ dữ liệu thông báo chỉ nhận đường dẫn tương đối của chính cổng (không mở địa chỉ ngoài)', async () => {
    const h = load();
    await click(h, { url: 'https://evil.example.com/phish' });
    await click(h, { url: '//evil.example.com/x' });
    await click(h, undefined);
    expect(h.opened.every((u) => u.startsWith('https://connect.svndts.com/'))).toBe(true);
  });

  it('mất mạng khi mở trang: trả trang "Mất kết nối" đã lưu; còn mạng thì đi thẳng ra mạng', async () => {
    const h = load();
    const offline = new Response('offline');
    h.cacheMatch.mockResolvedValue(offline);
    const responses: Promise<unknown>[] = [];
    h.handlers.get('fetch')?.({ request: { mode: 'navigate' }, respondWith: (p: Promise<unknown>) => void responses.push(p) });
    expect(responses).toHaveLength(1);
    const api: Promise<unknown>[] = [];
    h.handlers.get('fetch')?.({ request: { mode: 'cors' }, respondWith: (p: Promise<unknown>) => void api.push(p) });
    expect(api).toHaveLength(0);
  });
});
