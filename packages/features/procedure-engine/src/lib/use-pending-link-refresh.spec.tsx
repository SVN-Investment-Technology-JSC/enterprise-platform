/** @jest-environment jsdom */
import { act, render } from '@testing-library/react';
import {
  PENDING_LINK_MAX_ATTEMPTS,
  pendingLinkDelayMs,
  usePendingLinkRefresh,
  type PendingLinkRefreshOptions,
} from './use-pending-link-refresh';

let visibility: DocumentVisibilityState = 'visible';
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });

function Probe(props: PendingLinkRefreshOptions) {
  usePendingLinkRefresh(props);
  return null;
}

beforeEach(() => {
  visibility = 'visible';
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

/** Chạy hết timer đang chờ rồi để các promise của lần làm mới xong và hẹn lượt kế tiếp. */
async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('pendingLinkDelayMs', () => {
  it('giãn dần 3s, 6s, 12s, 24s rồi giữ ở 30s', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(pendingLinkDelayMs)).toEqual([3_000, 6_000, 12_000, 24_000, 30_000, 30_000, 30_000]);
  });
});

describe('usePendingLinkRefresh', () => {
  it('không có hồ sơ chờ liên kết (hồ sơ không gắn công việc) thì không bao giờ làm mới', async () => {
    const refresh = jest.fn();
    render(<Probe pending={false} refresh={refresh} />);
    await advance(10 * 60_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('làm mới theo chu kỳ giãn dần, không dồn dập', async () => {
    const refresh = jest.fn();
    render(<Probe pending refresh={refresh} />);
    await advance(2_999);
    expect(refresh).not.toHaveBeenCalled();
    await advance(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    await advance(5_999);
    expect(refresh).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('hồ sơ kẹt pending thì dừng sau số lần tối đa, không lặp mãi', async () => {
    const refresh = jest.fn();
    render(<Probe pending refresh={refresh} />);
    // Mỗi lượt hẹn lượt kế tiếp sau khi promise của lần làm mới xong, nên đi từng bước 30 giây trong 1 giờ.
    for (let step = 0; step < 120; step += 1) await advance(30_000);
    expect(refresh).toHaveBeenCalledTimes(PENDING_LINK_MAX_ATTEMPTS);
  });

  it('hết pending (đã liên kết hoặc bị từ chối) thì dừng ngay', async () => {
    const refresh = jest.fn();
    const view = render(<Probe pending refresh={refresh} />);
    await advance(3_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    view.rerender(<Probe pending={false} refresh={refresh} />);
    await advance(10 * 60_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('đổi hàm làm mới giữa chừng không bật lại chu kỳ mới', async () => {
    const first = jest.fn();
    const second = jest.fn();
    const view = render(<Probe pending refresh={first} />);
    await advance(3_000);
    view.rerender(<Probe pending refresh={second} />);
    await advance(6_000);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('tab ở nền thì không tải và không tính lượt; hiện lại thì làm mới tiếp', async () => {
    const refresh = jest.fn();
    render(<Probe pending refresh={refresh} />);
    visibility = 'hidden';
    for (let step = 0; step < 20; step += 1) await advance(30_000);
    expect(refresh).not.toHaveBeenCalled();
    visibility = 'visible';
    await advance(30_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('lần làm mới lỗi thì vẫn hẹn lượt kế tiếp', async () => {
    const refresh = jest.fn().mockRejectedValueOnce(new Error('mạng'));
    render(<Probe pending refresh={refresh} />);
    await advance(3_000);
    await advance(6_000);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('gỡ component thì dừng', async () => {
    const refresh = jest.fn();
    const view = render(<Probe pending refresh={refresh} />);
    view.unmount();
    await advance(10 * 60_000);
    expect(refresh).not.toHaveBeenCalled();
  });
});
