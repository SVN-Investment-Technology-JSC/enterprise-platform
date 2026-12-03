/** @jest-environment jsdom */
import { act, render, renderHook, waitFor } from '@testing-library/react';
import { applyTenantTheme, TENANT_THEME_CACHE_KEY, TenantTheme, tenantAntdToken, useTenantThemeVars } from './tenant-theme';

afterEach(() => {
  applyTenantTheme(null);
  window.localStorage.clear();
  jest.restoreAllMocks();
});

describe('applyTenantTheme', () => {
  it('đặt biến CSS ở :root và cờ data-ep-*; áp lượt sau thay hẳn lượt trước', () => {
    applyTenantTheme({ vars: { '--ep-th-size': '13px', '--ept-accent': '#112233' }, flags: ['row-height'] });
    const root = document.documentElement;
    expect(root.style.getPropertyValue('--ep-th-size')).toBe('13px');
    expect(root.hasAttribute('data-ep-row-height')).toBe(true);
    applyTenantTheme({ vars: { '--ep-th-size': '14px' }, flags: [] });
    expect(root.style.getPropertyValue('--ep-th-size')).toBe('14px');
    expect(root.style.getPropertyValue('--ept-accent')).toBe('');
    expect(root.hasAttribute('data-ep-row-height')).toBe(false);
  });

  it('bỏ biến hoặc giá trị có ký tự nguy hiểm', () => {
    applyTenantTheme({ vars: { 'color: red': 'x', '--ok': 'red;} body{display:none', '--fine': '12px' }, flags: ['bad flag', 'font'] });
    const root = document.documentElement;
    expect(root.style.getPropertyValue('--fine')).toBe('12px');
    expect(root.style.getPropertyValue('--ok')).toBe('');
    expect(root.hasAttribute('data-ep-font')).toBe(true);
    expect(root.getAttributeNames().filter((name) => name.startsWith('data-ep-'))).toEqual(['data-ep-font']);
  });

  it('null là bỏ hết', () => {
    applyTenantTheme({ vars: { '--ep-th-size': '13px' }, flags: [] });
    applyTenantTheme(null);
    expect(document.documentElement.style.getPropertyValue('--ep-th-size')).toBe('');
  });
});

describe('font tự lưu', () => {
  const links = () => [...document.head.querySelectorAll('link[data-ep-font-css]')].map((link) => link.getAttribute('href'));
  afterEach(() => document.head.querySelectorAll('link[data-ep-font-css]').forEach((link) => link.remove()));

  it('nạp tệp CSS của font đã chọn một lần; đổi font thì bỏ tệp cũ', () => {
    applyTenantTheme({ vars: {}, flags: ['font'], fonts: ['/fonts/inter.css'] });
    applyTenantTheme({ vars: {}, flags: ['font'], fonts: ['/fonts/inter.css'] });
    expect(links()).toEqual(['/fonts/inter.css']);
    applyTenantTheme({ vars: {}, flags: ['font'], fonts: ['/fonts/nunito.css'] });
    expect(links()).toEqual(['/fonts/nunito.css']);
    applyTenantTheme(null);
    expect(links()).toEqual([]);
  });

  it('chỉ nhận /fonts/<tên>.css cùng nguồn; đường dẫn khác bị bỏ', () => {
    applyTenantTheme({ vars: {}, flags: [], fonts: ['https://evil.example/x.css', '/fonts/../x.css', '/fonts/ok-font.css'] });
    expect(links()).toEqual(['/fonts/ok-font.css']);
  });
});

describe('TenantTheme', () => {
  it('dùng bản lưu ngay, rồi lấy bản mới của máy chủ và lưu lại', async () => {
    window.localStorage.setItem(TENANT_THEME_CACHE_KEY, JSON.stringify({ vars: { '--ep-th-size': '11px' }, flags: [] }));
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ css: { vars: { '--ep-th-size': '15px' }, flags: [] } }) })) as unknown as typeof fetch;
    render(<TenantTheme />);
    expect(document.documentElement.style.getPropertyValue('--ep-th-size')).toBe('11px');
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--ep-th-size')).toBe('15px'));
    expect(JSON.parse(window.localStorage.getItem(TENANT_THEME_CACHE_KEY) ?? '{}').vars['--ep-th-size']).toBe('15px');
  });

  it('chưa đăng nhập (401) hoặc mất mạng thì giữ nguyên giao diện đang có', async () => {
    window.localStorage.setItem(TENANT_THEME_CACHE_KEY, JSON.stringify({ vars: { '--ep-th-size': '11px' }, flags: [] }));
    global.fetch = jest.fn(async () => ({ ok: false, json: async () => ({}) })) as unknown as typeof fetch;
    render(<TenantTheme />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(document.documentElement.style.getPropertyValue('--ep-th-size')).toBe('11px');
    global.fetch = jest.fn(async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    render(<TenantTheme />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(document.documentElement.style.getPropertyValue('--ep-th-size')).toBe('11px');
  });
});

describe('token Ant Design theo cấu hình công ty', () => {
  const base = { colorPrimary: '#d9ab00', colorLink: '#1d4ed8', fontSize: 13, borderRadius: 8 };

  it('chưa đổi gì thì giữ đúng token gốc', () => {
    expect(tenantAntdToken(base, {})).toEqual(base);
  });

  it('đổi màu chủ đạo, màu liên kết và cỡ chữ thì token đi theo', () => {
    const vars = { '--ept-primary-600': '#b91c1c', '--ept-info-700': '#0f766e', '--fs-small': '14px', '--fs-body': '15px' };
    expect(tenantAntdToken(base, vars)).toEqual({ colorPrimary: '#b91c1c', colorLink: '#0f766e', fontSize: 14, borderRadius: 8 });
    expect(tenantAntdToken(base, vars, { fontScale: '--fs-body' }).fontSize).toBe(15);
    expect(tenantAntdToken(base, { '--ept-info-500': '#0ea5e9' }, { family: 'info', step: 500 }).colorPrimary).toBe('#0ea5e9');
  });

  it('applyTenantTheme báo cho hook useTenantThemeVars vẽ lại', () => {
    const { result } = renderHook(() => useTenantThemeVars());
    expect(result.current).toEqual({});
    act(() => applyTenantTheme({ vars: { '--ept-primary-600': '#112233' }, flags: [] }));
    expect(result.current['--ept-primary-600']).toBe('#112233');
    act(() => applyTenantTheme(null));
    expect(result.current).toEqual({});
  });
});
