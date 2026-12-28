import { compressChatImage, fitWithin, hasTransparency, isAnimatedImage, renameForType } from './chat-image-compress';

function bytes(...parts: (string | number[])[]): Uint8Array<ArrayBuffer> {
  const out: number[] = [];
  for (const part of parts) {
    if (typeof part === 'string') for (const char of part) out.push(char.charCodeAt(0));
    else out.push(...part);
  }
  return new Uint8Array(out);
}

/** Khúc PNG: 4 byte độ dài (big-endian) + loại + dữ liệu + 4 byte CRC (không kiểm). */
function pngChunk(type: string, length: number): (string | number[])[] {
  return [[0, 0, (length >> 8) & 0xff, length & 0xff], type, new Array<number>(length).fill(0), [0, 0, 0, 0]];
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe('nén ảnh chat', () => {
  it('thu cạnh dài về 2048, giữ tỉ lệ, không phóng to ảnh nhỏ', () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 2048, height: 1536 });
    expect(fitWithin(3000, 4000)).toEqual({ width: 1536, height: 2048 });
    expect(fitWithin(1200, 800)).toEqual({ width: 1200, height: 800 });
    expect(fitWithin(10000, 3)).toEqual({ width: 2048, height: 1 });
  });

  it('nhận ra WebP động và PNG động (APNG), ảnh tĩnh thì không', () => {
    const webp = (flags: number) => bytes('RIFF', [0, 0, 0, 0], 'WEBP', 'VP8X', [10, 0, 0, 0], [flags]);
    expect(isAnimatedImage(webp(0x02), 'image/webp')).toBe(true);
    expect(isAnimatedImage(webp(0x10), 'image/webp')).toBe(false);
    expect(isAnimatedImage(bytes('RIFF', [0, 0, 0, 0], 'WEBP', 'VP8 ', [0, 0, 0, 0, 0]), 'image/webp')).toBe(false);

    const apng = bytes(PNG_SIGNATURE, ...pngChunk('IHDR', 13), ...pngChunk('acTL', 8), ...pngChunk('IDAT', 4));
    const still = bytes(PNG_SIGNATURE, ...pngChunk('IHDR', 13), ...pngChunk('IDAT', 4), ...pngChunk('acTL', 8));
    expect(isAnimatedImage(apng, 'image/png')).toBe(true);
    expect(isAnimatedImage(still, 'image/png')).toBe(false);
    expect(isAnimatedImage(apng, 'image/jpeg')).toBe(false);
  });

  it('dò điểm ảnh trong suốt', () => {
    expect(hasTransparency(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]))).toBe(false);
    expect(hasTransparency(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 254]))).toBe(true);
  });

  it('đổi đuôi tệp theo định dạng sau khi nén', () => {
    expect(renameForType('IMG_0001.PNG', 'image/jpeg')).toBe('IMG_0001.jpg');
    expect(renameForType('chup man hinh.webp', 'image/png')).toBe('chup man hinh.png');
    expect(renameForType('anh', 'image/jpeg')).toBe('anh.jpg');
    expect(renameForType('.png', 'image/jpeg')).toBe('anh.jpg');
  });

  it('không đụng tới GIF, SVG, tệp không phải ảnh, tệp rỗng và WebP động', async () => {
    const cases = [
      new File([new Uint8Array(500_000)], 'dong.gif', { type: 'image/gif' }),
      new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' }),
      new File([new Uint8Array(500_000)], 'bao-cao.pdf', { type: 'application/pdf' }),
      new File([], 'rong.jpg', { type: 'image/jpeg' }),
      new File([new Uint8Array(1000)], 'nho.jpg', { type: 'image/jpeg' }),
      new File([bytes('RIFF', [0, 0, 0, 0], 'WEBP', 'VP8X', [10, 0, 0, 0], [0x02]), new Uint8Array(400_000)], 'dong.webp', { type: 'image/webp' }),
    ];
    for (const file of cases) expect(await compressChatImage(file)).toBe(file);
  });
});
