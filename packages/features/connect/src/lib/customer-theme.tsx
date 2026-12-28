'use client';

import { CONNECT_ERP_DEFAULT_THEME_VARS, isPersonalSpaceCode, type ConnectPortalTheme } from '@enterprise-platform/contracts-connect';
import { ensureFontCss } from '@enterprise-platform/shared-ui';
import { createContext, useContext, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { customerApi } from './connect-api';
import t from './customer-theme.module.css';

/**
 * Giao diện PHÍA KHÁCH theo doanh nghiệp (user chốt 24/12): màu lấy đúng cấu hình "Giao diện" của công ty đang mở trong ERP (cùng nguồn màn nhân viên, máy chủ trả ở
 * `GET portal/:tenantCode` → `theme`). Chưa biết công ty (trang chủ, danh sách doanh nghiệp, đang tải), vùng Cá nhân, hoặc công ty chưa đổi gì: mặc định ERP.
 * Phía nhân viên (ERP, trợ lý) không đi qua đây: giữ giao diện ERP của chính họ.
 */

/** Chỉ nhận biến CSS có tên/giá trị an toàn (giống `applyTenantTheme` của shared-ui): dữ liệu từ máy chủ vẫn đi qua style inline. */
const VAR_NAME = /^--[a-z][a-z0-9-]*$/;
const VAR_VALUE = /^[#a-zA-Z0-9 ,.'"()%_-]+$/;
/** Tệp font tự lưu của chính hệ thống (`/fonts/<id>.css`). */
const FONT_CSS = /^\/fonts\/[a-z0-9-]+\.css$/;

/** Biến CSS của gốc phía khách: mặc định ERP chồng biến của công ty (bỏ biến lạ/giá trị lạ). `null`/rỗng = đúng mặc định ERP. */
export function cxThemeVars(theme?: ConnectPortalTheme | null): Record<string, string> {
  const vars: Record<string, string> = { ...CONNECT_ERP_DEFAULT_THEME_VARS };
  for (const [name, value] of Object.entries(theme?.vars ?? {})) {
    if (VAR_NAME.test(name) && typeof value === 'string' && VAR_VALUE.test(value)) vars[name] = value;
  }
  return vars;
}

/** Style inline của gốc phía khách (thay cho bảng màu xanh cố định trước 24/12). Lớp dẫn xuất đi kèm: `cxThemeClass`. */
export function cxThemeStyle(theme?: ConnectPortalTheme | null): CSSProperties {
  return cxThemeVars(theme) as CSSProperties;
}

/** Lớp CSS dẫn xuất `--cx-*`, biến chat dùng chung và móc của ui.module.css từ `--ept-*`. */
export const cxThemeClass = t.root;
const contentsClass = `${t.root} ${t.contents}`;

const CxThemeContext = createContext<ConnectPortalTheme | null>(null);

/** Giao diện của doanh nghiệp đang mở cho mọi màn khách bên trong (vỏ, màn tài khoản, hộp thoại). `null` = mặc định ERP. */
export function CxThemeProvider({ theme, children }: { theme: ConnectPortalTheme | null | undefined; children: ReactNode }) {
  useThemeFonts(theme ?? null);
  return <CxThemeContext.Provider value={theme ?? null}>{children}</CxThemeContext.Provider>;
}

export function useCxTheme(): ConnectPortalTheme | null {
  return useContext(CxThemeContext);
}

/** `className` + `style` cho một phần tử gốc phía khách theo giao diện đang có (hoặc `override`: `null` ép mặc định ERP, vd. vùng Cá nhân). */
export function useCxThemeRoot(override?: ConnectPortalTheme | null): { className: string; style: CSSProperties } {
  const fromContext = useCxTheme();
  const theme = override === undefined ? fromContext : override;
  const style = useMemo(() => cxThemeStyle(theme), [theme]);
  return { className: cxThemeClass, style };
}

/** Bọc không tạo hộp (display: contents) chỉ để truyền biến giao diện, vd. hộp thoại nằm ngoài vỏ. */
export function CxThemeScope({ children, theme }: { children: ReactNode; theme?: ConnectPortalTheme | null }) {
  const root = useCxThemeRoot(theme);
  return <div className={contentsClass} style={root.style}>{children}</div>;
}

/** Nạp font công ty đã chọn (tệp CSS @font-face của chính hệ thống); font mặc định ERP (Be Vietnam Pro) đã có sẵn ở trang. */
function useThemeFonts(theme: ConnectPortalTheme | null): void {
  const fonts = (theme?.fonts ?? []).filter((href) => FONT_CSS.test(href)).join('|');
  useEffect(() => {
    if (!fonts || typeof document === 'undefined') return;
    for (const href of fonts.split('|')) ensureFontCss(href);
  }, [fonts]);
}

/* ------------------------------ Lấy giao diện của doanh nghiệp ------------------------------ */

/** Nhớ theo mã doanh nghiệp trong phiên trang (đổi công ty qua lại không gọi lại). */
const known = new Map<string, ConnectPortalTheme>();

/** Ghi nhận giao diện đọc được (từ `portal()` đã gọi ở nơi khác, vd. trang mời). */
export function rememberPortalTheme(tenantCode: string, theme: ConnectPortalTheme | null | undefined): void {
  if (theme && !isPersonalSpaceCode(tenantCode)) known.set(tenantCode.toLowerCase(), theme);
}

export function knownPortalTheme(tenantCode: string | null | undefined): ConnectPortalTheme | null {
  if (!tenantCode || isPersonalSpaceCode(tenantCode)) return null;
  return known.get(tenantCode.toLowerCase()) ?? null;
}

/** Giao diện của một doanh nghiệp (đọc `portal/:mã` công khai, nhớ trong phiên trang); vùng Cá nhân / chưa có mã → null (mặc định ERP). */
export function usePortalTheme(tenantCode: string | null | undefined): ConnectPortalTheme | null {
  const [theme, setTheme] = useState<ConnectPortalTheme | null>(() => knownPortalTheme(tenantCode));
  useEffect(() => {
    setTheme(knownPortalTheme(tenantCode));
    if (!tenantCode || isPersonalSpaceCode(tenantCode)) return undefined;
    let live = true;
    customerApi
      .portal(tenantCode)
      .then((info) => {
        rememberPortalTheme(tenantCode, info.theme);
        if (live) setTheme(info.theme ?? null);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [tenantCode]);
  return theme;
}

/** Bọc trang khách đứng riêng (Họp online, phòng họp) bằng giao diện của doanh nghiệp `tenantCode`. */
export function CustomerCompanyTheme({ tenantCode, children }: { tenantCode: string; children: ReactNode }) {
  const theme = usePortalTheme(tenantCode);
  return (
    <CxThemeProvider theme={theme}>
      <CxThemeScope>{children}</CxThemeScope>
    </CxThemeProvider>
  );
}

/** Chỉ cho kiểm thử. */
export function forgetPortalThemes(): void {
  known.clear();
}
