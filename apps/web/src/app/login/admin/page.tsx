import { LoginForm } from '../../_components/login-form';
import { loadLoginOptions } from '../../_components/login/load-login-options';
import { loadLoginTheme } from '../../_components/login/load-login-theme';

export const dynamic = 'force-dynamic';

export default async function PlatformLoginPage() {
  const [theme, options] = await Promise.all([loadLoginTheme(), loadLoginOptions()]);
  return <LoginForm portal="platform" theme={theme} captcha={options.captcha} />;
}
