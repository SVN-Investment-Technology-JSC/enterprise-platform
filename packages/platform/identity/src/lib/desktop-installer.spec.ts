import { DesktopInstallerSource, DesktopLatestSource, InstallerUnavailableError, INSTALLER_CACHE_MS, INSTALLER_FILE_NAME, withLinkCode } from './desktop-installer.js';

const exe = (size = 4096) => {
  const bytes = Buffer.alloc(size);
  bytes[0] = 0x4d;
  bytes[1] = 0x5a;
  return bytes;
};
const okResponse = (bytes: Buffer) => ({ ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer });

describe('DesktopInstallerSource', () => {
  it('tên file cố định; mã liên kết gắn ở cuối nội dung, không sửa bản gốc, mã sai dạng bị từ chối', () => {
    expect(INSTALLER_FILE_NAME).toBe('SVN-ERP-Assistant.exe');
    const original = Buffer.from('MZ-binary');
    const code = 'A'.repeat(43);
    const out = withLinkCode(original, code);
    expect(out.subarray(0, original.length).equals(original)).toBe(true);
    expect(out.subarray(original.length).toString('latin1')).toBe(`\0SVNERP-LINK:${code}:END\0`);
    expect(original.toString()).toBe('MZ-binary');
    expect(() => withLinkCode(original, 'ngan')).toThrow(InstallerUnavailableError);
    expect(() => withLinkCode(original, `${'A'.repeat(30)}\0x`)).toThrow(InstallerUnavailableError);
  });

  it('tải một lần, dùng bộ nhớ đệm, hết hạn đệm thì tải lại; nhiều người cùng lúc dùng chung một lần tải', async () => {
    let now = 0;
    const fetcher = jest.fn().mockResolvedValue(okResponse(exe()));
    const source = new DesktopInstallerSource(() => 'https://example.test/a.exe', fetcher, () => now);
    const [a, b] = await Promise.all([source.get(), source.get()]);
    expect(a.equals(b)).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await source.get();
    expect(fetcher).toHaveBeenCalledTimes(1);
    now = INSTALLER_CACHE_MS + 1;
    await source.get();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('nơi phát hành lỗi tạm thời thì dùng bản cũ trong đệm; chưa có bản nào thì báo chưa sẵn sàng', async () => {
    let now = 0;
    const fetcher = jest.fn().mockResolvedValueOnce(okResponse(exe())).mockResolvedValue({ ok: false, status: 502, arrayBuffer: async () => new ArrayBuffer(0) });
    const source = new DesktopInstallerSource(() => 'https://example.test/a.exe', fetcher, () => now);
    await source.get();
    now = INSTALLER_CACHE_MS + 1;
    expect((await source.get()).length).toBe(4096);

    const empty = new DesktopInstallerSource(() => 'https://example.test/a.exe', jest.fn().mockResolvedValue({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }));
    await expect(empty.get()).rejects.toBeInstanceOf(InstallerUnavailableError);
  });

  it('từ chối địa chỉ không phải https, trang HTML, file quá nhỏ', async () => {
    await expect(new DesktopInstallerSource(() => 'http://example.test/a.exe', jest.fn()).get()).rejects.toBeInstanceOf(InstallerUnavailableError);
    const html = Buffer.from('<html>'.repeat(500));
    await expect(new DesktopInstallerSource(() => 'https://example.test/a.exe', jest.fn().mockResolvedValue(okResponse(html))).get()).rejects.toBeInstanceOf(InstallerUnavailableError);
    await expect(new DesktopInstallerSource(() => 'https://example.test/a.exe', jest.fn().mockResolvedValue(okResponse(exe(10)))).get()).rejects.toBeInstanceOf(InstallerUnavailableError);
  });
});

describe('DesktopLatestSource', () => {
  const sha = 'a'.repeat(64);
  it('đọc latest.json đúng dạng, giữ 10 phút, nơi phát hành lỗi thì dùng bản cũ; dạng sai thì từ chối', async () => {
    let now = 0;
    const fetcher = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ version: '0.4.0', sha256: sha.toUpperCase(), size: 4_000_000 }) });
    const source = new DesktopLatestSource(() => 'https://example.test/latest.json', fetcher, () => now);
    expect(await source.get()).toEqual({ version: '0.4.0', sha256: sha, size: 4_000_000 });
    await source.get();
    expect(fetcher).toHaveBeenCalledTimes(1);
    now = INSTALLER_CACHE_MS + 1;
    fetcher.mockResolvedValueOnce({ ok: false, status: 502, json: async () => ({}) });
    expect((await source.get()).version).toBe('0.4.0');
    const bad = new DesktopLatestSource(() => 'https://example.test/latest.json', jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ version: 'v1', sha256: 'x' }) }));
    await expect(bad.get()).rejects.toBeInstanceOf(InstallerUnavailableError);
  });
});
