import {
  chatSearch,
  classifyLink,
  classifyWindowOpen,
  getDesktopHost,
  isSignedFileUrl,
  parseChatLocation,
  parseHostMessage,
  postToHost,
  workDetailFor,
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

  it('gửi tin không bao giờ làm hỏng trang (không có app, app ném lỗi)', () => {
    expect(() => postToHost(undefined, { type: 'ready' })).not.toThrow();
    const host = { postMessage: jest.fn(() => { throw new Error('đóng'); }), addEventListener: jest.fn(), removeEventListener: jest.fn() };
    expect(() => postToHost(host, { type: 'ready' })).not.toThrow();
  });
});

describe('cầu nối trợ lý: tin từ app', () => {
  it('open: nhận đối tượng hoặc chuỗi JSON, chuẩn hoá id, suy tab từ id khi thiếu', () => {
    expect(parseHostMessage({ type: 'open', tab: 'internal', conversation: C.toUpperCase() })).toEqual({ type: 'open', tab: 'internal', conversation: C });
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

  it('work-detail từ app (đồng bộ ngược khi app đóng khung bên trái): id hợp lệ, null hoặc rỗng là đóng; id sai dạng bị bỏ', () => {
    expect(parseHostMessage({ type: 'work-detail', workItemId: W.toUpperCase() })).toEqual({ type: 'work-detail', workItemId: W });
    expect(parseHostMessage(JSON.stringify({ type: 'work-detail', workItemId: null }))).toEqual({ type: 'work-detail', workItemId: null });
    expect(parseHostMessage({ type: 'work-detail', workItemId: '' })).toEqual({ type: 'work-detail', workItemId: null });
    for (const bad of [{ type: 'work-detail' }, { type: 'work-detail', workItemId: '../x' }, { type: 'work-detail', workItemId: 5 }]) {
      // Thiếu trường hoặc sai dạng không được hiểu thành "đóng".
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

describe('cầu nối trợ lý: công việc để hiện chi tiết (work-detail)', () => {
  const base = { tab: 'work' as const, activeWorkId: W, inboxLoaded: true, available: true };

  it('tab công việc + kênh công việc: trả id công việc (kênh không rõ loại, ở trang sau của hộp thư, cũng coi là công việc)', () => {
    expect(workDetailFor(base)).toBe(W);
    expect(workDetailFor({ ...base, channelKind: 'work_item' })).toBe(W);
  });

  it('chat chung của dự án (kênh project) không có công việc: null', () => {
    expect(workDetailFor({ ...base, channelKind: 'project' })).toBeNull();
  });

  it('bỏ chọn, chat nội bộ, không có phân hệ công việc: null', () => {
    expect(workDetailFor({ ...base, activeWorkId: null })).toBeNull();
    expect(workDetailFor({ ...base, tab: 'internal' })).toBeNull();
    expect(workDetailFor({ ...base, available: false })).toBeNull();
  });

  it('hộp thư công việc chưa tải xong: chưa biết (undefined), để khỏi gửi nhầm id kênh dự án như công việc', () => {
    expect(workDetailFor({ ...base, inboxLoaded: false })).toBeUndefined();
    // Nhưng không chọn gì thì chắc chắn là không có, kể cả khi chưa tải.
    expect(workDetailFor({ ...base, inboxLoaded: false, activeWorkId: null })).toBeNull();
    expect(workDetailFor({ ...base, inboxLoaded: false, tab: 'internal' })).toBeNull();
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
