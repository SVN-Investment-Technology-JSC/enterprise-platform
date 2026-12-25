'use client';

import { CONNECT_ACCOUNT_LOCKED_TEXT, CONNECT_CUSTOMER_TABS, type ConnectAccountCompany, type ConnectCustomerSpace, type ConnectCustomerTab } from '@enterprise-platform/contracts-connect';
import { Briefcase, ChevronLeft, MessageCircle, Package, Search, Settings, Users, type LucideIcon } from 'lucide-react';
import { ConnectIcon } from './connect-icon';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useCxThemeRoot } from './customer-theme';
import { useCxT, type CxKey } from './customer-i18n';
import s from './customer-shell.module.css';
import { brandInitials, initials, shortTime } from './ui-parts';

/** Biến màu của gốc phía khách: mặc định ERP chồng giao diện của công ty (xem `customer-theme.tsx`). Giữ tên cũ cho nơi khác đang nhập. */
export { cxThemeStyle } from './customer-theme';

const TINTS = ['', s.avGreen, s.avOrange] as const;

/**
 * Ảnh đại diện kiểu ERP: tròn, chữ viết tắt trên nền nhạt (xanh / xanh lá / cam, cố định theo người); `brand` (doanh nghiệp) là ô vuông bo góc nền tông nhạt của màu
 * công ty (`--ept-primary-100/900`, hoặc `accent` riêng của công ty đó ở danh sách doanh nghiệp). Có ảnh thì hiện ảnh.
 */
export function CxAvatar({ seed, name, src, size = 36, text, brand, accent, icon }: { seed: string; name: string; src?: string | null; size?: number; text?: string; brand?: boolean; accent?: string | null; /** Nhóm chưa có ảnh: biểu tượng trên nền xanh nhạt như chat nội bộ ERP. */ icon?: ReactNode }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  const label = text ?? (brand ? brandInitials(name) : initials(name));
  const tile = brand ? brandTile(accent) : undefined;
  return (
    <span className={`${s.av} ${brand ? s.avBrand : icon && !(src && !failed) ? s.avGroup : TINTS[hash % TINTS.length]}`} style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.34)), ...tile }} aria-hidden="true" title={name || undefined}>
      {src && !failed ? <img src={src} alt="" onError={() => setFailed(true)} /> : (icon ?? label)}
    </span>
  );
}

const HEX = /^#[0-9a-f]{6}$/i;

/** Nền/chữ của ô logo doanh nghiệp theo màu nhấn riêng của công ty đó (như `--ept-primary-100` / `--ept-primary-900` mà công ty sẽ có); vắng = theo gốc đang hiện. */
export function brandTile(accent: string | null | undefined): CSSProperties | undefined {
  if (!accent || !HEX.test(accent)) return undefined;
  const rgb = [1, 3, 5].map((i) => Number.parseInt(accent.slice(i, i + 2), 16));
  const mix = (target: number, amount: number) => `#${rgb.map((c) => Math.round(c + (target - c) * amount).toString(16).padStart(2, '0')).join('')}`;
  return { background: mix(255, 0.84), color: mix(0, 0.6) };
}

const TAB_ICONS: Readonly<Record<ConnectCustomerTab, LucideIcon>> = { chat: MessageCircle, orders: Package, contacts: Users, settings: Settings };
/** Vị trí icon của tab cổng khách (nhóm "ERP Connect" trong trang quản lý icon). */
const TAB_SLOTS: Readonly<Record<ConnectCustomerTab, string>> = { chat: 'connect.portal.tab.chat', orders: 'connect.portal.tab.orders', contacts: 'connect.portal.tab.contacts', settings: 'connect.portal.tab.settings' };
const TAB_KEYS: Readonly<Record<ConnectCustomerTab, CxKey>> = { chat: 'tab.chat', orders: 'tab.orders', contacts: 'tab.contacts', settings: 'tab.settings' };

/**
 * Vỏ: thanh tab (điện thoại: dưới; máy tính: dọc bên trái, nền trắng kiểu ERP, tab đang chọn có "viên" màu nhấn của công ty) + nội dung của tab đang chọn.
 * Màu theo giao diện của doanh nghiệp đang mở (`CxThemeProvider`); `personal` (vùng Cá nhân) dùng mặc định ERP.
 */
export function CustomerShellFrame({ tab, onTab, threadOpen, unread, personal, logo, children }: { tab: ConnectCustomerTab; onTab: (tab: ConnectCustomerTab) => void; threadOpen: boolean; unread: number; personal?: boolean; logo?: ReactNode; children: ReactNode }) {
  const { t } = useCxT();
  const theme = useCxThemeRoot(personal ? null : undefined);
  return (
    <main className={`${s.shell} ${theme.className}`} style={theme.style} data-thread-open={threadOpen ? 'true' : undefined} data-cx-shell="" data-cx-theme={personal ? 'default' : undefined}>
      <nav className={s.nav} aria-label={t('shell.nav')}>
        {logo ? <span className={s.navLogo} aria-hidden="true">{logo}</span> : null}
        {CONNECT_CUSTOMER_TABS.map((key) => {
          const TabIcon = TAB_ICONS[key];
          return (
            <button key={key} type="button" className={s.navItem} aria-current={tab === key ? 'page' : undefined} onClick={() => onTab(key)}>
              <span className={s.navIcon} aria-hidden="true"><ConnectIcon slot={TAB_SLOTS[key]} icon={TabIcon} size={20} /></span>
              {key === 'chat' && unread > 0 ? <span className={s.navBadge} aria-hidden="true">{unread > 99 ? '99+' : unread}</span> : null}
              <span className={s.navLabel}>{t(TAB_KEYS[key])}</span>
            </button>
          );
        })}
      </nav>
      <section className={s.content}>{children}</section>
    </main>
  );
}

/** Thanh tiêu đề TRẮNG kiểu ERP ("Tin nhắn ＋", "‹ Cài đặt", "‹ Hồ sơ cá nhân  Lưu"); `tile`: ô logo doanh nghiệp trước tiêu đề. */
export function CxTopBar({ title, subtitle, onBack, backLabel, actions, tile }: { title: ReactNode; subtitle?: ReactNode; onBack?: () => void; backLabel?: string; actions?: ReactNode; tile?: ReactNode }) {
  const { t } = useCxT();
  return (
    <div className={s.top}>
      {onBack ? (
        <button type="button" className={`${s.topButton} ${s.back}`} aria-label={backLabel ?? t('settings.back')} onClick={onBack}>
          <ChevronLeft size={20} aria-hidden="true" />
        </button>
      ) : null}
      {tile}
      <div className={s.topTitle}>
        <b>{title}</b>
        {subtitle ? <span>{subtitle}</span> : null}
      </div>
      {actions}
    </div>
  );
}

/** Menu thả xuống của nút trên thanh tiêu đề: đóng khi bấm ra ngoài hoặc Esc. */
export function CxMenu({ label, open, onClose, children }: { label: string; open: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const down = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!ref.current?.contains(target) && !target?.closest?.('[data-cx-menu-toggle]')) onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className={s.menu} role="menu" aria-label={label} ref={ref}>
      {children}
    </div>
  );
}

export function CxMenuItem({ icon, children, onSelect, disabled }: { icon?: ReactNode; children: ReactNode; onSelect: () => void; disabled?: boolean }) {
  return (
    <button type="button" role="menuitem" className={s.menuItem} onClick={onSelect} disabled={disabled}>
      {icon ? <span aria-hidden="true">{icon}</span> : null}
      {children}
    </button>
  );
}

/** Ô tìm + "💼 Công việc | 👨‍👩‍👧 Cá nhân" (mẫu màn 3, 19; sơ đồ: ô tìm trên cùng, hai vùng bên dưới). */
export function CxChatTools({ query, onQuery, space, onSpace }: { query: string; onQuery: (value: string) => void; space: ConnectCustomerSpace; onSpace: (space: ConnectCustomerSpace) => void }) {
  const { t } = useCxT();
  return (
    <div className={s.tools}>
      <label className={s.searchBox}>
        <Search size={16} aria-hidden="true" />
        <input className={s.search} type="text" inputMode="search" enterKeyHint="search" value={query} onChange={(e) => onQuery(e.target.value)} placeholder={t('shell.search')} aria-label={t('shell.searchLabel')} autoComplete="off" />
      </label>
      <div className={s.segments} role="tablist" aria-label={t('shell.spaces')}>
        <button type="button" role="tab" className={s.segment} aria-selected={space === 'work'} onClick={() => onSpace('work')}><ConnectIcon slot="connect.portal.space.work" icon={Briefcase} size={15} /> {t('shell.work')}</button>
        <button type="button" role="tab" className={s.segment} aria-selected={space === 'personal'} onClick={() => onSpace('personal')}><ConnectIcon slot="connect.portal.space.personal" icon={Users} size={15} /> {t('shell.personal')}</button>
      </div>
    </div>
  );
}

/** So khớp không dấu ("savina" khớp "SAVINA", "hung" khớp "Hùng"). */
export const foldText = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();

/** "Công việc" khi tài khoản có từ hai doanh nghiệp: mỗi dòng một doanh nghiệp (logo/chữ, tên, tin mới nhất, số chưa đọc) như ví dụ POSO / SAVINA của sơ đồ. */
export function CompanyList({ companies, query, onOpen, busyCode }: { companies: readonly ConnectAccountCompany[]; query: string; onOpen: (code: string) => void; busyCode?: string | null }) {
  const { t } = useCxT();
  const needle = foldText(query.trim());
  const shown = companies.filter((c) => c.status !== 'left' && (!needle || foldText(`${c.tenantName} ${c.lastMessagePreview ?? ''} ${c.myCompanyName ?? ''}`).includes(needle)));
  if (companies.length === 0) return <p className={s.notice}>{t('shell.noCompanies')}</p>;
  if (shown.length === 0) return <p className={s.notice}>{t('shell.noMatch', { q: query.trim() })}</p>;
  return (
    <>
      <div className={s.sectionLabel} aria-hidden="true">{t('shell.companies')}</div>
      <div role="list" aria-label={t('shell.companies')} className={s.items}>
        {shown.map((company) => (
          <div role="listitem" key={company.tenantCode}>
            <button type="button" className={s.row} onClick={() => onOpen(company.tenantCode)} disabled={busyCode === company.tenantCode} aria-label={`${company.tenantName}${company.unread > 0 ? `, ${company.unread} tin chưa đọc` : ''}`}>
              <CxAvatar seed={company.tenantCode} name={company.tenantName} src={company.logoUrl} size={40} brand accent={company.accent} />
              <span className={s.rowText}>
                <span className={s.rowTop}>
                  <b>{company.tenantName}</b>
                  {company.lastMessageAt ? <span className={s.rowTime}>{shortTime(company.lastMessageAt)}</span> : null}
                </span>
                <span className={s.mut}>{company.status === 'blocked' ? CONNECT_ACCOUNT_LOCKED_TEXT : (company.lastMessagePreview ?? '')}</span>
              </span>
              {company.unread > 0 ? <span className={s.badge}>{company.unread > 99 ? '99+' : company.unread}</span> : null}
            </button>
          </div>
        ))}
      </div>
    </>
  );
}

/** Trang trống có biểu tượng (Đơn hàng chưa có, Cá nhân chưa có...). */
export function CxEmpty({ icon, title, children }: { icon: ReactNode; title?: ReactNode; children?: ReactNode }) {
  return (
    <div className={s.empty}>
      <span className={s.emptyIcon} aria-hidden="true">{icon}</span>
      {title ? <b className={s.emptyTitle}>{title}</b> : null}
      {children}
    </div>
  );
}

export const shellStyles = s;
