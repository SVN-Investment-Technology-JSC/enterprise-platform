import { sniName } from './mail-host-policy.js';
import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import { createSmtpTransport, type SmtpConnection } from './mail-smtp.js';
import type { ImapConnection } from './mail-imap-sessions.js';

const TIMEOUT_MS = 12_000;

function readLine(socket: Socket | TLSSocket): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    const timer = setTimeout(() => cleanup(new Error('timeout')), TIMEOUT_MS);
    const onData = (chunk: Buffer) => {
      data += chunk.toString('utf8');
      if (data.includes('\n')) cleanup(undefined, data.split('\n')[0]!.trim());
    };
    const onError = (error: Error) => cleanup(error);
    const onClose = () => cleanup(new Error('ECONNRESET'));
    function cleanup(error?: Error, line?: string) {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
      if (error) reject(Object.assign(error, { code: error.message === 'timeout' ? 'ETIMEDOUT' : (error as { code?: string }).code }));
      else resolve(line ?? '');
    }
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
  });
}

/**
 * Thử nối tới máy chủ IMAP không đăng nhập: bắt tay TLS (hoặc STARTTLS), đọc lời chào. Kiểm tra được máy chủ, cổng, kiểu bảo mật
 * và chứng chỉ mà không cần mật khẩu của ai. Ném lỗi gốc để `explainMailError` đổi sang tiếng Việt.
 */
export async function probeImap(connection: Omit<ImapConnection, 'username' | 'password'>): Promise<string> {
  const tlsOptions = {
    host: connection.host,
    port: connection.port,
    rejectUnauthorized: !connection.allowInvalidCertificate,
    ...(sniName(connection.servername) ? { servername: sniName(connection.servername) } : {}),
  };
  const open = (): Promise<Socket | TLSSocket> =>
    new Promise((resolve, reject) => {
      const socket =
        connection.security === 'ssl'
          ? tlsConnect(tlsOptions, () => resolve(socket))
          : netConnect({ host: connection.host, port: connection.port }, () => resolve(socket));
      socket.setTimeout(TIMEOUT_MS, () => socket.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
      socket.once('error', reject);
    });
  const socket = await open();
  try {
    const greeting = await readLine(socket);
    if (!/^\* (OK|PREAUTH)/i.test(greeting)) throw Object.assign(new Error('unexpected response'), { code: 'EPROTOCOL' });
    if (connection.security === 'starttls') {
      socket.write('a1 STARTTLS\r\n');
      const answer = await readLine(socket);
      if (!/^a1 OK/i.test(answer)) throw Object.assign(new Error('STARTTLS not supported'), { code: 'EPROTOCOL' });
      await new Promise<void>((resolve, reject) => {
        const secured = tlsConnect({ socket, ...tlsOptions }, () => {
          secured.end();
          resolve();
        });
        secured.once('error', reject);
      });
      return 'Kết nối STARTTLS thành công.';
    }
    return connection.security === 'ssl' ? 'Kết nối SSL/TLS thành công.' : 'Kết nối thành công.';
  } finally {
    socket.destroy();
  }
}

/** Thử nối SMTP không đăng nhập (bắt tay, EHLO, STARTTLS nếu chọn). */
export async function probeSmtp(connection: Omit<SmtpConnection, 'username' | 'password'>): Promise<string> {
  const transport = createSmtpTransport({ ...connection, username: '', password: '' });
  try {
    await transport.verify();
    return connection.security === 'ssl' ? 'Kết nối SSL/TLS thành công.' : 'Kết nối STARTTLS thành công.';
  } finally {
    transport.close();
  }
}
