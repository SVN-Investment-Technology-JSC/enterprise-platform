'use client';

import { CONNECT_CUSTOMER_TABS, CONNECT_CUSTOMER_THEME, type ConnectAccountCompany, type ConnectCustomerSpace, type ConnectCustomerTab } from '@enterprise-platform/contracts-connect';
import { Briefcase, MessageCircle, Package, Settings, Users, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useCxT, type CxKey } from './customer-i18n';
import s from './customer-shell.module.css';
import { brandInitials, initials } from './ui-parts';

const kebab = (key: string) => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/**
 * Biến màu của vỏ khách: `--cx-*` sinh từ `CONNECT_CUSTOMER_THEME` (y hệt mẫu), cộng biến của khối chat dùng chung để danh sách, bong bóng, ô soạn cùng màu
 * xanh (bong bóng của mình xanh chữ trắng, người khác #f1f5f9, huy hiệu đỏ, dòng đang chọn xanh nhạt). Chat nội bộ của nhân viên không đổi.
 */
export function cxThemeStyle(): CSSProperties {
  const t = CONNECT_CUSTOMER_THEME;
  const vars: Record<string, string> = {};
  for (const [key, value] of Object.entries(t)) vars[`--cx-${kebab(key)}`] = value;
  Object.assign(vars, {
    '--ept-accent': t.primary,
    '--ept-accent-strong': t.primary,
    '--ep-accent': t.tagBlueBg,
    '--ep-link': t.primary,
    '--ept-info-500': t.primary,
    '--ept-info-600': t.primary,
    '--ept-danger-500': t.badge,
    '--ep-bubble-mine-bg': t.bubbleMine,
    '--ep-bubble-mine-text': t.bubbleMineText,
    '--ep-bubble-mine-link': t.bubbleMineText,
    '--ep-bubble-mine-mention': t.bubbleMineText,
    '--ep-bubble-other-bg': t.bubbleOther,
    // Đầu khung chat xanh chữ trắng như mẫu màn 4 ("‹ ABC Logistics  📞 ⋮").
    '--ep-thread-head-bg': t.primary,
    '--ep-thread-head-text': t.primaryText,
    '--ep-thread-head-muted': 'rgb(255 255 255 / 85%)',
    '--ep-thread-head-icon': t.primaryText,
    // Ô soạn tin dạng viên xám (mẫu: "Nhắn tin, gõ # để gắn đơn…").
    '--ep-composer-bg': t.inputBg,
    '--ep-composer-border': t.inputBg,
    '--ep-composer-radius': '16px',
    // Biến của ui.module.css (trang mời, hộp thoại, thông tin hội thoại của Connect).
    '--brand': t.primary,
    '--brand-deep': t.navy,
    '--brand-soft': t.tagBlueBg,
    '--me': t.bubbleMine,
    '--them': t.bubbleOther,
    // Cổng khách luôn sáng như mẫu (không đổi theo chế độ tối của máy).
    '--paper': t.surface,
    '--bg': t.inputBg,
    '--ink': t.text,
    '--muted': t.muted,
    '--line': '#e5e7eb',
    colorScheme: 'light',
  });
  return vars as CSSProperties;
}

const TINTS = ['', s.avGreen, s.avOrange] as const;

/** Ảnh đại diện kiểu mẫu: tròn, chữ viết tắt trên nền xanh / xanh lá / cam (cố định theo người); có ảnh thì hiện ảnh. */
export function CxAvatar({ seed, name, src, size = 36, text, brand }: { seed: string; name: string; src?: string | null; size?: number; text?: string; brand?: boolean }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  const label = text ?? (brand ? brandInitials(name) : initials(name));
  return (
    <span className={`${s.av} ${TINTS[hash % TINTS.length]}`} style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.36)) }} aria-hidden="true" title={name || undefined}>
      {src && !failed ? <img src={src} alt="" onError={() => setFailed(true)} /> : label}
    </span>
  );
}

const TAB_ICONS: Readonly<Record<ConnectCustomerTab, LucideIcon>> = { chat: MessageCircle, orders: Package, contacts: Users, settings: Settings };
const TAB_KEYS: Readonly<Record<ConnectCustomerTab, CxKey>> = { chat: 'tab.chat', orders: 'tab.orders', contacts: 'tab.contacts', settings: 'tab.settings' };

/** Vỏ: thanh tab (điện thoại: dưới; máy tính: dọc bên trái) + nội dung của tab đang chọn. */
export function CustomerShellFrame({ tab, onTab, threadOpen, unread, children }: { tab: ConnectCustomerTab; onTab: (tab: ConnectCustomerTab) => void; threadOpen: boolean; unread: number; children: ReactNode }) {
  const { t } = useCxT();
  return (
    <main className={s.shell} style={cxThemeStyle()} data-thread-open={threadOpen ? 'true' : undefined} data-cx-shell="">
      <nav className={s.nav} aria-label={t('shell.nav')}>
        {CONNECT_CUSTOMER_TABS.map((key) => {
          const TabIcon = TAB_ICONS[key];
          return (
            <button key={key} type="button" className={s.navItem} aria-current={tab === key ? 'page' : undefined} onClick={() => onTab(key)}>
              <span className={s.navIcon} aria-hidden="true"><TabIcon size={20} /></span>
              {key === 'chat' && unread > 0 ? <span className={s.navBadge} aria-hidden="true">{unread > 99 ? '99+' : unread}</span> : null}
              <span>{t(TAB_KEYS[key])}</span>
            </button>
          );
        })}
      </nav>
      <section className={s.content}>{children}</section>
    </main>
  );
}

/** Thanh tiêu đề xanh của mẫu ("Tin nhắn ＋", "‹ Cài đặt", "‹ Hồ sơ cá nhân  Lưu"). */
export function CxTopBar({ title, subtitle, onBack, backLabel, actions }: { title: ReactNode; subtitle?: ReactNode; onBack?: () => void; backLabel?: string; actions?: ReactNode }) {
  const { t } = useCxT();
  return (
    <div className={s.top}>
      {onBack ? (
        <button type="button" className={s.topButton} aria-label={backLabel ?? t('settings.back')} onClick={onBack}>
          <span aria-hidden="true" style={{ fontSize: 22, lineHeight: 1 }}>‹</span>
        </button>
      ) : null}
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
      <input className={s.search} type="text" inputMode="search" enterKeyHint="search" value={query} onChange={(e) => onQuery(e.target.value)} placeholder={t('shell.search')} aria-label={t('shell.searchLabel')} autoComplete="off" />
      <div className={s.segments} role="tablist" aria-label={t('shell.spaces')}>
        <button type="button" role="tab" className={s.segment} aria-selected={space === 'work'} onClick={() => onSpace('work')}><Briefcase size={14} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> {t('shell.work')}</button>
        <button type="button" role="tab" className={s.segment} aria-selected={space === 'personal'} onClick={() => onSpace('personal')}><Users size={14} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> {t('shell.personal')}</button>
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
    <div role="list" aria-label={t('shell.companies')}>
      {shown.map((company) => (
        <div role="listitem" key={company.tenantCode}>
          <button type="button" className={s.row} onClick={() => onOpen(company.tenantCode)} disabled={busyCode === company.tenantCode} aria-label={`${company.tenantName}${company.unread > 0 ? `, ${company.unread} tin chưa đọc` : ''}`}>
            <CxAvatar seed={company.tenantCode} name={company.tenantName} src={company.logoUrl} size={40} brand />
            <span className={s.rowText}>
              <b>{company.tenantName}</b>
              <span className={s.mut}>{company.status === 'blocked' ? 'Doanh nghiệp đã tạm dừng trao đổi với bạn' : (company.lastMessagePreview ?? '')}</span>
            </span>
            {company.unread > 0 ? <span className={s.badge}>{company.unread > 99 ? '99+' : company.unread}</span> : null}
          </button>
        </div>
      ))}
    </div>
  );
}

/** Trang trống có biểu tượng (Đơn hàng chưa có, Cá nhân chưa có...). */
export function CxEmpty({ icon, title, children }: { icon: ReactNode; title?: ReactNode; children?: ReactNode }) {
  return (
    <div className={s.empty}>
      <span className={s.emptyIcon} aria-hidden="true">{icon}</span>
      {title ? <b style={{ color: 'var(--cx-text)' }}>{title}</b> : null}
      {children}
    </div>
  );
}

export const shellStyles = s;
