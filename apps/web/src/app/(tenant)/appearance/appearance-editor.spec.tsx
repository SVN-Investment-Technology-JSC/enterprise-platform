/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AppearanceEditor } from './appearance-editor';

const mockAuthFetch = jest.fn();
const mockApply = jest.fn();
const mockNotify = jest.fn();

jest.mock('@enterprise-platform/shared-ui', () => ({
  // Bộ chọn màu thật (không phụ thuộc mạng): dùng đúng thành phần của hệ thống.
  ColorPicker: jest.requireActual('../../../../../../packages/shared/ui/src/lib/color-picker').ColorPicker,
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
  applyTenantTheme: (...args: unknown[]) => mockApply(...args),
  notifyTenantThemeChanged: () => mockNotify(),
  ensureFontCss: jest.fn(),
  TENANT_THEME_ENDPOINT: '/api/platform/v1/theme',
  SearchableSelect: ({ value, onChange, options }: { value?: string; onChange?: (value: string) => void; options: { value: string; label: string }[] }) => (
    <select value={value} onChange={(event) => onChange?.(event.target.value)}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

function reply(body: unknown, ok = true) {
  return { ok, json: async () => body };
}

async function mount(overrides: Record<string, string> = {}) {
  mockAuthFetch.mockImplementation(async (_url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'PUT') {
      const sent = JSON.parse(init.body ?? '{}') as { overrides: Record<string, string> };
      return reply({ overrides: sent.overrides, css: { vars: {}, flags: [], fonts: [] } });
    }
    return reply({ overrides });
  });
  render(<AppearanceEditor />);
  await screen.findByRole('tablist', { name: 'Nhóm cấu hình giao diện' });
}

const tab = (name: string) => screen.getByRole('tab', { name: new RegExp(name) });
const demo = () => screen.getByLabelText('Xem trước giao diện');

beforeEach(() => {
  jest.clearAllMocks();
});

describe('Trang Giao diện hệ thống theo tab', () => {
  it('có 6 tab theo chức năng; mặc định mở tab Màu sắc kèm demo màu', async () => {
    await mount();
    expect(screen.getAllByRole('tab').map((node) => node.textContent)).toEqual(['Màu sắc', 'Chữ', 'Vai trò chữ', 'Thanh menu', 'Icon', 'Bảng']);
    expect(tab('Màu sắc').getAttribute('aria-selected')).toBe('true');
    expect(demo().getAttribute('data-demo')).toBe('colors');
    expect(within(demo()).getByRole('img', { name: 'Sắc độ họ Chủ đạo' })).toBeTruthy();
  });

  it('mỗi tab có khung demo riêng', async () => {
    await mount();
    for (const [name, demoId] of [['Chữ', 'text'], ['Vai trò chữ', 'roles'], ['Thanh menu', 'menu'], ['Icon', 'icons'], ['Bảng', 'tables'], ['Màu sắc', 'colors']] as const) {
      fireEvent.click(tab(name));
      expect(tab(name).getAttribute('aria-selected')).toBe('true');
      expect(demo().getAttribute('data-demo')).toBe(demoId);
    }
    fireEvent.click(tab('Icon'));
    expect(within(demo()).getAllByText(/px$/).map((node) => node.textContent)).toEqual(['12px', '14px', '16px', '20px', '24px']);
  });

  it('mô tả gọn: không còn dòng "Áp dụng cho" dài trên trang; chỉ nằm trong chú thích khi rê chuột', async () => {
    await mount();
    expect(screen.queryByText(/Áp dụng cho/)).toBeNull();
    const tip = screen.getAllByRole('img', { name: /Nút chính, mục đang chọn/ })[0] as HTMLElement;
    expect(tip.getAttribute('title')).toContain('Nút chính');
  });

  it('đổi màu gốc cập nhật ngay dải sắc độ trong demo; chấm báo chỉ hiện ở tab có thay đổi', async () => {
    await mount();
    expect(screen.queryByLabelText('Có thay đổi chưa lưu')).toBeNull();
    fireEvent.change(screen.getByLabelText('Màu chủ đạo (thương hiệu) (mã màu)'), { target: { value: '#dc2626' } });
    const strip = within(demo()).getByRole('img', { name: 'Sắc độ họ Chủ đạo' });
    expect(strip.querySelector('[title^="500:"]')?.getAttribute('title')).toBe('500: #dc2626');
    expect(within(tab('Màu sắc')).getByLabelText('Có thay đổi chưa lưu')).toBeTruthy();
    expect(within(tab('Chữ')).queryByLabelText('Có thay đổi chưa lưu')).toBeNull();
  });

  it('đổi cỡ chữ cập nhật demo của tab Chữ', async () => {
    await mount();
    fireEvent.click(tab('Chữ'));
    fireEvent.change(screen.getByLabelText('Chữ nội dung (mốc 14)'), { target: { value: '15' } });
    expect(within(demo()).getByText('15px')).toBeTruthy();
    expect(within(tab('Chữ')).getByLabelText('Có thay đổi chưa lưu')).toBeTruthy();
  });

  it('tab Vai trò chữ: một dòng mỗi vai trò (cỡ và độ đậm); chỉnh vai trò nào thì demo làm nổi bật vai trò đó', async () => {
    await mount();
    fireEvent.click(tab('Vai trò chữ'));
    expect(screen.queryByLabelText('Tiêu đề nhóm menu: cỡ chữ')).toBeNull();
    const size = screen.getByLabelText('Tiêu đề trang: cỡ chữ');
    fireEvent.focus(size);
    fireEvent.change(size, { target: { value: '22' } });
    const rows = [...demo().querySelectorAll('[data-active="true"]')];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain('Tiêu đề trang');
    expect(screen.getAllByText('Mặc định').filter((node) => !(node as HTMLButtonElement).disabled)).toHaveLength(1);
  });

  it('tab Thanh menu: mỗi chữ trên menu trái có tên gọi riêng và demo hiện tên đó', async () => {
    await mount();
    fireEvent.click(tab('Thanh menu'));
    for (const label of ['Tiêu đề nhóm menu', 'Mục menu', 'Tên người dùng', 'Chức vụ người dùng', 'Ô tìm nhanh', 'Số đếm của nhóm', 'Ô viết tắt phân hệ']) {
      expect(screen.getByLabelText(`${label}: cỡ chữ`)).toBeTruthy();
      expect(within(demo()).getAllByText(label).length).toBeGreaterThan(0);
    }
    expect(screen.queryByLabelText('Tiêu đề trang: cỡ chữ')).toBeNull();
  });

  it('Lưu gửi đúng các mục đã đổi và áp dụng ngay; xong thì hết chấm báo', async () => {
    await mount({ thSize: '13' });
    fireEvent.change(screen.getByLabelText('Màu chủ đạo (thương hiệu) (mã màu)'), { target: { value: '#112233' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu giao diện' }));
    await waitFor(() => expect(mockApply).toHaveBeenCalled());
    const put = mockAuthFetch.mock.calls.find((call) => (call[1] as { method?: string } | undefined)?.method === 'PUT');
    expect(JSON.parse((put?.[1] as { body: string }).body)).toEqual({ overrides: { thSize: '13', accent: '#112233' } });
    expect(mockNotify).toHaveBeenCalled();
    await screen.findByText(/Đã lưu/);
    expect(screen.queryByLabelText('Có thay đổi chưa lưu')).toBeNull();
    expect((screen.getByRole('button', { name: 'Lưu giao diện' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('Huỷ thay đổi trả về bản đã lưu; Mặc định bỏ riêng một mục', async () => {
    await mount({ accent: '#112233' });
    const input = screen.getByLabelText('Màu chủ đạo (thương hiệu) (mã màu)') as HTMLInputElement;
    expect(input.value).toBe('#112233');
    fireEvent.change(input, { target: { value: '#445566' } });
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ thay đổi' }));
    expect(input.value).toBe('#112233');
    const reset = within(input.closest('div[class*="px-4"]') as HTMLElement).getByRole('button', { name: 'Mặc định' });
    fireEvent.click(reset);
    expect(input.value).toBe('#ffc90a');
  });

  it('Đặt lại mặc định gửi cấu hình rỗng; lỗi máy chủ hiện câu báo lỗi', async () => {
    await mount({ accent: '#112233' });
    fireEvent.click(screen.getByRole('button', { name: 'Đặt lại mặc định' }));
    await screen.findByText(/Đã đặt lại/);
    const put = mockAuthFetch.mock.calls.find((call) => (call[1] as { method?: string } | undefined)?.method === 'PUT');
    expect(JSON.parse((put?.[1] as { body: string }).body)).toEqual({ overrides: {} });

    mockAuthFetch.mockImplementation(async (_url: string, init?: { method?: string }) => (init?.method === 'PUT' ? reply({ message: 'Giá trị không hợp lệ.' }, false) : reply({ overrides: {} })));
    fireEvent.change(screen.getByLabelText('Màu chủ đạo (thương hiệu) (mã màu)'), { target: { value: '#778899' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Lưu giao diện' }));
    });
    expect((await screen.findByRole('alert')).textContent).toBe('Giá trị không hợp lệ.');
  });
});
