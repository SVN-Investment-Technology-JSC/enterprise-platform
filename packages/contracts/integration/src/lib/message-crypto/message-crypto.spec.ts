import { randomBytes } from 'node:crypto';
import {
  MESSAGE_FIELDS,
  MessageDecryptError,
  blindToken,
  decryptValue,
  deriveKeys,
  encryptValue,
  encryptedVersion,
  isEncryptedValue,
  unwrapDataKey,
  wrapDataKey,
} from './cipher.js';
import { parseMessageCryptoConfig, setMessageCryptoConfigForTests } from './config.js';
import { openJsonGroup, openJsonKeys, sealJsonGroup, sealJsonKeys } from './json-fields.js';
import { blindSearchCondition, collectSearchMatches } from './search.js';
import { containsFolded, containsFoldedWords, containsInsensitive, foldDiacritics, foldSearchText, indexTerms, plainLength, queryTerms, searchWords } from './search-terms.js';
import { MESSAGE_UNREADABLE_TEXT, messageCipher, plainMessageCipher, type Queryable } from './tenant-cipher.js';

const key32 = () => randomBytes(32).toString('base64');

/** DB giả chỉ đủ cho `messageCipher`: bảng khoá trong bộ nhớ. */
class KeyDb implements Queryable {
  rows: { version: number; wrapped_key: string; kek_version: string; is_active: boolean }[] = [];
  ready = true;
  queries = 0;
  async query<R extends Record<string, unknown>>(text: string, values: unknown[] = []): Promise<{ rows: R[]; rowCount?: number }> {
    this.queries += 1;
    if (text.includes('to_regclass')) return { rows: [{ ready: this.ready } as unknown as R] };
    if (text.startsWith('SELECT version')) return { rows: this.rows.map((row) => ({ ...row })) as unknown as R[] };
    if (text.includes('INSERT INTO core_schema.message_encryption_keys')) {
      if (this.rows.length === 0) this.rows.push({ version: 1, wrapped_key: values[0] as string, kek_version: values[1] as string, is_active: true });
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`unexpected ${text}`);
  }
}

afterEach(() => setMessageCryptoConfigForTests(null));

describe('cipher', () => {
  const keys = deriveKeys(1, randomBytes(32));
  const lookup = (version: number) => (version === 1 ? keys : undefined);

  it('mã hoá rồi giải mã ra đúng bản rõ, có tiền tố và phiên bản khoá', () => {
    const sealed = encryptValue(keys, MESSAGE_FIELDS.chatMessageBody, 'Xin chào, hợp đồng số 12');
    expect(isEncryptedValue(sealed)).toBe(true);
    expect(sealed.startsWith('enc:v1:1:')).toBe(true);
    expect(encryptedVersion(sealed)).toBe(1);
    expect(sealed).not.toContain('hợp đồng');
    expect(decryptValue(lookup, MESSAGE_FIELDS.chatMessageBody, sealed)).toBe('Xin chào, hợp đồng số 12');
  });

  it('cùng bản rõ cho hai bản mã khác nhau (IV ngẫu nhiên)', () => {
    expect(encryptValue(keys, MESSAGE_FIELDS.chatMessageBody, 'a')).not.toBe(encryptValue(keys, MESSAGE_FIELDS.chatMessageBody, 'a'));
  });

  it('AAD sai (chép sang cột khác) thì lỗi xác thực', () => {
    const sealed = encryptValue(keys, MESSAGE_FIELDS.chatMessageBody, 'bí mật');
    expect(() => decryptValue(lookup, MESSAGE_FIELDS.chatNoteBody, sealed)).toThrow(MessageDecryptError);
    expect(() => decryptValue(lookup, MESSAGE_FIELDS.connectMessageBody, sealed)).toThrow(/auth/);
  });

  it('bản mã bị sửa một ký tự thì lỗi', () => {
    const sealed = encryptValue(keys, MESSAGE_FIELDS.chatMessageBody, 'nội dung dài một chút để sửa');
    const tampered = sealed.slice(0, -6) + (sealed.at(-6) === 'A' ? 'B' : 'A') + sealed.slice(-5);
    expect(() => decryptValue(lookup, MESSAGE_FIELDS.chatMessageBody, tampered)).toThrow(MessageDecryptError);
  });

  it('khoá dữ liệu của tenant khác không giải được', () => {
    const other = deriveKeys(1, randomBytes(32));
    const sealed = encryptValue(other, MESSAGE_FIELDS.chatMessageBody, 'tenant khác');
    expect(() => decryptValue(lookup, MESSAGE_FIELDS.chatMessageBody, sealed)).toThrow(/auth/);
  });

  it('phiên bản khoá không có thì báo unknown-version', () => {
    const v2 = deriveKeys(2, randomBytes(32));
    const sealed = encryptValue(v2, MESSAGE_FIELDS.chatMessageBody, 'x');
    expect(() => decryptValue(lookup, MESSAGE_FIELDS.chatMessageBody, sealed)).toThrow(/unknown-version/);
  });

  it('bọc/giải bọc khoá dữ liệu; sai khoá chủ hoặc sai phiên bản thì lỗi', () => {
    const kek = randomBytes(32);
    const dek = randomBytes(32);
    const wrapped = wrapDataKey(kek, 'v1', 3, dek);
    expect(unwrapDataKey(kek, 'v1', 3, wrapped).equals(dek)).toBe(true);
    expect(() => unwrapDataKey(randomBytes(32), 'v1', 3, wrapped)).toThrow(MessageDecryptError);
    expect(() => unwrapDataKey(kek, 'v1', 4, wrapped)).toThrow(MessageDecryptError);
    expect(() => unwrapDataKey(kek, 'v2', 3, wrapped)).toThrow(MessageDecryptError);
  });

  it('HMAC tìm kiếm ổn định, khác theo khoá và theo cột', () => {
    const a = blindToken(keys.search, 'f', 'hop');
    expect(blindToken(keys.search, 'f', 'hop')).toBe(a);
    expect(blindToken(deriveKeys(1, randomBytes(32)).search, 'f', 'hop')).not.toBe(a);
    expect(blindToken(keys.search, 'g', 'hop')).not.toBe(a);
    expect(BigInt(a)).toBeGreaterThanOrEqual(-(2n ** 63n));
  });
});

describe('cấu hình', () => {
  it('đọc nhiều phiên bản khoá, khoá hiện hành mặc định là khoá cuối', () => {
    const config = parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: `v1:${key32()}, v2:${key32()}` });
    expect([...config.keks.keys()]).toEqual(['v1', 'v2']);
    expect(config.currentKek).toBe('v2');
    expect(config.writeEnabled).toBe(true);
    expect(config.problems).toEqual([]);
  });

  it('CHAT_ENCRYPTION_KEY_CURRENT chọn khoá hiện hành', () => {
    const config = parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: `v1:${key32()},v2:${key32()}`, CHAT_ENCRYPTION_KEY_CURRENT: 'v1' });
    expect(config.currentKek).toBe('v1');
  });

  it('thiếu khoá: không ghi mã hoá, có cảnh báo, không chứa khoá trong thông báo', () => {
    const config = parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on' });
    expect(config.writeEnabled).toBe(false);
    expect(config.problems.join(' ')).toMatch(/bản rõ/);
  });

  it('khoá sai độ dài bị bỏ, thông báo không lộ giá trị', () => {
    const bad = randomBytes(16).toString('base64');
    const config = parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: `v1:${bad}` });
    expect(config.keks.size).toBe(0);
    expect(config.problems.join(' ')).not.toContain(bad);
  });

  it('tắt (mặc định) thì không ghi mã hoá', () => {
    expect(parseMessageCryptoConfig({ CHAT_ENCRYPTION_KEYS: `v1:${key32()}` }).writeEnabled).toBe(false);
    expect(parseMessageCryptoConfig({}).requested).toBe(false);
  });
});

describe('messageCipher (khoá theo tenant)', () => {
  it('tắt và không có khoá: không truy vấn DB, bản rõ đi nguyên', async () => {
    setMessageCryptoConfigForTests(parseMessageCryptoConfig({}));
    const db = new KeyDb();
    const cipher = await messageCipher(db);
    expect(db.queries).toBe(0);
    expect(cipher.seal(MESSAGE_FIELDS.chatMessageBody, 'abc')).toBe('abc');
    expect(cipher.open(MESSAGE_FIELDS.chatMessageBody, 'abc')).toBe('abc');
    expect(cipher.searchTokens(MESSAGE_FIELDS.chatMessageBody, 'abc')).toBeNull();
  });

  it('bật: tự tạo khoá dữ liệu phiên bản 1 (bọc bằng khoá chủ), ghi bản mã, đọc được cả bản rõ cũ', async () => {
    setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: `v1:${key32()}` }));
    const db = new KeyDb();
    const cipher = await messageCipher(db);
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0].kek_version).toBe('v1');
    expect(db.rows[0].wrapped_key.startsWith('kw1:')).toBe(true);
    const sealed = cipher.seal(MESSAGE_FIELDS.chatMessageBody, 'tin mới');
    expect(sealed.startsWith('enc:v1:1:')).toBe(true);
    expect(cipher.open(MESSAGE_FIELDS.chatMessageBody, sealed)).toBe('tin mới');
    expect(cipher.open(MESSAGE_FIELDS.chatMessageBody, 'tin cũ bản rõ')).toBe('tin cũ bản rõ');
    expect(cipher.seal(MESSAGE_FIELDS.chatMessageBody, '')).toBe('');
    // Khoá vừa tạo không được giữ trong bộ nhớ (có thể đang trong giao dịch chưa commit): lần sau đọc lại.
    const before = db.queries;
    await messageCipher(db);
    expect(db.queries).toBeGreaterThan(before);
    const after = db.queries;
    await messageCipher(db);
    expect(db.queries).toBe(after);
  });

  it('tắt ghi nhưng còn khoá: đọc được bản mã, ghi bản rõ', async () => {
    const keys = `v1:${key32()}`;
    setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: keys }));
    const db = new KeyDb();
    await messageCipher(db);
    const sealed = (await messageCipher(db)).seal(MESSAGE_FIELDS.connectMessageBody, 'giữ được');
    setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'off', CHAT_ENCRYPTION_KEYS: keys }));
    const cipher = await messageCipher(db);
    expect(cipher.encrypting).toBe(false);
    expect(cipher.seal(MESSAGE_FIELDS.connectMessageBody, 'x')).toBe('x');
    expect(cipher.open(MESSAGE_FIELDS.connectMessageBody, sealed)).toBe('giữ được');
  });

  it('nhiều phiên bản khoá chủ: khoá dữ liệu bọc bằng v1 vẫn mở được khi khoá hiện hành là v2', async () => {
    const v1 = key32();
    setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: `v1:${v1}` }));
    const db = new KeyDb();
    await messageCipher(db);
    const sealed = (await messageCipher(db)).seal(MESSAGE_FIELDS.chatMessageBody, 'xoay khoá chủ');
    setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: `v1:${v1},v2:${key32()}` }));
    const cipher = await messageCipher(db);
    expect(cipher.encrypting).toBe(true);
    expect(cipher.open(MESSAGE_FIELDS.chatMessageBody, sealed)).toBe('xoay khoá chủ');
  });

  it('thiếu khoá chủ đã bọc khoá dữ liệu: ghi bản rõ, đọc bản mã ra chữ thay thế (không ném lỗi)', async () => {
    setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: `v1:${key32()}` }));
    const db = new KeyDb();
    await messageCipher(db);
    const sealed = (await messageCipher(db)).seal(MESSAGE_FIELDS.chatMessageBody, 'mất khoá');
    const warn = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: `v9:${key32()}` }));
    const cipher = await messageCipher(db);
    expect(cipher.encrypting).toBe(false);
    expect(cipher.seal(MESSAGE_FIELDS.chatMessageBody, 'mới')).toBe('mới');
    expect(cipher.open(MESSAGE_FIELDS.chatMessageBody, sealed)).toBe(MESSAGE_UNREADABLE_TEXT);
    expect(warn.mock.calls.flat().join(' ')).not.toContain('mất khoá');
    warn.mockRestore();
  });

  it('chưa chạy migration 0090: ghi bản rõ', async () => {
    setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: `v1:${key32()}` }));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const db = new KeyDb();
    db.ready = false;
    const cipher = await messageCipher(db);
    expect(cipher.encrypting).toBe(false);
    expect(cipher.seal(MESSAGE_FIELDS.chatMessageBody, 'x')).toBe('x');
    warn.mockRestore();
  });

  it('bộ không khoá gặp bản mã thì trả chữ thay thế', () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(plainMessageCipher.open(MESSAGE_FIELDS.chatMessageBody, 'enc:v1:1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).toBe(MESSAGE_UNREADABLE_TEXT);
    error.mockRestore();
  });

  it('khoá jsonb: mã hoá rồi mở lại đúng giá trị (chuỗi và đối tượng)', async () => {
    setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: `v1:${key32()}` }));
    const db = new KeyDb();
    await messageCipher(db);
    const cipher = await messageCipher(db);
    const event = sealJsonKeys(cipher, MESSAGE_FIELDS.chatSystemEventText, { type: 'note.created', title: 'Hợp đồng' }, ['title'], 'string');
    expect(String(event.title).startsWith('enc:v1:')).toBe(true);
    expect(openJsonKeys(cipher, MESSAGE_FIELDS.chatSystemEventText, event, ['title'], 'string')).toEqual({ type: 'note.created', title: 'Hợp đồng' });
    const detail = sealJsonKeys(cipher, MESSAGE_FIELDS.connectModerationOriginal, { reason: 'spam', original: { body: 'bậy', attachments: [] } }, ['original'], 'object');
    expect(typeof detail.original).toBe('string');
    expect(detail.reason).toBe('spam');
    expect(openJsonKeys(cipher, MESSAGE_FIELDS.connectModerationOriginal, detail, ['original'], 'object')).toEqual({ reason: 'spam', original: { body: 'bậy', attachments: [] } });
  });

  it('gom nhiều khoá thành một bản mã (toạ độ vị trí), phần còn lại để bản rõ; khoá sai thì null', async () => {
    setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: `v1:${key32()}` }));
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const db = new KeyDb();
    await messageCipher(db);
    const cipher = await messageCipher(db);
    const group = { keys: ['lat', 'lng', 'label'], into: 'sealed' };
    const meta = { lat: 21.02, lng: 105.85, label: 'Kho', liveUntil: '2026-12-30T00:00:00.000Z' };
    const sealed = sealJsonGroup(cipher, MESSAGE_FIELDS.chatLocationMeta, meta, group);
    expect(Object.keys(sealed).sort()).toEqual(['liveUntil', 'sealed']);
    expect(JSON.stringify(sealed)).not.toMatch(/21\.02|Kho/);
    expect(sealJsonGroup(cipher, MESSAGE_FIELDS.chatLocationMeta, sealed, group)).toBe(sealed);
    expect(openJsonGroup(cipher, MESSAGE_FIELDS.chatLocationMeta, sealed, group)).toEqual(meta);
    expect(openJsonGroup(cipher, MESSAGE_FIELDS.connectLocationMeta, sealed, group)).toBeNull();
    expect(openJsonGroup(plainMessageCipher, MESSAGE_FIELDS.chatLocationMeta, meta, group)).toBe(meta);
    expect(sealJsonGroup(plainMessageCipher, MESSAGE_FIELDS.chatLocationMeta, meta, group)).toBe(meta);
    error.mockRestore();
  });
});

describe('chuẩn hoá từ tiếng Việt cho chỉ mục', () => {
  it('tách từ theo chữ cái/chữ số, hạ chữ thường', () => {
    expect(searchWords('Hợp ĐỒNG số 12/2026, gửi anh-Tuấn!')).toEqual(['hợp', 'đồng', 'số', '12', '2026', 'gửi', 'anh', 'tuấn']);
  });

  it('bỏ dấu tiếng Việt, đ → d', () => {
    expect(foldDiacritics('hợp đồng nghiệm thu')).toBe('hop dong nghiem thu');
    expect(foldDiacritics('ĐƯỜNG'.toLowerCase())).toBe('duong');
  });

  it('NFD và NFC cho cùng kết quả', () => {
    expect(searchWords('hợp'.normalize('NFD'))).toEqual(searchWords('hợp'.normalize('NFC')));
  });

  it('lưu tiền tố có dấu và bỏ dấu, tối đa 12 ký tự', () => {
    const terms = indexTerms('Hợp đồng');
    for (const t of ['h', 'hợ', 'hợp', 'ho', 'hop', 'đ', 'đồ', 'đồng', 'd', 'do', 'dong']) expect(terms).toContain(t);
    const long = indexTerms('abcdefghijklmnopq');
    expect(long).toContain('abcdefghijkl');
    expect(long).not.toContain('abcdefghijklm');
  });

  it('câu tìm: phân biệt dấu thì dùng bản có dấu, không phân biệt thì bản bỏ dấu', () => {
    expect(queryTerms('Hợp đồ', true)).toEqual(['hợp', 'đồ']);
    expect(queryTerms('Hợp đồ', false)).toEqual(['hop', 'do']);
    expect(queryTerms('...', true)).toEqual([]);
    expect(queryTerms('abcdefghijklmnopq', true)).toEqual(['abcdefghijkl']);
  });

  it('mọi tiền tố của câu tìm đều có trong tập của tin chứa nó', () => {
    const terms = new Set(indexTerms('Báo giá hợp đồng nghiệm thu tháng 12'));
    for (const q of ['báo gi', 'bao gia', 'nghiệm', 'nghiem th', 'thá', '12']) {
      for (const t of queryTerms(q, false)) expect(terms.has(t)).toBe(true);
      for (const t of queryTerms(q, true)) expect(terms.has(t)).toBe(true);
    }
  });

  it('lọc lại như ILIKE: không phân biệt hoa thường, phân biệt dấu', () => {
    expect(containsInsensitive('Hợp ĐỒNG mới', 'hợp đồng')).toBe(true);
    expect(containsInsensitive('Hợp đồng', 'hop dong')).toBe(false);
  });

  it('độ dài như char_length (điểm mã)', () => {
    expect(plainLength('😀a')).toBe(2);
  });
});

describe('điều kiện tìm và gom kết quả', () => {
  it('không có khoá: chỉ điều kiện bản rõ cũ', () => {
    const condition = blindSearchCondition({
      cipher: plainMessageCipher, field: MESSAGE_FIELDS.chatMessageBody, query: 'abc', accentSensitive: true,
      tokensColumn: 'm.search_tokens', bodyColumn: 'm.body', plainPredicate: 'm.body ILIKE $2', nextParam: 5,
    });
    expect(condition.params).toEqual([]);
    expect(condition.sql).toBe(`(m.body NOT LIKE 'enc:%' AND m.body ILIKE $2)`);
  });

  it('gom đủ trang qua nhiều lô, báo còn trang sau', async () => {
    const data = Array.from({ length: 200 }, (_, i) => i);
    const fetch = async (after: number | null, size: number) => data.filter((n) => after === null || n > after).slice(0, size);
    const result = await collectSearchMatches(fetch, (n) => n % 7 === 0, 10);
    expect(result.rows).toEqual([0, 7, 14, 21, 28, 35, 42, 49, 56, 63]);
    expect(result.hasMore).toBe(true);
    const tail = await collectSearchMatches(fetch, (n) => n > 195, 10);
    expect(tail).toEqual({ rows: [196, 197, 198, 199], hasMore: false });
  });
});

describe('so khớp không phân biệt dấu (tìm như Zalo)', () => {
  it('bỏ dấu, hạ chữ thường, đ → d; chứa chuỗi con', () => {
    expect(foldSearchText('Thông BÁO Đường')).toBe('thong bao duong');
    expect(containsFolded('Anh xem THÔNG BÁO nộp thuế', 'thong bao')).toBe(true);
    expect(containsFolded('Anh xem THÔNG BÁO nộp thuế', 'NỘP thue')).toBe(true);
    expect(containsFolded('Anh xem thông báo', 'bao gia')).toBe(false);
  });
  it('tên tệp: `_`, `-`, `.` coi như khoảng trắng', () => {
    expect(containsFoldedWords('Thong_Bao_Thanh_Ly_Xe_Ford.docx', 'thong bao')).toBe(true);
    expect(containsFoldedWords('Giấy thông báo nộp thuế.PDF', 'thue pdf')).toBe(true);
    expect(containsFoldedWords('BPPVC-Thong bao hoan thanh.docx', 'thong ba')).toBe(true);
    expect(containsFoldedWords('Bao_cao.xlsx', 'thong bao')).toBe(false);
    expect(containsFoldedWords('Bao_cao.xlsx', '__')).toBe(false);
  });
});
