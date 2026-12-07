'use client';

import type { LoginThemeResponse } from '@enterprise-platform/contracts-identity';
import { BarChart3, Box, Cloud, ClipboardCheck, Coins, FileText, Layers, PieChart, ShieldCheck, Users, Zap, type LucideIcon } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { LoginIllustration, LoginWaves } from './login-illustration';
import { LoginLogo } from './login-logo';
import styles from './login-screen.module.css';

const MODULE_TILES: readonly { readonly label: string; readonly icon: LucideIcon }[] = [
  { label: 'Nhân sự', icon: Users },
  { label: 'Công việc', icon: ClipboardCheck },
  { label: 'Văn thư', icon: FileText },
  { label: 'Kho & Tài sản', icon: Box },
  { label: 'Dự án', icon: Layers },
  { label: 'Kinh doanh', icon: BarChart3 },
  { label: 'Tài chính', icon: Coins },
  { label: 'Báo cáo', icon: PieChart },
];

const STRENGTH_ICONS: readonly LucideIcon[] = [Zap, ShieldCheck, Cloud];

/** Khung giao diện: biến CSS của giao diện đăng nhập đặt ngay trên phần tử gốc, nên có trong HTML đầu tiên (không nháy màu). */
export function loginThemeStyle(theme: LoginThemeResponse, extra?: Record<string, string>): CSSProperties {
  return { ...theme.vars, ...extra } as CSSProperties;
}

/** Logo + tên thương hiệu; từ cuối của tên được nhấn màu. */
export function LoginBrand({ name, size = 'md' }: { readonly name: string; readonly size?: 'md' | 'lg' }) {
  const words = name.trim().split(/\s+/);
  const last = words.length > 1 ? words.pop() : undefined;
  return (
    <span className={styles['brand']}>
      <LoginLogo className={styles['logo']} size={size === 'lg' ? 48 : 40} />
      <span className={styles['brandText']}>
        {words.join(' ')}
        {last ? <span className={styles['brandAccent']}> {last}</span> : null}
      </span>
    </span>
  );
}

export interface LoginScreenProps {
  readonly theme: LoginThemeResponse;
  /** Cổng quản trị nền tảng không có lưới phân hệ doanh nghiệp. */
  readonly portal: 'tenant' | 'platform';
  /** Nội dung cột phải (thẻ đăng nhập và các thẻ đi kèm). */
  readonly children: ReactNode;
  /** Bản xem trước trong trang cấu hình: chiều cao cố định thay vì cả màn hình. */
  readonly previewHeight?: number;
}

/** Bố cục trang đăng nhập: nền gradient có sóng; khung rộng hai cột (giới thiệu và thẻ đăng nhập), khung hẹp chỉ còn thẻ đăng nhập. */
export function LoginScreen({ theme, portal, children, previewHeight }: LoginScreenProps) {
  const showModules = theme.show.modules && portal === 'tenant';
  const showIllustration = theme.show.illustration;
  const showStage = showModules || showIllustration;
  return (
    <div className={styles['root']} style={loginThemeStyle(theme, previewHeight ? { '--login-min-h': `${previewHeight}px` } : undefined)}>
      <LoginWaves className={styles['waves']} />
      <div className={styles['layout']}>
        <div className={styles['left']}>
          <div>
            <LoginBrand name={theme.texts.brandName} size="lg" />
            <p className={styles['tagline']} style={{ marginTop: 28 }}>
              {theme.texts.tagline}
            </p>
          </div>
          {showStage ? (
            <div className={`${styles['stage']} ${showModules && showIllustration ? '' : styles['stageSolo']}`}>
              {showModules ? (
                <ul className={styles['tiles']}>
                  {MODULE_TILES.map(({ label, icon: Icon }) => (
                    <li key={label} className={styles['tile']}>
                      <Icon size={26} strokeWidth={1.6} aria-hidden />
                      <span>{label}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {showIllustration ? <LoginIllustration className={styles['illustration']} /> : null}
            </div>
          ) : (
            <div />
          )}
          {theme.show.strengths ? (
            <ul className={styles['strengths']}>
              {theme.texts.strengths.map((item, index) => {
                const Icon = STRENGTH_ICONS[index] ?? Zap;
                return (
                  <li key={item.title} className={styles['strength']}>
                    <Icon size={30} strokeWidth={1.6} aria-hidden />
                    <span>
                      <span className={styles['strengthTitle']}>{item.title}</span>
                      <span className={styles['strengthSub']}>{item.sub}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div />
          )}
        </div>
        <section className={styles['right']}>{children}</section>
      </div>
    </div>
  );
}
