import { LoginForm } from '../_components/login-form';
import { loadLoginTheme } from '../_components/login/load-login-theme';

/** Trang đăng nhập chung: giao diện đọc từ cấu hình của nền tảng ở mỗi lần mở, nên luôn là trang động. */
export const dynamic = 'force-dynamic';

export default async function TenantLoginPage() {
  return <LoginForm portal="tenant" assistantInvite theme={await loadLoginTheme()} />;
}
