import { QUOTE_SIGNATURE_LIMITS } from '@enterprise-platform/contracts-crm';

/**
 * Chữ ký báo giá của người lập: MỘT ô văn bản nhiều dòng. Logic thuần: kiểm nhập, dựng giá trị gửi server.
 */

const linesOf = (text: string): string[] => text.split(/\r?\n/).map((line) => line.trim());

const compact = (text: string): string =>
  linesOf(text)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

export const isSignatureEmpty = (text: string): boolean => !text.trim();

/** Giống nhau sau khi bỏ khoảng trắng đầu cuối mỗi dòng và dòng trống thừa. */
export const sameSignature = (left: string, right: string): boolean => compact(left) === compact(right);

/** Giá trị gửi server (`null`: trống); lỗi nhập trả câu tiếng Việt. */
export function buildSignature(text: string): { ok: true; signature: string | null } | { ok: false; error: string } {
  const value = compact(text);
  if (!value) return { ok: true, signature: null };
  if (value.length > QUOTE_SIGNATURE_LIMITS.chars) return { ok: false, error: `Chữ ký tối đa ${QUOTE_SIGNATURE_LIMITS.chars} ký tự.` };
  if (value.split('\n').length > QUOTE_SIGNATURE_LIMITS.lines) return { ok: false, error: `Chữ ký tối đa ${QUOTE_SIGNATURE_LIMITS.lines} dòng.` };
  return { ok: true, signature: value };
}

/** Dòng đầu của nội dung (tóm tắt khi thu gọn). */
export const signatureSummary = (text: string): string => compact(text).split('\n')[0] ?? '';

/** Giá trị dựng sẵn cho xem trước báo giá chưa lưu. */
export function previewSignature(text: string | undefined): string | null {
  if (text === undefined) return null;
  const built = buildSignature(text);
  return built.ok ? built.signature : null;
}
