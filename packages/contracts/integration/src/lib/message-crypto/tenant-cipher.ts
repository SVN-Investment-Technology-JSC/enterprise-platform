import {
  MessageDecryptError,
  blindToken,
  decryptValue,
  deriveKeys,
  encryptValue,
  encryptedVersion,
  isEncryptedValue,
  newDataKey,
  unwrapDataKey,
  wrapDataKey,
  type DerivedKeys,
  type MessageField,
} from './cipher.js';
import { messageCryptoConfig, warnOnce, type MessageCryptoConfig } from './config.js';
import { indexTerms, queryTerms } from './search-terms.js';

/**
 * Khoá dữ liệu (DEK) của tenant: bảng `core_schema.message_encryption_keys` trong chính DB tenant (migration core 0090), mỗi dòng một
 * phiên bản DEK đã bọc bằng khoá chủ (KEK) lấy từ biến môi trường. Sao lưu DB tenant mang theo DEK đã bọc; KHÔNG có KEK thì không mở được.
 *
 * `messageCipher(db)` nạp và giải bọc các DEK một lần cho mỗi đối tượng kết nối (pool hoặc client của pool, luôn trỏ tới cùng một DB tenant)
 * rồi giữ trong bộ nhớ `CACHE_TTL_MS`; sau đó mã hoá/giải mã là đồng bộ, không thêm truy vấn nào. Tắt mã hoá và không có khoá thì không
 * truy vấn gì (đường nhanh).
 */

export interface Queryable {
  query<R extends Record<string, unknown> = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[]; rowCount?: number | null }>;
}

/** Thời gian giữ khoá trong bộ nhớ. Job xoay khoá chờ gấp đôi thời gian này trước khi mã hoá lại bằng phiên bản mới. */
export const MESSAGE_KEY_CACHE_TTL_MS = 60_000;

/** Chữ hiện thay cho nội dung không giải mã được (thiếu khoá, khoá sai, dữ liệu hỏng). */
export const MESSAGE_UNREADABLE_TEXT = '[Không đọc được nội dung đã mã hoá]';

export interface MessageCipher {
  /** Ghi mới có được mã hoá không. */
  readonly encrypting: boolean;
  /** Phiên bản DEK đang dùng để ghi (null khi không mã hoá). */
  readonly activeVersion: number | null;
  /** Tenant có khoá dữ liệu mở được (có thể có bản mã cần đọc), dù đang ghi hay không. */
  readonly hasKeys: boolean;
  /** Mã hoá một giá trị để ghi. Chuỗi rỗng giữ nguyên (tin thu hồi, nội dung trống). Không mã hoá thì trả bản rõ. */
  seal(field: MessageField, plaintext: string): string;
  sealNullable(field: MessageField, plaintext: string | null | undefined): string | null;
  /** Đọc: bản rõ cũ trả nguyên; bản mã thì giải mã; lỗi thì trả `MESSAGE_UNREADABLE_TEXT` và log một lần (không lộ dữ liệu). */
  open(field: MessageField, stored: string): string;
  openNullable(field: MessageField, stored: string | null | undefined): string | null;
  /** Như `open` nhưng ném `MessageDecryptError` (dùng cho job chuyển dữ liệu). */
  openStrict(field: MessageField, stored: string): string;
  /** HMAC các tiền tố từ của bản rõ để lưu cột `search_tokens`; null khi không mã hoá (cột để trống, tìm bằng bản rõ). */
  searchTokens(field: MessageField, plaintext: string): string[] | null;
  /**
   * HMAC của câu tìm theo từng phiên bản DEK còn dùng (đang xoay khoá thì có thể hai phiên bản). Null khi tenant chưa có khoá nào
   * (không có tin mã hoá để tìm). Mảng con rỗng khi câu tìm không có chữ cái/chữ số.
   */
  queryTokenSets(field: MessageField, query: string, accentSensitive: boolean): string[][] | null;
}

class Ring implements MessageCipher {
  constructor(
    private readonly keys: ReadonlyMap<number, DerivedKeys>,
    readonly activeVersion: number | null,
    private readonly onUnknownVersion: () => void,
  ) {}

  get encrypting(): boolean {
    return this.activeVersion !== null;
  }

  get hasKeys(): boolean {
    return this.keys.size > 0;
  }

  seal(field: MessageField, plaintext: string): string {
    if (this.activeVersion === null || plaintext === '') return plaintext;
    return encryptValue(this.keys.get(this.activeVersion) as DerivedKeys, field, plaintext);
  }

  sealNullable(field: MessageField, plaintext: string | null | undefined): string | null {
    return plaintext === null || plaintext === undefined ? null : this.seal(field, plaintext);
  }

  openStrict(field: MessageField, stored: string): string {
    if (!isEncryptedValue(stored)) return stored;
    return decryptValue((version) => this.keys.get(version), field, stored);
  }

  open(field: MessageField, stored: string): string {
    if (!isEncryptedValue(stored)) return stored;
    try {
      return this.openStrict(field, stored);
    } catch (error) {
      const reason = error instanceof MessageDecryptError ? error.reason : 'format';
      if (reason === 'unknown-version') this.onUnknownVersion();
      warnOnce(`Không giải mã được ${field} (${reason}, phiên bản khoá ${encryptedVersion(stored) ?? '?'}). Kiểm tra CHAT_ENCRYPTION_KEYS.`, 'error');
      return MESSAGE_UNREADABLE_TEXT;
    }
  }

  openNullable(field: MessageField, stored: string | null | undefined): string | null {
    return stored === null || stored === undefined ? null : this.open(field, stored);
  }

  searchTokens(field: MessageField, plaintext: string): string[] | null {
    if (this.activeVersion === null) return null;
    const keys = this.keys.get(this.activeVersion) as DerivedKeys;
    return indexTerms(plaintext).map((term) => blindToken(keys.search, field, term));
  }

  queryTokenSets(field: MessageField, query: string, accentSensitive: boolean): string[][] | null {
    if (this.keys.size === 0) return null;
    const terms = queryTerms(query, accentSensitive);
    return [...this.keys.values()].map((keys) => terms.map((term) => blindToken(keys.search, field, term)));
  }
}

/** Không mã hoá, không khoá: đọc bản rõ nguyên vẹn; gặp bản mã thì báo không đọc được. */
const PLAIN = new Ring(new Map(), null, () => undefined);

export const plainMessageCipher: MessageCipher = PLAIN;

interface CacheEntry {
  readonly cipher: MessageCipher;
  readonly config: MessageCryptoConfig;
  expiresAt: number;
}

const cache = new WeakMap<object, CacheEntry>();

interface KeyRow extends Record<string, unknown> {
  version: number;
  wrapped_key: string;
  kek_version: string;
  is_active: boolean;
}

/** Bảng khoá đã có chưa (migration core 0090). Kiểm bằng catalog nên không làm hỏng giao dịch đang chạy. */
export async function messageKeysReady(db: Queryable): Promise<boolean> {
  const result = await db.query<{ ready: boolean }>(`SELECT to_regclass('core_schema.message_encryption_keys') IS NOT NULL AS ready`);
  return Boolean(result.rows[0]?.ready);
}

export async function loadKeyRows(db: Queryable): Promise<KeyRow[]> {
  return (
    await db.query<KeyRow>(`SELECT version, wrapped_key, kek_version, is_active FROM core_schema.message_encryption_keys ORDER BY version`)
  ).rows;
}

export function unwrapRows(rows: readonly KeyRow[], config: MessageCryptoConfig): { keys: Map<number, DerivedKeys>; active: KeyRow | null } {
  const keys = new Map<number, DerivedKeys>();
  let active: KeyRow | null = null;
  for (const row of rows) {
    if (row.is_active) active = row;
    const kek = config.keks.get(row.kek_version);
    if (!kek) {
      warnOnce(`Thiếu khoá chủ ${row.kek_version} để mở khoá dữ liệu phiên bản ${row.version}.`, 'error');
      continue;
    }
    try {
      keys.set(row.version, deriveKeys(row.version, unwrapDataKey(kek, row.kek_version, row.version, row.wrapped_key)));
    } catch {
      warnOnce(`Khoá chủ ${row.kek_version} không mở được khoá dữ liệu phiên bản ${row.version} (sai khoá?).`, 'error');
    }
  }
  return { keys, active };
}

/** Khoá tư vấn (advisory lock) chỉ dùng khi tạo DEK đầu tiên. */
const CREATE_KEY_LOCK = 7_342_019_001;

/**
 * Tạo DEK đầu tiên của tenant. Có thể chạy trong giao dịch của người gọi: khi đó DEK và các bản ghi mã hoá bằng nó cùng commit hoặc cùng huỷ;
 * vì vậy khoá vừa tạo KHÔNG được giữ trong bộ nhớ (lần sau đọc lại từ DB khi đã commit).
 *
 * Không bao giờ chờ khoá: lấy `pg_try_advisory_xact_lock` trong CÙNG câu lệnh với INSERT. Giao dịch đang tạo khoá giữ khoá tư vấn tới khi kết thúc,
 * nên tiến trình khác (kể cả một truy vấn trên pool mà chính giao dịch đó đang chờ) không lấy được khoá, bỏ qua và tạm ghi bản rõ thay vì chờ dòng
 * chưa commit (tránh treo). `ON CONFLICT DO NOTHING`: hai tiến trình tạo lần lượt thì chỉ một dòng.
 */
async function createFirstKey(db: Queryable, config: MessageCryptoConfig): Promise<void> {
  const kekVersion = config.currentKek as string;
  const kek = config.keks.get(kekVersion) as Buffer;
  const dek = newDataKey();
  await db.query(
    `WITH guard AS (SELECT pg_try_advisory_xact_lock(${CREATE_KEY_LOCK}::bigint) AS ok)
     INSERT INTO core_schema.message_encryption_keys (version, wrapped_key, kek_version, is_active)
     SELECT 1, $1, $2, true FROM guard WHERE guard.ok
     ON CONFLICT DO NOTHING`,
    [wrapDataKey(kek, kekVersion, 1, dek), kekVersion],
  );
  dek.fill(0);
}

async function buildCipher(db: Queryable, config: MessageCryptoConfig): Promise<{ cipher: MessageCipher; cacheable: boolean }> {
  if (!(await messageKeysReady(db))) {
    if (config.requested) warnOnce('Chưa chạy migration core 0090 (bảng khoá mã hoá tin nhắn): tin nhắn vẫn được ghi bản rõ.');
    return { cipher: PLAIN, cacheable: true };
  }
  let rows = await loadKeyRows(db);
  let cacheable = true;
  if (config.writeEnabled && rows.length === 0) {
    await createFirstKey(db, config);
    rows = await loadKeyRows(db);
    cacheable = false;
  }
  const { keys, active } = unwrapRows(rows, config);
  let activeVersion: number | null = null;
  if (config.writeEnabled) {
    if (active && keys.has(active.version)) activeVersion = active.version;
    else warnOnce('Không có khoá dữ liệu đang dùng mở được bằng khoá chủ hiện có: tin nhắn mới được ghi bản rõ.', 'error');
  }
  const entry: { cipher?: MessageCipher } = {};
  const ring = new Ring(keys, activeVersion, () => {
    const cached = cache.get(db);
    if (cached && cached.cipher === entry.cipher) cached.expiresAt = 0;
  });
  entry.cipher = ring;
  return { cipher: ring, cacheable };
}

/** Bộ mã hoá của tenant ứng với kết nối `db`. Gọi ở đầu mỗi hàm đọc/ghi các cột nội dung chat. */
export async function messageCipher(db: Queryable): Promise<MessageCipher> {
  const config = messageCryptoConfig();
  if (!config.requested && config.keks.size === 0) return PLAIN;
  const now = Date.now();
  const cached = cache.get(db);
  if (cached && cached.expiresAt > now && cached.config === config) return cached.cipher;
  const { cipher, cacheable } = await buildCipher(db, config);
  if (cacheable) cache.set(db, { cipher, config, expiresAt: now + MESSAGE_KEY_CACHE_TTL_MS });
  else cache.delete(db);
  return cipher;
}

/** Chỉ dùng trong test: quên khoá đã giữ của một kết nối. */
export function forgetMessageCipher(db: object): void {
  cache.delete(db);
}
