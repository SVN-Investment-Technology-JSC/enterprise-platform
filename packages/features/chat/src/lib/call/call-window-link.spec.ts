import {
  ALIVE_TTL_MS,
  CALL_WINDOW_NAME,
  callWindowUrl,
  claimRing,
  clearWindowAlive,
  createCallChannel,
  openCallWindow,
  parseCallWindowRequest,
  readWindowAlive,
  releaseRing,
  ringDelay,
  writeWindowAlive,
} from './call-window-link';

const ID = '11111111-2222-4333-8444-555555555555';
const noWait = async () => undefined;

afterEach(() => window.localStorage.clear());

describe('địa chỉ cửa sổ cuộc gọi', () => {
  it('gọi đi và nhận cuộc gọi đi qua tham số, đọc lại đúng; tham số rác thì không gọi ai', () => {
    const start = callWindowUrl({ kind: 'start', conversationId: ID, media: 'video', title: 'Nguyễn Văn An' });
    expect(start.startsWith('/call?')).toBe(true);
    expect(parseCallWindowRequest(start.slice('/call'.length))).toEqual({ kind: 'start', conversationId: ID, media: 'video', title: 'Nguyễn Văn An' });
    expect(parseCallWindowRequest(callWindowUrl({ kind: 'accept', callId: ID, preview: true }).slice(5))).toEqual({ kind: 'accept', callId: ID, preview: true });
    expect(parseCallWindowRequest(`?accept=${ID}`)).toEqual({ kind: 'accept', callId: ID, preview: false });
    expect(parseCallWindowRequest('?start=../../x&media=video')).toBeNull();
    expect(parseCallWindowRequest('')).toBeNull();
    expect(parseCallWindowRequest(`?start=${ID}&media=khac`)).toMatchObject({ media: 'audio' });
  });

  it('mở cửa sổ có tên cố định (mở lại thì dùng lại, không thành hai cửa sổ); bị chặn popup thì trả null', () => {
    const focus = jest.fn();
    const open = jest.fn().mockReturnValue({ focus });
    const win = { open, screen: { availWidth: 1920, availHeight: 1080 } } as unknown as Window;
    expect(openCallWindow({ kind: 'accept', callId: ID, preview: false }, win)).toBeTruthy();
    expect(open).toHaveBeenCalledWith(`/call?accept=${ID}`, CALL_WINDOW_NAME, expect.stringContaining('popup=yes'));
    expect(focus).toHaveBeenCalled();
    const blocked = { open: jest.fn().mockReturnValue(null), screen: {} } as unknown as Window;
    expect(openCallWindow({ kind: 'accept', callId: ID, preview: false }, blocked)).toBeNull();
  });
});

describe('cửa sổ cuộc gọi còn sống', () => {
  it('báo còn sống thì mọi tab đọc được; quá hạn hoặc đã dọn thì coi như không có', () => {
    writeWindowAlive(ID, 1_000);
    expect(readWindowAlive(1_000 + ALIVE_TTL_MS - 1)).toEqual({ callId: ID, at: 1_000 });
    expect(readWindowAlive(1_000 + ALIVE_TTL_MS + 1)).toBeNull();
    writeWindowAlive(null, 5_000);
    expect(readWindowAlive(5_001)).toEqual({ callId: null, at: 5_000 });
    clearWindowAlive();
    expect(readWindowAlive(5_001)).toBeNull();
    window.localStorage.setItem('ep-call-window', '{hỏng');
    expect(readWindowAlive()).toBeNull();
  });
});

describe('chỉ một tab đổ chuông', () => {
  it('tab giành trước thắng, tab sau thua; giành lại của chính mình vẫn được; dọn xong thì cuộc gọi khác giành lại được', async () => {
    expect(await claimRing(ID, 'tab-a', 0, noWait)).toBe(true);
    expect(await claimRing(ID, 'tab-b', 0, noWait)).toBe(false);
    expect(await claimRing(ID, 'tab-a', 0, noWait)).toBe(true);
    releaseRing(ID);
    expect(await claimRing(ID, 'tab-b', 0, noWait)).toBe(true);
  });

  it('hai tab cùng ghi một lúc: tab bị ghi đè đọc lại thấy không phải mình thì thôi', async () => {
    let calls = 0;
    const racing = async () => {
      calls += 1;
      // Đúng lúc tab A chờ để đọc lại, tab B ghi đè.
      if (calls === 2) window.localStorage.setItem(`ep-call-ring:${ID}`, 'tab-b');
    };
    expect(await claimRing(ID, 'tab-a', 0, racing)).toBe(false);
  });

  it('tab người dùng đang nhìn đổ chuông trước, tab ẩn sau cùng', () => {
    expect(ringDelay({ visibilityState: 'visible', hasFocus: () => true })).toBe(0);
    expect(ringDelay({ visibilityState: 'visible', hasFocus: () => false })).toBeGreaterThan(0);
    expect(ringDelay({ visibilityState: 'hidden', hasFocus: () => false })).toBeGreaterThan(ringDelay({ visibilityState: 'visible', hasFocus: () => false }));
  });
});

describe('kênh giữa các tab', () => {
  it('BroadcastChannel: tin của tab này tới tab khác', async () => {
    const posted: unknown[] = [];
    class FakeChannel {
      static all: FakeChannel[] = [];
      onmessage: ((event: { data: unknown }) => void) | null = null;
      constructor() {
        FakeChannel.all.push(this);
      }
      postMessage(data: unknown) {
        posted.push(data);
        for (const other of FakeChannel.all) if (other !== this) other.onmessage?.({ data });
      }
      close() {
        FakeChannel.all = FakeChannel.all.filter((c) => c !== this);
      }
    }
    (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = FakeChannel;
    const a = createCallChannel();
    const b = createCallChannel();
    const got: unknown[] = [];
    b.subscribe((message) => got.push(message));
    a.post({ type: 'focus' });
    expect(got).toEqual([{ type: 'focus' }]);
    a.close();
    b.close();
    delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
  });

  it('không có BroadcastChannel: đi qua sự kiện storage', () => {
    const channel = createCallChannel();
    const got: unknown[] = [];
    channel.subscribe((message) => got.push(message));
    window.dispatchEvent(new StorageEvent('storage', { key: 'ep-call-channel', newValue: JSON.stringify({ message: { type: 'gone' } }) }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'khac', newValue: '{}' }));
    expect(got).toEqual([{ type: 'gone' }]);
    channel.close();
  });
});

describe('cửa sổ cuộc gọi: gọi KHÁCH (ERP Connect)', () => {
  it('tham số connect=1 đi và về; thiếu thì là cuộc gọi nội bộ', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const url = callWindowUrl({ kind: 'start', conversationId: id, media: 'video', title: 'Chị Mai', connect: true });
    expect(url).toContain('connect=1');
    expect(parseCallWindowRequest(url.split('?')[1])).toEqual({ kind: 'start', conversationId: id, media: 'video', title: 'Chị Mai', connect: true });
    expect(parseCallWindowRequest(callWindowUrl({ kind: 'start', conversationId: id, media: 'audio', title: 'A' }).split('?')[1])).toEqual({ kind: 'start', conversationId: id, media: 'audio', title: 'A' });
  });
});
