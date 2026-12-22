import { cleanup, fireEvent, render } from '@testing-library/react';
import { CallLayer } from './call-layer';
import type { CallSnapshot } from './call-controller';

const mockPostToHost = jest.fn();
const mockToastError = jest.fn();
let mockHost: object | undefined = {};
let mockQuiet = true;
let mockValue: unknown = null;

jest.mock('@enterprise-platform/shared-ui', () => ({
  getDesktopHost: () => mockHost,
  postToHost: (...args: unknown[]) => mockPostToHost(...args),
  toast: Object.assign(jest.fn(), { error: (...args: unknown[]) => mockToastError(...args) }),
}));
jest.mock('../desktop-notify', () => ({ isChatHostQuiet: () => mockQuiet, notifyChat: jest.fn(async () => 'none') }));
jest.mock('./call-context', () => ({ useCall: () => mockValue }));
jest.mock('./call-window', () => ({ CallWindow: () => <div>cửa sổ cuộc gọi</div> }));
jest.mock('./call-prejoin', () => ({ CallPreJoin: () => <div>xem trước</div> }));

const snapshot = (over: Partial<CallSnapshot> = {}) =>
  ({ enabled: true, phase: 'idle', incoming: null, preview: null, error: null, notice: null, ended: null, nameOf: () => 'Bình', recording: { status: 'idle', startedAt: null }, recordingSave: null, recordingBy: [], ...over }) as unknown as CallSnapshot;
const controller = () => ({ dismissError: jest.fn(), beginAccept: jest.fn(), decline: jest.fn(), cancelPreview: jest.fn(), confirmPreview: jest.fn(), dismissEnded: jest.fn(), saveRecording: jest.fn(), askDiscardRecording: jest.fn(), discardRecording: jest.fn() });

beforeEach(() => {
  mockPostToHost.mockReset();
  mockToastError.mockReset();
  mockHost = {};
  mockQuiet = true;
});
afterEach(() => cleanup());

describe('CallLayer: cầu nối với trợ lý máy tính', () => {
  it('có cuộc gọi đến báo "incoming" kèm tên người gọi; vào cuộc gọi báo "active"; hết thì "idle"', () => {
    const c = controller();
    mockValue = { snapshot: snapshot({ incoming: { call: { callId: 'k', initiatorId: 'peer', media: 'audio', participants: [] }, ringTimeoutMs: 45_000, receivedAt: 0 } as never }), controller: c };
    const view = render(<CallLayer />);
    expect(mockPostToHost).toHaveBeenLastCalledWith(mockHost, { type: 'call', state: 'incoming', from: 'Bình' });
    mockValue = { snapshot: snapshot({ phase: 'in-call' }), controller: c };
    view.rerender(<CallLayer />);
    expect(mockPostToHost).toHaveBeenLastCalledWith(mockHost, { type: 'call', state: 'active' });
    mockValue = { snapshot: snapshot(), controller: c };
    view.rerender(<CallLayer />);
    expect(mockPostToHost).toHaveBeenLastCalledWith(mockHost, { type: 'call', state: 'idle' });
    expect(mockPostToHost).toHaveBeenCalledTimes(3);
  });

  it('trình duyệt thường (không phải trợ lý) thì không gửi gì cho app', () => {
    mockHost = undefined;
    mockValue = { snapshot: snapshot({ phase: 'in-call' }), controller: controller() };
    render(<CallLayer />);
    expect(mockPostToHost).not.toHaveBeenCalled();
  });

  it('lỗi của cuộc gọi hiện toast rồi xoá khỏi trạng thái; tính năng tắt thì không vẽ gì', () => {
    const c = controller();
    mockValue = { snapshot: snapshot({ error: 'Người này đang bận.' }), controller: c };
    const { container } = render(<CallLayer />);
    expect(mockToastError).toHaveBeenCalledWith('Người này đang bận.');
    expect(c.dismissError).toHaveBeenCalled();
    mockValue = { snapshot: snapshot({ enabled: false, phase: 'in-call' }), controller: c };
    cleanup();
    const off = render(<CallLayer />);
    expect(off.container.textContent).toBe('');
    expect(container).toBeTruthy();
  });

  it('chỉ vẽ cửa sổ cuộc gọi khi đã vào phòng', () => {
    mockValue = { snapshot: snapshot({ phase: 'in-call' }), controller: controller() };
    const view = render(<CallLayer />);
    expect(view.getByText('cửa sổ cuộc gọi')).toBeTruthy();
  });

  const onDesktop = () =>
    ({ call: { callId: 'k', initiatorId: 'peer', media: 'audio', participants: [] }, ringTimeoutMs: 45_000, receivedAt: 0, ringOn: 'desktop' }) as never;

  it('chính trang chat trong trợ lý: máy chủ báo ringOn "desktop" thì vẫn đổ chuông (hộp Nhận/Từ chối) và báo app', () => {
    mockValue = { snapshot: snapshot({ incoming: onDesktop() }), controller: controller() };
    const view = render(<CallLayer />);
    expect(view.getByRole('alertdialog', { name: /Cuộc gọi thoại đến từ Bình/ })).toBeTruthy();
    expect(view.queryByText('Nhận ở đây')).toBeNull();
    expect(mockPostToHost).toHaveBeenLastCalledWith(mockHost, { type: 'call', state: 'incoming', from: 'Bình' });
  });

  it('trang chat nhúng mở bằng trình duyệt (không phải trợ lý): ringOn "desktop" thì chỉ hiện dải im, "Nhận ở đây" nhận ngay', () => {
    mockHost = undefined;
    mockQuiet = false;
    const c = controller();
    mockValue = { snapshot: snapshot({ incoming: onDesktop() }), controller: c };
    const view = render(<CallLayer />);
    expect(view.queryByRole('alertdialog')).toBeNull();
    view.getByRole('button', { name: 'Nhận ở đây' }).click();
    expect(c.beginAccept).toHaveBeenCalledWith(false);
  });
});

describe('CallLayer: đang kết nối, không kết nối được, gọi lại', () => {
  const withActions = () => ({ ...controller(), redial: jest.fn(), hangup: jest.fn() });

  it('đang vào phòng: "Đang kết nối…"; lần nối đầu hỏng thì nói rõ đang thử lại lần mấy; có nút Huỷ', () => {
    const c = withActions();
    mockValue = { snapshot: snapshot({ phase: 'joining', joinAttempt: 1, call: { callId: 'k' } as never }), controller: c };
    const view = render(<CallLayer />);
    expect(view.getByText('Đang kết nối…')).toBeTruthy();
    mockValue = { snapshot: snapshot({ phase: 'joining', joinAttempt: 2, call: { callId: 'k' } as never }), controller: c };
    view.rerender(<CallLayer />);
    expect(view.getByText(/đang thử kết nối lại \(lần 2\/3\)/)).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Huỷ' }));
    expect(c.hangup).toHaveBeenCalled();
  });

  it('không kết nối được: lời báo kèm "Gọi lại" (gọi lại đúng hội thoại); cuộc kết thúc bình thường thì chỉ có "Đóng"', () => {
    const c = withActions();
    mockValue = { snapshot: snapshot({ phase: 'ended', ended: { text: 'Không kết nối được.', reason: 'join_timeout', canRedial: true } }), controller: c };
    const view = render(<CallLayer />);
    expect(view.getByText('Không kết nối được.')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Gọi lại' }));
    expect(c.redial).toHaveBeenCalled();
    mockValue = { snapshot: snapshot({ phase: 'ended', ended: { text: 'Cuộc gọi đã kết thúc · 01:00', reason: 'hangup' } }), controller: c };
    view.rerender(<CallLayer />);
    expect(view.queryByRole('button', { name: 'Gọi lại' })).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Đóng' }));
    expect(c.dismissEnded).toHaveBeenCalled();
  });
});

describe('CallLayer: lưu bản ghi âm', () => {
  const pending = (step: 'choose' | 'confirm-discard', busy = false) => ({ fileName: 'ghi-am-binh-20261207-0905.webm', durationMs: 65_000, size: 2 * 1024 * 1024, step, busy });

  it('"Lưu bản ghi âm vào đâu?" hiện cả khi cuộc gọi đã kết thúc; Chọn nơi lưu / Bỏ gọi đúng thao tác', () => {
    const c = controller();
    mockValue = { snapshot: snapshot({ phase: 'ended', ended: { text: 'Cuộc gọi đã kết thúc.', reason: 'hangup' }, recordingSave: pending('choose') }), controller: c };
    const view = render(<CallLayer />);
    const dialog = view.getByRole('dialog', { name: 'Lưu bản ghi âm vào đâu?' });
    expect(dialog.textContent).toContain('01:05 · 2,0 MB');
    expect(dialog.textContent).toContain('ghi-am-binh-20261207-0905.webm');
    expect(dialog.textContent).toContain('không tải lên máy chủ');
    fireEvent.click(view.getByRole('button', { name: 'Chọn nơi lưu' }));
    expect(c.saveRecording).toHaveBeenCalled();
    fireEvent.click(view.getByRole('button', { name: 'Bỏ' }));
    expect(c.askDiscardRecording).toHaveBeenCalled();
    expect(c.discardRecording).not.toHaveBeenCalled();
  });

  it('hỏi lại "Bỏ bản ghi âm này?": Bỏ thì xoá, Lưu thì mở lại hộp chọn', () => {
    const c = controller();
    mockValue = { snapshot: snapshot({ recordingSave: pending('confirm-discard') }), controller: c };
    const view = render(<CallLayer />);
    expect(view.getByRole('alertdialog', { name: 'Bỏ bản ghi âm này?' })).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Lưu' }));
    expect(c.saveRecording).toHaveBeenCalled();
    fireEvent.click(view.getByRole('button', { name: 'Bỏ' }));
    expect(c.discardRecording).toHaveBeenCalled();
  });

  it('đang ghi hoặc còn bản ghi chưa lưu: đóng trang thì trình duyệt hỏi lại; không có thì không chặn', () => {
    const fire = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    mockValue = { snapshot: snapshot({ recording: { status: 'recording', startedAt: 1 } }), controller: controller() };
    const view = render(<CallLayer />);
    expect(fire()).toBe(true);
    expect(document.documentElement.getAttribute('data-ep-recording')).toBe('1');
    mockValue = { snapshot: snapshot({ recordingSave: pending('choose') }), controller: controller() };
    view.rerender(<CallLayer />);
    expect(fire()).toBe(true);
    mockValue = { snapshot: snapshot(), controller: controller() };
    view.rerender(<CallLayer />);
    expect(fire()).toBe(false);
    expect(document.documentElement.hasAttribute('data-ep-recording')).toBe(false);
  });
});
