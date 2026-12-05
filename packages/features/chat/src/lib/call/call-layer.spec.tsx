import { cleanup, render } from '@testing-library/react';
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
  ({ enabled: true, phase: 'idle', incoming: null, preview: null, error: null, notice: null, ended: null, nameOf: () => 'Bình', ...over }) as unknown as CallSnapshot;
const controller = () => ({ dismissError: jest.fn(), beginAccept: jest.fn(), decline: jest.fn(), cancelPreview: jest.fn(), confirmPreview: jest.fn(), dismissEnded: jest.fn() });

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
