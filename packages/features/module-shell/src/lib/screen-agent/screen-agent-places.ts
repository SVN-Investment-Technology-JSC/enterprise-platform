'use client';

import { CORE_APPS, isCoreApp } from '../core-apps';
import { CATALOG_FRESH_MS, loadCatalog, loadCoreAppAccess, readCachedCatalog, type CoreAppAccess } from '../module-catalog';
import type { LauncherModule } from '../module-launcher';
import { moduleSectionsOf, moduleSectionUrl } from '../module-sections';
import { isRouteBlockedForScreenAgent } from './screen-agent-policy';

/** Một nơi Trợ lý được mở thẳng: phân hệ, ứng dụng lõi hoặc một mục trong đó. */
export interface ScreenPlace {
  /** "Kinh doanh" hoặc "Kinh doanh › Báo giá". */
  readonly name: string;
  /** Mô tả của phân hệ, hoặc nhóm chứa mục, để phân biệt hai mục trùng tên. */
  readonly note?: string;
  readonly path: string;
}

const LOAD_TIMEOUT_MS = 3000;
/** Khối danh sách đọc từng dòng nên tên không được chứa xuống dòng hay dấu ngoặc nhọn, ngoặc kép. */
const oneLine = (text: string) => text.replace(/[<>"\s]+/g, ' ').trim();
const HOME_NAME = 'Trang chủ';
const SECTION_MARK = ' › ';

/** Phân hệ đang bật và các mục người dùng có quyền thấy, cùng luật với menu chuyển phân hệ và ô Tìm nhanh. */
export function screenPlacesOf(modules: readonly LauncherModule[], allowed: CoreAppAccess): readonly ScreenPlace[] {
  const places: ScreenPlace[] = [{ name: HOME_NAME, path: '/dashboard' }];
  for (const module of modules) {
    if (module.entitlementStatus && module.entitlementStatus !== 'active') continue;
    const app = isCoreApp(module.key) ? CORE_APPS.find((item) => item.key === module.key) : undefined;
    if (app && !allowed(app.requiredAction)) continue;
    const name = oneLine(module.name);
    places.push({ name, note: oneLine(module.description ?? ''), path: module.launchUrl });
    for (const section of moduleSectionsOf(module.key)) {
      if (section.path === '/' || (section.anyOf?.length && !section.anyOf.some(allowed))) continue;
      places.push({
        name: `${name}${SECTION_MARK}${oneLine(section.label)}`,
        note: section.hint && oneLine(section.hint),
        path: moduleSectionUrl(module.launchUrl, section),
      });
    }
  }
  return places.filter((place) => place.path.startsWith('/') && !place.path.startsWith('//') && !isRouteBlockedForScreenAgent(place.path));
}

/** Tải lỗi hoặc quá chậm thì trả rỗng: Trợ lý vẫn chạy, chỉ không mở thẳng được trang khác. */
export async function loadScreenPlaces(): Promise<readonly ScreenPlace[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<readonly ScreenPlace[]>((resolve) => {
    timer = setTimeout(() => resolve([]), LOAD_TIMEOUT_MS);
  });
  const cached = readCachedCatalog();
  const catalog = cached && Date.now() - cached.at < CATALOG_FRESH_MS ? Promise.resolve(cached.modules) : loadCatalog();
  const load = Promise.all([catalog, loadCoreAppAccess()]).then(([modules, allowed]) => screenPlacesOf(modules, allowed));
  try {
    return await Promise.race([load, timeout]);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/** Phân hệ đang mở; các trang của cổng chung (Sơ đồ tổ chức, Tài khoản...) tính là Trang chủ. */
export function currentPlaceName(places: readonly ScreenPlace[], pathname: string): string {
  const opened = places
    .filter(({ name, path }) => !name.includes(SECTION_MARK) && (pathname === path || pathname.startsWith(`${path}/`)))
    .sort((a, b) => b.path.length - a.path.length)[0];
  return opened?.name ?? HOME_NAME;
}

/** Danh sách gửi kèm chỉ dẫn; số trong ngoặc vuông là tham số của công cụ `open_page`. */
export function describeScreenPlaces(places: readonly ScreenPlace[], pathname: string): string {
  const lines = places.map(({ name, note }, index) => `[${index}] ${name}${note ? `: ${note}` : ''}`);
  return `<erp_pages current="${currentPlaceName(places, pathname)}">\n${lines.join('\n')}\n</erp_pages>`;
}
