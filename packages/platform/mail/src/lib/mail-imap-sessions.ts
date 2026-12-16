import { sniName } from './mail-host-policy.js';
import { createHash } from 'node:crypto';
import { ImapFlow } from 'imapflow';
import { MAIL_MAX_SESSIONS_PER_USER } from '@enterprise-platform/contracts-mail';
import { MailFailure } from './mail-errors.js';

/** Thông số một kết nối IMAP. `host` là địa chỉ IP đã kiểm (xem MailHostPolicy); `servername` để kiểm chứng chỉ TLS. */
export interface ImapConnection {
  readonly host: string;
  readonly port: number;
  readonly security: 'ssl' | 'starttls';
  readonly servername: string | undefined;
  readonly allowInvalidCertificate: boolean;
  readonly username: string;
  readonly password: string;
}

export function createImapClient(connection: ImapConnection): ImapFlow {
  return new ImapFlow({
    host: connection.host,
    port: connection.port,
    secure: connection.security === 'ssl',
    // STARTTLS bắt buộc: không tự hạ xuống kết nối không mã hoá (mật khẩu không bao giờ đi rõ).
    ...(connection.security === 'starttls' ? { doSTARTTLS: true } : {}),
    ...(sniName(connection.servername) ? { servername: sniName(connection.servername) } : {}),
    tls: {
      rejectUnauthorized: !connection.allowInvalidCertificate,
      ...(sniName(connection.servername) ? { servername: sniName(connection.servername) } : {}),
    },
    auth: { user: connection.username, pass: connection.password },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 120_000,
    clientInfo: { name: 'ERP Mail' },
  });
}

function fingerprint(connection: ImapConnection): string {
  return createHash('sha256')
    .update(JSON.stringify([connection.host, connection.port, connection.security, connection.servername, connection.allowInvalidCertificate, connection.username, connection.password]))
    .digest('hex');
}

interface Entry {
  readonly client: ImapFlow;
  readonly fingerprint: string;
  readonly owner: string | undefined;
  lastUsed: number;
  readonly ready: Promise<void>;
  tail: Promise<unknown>;
  timer: NodeJS.Timeout | undefined;
  dead: boolean;
}

interface Cooldown {
  readonly fingerprint: string;
  readonly until: number;
  readonly failures: number;
}

export interface ImapSessionsOptions {
  /** Đóng kết nối sau chừng này không dùng. Mặc định 60 giây. */
  readonly idleMs?: number;
  /** Số kết nối mở tối đa cùng lúc (toàn tiến trình). */
  readonly maxSessions?: number;
  /** Số kết nối đồng thời tối đa của một người (nhiều hộp thư): vượt thì đóng kết nối nhàn rỗi lâu nhất của người đó. */
  readonly maxPerOwner?: number;
  readonly now?: () => number;
  readonly connect?: (connection: ImapConnection) => ImapFlow;
}

/**
 * Mỗi hộp thư đúng MỘT kết nối IMAP, dùng chung cho mọi yêu cầu của người đó (xếp hàng, không mở song song): nhiều hosting
 * giới hạn số kết nối đồng thời và số lần đăng nhập. Kết nối nhàn rỗi 60 giây thì đóng. Nối hỏng thì nghỉ có luỹ thừa
 * (5 giây, 10, 20... tối đa 2 phút) và không thử lại trong lúc nghỉ; sai mật khẩu thì không tự thử lại với cùng mật khẩu.
 */
export class ImapSessions {
  private readonly entries = new Map<string, Entry>();
  private readonly cooldowns = new Map<string, Cooldown>();
  private readonly idleMs: number;
  private readonly maxSessions: number;
  private readonly maxPerOwner: number;
  private readonly now: () => number;
  private readonly connect: (connection: ImapConnection) => ImapFlow;

  constructor(options: ImapSessionsOptions = {}) {
    this.idleMs = options.idleMs ?? 60_000;
    this.maxSessions = options.maxSessions ?? 200;
    this.maxPerOwner = options.maxPerOwner ?? MAIL_MAX_SESSIONS_PER_USER;
    this.now = options.now ?? Date.now;
    this.connect = options.connect ?? createImapClient;
  }

  get size(): number {
    return this.entries.size;
  }

  /** Chạy `work` trên kết nối của `key`; lỗi kết nối được ném nguyên bản (nơi gọi đổi sang tiếng Việt). */
  async withClient<T>(key: string, connection: ImapConnection, work: (client: ImapFlow) => Promise<T>, owner?: string): Promise<T> {
    const print = fingerprint(connection);
    const cooldown = this.cooldowns.get(key);
    if (cooldown && cooldown.fingerprint === print && cooldown.until > this.now()) {
      const seconds = Math.max(1, Math.ceil((cooldown.until - this.now()) / 1000));
      throw new MailFailure('MAIL_BACKOFF', `Máy chủ mail vừa báo lỗi kết nối. Thử lại sau ${seconds} giây.`, 503);
    }
    let entry = this.entries.get(key);
    if (entry && (entry.dead || entry.fingerprint !== print)) {
      this.drop(key, entry);
      entry = undefined;
    }
    if (!entry) entry = this.open(key, connection, print, owner);
    const current = entry;
    current.lastUsed = this.now();
    if (current.timer) clearTimeout(current.timer);
    const run = current.tail.then(async () => {
      await current.ready;
      if (current.dead) throw new MailFailure('MAIL_BACKOFF', 'Kết nối mail vừa đóng, thử lại.', 503);
      return work(current.client);
    });
    current.tail = run.then(
      () => undefined,
      () => undefined,
    );
    try {
      const result = await run;
      this.cooldowns.delete(key);
      return result;
    } catch (error) {
      if (current.dead || !current.client.usable) this.drop(key, current);
      throw error;
    } finally {
      this.arm(key, current);
    }
  }

  /** Bỏ kết nối và trạng thái nghỉ của một hộp thư (khi đổi mật khẩu hoặc xoá tài khoản). */
  invalidate(key: string): void {
    const entry = this.entries.get(key);
    if (entry) this.drop(key, entry);
    this.cooldowns.delete(key);
  }

  async closeAll(): Promise<void> {
    for (const [key, entry] of [...this.entries]) this.drop(key, entry);
  }

  private open(key: string, connection: ImapConnection, print: string, owner: string | undefined): Entry {
    if (this.entries.size >= this.maxSessions) this.evictIdlest();
    if (owner) this.evictOwnerOverflow(owner);
    const client = this.connect(connection);
    // Không có bộ nghe 'error' thì lỗi socket làm sập tiến trình.
    client.on('error', () => {
      const entry = this.entries.get(key);
      if (entry?.client === client) entry.dead = true;
    });
    client.on('close', () => {
      const entry = this.entries.get(key);
      if (entry?.client === client) this.drop(key, entry);
    });
    const entry: Entry = {
      client,
      fingerprint: print,
      owner,
      lastUsed: this.now(),
      ready: client.connect().catch((error: unknown) => {
        entry.dead = true;
        this.fail(key, print, error);
        throw error;
      }),
      tail: Promise.resolve(),
      timer: undefined,
      dead: false,
    };
    entry.ready.catch(() => undefined);
    this.entries.set(key, entry);
    return entry;
  }

  private fail(key: string, print: string, error: unknown): void {
    const previous = this.cooldowns.get(key);
    const failures = (previous?.fingerprint === print ? previous.failures : 0) + 1;
    const authFailed = (error as { authenticationFailed?: unknown } | null)?.authenticationFailed === true;
    // Sai mật khẩu: nghỉ rất lâu (cho tới khi người dùng đổi mật khẩu, tức đổi fingerprint) để không bị khoá tài khoản.
    const wait = authFailed ? 3_600_000 : Math.min(120_000, 5_000 * 2 ** (failures - 1));
    this.cooldowns.set(key, { fingerprint: print, until: this.now() + wait, failures });
  }

  private arm(key: string, entry: Entry): void {
    if (entry.dead || this.entries.get(key) !== entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => this.drop(key, entry), this.idleMs);
    entry.timer.unref();
  }

  private drop(key: string, entry: Entry): void {
    if (entry.timer) clearTimeout(entry.timer);
    entry.dead = true;
    if (this.entries.get(key) === entry) this.entries.delete(key);
    const { client } = entry;
    if (client.usable) client.logout().catch(() => client.close());
    else client.close();
  }

  /** Người này đang có đủ kết nối: đóng kết nối dùng lâu nhất để chỗ cho hộp thư mới. */
  private evictOwnerOverflow(owner: string): void {
    const mine = [...this.entries].filter(([, entry]) => entry.owner === owner);
    if (mine.length < this.maxPerOwner) return;
    mine.sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    const [key, entry] = mine[0]!;
    this.drop(key, entry);
  }

  private evictIdlest(): void {
    const first = this.entries.entries().next();
    if (!first.done) this.drop(first.value[0], first.value[1]);
  }
}
