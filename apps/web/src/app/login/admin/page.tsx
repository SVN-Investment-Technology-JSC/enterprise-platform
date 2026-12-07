import { LoginForm } from '../../_components/login-form';
import { loadLoginTheme } from '../../_components/login/load-login-theme';

export const dynamic = 'force-dynamic';

export default async function PlatformLoginPage() {
  return <LoginForm portal="platform" theme={await loadLoginTheme()} />;
}
