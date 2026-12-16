import { HttpException } from '@nestjs/common';

export type MailFailureCode =
  | 'MAIL_NOT_READY'
  | 'MAIL_NO_ACCOUNT'
  | 'MAIL_AUTH_FAILED'
  | 'MAIL_SERVER_UNREACHABLE'
  | 'MAIL_CERTIFICATE'
  | 'MAIL_TLS_MISMATCH'
  | 'MAIL_NOT_FOUND'
  | 'MAIL_INVALID'
  | 'MAIL_TOO_MANY'
  | 'MAIL_FORBIDDEN'
  | 'MAIL_SERVER_ERROR'
  | 'MAIL_BACKOFF';

/**
 * Lỗi nghiệp vụ của Mail, đổi thẳng thành HTTP `{ statusCode, code, message }` (message là câu tiếng Việt).
 * Mật khẩu hộp thư sai trả 422, KHÔNG trả 401: 401 làm trình duyệt hiểu là hết phiên đăng nhập ERP.
 */
export class MailFailure extends HttpException {
  constructor(
    readonly code: MailFailureCode,
    message: string,
    status: number,
  ) {
    super({ statusCode: status, code, message }, status);
  }
}

export const mailInvalid = (message: string) => new MailFailure('MAIL_INVALID', message, 400);
export const mailNotFound = (message = 'Không tìm thấy thư (có thể đã bị xoá hoặc chuyển đi).') => new MailFailure('MAIL_NOT_FOUND', message, 404);
export const mailForbidden = (message: string) => new MailFailure('MAIL_FORBIDDEN', message, 403);
export const mailNotReady = (message: string) => new MailFailure('MAIL_NOT_READY', message, 503);

interface ErrorLike {
  readonly code?: unknown;
  readonly message?: unknown;
  readonly authenticationFailed?: unknown;
  readonly response?: unknown;
  readonly responseCode?: unknown;
  readonly responseStatus?: unknown;
  readonly serverResponseCode?: unknown;
  readonly command?: unknown;
}

const CERTIFICATE_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_GET_ISSUER_CERT',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_UNTRUSTED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'HOSTNAME_MISMATCH',
]);

/** Danh sách tên trong chứng chỉ từ thông báo lỗi của Node ("... not in the cert's altnames: DNS:a, DNS:b"), nếu có. */
function certificateNames(message: string): string {
  const match = /altnames:\s*(.+)$/i.exec(message);
  if (!match) return '';
  return match[1]!
    .split(',')
    .map((item) => item.trim().replace(/^DNS:/i, ''))
    .filter(Boolean)
    .slice(0, 4)
    .join(', ');
}

/** Đổi lỗi kết nối IMAP/SMTP thành câu tiếng Việt dễ hiểu. `where` là "IMAP" hoặc "SMTP". */
export function explainMailError(error: unknown, where: 'IMAP' | 'SMTP'): MailFailure {
  if (error instanceof MailFailure) return error;
  const e = (error ?? {}) as ErrorLike;
  const code = typeof e.code === 'string' ? e.code : '';
  const message = typeof e.message === 'string' ? e.message : '';
  const server = typeof e.response === 'string' ? e.response : '';

  if (e.authenticationFailed === true || code === 'EAUTH' || code === 'AUTHENTICATIONFAILED') {
    return new MailFailure(
      'MAIL_AUTH_FAILED',
      `Máy chủ mail (${where}) từ chối tên đăng nhập hoặc mật khẩu. Kiểm tra lại mật khẩu hộp thư (hoặc mật khẩu ứng dụng nếu nhà cung cấp yêu cầu).`,
      422,
    );
  }
  if (CERTIFICATE_CODES.has(code) || /certificate|self.signed/i.test(message)) {
    const names = certificateNames(message);
    return new MailFailure(
      'MAIL_CERTIFICATE',
      `Chứng chỉ TLS của máy chủ ${where} không khớp hoặc không đáng tin${names ? ` (chứng chỉ cấp cho: ${names})` : ''}. ` +
        'Nếu hosting dùng chứng chỉ của máy chủ khác, quản trị nhập "Tên máy chủ trong chứng chỉ" ở Cấu hình Mail; chỉ bật "Bỏ qua kiểm tra chứng chỉ" khi hết cách.',
      502,
    );
  }
  if (/wrong version number|ssl routines|packet length too long|unknown protocol|unexpected response|STARTTLS|ClosedAfterConnect(TLS|Text)/i.test(`${code} ${message}`)) {
    return new MailFailure(
      'MAIL_TLS_MISMATCH',
      `Kiểu bảo mật hoặc cổng ${where} chưa đúng. Thông thường: SSL/TLS dùng cổng ${where === 'IMAP' ? '993' : '465'}, STARTTLS dùng cổng ${where === 'IMAP' ? '143' : '587'}.`,
      502,
    );
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return new MailFailure('MAIL_SERVER_UNREACHABLE', `Không tìm thấy máy chủ ${where}. Kiểm tra lại tên máy chủ.`, 502);
  }
  if (code === 'ECONNREFUSED') {
    return new MailFailure('MAIL_SERVER_UNREACHABLE', `Máy chủ ${where} từ chối kết nối. Kiểm tra lại cổng, hoặc máy chủ đang tạm ngừng.`, 502);
  }
  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'ECONNECTION' || code === 'ESOCKET' || code === 'NoConnection' || code === 'EConnectionClosed') {
    return new MailFailure('MAIL_SERVER_UNREACHABLE', `Máy chủ ${where} ngắt kết nối giữa chừng (có thể đang giới hạn số kết nối). Thử lại sau ít phút.`, 502);
  }
  if (code === 'ETIMEDOUT' || code === 'ETIMEOUT' || code === 'CONNECT_TIMEOUT' || code === 'GREETING_TIMEOUT' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || /timed? ?out/i.test(message)) {
    return new MailFailure('MAIL_SERVER_UNREACHABLE', `Máy chủ ${where} không phản hồi. Kiểm tra máy chủ, cổng, hoặc tường lửa của hosting.`, 502);
  }
  if (where === 'SMTP' && typeof e.responseCode === 'number') {
    const text = server.replace(/\s+/g, ' ').trim().slice(0, 200);
    if (e.responseCode === 552 || e.responseCode === 554 || e.responseCode === 550 || e.responseCode === 553) {
      return new MailFailure('MAIL_SERVER_ERROR', `Máy chủ gửi thư từ chối thư${text ? `: ${text}` : ''}.`, 502);
    }
    if (e.responseCode === 421 || e.responseCode === 450 || e.responseCode === 451 || e.responseCode === 452) {
      return new MailFailure('MAIL_SERVER_ERROR', `Máy chủ gửi thư tạm thời chưa nhận (có thể đã vượt giới hạn gửi của hosting)${text ? `: ${text}` : ''}. Thử lại sau.`, 502);
    }
  }
  if (where === 'IMAP' && typeof e.responseStatus === 'string' && (e.responseStatus === 'NO' || e.responseStatus === 'BAD')) {
    const text = server.replace(/\s+/g, ' ').trim().slice(0, 200);
    return new MailFailure('MAIL_SERVER_ERROR', `Máy chủ nhận thư báo lỗi${text ? `: ${text}` : ''}.`, 502);
  }
  return new MailFailure('MAIL_SERVER_ERROR', `Không làm việc được với máy chủ ${where}. Thử lại sau; nếu còn lỗi, báo quản trị.`, 502);
}
