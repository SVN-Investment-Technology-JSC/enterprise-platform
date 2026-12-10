import { loadLoginTheme } from '../_components/login/load-login-theme';
import { ResetPasswordForm } from './reset-password-form';

export const dynamic = 'force-dynamic';

/** Trang mở từ liên kết đặt lại mật khẩu (không cần đăng nhập); giao diện theo cấu hình trang đăng nhập. */
export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  const { token } = await searchParams;
  return <ResetPasswordForm token={typeof token === 'string' ? token.trim() : ''} theme={await loadLoginTheme()} />;
}
