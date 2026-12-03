/**
 * Nguồn file cài đặt trợ lý (.exe) cho "cài tự động": web đưa người dùng một đường dẫn tải về MÀ TÊN FILE đã mang sẵn mã liên kết
 * của họ, nên chạy file là máy tự cài và tự liên kết, không phải gõ hay bấm gì thêm. Máy chủ lấy file từ nơi phát hành (mặc định
 * GitHub Releases), giữ bản trong bộ nhớ vài phút để 50 người cài cùng lúc không đập vào nơi phát hành.
 */

export const DEFAULT_INSTALLER_URL = 'https://github.com/SVN-Investment-Technology-JSC/enterprise-platform/releases/download/desktop-assistant-latest/erp-assistant.exe';
/** Không nhận file quá lớn: trợ lý chỉ vài MB, quá xa con số đó là cấu hình sai hoặc bị thay thế. */
export const MAX_INSTALLER_BYTES = 80 * 1024 * 1024;
export const INSTALLER_CACHE_MS = 10 * 60_000;
/** Tên file tải về: chứa mã liên kết để app đọc ra ở lần chạy đầu. Mã chỉ gồm A-Z a-z 0-9 _ - nên an toàn làm tên file. */
export const installerFileName = (code: string): string => `SVN-ERP-Assistant-${code}.exe`;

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
