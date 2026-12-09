import { copyImage } from './context-menu-actions';
import { toast } from '../sonner';

jest.mock('../sonner', () => ({ toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }) }));

const originalFetch = globalThis.fetch;
const written: Array<Record<string, Blob | Promise<Blob>>> = [];

beforeEach(() => {
  written.length = 0;
  (globalThis as { ClipboardItem?: unknown }).ClipboardItem = class {
    constructor(readonly items: Record<string, Blob | Promise<Blob>>) {
      written.push(items);
    }
  };
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      write: jest.fn(async (items: Array<{ items: Record<string, Promise<Blob>> }>) => {
        await Promise.all(Object.values(items[0].items));
      }),
    },
  });
  jest.clearAllMocks();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function imageAt(src: string): HTMLImageElement {
  const image = document.createElement('img');
  Object.defineProperty(image, 'currentSrc', { value: src });
  return image;
}

describe('copyImage', () => {
  it('ảnh PNG ở kho tệp khác tên miền: tải bằng fetch (CORS) rồi chép, không vẽ canvas', async () => {
    const png = new Blob(['x'], { type: 'image/png' });
    globalThis.fetch = jest.fn(async () => ({ ok: true, blob: async () => png })) as unknown as typeof fetch;

    await copyImage(imageAt('https://minio.example.com/bucket/a.png?sig=1'));

    expect(globalThis.fetch).toHaveBeenCalledWith('https://minio.example.com/bucket/a.png?sig=1', { mode: 'cors', credentials: 'omit' });
    expect(await written[0]['image/png']).toBe(png);
    expect(toast.success).toHaveBeenCalledWith('Đã sao chép ảnh');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('không tải được và không vẽ được ảnh: báo lỗi hướng dẫn dùng Lưu ảnh', async () => {
    globalThis.fetch = jest.fn(async () => {
      throw new TypeError('network');
    }) as unknown as typeof fetch;

    await copyImage(imageAt('https://minio.example.com/bucket/a.png'));

    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Lưu ảnh'));
  });
});
