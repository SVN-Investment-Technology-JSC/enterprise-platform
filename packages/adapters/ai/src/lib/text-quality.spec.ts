import { looksScanned, textQuality } from './text-quality.js';

const sentence = (marked: number, plain: number) => 'ê'.repeat(marked) + 'e'.repeat(plain);

describe('textQuality, looksScanned (BE-09)', () => {
  it('tính tỷ lệ chữ có dấu trên chữ cái, bỏ số và dấu câu', () => {
    const quality = textQuality('Hợp đồng 123, số 45!');
    expect(quality.letters).toBe(9);
    expect(quality.vietnameseRatio).toBeCloseTo(4 / 9);
  });

  it('văn bản hợp đồng thường không phải scan', () => {
    expect(looksScanned(textQuality(sentence(270, 730)), undefined)).toBe(false);
  });

  it('dưới ngưỡng 10% chữ có dấu là scan, từ 10% trở lên thì không', () => {
    expect(looksScanned(textQuality(sentence(99, 901)), undefined)).toBe(true);
    expect(looksScanned(textQuality(sentence(100, 900)), undefined)).toBe(false);
    expect(looksScanned(textQuality(sentence(0, 1000)), undefined)).toBe(true);
  });

  it('quá ít chữ, hoặc PDF quá ít chữ mỗi trang, là scan', () => {
    expect(looksScanned(textQuality(sentence(50, 100)), undefined)).toBe(true);
    expect(looksScanned(textQuality(sentence(300, 700)), 11)).toBe(true);
    expect(looksScanned(textQuality(sentence(300, 700)), 5)).toBe(false);
  });
});
