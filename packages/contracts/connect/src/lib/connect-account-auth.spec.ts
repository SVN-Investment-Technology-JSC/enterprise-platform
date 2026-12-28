import { CONNECT_ACCOUNT_ERRORS, unlinkedSessionRouteAllowed } from './connect-account-auth.js';

describe('unlinkedSessionRouteAllowed (phiên chưa gắn tài khoản / tài khoản chưa có mật khẩu: chỉ còn đường đặt mật khẩu)', () => {
  it.each(['me', '/me', 'auth/logout', 'account/claim', 'account/password', 'upgrade/request', 'upgrade/verify', 'devices/remove', 'me?x=1'])('cho phép "%s"', (path) => {
    expect(unlinkedSessionRouteAllowed(path)).toBe(true);
  });

  it.each(['chat/conversations', 'chat/conversations/1/messages', 'chat/attachments/uploads', 'me/notifications', 'sessions', 'account/passwordx', 'pairing/ABC/approve', 'orders', 'colleagues', 'personal/friends', 'mex', 'account/claimx'])(
    'chặn "%s"',
    (path) => {
      expect(unlinkedSessionRouteAllowed(path)).toBe(false);
    },
  );

  it('mã lỗi mới cho luồng vào bằng link', () => {
    expect(CONNECT_ACCOUNT_ERRORS).toMatchObject({ accountRequired: 'account_required', invitePhoneMismatch: 'invite_phone_mismatch', otpRequired: 'otp_required', resetNotAllowed: 'reset_not_allowed', passwordRequired: 'password_required' });
  });
});
