/** @jest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { geolocationMessage, LocationDialog } from './location-dialog';

jest.mock('./location.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

type Success = (position: { coords: { latitude: number; longitude: number; accuracy: number } }) => void;
type Failure = (error: { code: number }) => void;

function setGeolocation(handler: ((success: Success, failure: Failure) => void) | null) {
  Object.defineProperty(navigator, 'geolocation', {
    value: handler ? { getCurrentPosition: handler } : undefined,
    configurable: true,
  });
}

const fix = (success: Success) => success({ coords: { latitude: 21.0285, longitude: 105.8542, accuracy: 18.4 } });

afterEach(() => {
  cleanup();
  setGeolocation(null);
});

describe('LocationDialog: chia sẻ vị trí ở ô soạn tin', () => {
  it('lấy vị trí rồi gửi vị trí tĩnh kèm mô tả đã gọn khoảng trắng; xong đóng hộp', async () => {
    setGeolocation(fix);
    const onSend = jest.fn().mockResolvedValue(undefined);
    const onClose = jest.fn();
    render(<LocationDialog allowLive onSend={onSend} onClose={onClose} />);
    expect(await screen.findByText(/21\.02850, 105\.85420 · sai số khoảng 18 m/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Mô tả vị trí/), { target: { value: '  Cổng   chính  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi vị trí' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith({ lat: 21.0285, lng: 105.8542, accuracy: 18.4, label: 'Cổng chính' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('chia sẻ trực tiếp: chọn thời lượng (mặc định 1 giờ), gửi kèm liveMinutes', async () => {
    setGeolocation(fix);
    const onSend = jest.fn().mockResolvedValue(undefined);
    render(<LocationDialog allowLive onSend={onSend} onClose={jest.fn()} />);
    await screen.findByText(/21\.02850/);
    fireEvent.click(screen.getByRole('radio', { name: /Chia sẻ trực tiếp/ }));
    const group = screen.getByRole('radiogroup', { name: 'Thời gian chia sẻ' });
    expect(group.querySelector('[aria-checked="true"]')?.textContent).toBe('1 giờ');
    fireEvent.click(screen.getByRole('radio', { name: '8 giờ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu chia sẻ' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ liveMinutes: 480 })));
  });

  it('cuộc chung toàn công ty: không chọn được chia sẻ trực tiếp', async () => {
    setGeolocation(fix);
    render(<LocationDialog allowLive={false} onSend={jest.fn()} onClose={jest.fn()} />);
    await screen.findByText(/21\.02850/);
    expect((screen.getByRole('radio', { name: /Chia sẻ trực tiếp/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('bị từ chối quyền vị trí: báo cách cấp quyền, có Thử lại; chưa gửi được', async () => {
    setGeolocation((_success, failure) => failure({ code: 1 }));
    render(<LocationDialog allowLive onSend={jest.fn()} onClose={jest.fn()} />);
    expect((await screen.findByRole('alert')).textContent).toBe(geolocationMessage(1));
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Gửi vị trí' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('Thử lại lấy vị trí lần nữa và gửi được', async () => {
    let call = 0;
    setGeolocation((success, failure) => {
      call += 1;
      if (call === 1) failure({ code: 3 });
      else fix(success);
    });
    render(<LocationDialog allowLive onSend={jest.fn()} onClose={jest.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByText(/21\.02850/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Gửi vị trí' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('gửi lỗi (mạng, máy chủ từ chối): báo ngay trong hộp, không đóng', async () => {
    setGeolocation(fix);
    const onClose = jest.fn();
    render(<LocationDialog allowLive onSend={jest.fn().mockRejectedValue(new Error('Bạn gửi tin quá nhanh.'))} onClose={onClose} />);
    await screen.findByText(/21\.02850/);
    fireEvent.click(screen.getByRole('button', { name: 'Gửi vị trí' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Bạn gửi tin quá nhanh.');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Esc và Huỷ đóng hộp; thiết bị không có định vị thì báo', async () => {
    setGeolocation(null);
    const onClose = jest.fn();
    render(<LocationDialog allowLive onSend={jest.fn()} onClose={onClose} />);
    expect((await screen.findByRole('alert')).textContent).toContain('không hỗ trợ định vị');
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
