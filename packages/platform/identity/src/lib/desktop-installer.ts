/**
 * Nguồn file cài đặt trợ lý (.exe) cho "cài tự động": web đưa người dùng một đường dẫn tải về MÀ TÊN FILE đã mang sẵn mã liên kết
 * của họ, nên chạy file là máy tự cài và tự liên kết, không phải gõ hay bấm gì thêm. Máy chủ lấy file từ nơi phát hành (mặc định
 * GitHub Releases), giữ bản trong bộ nhớ vài phút để 50 người cài cùng lúc không đập vào nơi phát hành.
 */

export const DEFAULT_INSTALLER_URL = 'https://github.com/SVN-Investment-Technology-JSC/enterprise-platform/releases/download/desktop-assistant-latest/erp-assistant.exe';
/** Không nhận file quá lớn: trợ lý chỉ vài MB, quá xa con số đó là cấu hình sai hoặc bị thay thế. */
export const MAX_INSTALLER_BYTES = 80 * 1024 * 1024;
export const INSTALLER_CACHE_MS = 10 * 60_000;
/**
 * Tên file tải về: LUÔN là `SVN-ERP-Assistant.exe`, không kèm mã liên kết (tên dài lộ mã khi người dùng gửi file cho nhau). Mã liên kết được
 * gắn vào CUỐI nội dung file ({@link withLinkCode}); app đọc ra ở lần chạy đầu để tự liên kết, không cần người dùng bấm gì thêm.
 */
export const INSTALLER_FILE_NAME = 'SVN-ERP-Assistant.exe';

const TRAILER_START = Buffer.from('\0SVNERP-LINK:', 'latin1');
const TRAILER_END = Buffer.from(':END\0', 'latin1');
const LINK_CODE_PATTERN = /^[A-Za-z0-9_-]{20,200}$/;

/**
 * Bản sao của bộ cài kèm mã liên kết ở cuối tệp: `\0SVNERP-LINK:<mã>:END\0` (phần dư sau chương trình PE, Windows vẫn chạy bình thường; bộ cài
 * không ký số nên không hỏng chữ ký). Không sửa bản trong bộ nhớ đệm. Mã sai dạng thì ném lỗi (không bao giờ ghi dữ liệu lạ vào tệp).
 */
export function withLinkCode(installer: Buffer, code: string): Buffer {
  if (!LINK_CODE_PATTERN.test(code)) throw new InstallerUnavailableError('Mã cài đặt không đúng định dạng.');
  return Buffer.concat([installer, TRAILER_START, Buffer.from(code, 'latin1'), TRAILER_END]);
}

export class InstallerUnavailableError extends Error {}

type FetchLike = (url: string, init?: { redirect?: 'follow'; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export class DesktopInstallerSource {
  private cached: { at: number; bytes: Buffer } | null = null;
  private inflight: Promise<Buffer> | null = null;

  constructor(
    private readonly url: () => string = () => process.env.DESKTOP_ASSISTANT_DOWNLOAD_URL || DEFAULT_INSTALLER_URL,
    private readonly fetcher: FetchLike = (url, init) => fetch(url, init),
    private readonly now: () => number = Date.now,
  ) {}

  async get(): Promise<Buffer> {
    if (this.cached && this.now() - this.cached.at < INSTALLER_CACHE_MS) return this.cached.bytes;
    // Nhiều người bấm cùng lúc dùng chung một lần tải.
    this.inflight ??= this.download().finally(() => {
      this.inflight = null;
    });
    try {
      return await this.inflight;
    } catch (error) {
      // Nơi phát hành lỗi tạm thời: còn bản cũ thì dùng tạm, tốt hơn là không cài được.
      if (this.cached) return this.cached.bytes;
      throw error;
    }
  }

  private async download(): Promise<Buffer> {
    const target = this.url();
    if (!target.startsWith('https://')) throw new InstallerUnavailableError('Địa chỉ file cài đặt phải là https.');
    let response;
    try {
      response = await this.fetcher(target, { redirect: 'follow', signal: AbortSignal.timeout(60_000) });
    } catch {
      throw new InstallerUnavailableError('Không tải được file cài đặt từ nơi phát hành.');
    }
    if (!response.ok) throw new InstallerUnavailableError(`Nơi phát hành trả về ${response.status}; có thể chưa phát hành bản trợ lý.`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 1024 || bytes.length > MAX_INSTALLER_BYTES) throw new InstallerUnavailableError('File cài đặt có kích thước bất thường.');
    // Phải là chương trình Windows (PE: "MZ"); chặn trang lỗi HTML lọt vào bộ nhớ đệm.
    if (bytes[0] !== 0x4d || bytes[1] !== 0x5a) throw new InstallerUnavailableError('File cài đặt không phải chương trình Windows.');
    this.cached = { at: this.now(), bytes };
    return bytes;
  }
}

export const DEFAULT_LATEST_URL = 'https://github.com/SVN-Investment-Technology-JSC/enterprise-platform/releases/download/desktop-assistant-latest/latest.json';

export interface LatestRelease {
  readonly version: string;
  readonly sha256: string;
  readonly size?: number;
  readonly publishedAt?: string;
}

/** `latest.json` của bản phát hành (mục 5e), giữ trong bộ nhớ 10 phút; chỉ nhận đúng dạng mong đợi. */
export class DesktopLatestSource {
  private cached: { at: number; value: LatestRelease } | null = null;

  constructor(
    private readonly url: () => string = () => process.env.DESKTOP_ASSISTANT_LATEST_URL || DEFAULT_LATEST_URL,
    private readonly fetcher: (url: string, init?: { redirect?: 'follow'; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }> = (url, init) => fetch(url, init),
    private readonly now: () => number = Date.now,
  ) {}

  async get(): Promise<LatestRelease> {
    if (this.cached && this.now() - this.cached.at < INSTALLER_CACHE_MS) return this.cached.value;
    try {
      const target = this.url();
      if (!target.startsWith('https://')) throw new InstallerUnavailableError('Địa chỉ bản phát hành phải là https.');
      const response = await this.fetcher(target, { redirect: 'follow', signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new InstallerUnavailableError(`Nơi phát hành trả về ${response.status}.`);
      const body = (await response.json()) as Record<string, unknown>;
      const version = typeof body['version'] === 'string' ? body['version'].trim() : '';
      const sha256 = typeof body['sha256'] === 'string' ? body['sha256'].trim().toLowerCase() : '';
      if (!/^\d+\.\d+\.\d+$/.test(version) || !/^[0-9a-f]{64}$/.test(sha256)) throw new InstallerUnavailableError('latest.json không đúng dạng.');
      const value: LatestRelease = {
        version,
        sha256,
        ...(typeof body['size'] === 'number' ? { size: body['size'] } : {}),
        ...(typeof body['publishedAt'] === 'string' ? { publishedAt: body['publishedAt'] } : {}),
      };
      this.cached = { at: this.now(), value };
      return value;
    } catch (error) {
      if (this.cached) return this.cached.value;
      throw error instanceof InstallerUnavailableError ? error : new InstallerUnavailableError('Không đọc được thông tin bản mới.');
    }
  }
}
