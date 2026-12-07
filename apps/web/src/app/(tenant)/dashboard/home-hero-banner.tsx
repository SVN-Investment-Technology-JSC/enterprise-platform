import { homeHeroCss, type HomeHeroSettings } from '@enterprise-platform/contracts-identity';
import Link from 'next/link';
import type { CSSProperties, ReactNode } from 'react';

/**
 * Khối chào ở Trang chủ. Màu, cỡ chữ, font lấy từ biến CSS đặt trên chính khối này (`homeHeroCss`), nên chỉ khối chào đổi,
 * các khối khác của trang không bị ảnh hưởng; và chữ không dùng lớp màu cố định của Tailwind (`text-[#8BE1FF]`...) vì công ty
 * đổi họ màu thì các lớp đó bị ghi đè (xem `ui-theme-tailwind.css`), từng làm số và tên bị xám trên nền xanh.
 * Dùng chung cho Trang chủ (có liên kết thật) và bản xem trước trong Cài đặt giao diện (nút không bấm được).
 */

const REGULAR = 'var(--hero-text)';

export function HomeHeroStrong({ children }: { children: ReactNode }) {
  return <b className="font-semibold" style={{ color: 'var(--hero-accent)' }}>{children}</b>;
}

export function HomeHeroButton({ href, icon, children }: { href?: string; icon?: ReactNode; children: ReactNode }) {
  const className = 'flex h-[34px] items-center gap-1.5 rounded-lg border px-3 font-semibold backdrop-blur-sm transition-colors';
  const style: CSSProperties = {
    color: REGULAR,
    fontSize: 'var(--hero-button-size)',
    borderColor: 'var(--hero-line)',
    backgroundColor: 'var(--hero-chip)',
  };
  return href ? (
    <Link href={href} className={`${className} hover:brightness-125`} style={style}>
      {icon}
      {children}
    </Link>
  ) : (
    <span className={className} style={style}>
      {icon}
      {children}
    </span>
  );
}

export function HomeHeroBanner({
  settings,
  tenantLabel,
  displayName,
  avatar,
  summary,
  actions,
  compact = false,
}: {
  settings: HomeHeroSettings;
  tenantLabel: string;
  displayName: string;
  avatar: ReactNode;
  /** Đoạn mô tả (đã gồm các con số, dùng `HomeHeroStrong`). Rỗng thì không vẽ đoạn. */
  summary: ReactNode;
  actions?: ReactNode;
  compact?: boolean;
}) {
  const css = homeHeroCss(settings);
  const style = {
    ...css.vars,
    background: css.background,
    ...(css.fontStack ? { fontFamily: css.fontStack } : {}),
  } as CSSProperties;
  return (
    <>
      {css.fontCss ? <link rel="stylesheet" href={css.fontCss} precedence="default" /> : null}
      <section
        aria-label="Lời chào và tóm tắt"
        data-testid="home-hero"
        className={`relative flex flex-wrap items-center gap-7 overflow-hidden rounded-2xl border ${compact ? 'px-5 py-5' : 'mb-2 px-6 py-6 sm:px-8 sm:py-7'}`}
        style={{ ...style, borderColor: 'var(--hero-line)' }}
      >
        <span aria-hidden className="pointer-events-none absolute -right-24 -top-32 size-[420px] rounded-full border" style={{ borderColor: 'var(--hero-chip)' }} />
        <span aria-hidden className="pointer-events-none absolute -right-8 -top-16 size-[300px] rounded-full border" style={{ borderColor: 'var(--hero-chip)' }} />
        <div aria-hidden className="relative grid size-24 shrink-0 place-items-center">
          <span className="absolute -inset-3.5 rounded-full" style={{ background: 'radial-gradient(circle, color-mix(in srgb, var(--hero-accent) 30%, transparent) 0%, transparent 65%)' }} />
          {avatar}
        </div>
        <div className="relative flex min-w-0 flex-[1_1_360px] flex-col gap-1.5">
          <span className="text-[12px] font-semibold tracking-[1.2px]" style={{ color: 'var(--hero-accent)' }}>
            TENANT PORTAL · {tenantLabel.toUpperCase()}
          </span>
          {/* Không dùng thẻ h1 trần: cỡ chữ "Tiêu đề trang" của công ty (ui-theme.css) sẽ ép đè cỡ riêng của khối này. */}
          <div role="heading" aria-level={1} className="m-0 font-bold leading-[1.3] tracking-[-0.3px]" style={{ color: REGULAR, fontSize: 'var(--hero-title-size)' }}>
            Xin chào, <span style={{ color: 'var(--hero-accent)' }}>{displayName}</span>
          </div>
          {summary ? (
            <p className="m-0 leading-relaxed" style={{ color: 'var(--hero-text-muted)', fontSize: 'var(--hero-body-size)' }}>
              {summary}
            </p>
          ) : null}
          {actions ? <div className="mt-2 flex flex-wrap gap-2">{actions}</div> : null}
        </div>
      </section>
    </>
  );
}
