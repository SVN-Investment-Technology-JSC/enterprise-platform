import {
  chatSearch,
  classifyLink,
  classifyWindowOpen,
  getDesktopHost,
  hostSupports,
  isSignedFileUrl,
  parseChatLocation,
  parseHostMessage,
  postToHost,
} from './desktop-bridge';

const ORIGIN = 'https://erp.svndts.com';
const C = 'bbbbbbbb-0000-4000-8000-00000000000a';
const W = 'cccccccc-0000-4000-8000-00000000000b';

describe('cầu nối trợ lý: nhận diện app và gửi tin', () => {
  it('chỉ coi là trợ lý khi có window.chrome.webview đủ hàm', () => {
    expect(getDesktopHost({} as Window)).toBeUndefined();
    expect(getDesktopHost({ chrome: {} } as unknown as Window)).toBeUndefined();
    expect(getDesktopHost({ chrome: { webview: { postMessage: jest.fn() } } } as unknown as Window)).toBeUndefined();
    const webview = { postMessage: jest.fn(), addEventListener: jest.fn(), removeEventListener: jest.fn() };
    expect(getDesktopHost({ chrome: { webview } } as unknown as Window)).toBe(webview);
  });

  it('hostSupports: đọc __ASSISTANT_CAPS, an toàn khi thiếu / sai kiểu / không có window', () => {
    const win = (caps?: unknown) => ({ __ASSISTANT_CAPS: caps }) as unknown as Window;
    expect(hostSupports('open-in-window', win(['open-in-window', 'x']))).toBe(true);
    expect(hostSupports('open-in-window', win(['x']))).toBe(false);
    expect(hostSupports('open-in-window', win())).toBe(false);
    expect(hostSupports('open-in-window', win('open-in-window'))).toBe(false);
    expect(hostSupports('open-in-window', win({ 'open-in-window': true }))).toBe(false);
    expect(hostSupports('open-in-window', {} as Window)).toBe(false);
  });

  it('gửi tin không bao giờ làm hỏng trang (không có app, app ném lỗi)', () => {
    expect(() => postToHost(undefined, { type: 'ready' })).not.toThrow();
    const host = { postMessage: jest.fn(() => { throw new Error('đóng'); }), addEventListener: jest.fn(), removeEventListener: jest.fn() };
    expect(() => postToHost(host, { type: 'ready' })).not.toThrow();
  });
});

describe('cầu nối trợ lý: tin từ app', () => {
  it('open: nhận đối tượng hoặc chuỗi JSON, chuẩn hoá id, suy tab từ id khi thiếu', () => {
    expect(parseHostMessage({ type: 'open', tab: 'internal', conversation: C.toUpperCase() })).toEqual({ type: 'open', tab: 'internal', conversation: C });
    // Máy thức dậy / đổi mạng: lý do lạ vẫn nhận (unknown), chuỗi JSON cũng được.
    expect(parseHostMessage({ type: 'wake', reason: 'resume' })).toEqual({ type: 'wake', reason: 'resume' });
    expect(parseHostMessage('{"type":"wake","reason":"network"}')).toEqual({ type: 'wake', reason: 'network' });
    expect(parseHostMessage({ type: 'wake', reason: 42 })).toEqual({ type: 'wake', reason: 'unknown' });
    expect(parseHostMessage(JSON.stringify({ type: 'open', tab: 'work', work: W }))).toEqual({ type: 'open', tab: 'work', work: W });
    expect(parseHostMessage({ type: 'open', work: W })).toEqual({ type: 'open', tab: 'work', work: W });
    expect(parseHostMessage({ type: 'open', tab: 'work' })).toEqual({ type: 'open', tab: 'work' });
    // Id không khớp tab thì bỏ id.
    expect(parseHostMessage({ type: 'open', tab: 'internal', work: W })).toEqual({ type: 'open', tab: 'internal' });
  });

  it('visibility: chỉ nhận boolean', () => {
    expect(parseHostMessage({ type: 'visibility', visible: true })).toEqual({ type: 'visibility', visible: true });
    expect(parseHostMessage({ type: 'visibility', visible: 'true' })).toBeNull();
  });

  it('work-windows từ app: tập công việc đang có cửa sổ riêng; id sai dạng bị bỏ, trùng gộp; không phải mảng thì bỏ cả tin', () => {
    expect(parseHostMessage({ type: 'work-windows', workItemIds: [W.toUpperCase(), W, '../x', 5] })).toEqual({ type: 'work-windows', workItemIds: [W] });
    expect(parseHostMessage(JSON.stringify({ type: 'work-windows', workItemIds: [] }))).toEqual({ type: 'work-windows', workItemIds: [] });
    for (const bad of [{ type: 'work-windows' }, { type: 'work-windows', workItemIds: W }, { type: 'work-detail', workItemId: W }]) {
      expect(parseHostMessage(bad)).toBeNull();
    }
  });

  it('tin sai dạng hay lạ thì bỏ qua', () => {
    for (const bad of [null, 1, 'không phải json', '{', { type: 'navigate', url: 'https://evil' }, { type: 'open' }, { type: 'open', conversation: '../x' }]) {
      expect(parseHostMessage(bad)).toBeNull();
    }
  });
});

describe('cầu nối trợ lý: tin doc-drag (kéo tài liệu giữa hai trang)', () => {
  const P = '11111111-1111-4111-8111-111111111111';
  const D = '22222222-2222-4222-8222-222222222222';
  it('nhận chuỗi ep-doc hợp lệ, null/rỗng là hết kéo, chuỗi lạ bị bỏ', () => {
    expect(parseHostMessage({ type: 'doc-drag', payload: `ep-doc:${P}:${D}` })).toEqual({ type: 'doc-drag', payload: `ep-doc:${P}:${D}` });
    expect(parseHostMessage({ type: 'doc-drag', payload: null })).toEqual({ type: 'doc-drag', payload: null });
    expect(parseHostMessage({ type: 'doc-drag' })).toEqual({ type: 'doc-drag', payload: null });
    expect(parseHostMessage({ type: 'doc-drag', payload: 'javascript:alert(1)' })).toBeNull();
    expect(parseHostMessage({ type: 'doc-drag', payload: 5 })).toBeNull();
  });
});

describe('cầu nối trợ lý: tham số trang', () => {
  it('đọc tab, id, embed, expired; id sai dạng bị bỏ', () => {
    expect(parseChatLocation(`?tab=internal&conversation=${C}&embed=1`)).toEqual({ target: { tab: 'internal', conversation: C }, embed: true, expired: false });
    expect(parseChatLocation(`?tab=work&work=${W}`)).toEqual({ target: { tab: 'work', work: W }, embed: false, expired: false });
    expect(parseChatLocation(`?work=${W}`).target).toEqual({ tab: 'work', work: W });
    expect(parseChatLocation('?expired=1').expired).toBe(true);
    expect(parseChatLocation('?tab=lạ&conversation=<script>').target).toEqual({ tab: 'internal' });
    expect(parseChatLocation('').target).toEqual({ tab: 'internal' });
  });

  it('ghi lại tham số: giữ embed, bỏ expired, đọc lại ra đúng trạng thái', () => {
    const search = chatSearch({ tab: 'work', work: W }, true);
    expect(search).toBe(`?tab=work&work=${W}&embed=1`);
    expect(parseChatLocation(search)).toEqual({ target: { tab: 'work', work: W }, embed: true, expired: false });
    expect(chatSearch({ tab: 'internal' }, false)).toBe('?tab=internal');
  });

  it('tab con Khách hàng: ?segment=customers mở hội thoại KHÁCH (không đưa mã vào target nội bộ); khu=1 là khu của bản trợ lý cũ', () => {
    expect(parseChatLocation(`?tab=internal&segment=customers&conversation=${C}&embed=1`)).toEqual({ target: { tab: 'internal' }, embed: true, expired: false, customers: { conversation: C } });
    expect(parseChatLocation('?segment=customers&khu=1')).toEqual({ target: { tab: 'internal' }, embed: false, expired: false, customers: {}, pane: true });
    expect(parseChatLocation('?segment=customers&conversation=x').customers).toEqual({});
    const search = chatSearch({ tab: 'internal', conversation: C }, true, true);
    expect(search).toBe(`?tab=internal&conversation=${C}&segment=customers&embed=1`);
    expect(parseChatLocation(search).customers).toEqual({ conversation: C });
  });
});

describe('cầu nối trợ lý: phân loại liên kết', () => {
  it('liên kết tới đoạn chat mở tại chỗ', () => {
    expect(classifyLink(`/dashboard#chat/${C}`, ORIGIN)).toEqual({ kind: 'chat', target: { tab: 'internal', conversation: C } });
    expect(classifyLink(`${ORIGIN}/dashboard#chat/work/${W}`, ORIGIN)).toEqual({ kind: 'chat', target: { tab: 'work', work: W } });
    expect(classifyLink(`#chat/${C}`, ORIGIN)).toEqual({ kind: 'chat', target: { tab: 'internal', conversation: C } });
    expect(classifyLink(`/desktop/chat?tab=work&work=${W}`, ORIGIN)).toEqual({ kind: 'chat', target: { tab: 'work', work: W } });
  });

  it('trang ERP khác: đưa đường dẫn tương đối cho app; trang ngoài: URL tuyệt đối', () => {
    expect(classifyLink('/modules/workspace/tasks/1?x=1#y', ORIGIN)).toEqual({ kind: 'external', url: '/modules/workspace/tasks/1?x=1#y' });
    expect(classifyLink(`${ORIGIN}/dashboard`, ORIGIN)).toEqual({ kind: 'external', url: '/dashboard' });
    expect(classifyLink('https://zalo.me/abc', ORIGIN)).toEqual({ kind: 'external', url: 'https://zalo.me/abc' });
    expect(classifyLink('http://example.com', ORIGIN)).toEqual({ kind: 'external', url: 'http://example.com/' });
  });

  it('để WebView tự xử lý: đường tải tệp /api, blob, data, mailto, javascript, neo trong trang, rỗng', () => {
    for (const href of ['/api/chat/v1/attachments/1/download', 'blob:https://erp/abc', 'data:text/plain,hi', 'mailto:a@b.c', 'javascript:alert(1)', '#top', '', '   ']) {
      expect(classifyLink(href, ORIGIN)).toEqual({ kind: 'ignore' });
    }
  });

  it('window.open: tệp /api và URL ký của kho để WebView mở thật (app quyết định), trang khác như liên kết', () => {
    const signed = 'https://minio-erp.savinatestinghub.com/erp-documents/a.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=k%2Fs3&X-Amz-Signature=abc&response-content-disposition=inline';
    expect(classifyWindowOpen('/api/workspace/v1/documents/1/download?mode=preview', ORIGIN)).toEqual({ kind: 'ignore' });
    expect(classifyWindowOpen(signed, ORIGIN)).toEqual({ kind: 'ignore' });
    // Có tham số giống chữ ký nhưng thiếu một nửa, hoặc không phải http(s): vẫn như liên kết thường.
    expect(classifyWindowOpen('https://nas.example/bucket/a.pdf?X-Amz-Signature=abc', ORIGIN)).toEqual({ kind: 'external', url: 'https://nas.example/bucket/a.pdf?X-Amz-Signature=abc' });
    expect(classifyWindowOpen('https://nas.example/bucket/a.pdf?sig=1', ORIGIN)).toEqual({ kind: 'external', url: 'https://nas.example/bucket/a.pdf?sig=1' });
    expect(classifyWindowOpen('/modules/workspace?project=p-1', ORIGIN)).toEqual({ kind: 'external', url: '/modules/workspace?project=p-1' });
    expect(classifyWindowOpen(`/dashboard#chat/${C}`, ORIGIN)).toEqual({ kind: 'chat', target: { tab: 'internal', conversation: C } });
    expect(classifyWindowOpen('javascript:alert(1)', ORIGIN)).toEqual({ kind: 'ignore' });
  });

  it('isSignedFileUrl: cần http(s), chữ ký và thông tin xác thực đủ, không có user:pass', () => {
    const ok = 'https://kho.example/b/a.pdf?X-Amz-Credential=k%2Fs3&X-Amz-Signature=abc';
    expect(isSignedFileUrl(ok)).toBe(true);
    expect(isSignedFileUrl(`  ${ok}`)).toBe(true);
    for (const bad of ['https://kho.example/a.pdf', 'https://kho.example/a.pdf?X-Amz-Signature=abc', 'https://kho.example/a.pdf?X-Amz-Credential=k', 'https://kho.example/a.pdf?X-Amz-Signature=&X-Amz-Credential=k', 'ftp://kho.example/a?X-Amz-Credential=k&X-Amz-Signature=abc', 'https://u:p@kho.example/a?X-Amz-Credential=k&X-Amz-Signature=abc', '/api/x?X-Amz-Credential=k&X-Amz-Signature=abc', '']) {
      expect(isSignedFileUrl(bad)).toBe(false);
    }
  });
});

describe('tab Trợ lý AI của trang chat trợ lý', () => {
  it('đọc tab=assistant từ địa chỉ và tin open của app; ghi lại vào địa chỉ', () => {
    const { parseChatLocation, parseHostMessage, chatSearch } = jest.requireActual('./desktop-bridge') as typeof import('./desktop-bridge');
    expect(parseChatLocation('?tab=assistant&embed=1').target).toEqual({ tab: 'assistant' });
    expect(parseHostMessage({ type: 'open', tab: 'assistant', conversation: 'x' })).toEqual({ type: 'open', tab: 'assistant' });
    expect(chatSearch({ tab: 'assistant' }, true)).toBe('?tab=assistant&embed=1');
  });
});
