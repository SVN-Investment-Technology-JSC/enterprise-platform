/** Chữ cái tiếng Việt có dấu (chữ thường, dạng NFC), kể cả `đ`. */
const VIETNAMESE_MARKED = new Set(
  'àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ',
);

export interface TextQuality {
  /** Số chữ cái (mọi bảng chữ). */
  readonly letters: number;
  /** Tỷ lệ chữ cái tiếng Việt có dấu trên tổng chữ cái, 0..1. */
  readonly vietnameseRatio: number;
}

export interface ScanThresholds {
  readonly minLetters: number;
  readonly minLettersPerPdfPage: number;
  readonly minVietnameseRatio: number;
}

export const DEFAULT_SCAN_THRESHOLDS: ScanThresholds = {
  minLetters: 200,
  minLettersPerPdfPage: 100,
  minVietnameseRatio: 0.1,
};

export function textQuality(text: string): TextQuality {
  let letters = 0;
  let marked = 0;
  for (const char of text.normalize('NFC').toLowerCase()) {
    if (!/\p{L}/u.test(char)) continue;
    letters += 1;
    if (VIETNAMESE_MARKED.has(char)) marked += 1;
  }
  return { letters, vietnameseRatio: letters === 0 ? 0 : marked / letters };
}

/**
 * Văn bản trông như lấy từ bản scan: quá ít chữ, lớp OCR mất dấu (hợp đồng tiếng Việt thường có 27–29% chữ có dấu, lớp
 * OCR hỏng gần 0%), hoặc PDF có quá ít chữ mỗi trang.
 */
export function looksScanned(quality: TextQuality, pages: number | undefined, thresholds: ScanThresholds = DEFAULT_SCAN_THRESHOLDS): boolean {
  if (quality.letters < thresholds.minLetters) return true;
  if (quality.vietnameseRatio < thresholds.minVietnameseRatio) return true;
  if (pages !== undefined && pages > 0 && quality.letters / pages < thresholds.minLettersPerPdfPage) return true;
  return false;
}
