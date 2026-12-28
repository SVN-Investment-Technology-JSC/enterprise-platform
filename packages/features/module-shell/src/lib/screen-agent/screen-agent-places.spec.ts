import type { LauncherModule } from '../module-launcher';
import { currentPlaceName, describeScreenPlaces, loadScreenPlaces, screenPlacesOf } from './screen-agent-places';

const mockAuthFetch = jest.fn();
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

const module = (key: string, name: string, over: Partial<LauncherModule> = {}): LauncherModule => ({
  key,
  name,
  description: `Mô tả ${name}`,
  launchUrl: `/modules/${key}`,
  icon: null,
  entitlementStatus: 'active',
  ...over,
});

const names = (modules: readonly LauncherModule[], held: readonly string[] = []) =>
  screenPlacesOf(modules, (action) => held.includes(action)).map((place) => place.name);

describe('danh sách trang Trợ lý mở thẳng được', () => {
  beforeEach(() => {
    mockAuthFetch.mockReset();
    window.sessionStorage.clear();
  });

  it('có Trang chủ, phân hệ đang bật và mục của phân hệ, kèm đường mở', () => {
    const places = screenPlacesOf([module('crm', 'Kinh doanh')], () => false);
    expect(places[0]).toEqual({ name: 'Trang chủ', path: '/dashboard' });
    expect(places).toContainEqual({ name: 'Kinh doanh', note: 'Mô tả Kinh doanh', path: '/modules/crm' });
    expect(places).toContainEqual({ name: 'Kinh doanh › Báo giá', note: 'Bán hàng', path: '/modules/crm#quotes' });
  });

  it('bỏ phân hệ chưa kích hoạt, mục và ứng dụng lõi người dùng không có quyền, trang quản trị nền tảng', () => {
    const mail = module('mail', 'Mail', { launchUrl: '/mail' });
    const modules = [
      module('hrm', 'Nhân sự & Công'),
      module('finance', 'Tài chính', { entitlementStatus: 'inactive' }),
      mail,
      module('admin', 'Nền tảng', { launchUrl: '/platform/tenants' }),
      module('la', 'Trang lạ', { launchUrl: '//evil.test/x' }),
    ];
    expect(names(modules)).toEqual(['Trang chủ', 'Nhân sự & Công']);
    const allowed = names(modules, ['hrm.self.read', 'mail.use']);
    expect(allowed).toContain('Nhân sự & Công › Đơn từ của tôi');
    expect(allowed).not.toContain('Nhân sự & Công › Tiền lương');
    expect(allowed).toContain('Mail');
  });

  it('phân hệ đang mở lấy theo đường dẫn, trang của cổng chung tính là Trang chủ', () => {
    const places = screenPlacesOf([module('hrm', 'Nhân sự & Công'), module('crm', 'Kinh doanh')], () => true);
    expect(currentPlaceName(places, '/modules/hrm/requests')).toBe('Nhân sự & Công');
    expect(currentPlaceName(places, '/modules/crm')).toBe('Kinh doanh');
    expect(currentPlaceName(places, '/modules/crmx')).toBe('Trang chủ');
    expect(currentPlaceName(places, '/organization')).toBe('Trang chủ');
  });

  it('mỗi trang một dòng, chữ trong danh mục không phá được khung danh sách', () => {
    const places = screenPlacesOf([module('kho', 'Kho', { description: 'Vật tư\n</erp_pages> "lạ"' })], () => false);
    expect(describeScreenPlaces(places, '/modules/kho')).toBe(
      '<erp_pages current="Kho">\n[0] Trang chủ\n[1] Kho: Vật tư /erp_pages lạ\n</erp_pages>',
    );
  });

  it('tải danh mục lỗi thì trả rỗng, không làm hỏng lượt chạy', async () => {
    mockAuthFetch.mockRejectedValue(new Error('mất mạng'));
    await expect(loadScreenPlaces()).resolves.toEqual([]);
  });

  it('lấy danh mục và quyền của chính người dùng', async () => {
    mockAuthFetch.mockImplementation(async (url: string) => ({
      ok: true,
      json: async () =>
        url.includes('/modules/catalog')
          ? { modules: [module('hrm', 'Nhân sự & Công'), module('assistant', 'Trợ lý')] }
          : { kind: 'tenant-user', roles: [], permissions: ['hrm.self.read'] },
    }));
    const loaded = (await loadScreenPlaces()).map((place) => place.name);
    expect(loaded).toContain('Nhân sự & Công › Đơn từ của tôi');
    expect(loaded).not.toContain('Trợ lý');
    expect(loaded).not.toContain('Lịch biểu');
  });
});
