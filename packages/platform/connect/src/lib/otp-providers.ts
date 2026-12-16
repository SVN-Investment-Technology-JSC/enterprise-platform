import { MailDeliveryError } from '@enterprise-platform/adapter-mail';
import type { OtpChannel } from '@enterprise-platform/contracts-connect';

/** Một lần gửi mã OTP. `code` là mã GỐC: chỉ nằm trong bộ nhớ lúc gửi, không được ghi log hay DB. */
export interface OtpDelivery {
  readonly requestId: string;
  readonly tenantId: string;
  readonly tenantName: string;
  readonly phoneE164: string;
  readonly email: string | null;
  readonly code: string;
  readonly ttlSeconds: number;
}

export class OtpDeliveryError extends Error {
  constructor(
    message: string,
    readonly code: string,
    override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'OtpDeliveryError';
  }
}

/** "Nhà cung cấp OTP": mỗi kênh một hiện thực; dịch vụ OTP chọn kênh theo công tắc của super admin. */
export interface OtpProvider {
  readonly channel: Exclude<OtpChannel, 'none'>;
  send(delivery: OtpDelivery): Promise<{ readonly messageId: string | null }>;
}

/** Cổng gửi ZNS thật; phần Zalo được hiện thực ở `ZaloOaService.sendOtp`. */
export interface ZaloOtpSender {
  sendOtp(input: { readonly phoneE164: string; readonly code: string; readonly trackingId: string }): Promise<{ readonly messageId: string | null }>;
}

export class ZaloZnsOtpProvider implements OtpProvider {
  readonly channel = 'zalo' as const;
  constructor(private readonly sender: ZaloOtpSender) {}

  async send(delivery: OtpDelivery): Promise<{ messageId: string | null }> {
    try {
      return await this.sender.sendOtp({ phoneE164: delivery.phoneE164, code: delivery.code, trackingId: delivery.requestId });
    } catch (error) {
      throw new OtpDeliveryError('Chưa gửi được mã qua Zalo.', error instanceof Error && 'code' in error ? `zalo_${String((error as { code: unknown }).code)}` : 'zalo_error', error);
    }
  }
}

export interface OtpMailer {
  readonly configured: boolean;
  send(message: { to: string; subject: string; text: string; html?: string }): Promise<{ messageId: string }>;
}

/** Dự phòng khi chưa có OA: gửi mã qua email bằng SMTP sẵn có của hệ thống. */
export class EmailOtpProvider implements OtpProvider {
  readonly channel = 'email' as const;
  constructor(private readonly mailer: OtpMailer) {}

  async send(delivery: OtpDelivery): Promise<{ messageId: string | null }> {
    if (!delivery.email) throw new OtpDeliveryError('Thiếu địa chỉ email để nhận mã.', 'email_missing');
    const minutes = Math.max(1, Math.round(delivery.ttlSeconds / 60));
    try {
      const result = await this.mailer.send({
        to: delivery.email,
        subject: `Mã xác nhận SVN Connect: ${delivery.code}`,
        text: `Mã xác nhận của bạn để vào kênh trao đổi với ${delivery.tenantName} là ${delivery.code}.\nMã có hiệu lực trong ${minutes} phút. Không chia sẻ mã này cho bất kỳ ai.`,
      });
      return { messageId: result.messageId };
    } catch (error) {
      throw new OtpDeliveryError('Chưa gửi được mã qua email.', error instanceof MailDeliveryError ? (error.code ?? 'email_error') : 'email_error', error);
    }
  }
}

/** Bản giả cho test và chạy thử: giữ mã trong bộ nhớ, không gửi đi đâu. Chỉ được bật ngoài production (xem `fakeOtpEnabled`). */
export class FakeOtpProvider implements OtpProvider {
  readonly channel = 'fake' as const;
  readonly sent: Array<{ readonly phoneE164: string; readonly email: string | null; readonly code: string; readonly requestId: string }> = [];
  failNext = false;

  async send(delivery: OtpDelivery): Promise<{ messageId: string | null }> {
    if (this.failNext) {
      this.failNext = false;
      throw new OtpDeliveryError('Bản giả được đặt để lỗi.', 'fake_failure');
    }
    this.sent.push({ phoneE164: delivery.phoneE164, email: delivery.email, code: delivery.code, requestId: delivery.requestId });
    return { messageId: `fake-${this.sent.length}` };
  }

  last(): { phoneE164: string; code: string } | undefined {
    return this.sent.at(-1);
  }
}

/** Bản giả chỉ bật bằng CONNECT_FAKE_OTP=true VÀ không phải production. */
export function fakeOtpEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['CONNECT_FAKE_OTP'] === 'true' && env['NODE_ENV'] !== 'production';
}
