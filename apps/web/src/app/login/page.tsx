import { LoginForm } from '../_components/login-form';

export default function TenantLoginPage() {
  return (
    <LoginForm
      portal="tenant"
      eyebrow="Đăng nhập doanh nghiệp"
      title="Không gian làm việc"
      assistantInvite
    />
  );
}
