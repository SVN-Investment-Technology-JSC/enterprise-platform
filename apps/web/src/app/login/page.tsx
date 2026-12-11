import { LoginForm } from '../_components/login-form';
import { loadLoginOptions } from '../_components/login/load-login-options';
import { loadLoginTheme } from '../_components/login/load-login-theme';

/** Trang đăng nhập chung: giao diện đọc từ cấu hình của nền tảng ở mỗi lần mở, nên luôn là trang động. */
export const dynamic = 'force-dynamic';

export default async function TenantLoginPage() {
  const [theme, options] = await Promise.all([loadLoginTheme(), loadLoginOptions()]);
  return <LoginForm portal="tenant" assistantInvite theme={theme} captcha={options.captcha} />;
}
