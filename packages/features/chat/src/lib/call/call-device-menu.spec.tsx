import { cleanup, fireEvent, render, screen } from '@testing-library/react';

// Ô chọn của shared-ui thay bằng các nút (đủ để kiểm việc chọn; ô chọn thật có bộ kiểm riêng).
jest.mock('@enterprise-platform/shared-ui', () => ({
  SearchableSelect: ({ options, value, onChange }: { options: { value: string; label: string }[]; value: string; onChange: (value: string) => void }) => (
    <div>
      {options.map((option) => (
        <button key={option.value} type="button" aria-pressed={option.value === value} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  ),
}));

const { DeviceMenu, DeviceMenuButton } = require('./call-device-menu') as typeof import('./call-device-menu');

const device = (kind: MediaDeviceKind, deviceId: string, label: string) => ({ kind, deviceId, label, groupId: '', toJSON: () => ({}) }) as MediaDeviceInfo;
const devices = {
  mics: [device('audioinput', 'm1', 'Micro tai nghe'), device('audioinput', 'm2', '')],
  cameras: [device('videoinput', 'c1', 'Camera HD')],
  speakers: [device('audiooutput', 's1', 'Loa ngoài')],
};

beforeAll(() => {
  // jsdom không có setSinkId: giả như Chrome để hiện mục Loa.
  Object.defineProperty(HTMLMediaElement.prototype, 'setSinkId', { configurable: true, value: () => Promise.resolve() });
});
afterEach(() => cleanup());

describe('Menu thiết bị dùng chung (nội bộ và khách)', () => {
  it('liệt kê micro/camera/loa kèm "Mặc định của hệ thống", đánh dấu thiết bị đang chọn, chọn thì gọi onChoose đúng loại', () => {
    const onChoose = jest.fn();
    render(<DeviceMenu devices={devices} selected={{ micId: 'm1' }} onChoose={onChoose} />);
    expect(screen.getByRole('dialog', { name: 'Thiết bị' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Micro tai nghe' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Micro 2' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Camera HD' }));
    fireEvent.click(screen.getByRole('button', { name: 'Loa ngoài' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Mặc định của hệ thống' })[0]!);
    expect(onChoose.mock.calls).toEqual([
      ['videoinput', 'c1'],
      ['audiooutput', 's1'],
      ['audioinput', ''],
    ]);
  });

  it('ẩn mục Camera khi showCamera = false', () => {
    render(<DeviceMenu devices={devices} selected={{}} onChoose={jest.fn()} showCamera={false} />);
    expect(screen.queryByRole('button', { name: 'Camera HD' })).toBeNull();
  });

  it('nút Thiết bị: bấm mở (hỏi lại danh sách), bấm trong menu không đóng, bấm ra ngoài hoặc Esc thì đóng', () => {
    const onOpen = jest.fn();
    render(
      <div>
        <span>ngoài</span>
        <DeviceMenuButton buttonClassName="nut" openClassName="dangMo" menuClassName="viTri" devices={devices} selected={{}} onChoose={jest.fn()} onOpen={onOpen}>
          Thiết bị
        </DeviceMenuButton>
      </div>,
    );
    const button = screen.getByRole('button', { name: 'Thiết bị' });
    fireEvent.click(button);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(button.className).toContain('dangMo');
    expect(screen.getByRole('dialog', { name: 'Thiết bị' }).className).toContain('viTri');
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Micro tai nghe' }));
    expect(screen.queryByRole('dialog', { name: 'Thiết bị' })).toBeTruthy();
    fireEvent.pointerDown(screen.getByText('ngoài'));
    expect(screen.queryByRole('dialog', { name: 'Thiết bị' })).toBeNull();
    fireEvent.click(button);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Thiết bị' })).toBeNull();
  });
});
