import { DesktopInstallerSource, InstallerUnavailableError, INSTALLER_CACHE_MS, installerFileName } from './desktop-installer.js';

const exe = (size = 4096) => {
  const bytes = Buffer.alloc(size);
  bytes[0] = 0x4d;
  bytes[1] = 0x5a;
  return bytes;
};
const okResponse = (bytes: Buffer) => ({ ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer });

describe('DesktopInstallerSource', () => {
  it('tên file mang mã liên kết', () => {
    expect(installerFileName('abc_DEF-123')).toBe('SVN-ERP-Assistant-abc_DEF-123.exe');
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
