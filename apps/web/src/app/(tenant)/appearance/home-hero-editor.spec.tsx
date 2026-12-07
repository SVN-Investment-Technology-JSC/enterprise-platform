/** @jest-environment jsdom */
import { HOME_HERO_DEFAULTS, type HomeHeroOverrides, type HomeHeroResponse, resolveHomeHero } from '@enterprise-platform/contracts-identity';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HomeHeroEditor } from './home-hero-editor';

const mockAuthFetch = jest.fn();

jest.mock('@enterprise-platform/shared-ui', () => ({
  ColorPicker: jest.requireActual('../../../../../../packages/shared/ui/src/lib/color-picker').ColorPicker,
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
  SearchableSelect: ({ value, onChange, options }: { value?: string; onChange?: (value: string) => void; options: { value: string; label: string }[] }) => (
    <select aria-label="Font chữ" value={value} onChange={(event) => onChange?.(event.target.value)}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

const response = (user: HomeHeroOverrides = {}, company: HomeHeroOverrides = {}): HomeHeroResponse => ({ user, company, effective: resolveHomeHero(company, user), updatedAt: null });
const reply = (body: unknown, ok = true) => ({ ok, json: async () => body });

async function mount(initial: HomeHeroResponse = response(), canManage = false) {
  mockAuthFetch.mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'PUT') {
      const sent = (JSON.parse(init.body ?? '{}') as { settings: HomeHeroOverrides }).settings;
      return reply(url.endsWith('/company') ? response(initial.user, sent) : response(sent, initial.company));
    }
    return reply(initial);
  });
  render(<HomeHeroEditor canManage={canManage} displayName="Nguyễn Văn A" />);
  await screen.findByLabelText('Xem trước khối chào');
}

const hero = () => screen.getByTestId('home-hero');
const puts = () => mockAuthFetch.mock.calls.filter(([, init]) => init?.method === 'PUT');

beforeEach(() => jest.clearAllMocks());

describe('HomeHeroEditor', () => {
  it('xem trước theo mặc định; lưu bị khoá khi chưa có thay đổi', async () => {
    await mount();
    expect(hero().style.getPropertyValue('--hero-title-size')).toBe('26px');
    expect(hero().style.getPropertyValue('--hero-accent')).toBe(HOME_HERO_DEFAULTS.accent);
    expect((screen.getByRole('button', { name: 'Lưu khối chào' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('kéo cỡ chữ thì xem trước đổi ngay, lưu gửi đúng giá trị', async () => {
    await mount();
    fireEvent.change(screen.getByLabelText('Cỡ chữ lời chào'), { target: { value: '32' } });
    expect(hero().style.getPropertyValue('--hero-title-size')).toBe('32px');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu khối chào' }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(JSON.parse(puts()[0][1].body)).toEqual({ settings: { titleSize: 32 } });
    expect(puts()[0][0]).toBe('/api/platform/v1/home-hero');
  });

  it('chọn bộ màu dựng sẵn và font đổi bản xem trước', async () => {
    await mount();
    fireEvent.click(screen.getByRole('button', { name: /Nền sáng/ }));
    expect(hero().style.background).toContain('rgb(238, 244, 251)');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: 'Font chữ' }), { target: { value: 'georgia' } });
    expect(hero().style.fontFamily).toContain('Georgia');
  });

  it('chữ trắng trên nền trắng: có cảnh báo, nút lưu khoá', async () => {
    await mount(response({ bgMode: 'solid', bgFrom: '#ffffff', textPrimary: '#ffffff', textSecondary: '#ffffff', accent: '#ffffff' }), false);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('tương phản');
    expect((screen.getByRole('button', { name: 'Lưu khối chào' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByTestId('contrast-badge')[0].textContent).toContain('chưa đạt');
  });

  it('khôi phục mặc định gửi thân rỗng', async () => {
    await mount(response({ titleSize: 30 }));
    fireEvent.click(screen.getByRole('button', { name: 'Khôi phục mặc định' }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(JSON.parse(puts()[0][1].body)).toEqual({ settings: {} });
    await waitFor(() => expect(hero().style.getPropertyValue('--hero-title-size')).toBe('26px'));
  });

  it('mặc định công ty chỉ hiện cho người quản lý', async () => {
    await mount(response(), false);
    expect(screen.queryByText('Mặc định cho cả công ty')).toBeNull();
  });

  it('quản lý đặt mặc định công ty qua endpoint riêng', async () => {
    await mount(response(), true);
    fireEvent.change(screen.getByLabelText('Cỡ chữ mô tả'), { target: { value: '16' } });
    fireEvent.click(screen.getByRole('button', { name: /Đặt các mục đang chỉnh làm mặc định công ty/ }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0][0]).toBe('/api/platform/v1/home-hero/company');
    expect(JSON.parse(puts()[0][1].body)).toEqual({ settings: { bodySize: 16 } });
  });

  it('báo lỗi từ máy chủ khi lưu thất bại', async () => {
    await mount();
    mockAuthFetch.mockImplementation(async (_url: string, init?: { method?: string }) => (init?.method === 'PUT' ? reply({ message: 'Máy chủ từ chối.' }, false) : reply(response())));
    fireEvent.change(screen.getByLabelText('Cỡ chữ nút'), { target: { value: '16' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu khối chào' }));
    expect(await screen.findByText('Máy chủ từ chối.')).toBeTruthy();
  });
});
