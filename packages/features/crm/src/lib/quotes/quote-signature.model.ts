import {
  QUOTE_SIGNATURE_LIMITS,
  type QuoteSignature,
  type SaveQuoteSignature,
} from '@enterprise-platform/contracts-crm';

/** Logic thuần của khối "Chữ ký báo giá": nhập dạng chữ, dựng yêu cầu gửi server. */

export interface SignatureState {
  readonly name: string;
  readonly title: string;
  readonly phone: string;
  readonly email: string;
  /** Các dòng tự do, mỗi dòng một dòng in (ô nhiều dòng). */
  readonly lines: string;
}

export const EMPTY_SIGNATURE_STATE: SignatureState = { name: '', title: '', phone: '', email: '', lines: '' };

export const signatureStateOf = (signature: QuoteSignature | null | undefined): SignatureState =>
  signature
    ? { name: signature.name, title: signature.title, phone: signature.phone, email: signature.email, lines: signature.lines.join('\n') }
    : EMPTY_SIGNATURE_STATE;

const linesOf = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

export const isSignatureStateEmpty = (state: SignatureState): boolean =>
  !state.name.trim() && !state.title.trim() && !state.phone.trim() && !state.email.trim() && !linesOf(state.lines).length;

/** Giống nhau sau khi bỏ khoảng trắng hai đầu và dòng trống. */
export const sameSignature = (left: SignatureState, right: SignatureState): boolean =>
  JSON.stringify([left.name.trim(), left.title.trim(), left.phone.trim(), left.email.trim(), linesOf(left.lines)]) ===
  JSON.stringify([right.name.trim(), right.title.trim(), right.phone.trim(), right.email.trim(), linesOf(right.lines)]);

/** Chữ ký gửi server (`null`: chữ ký trống); lỗi nhập trả câu tiếng Việt. */
export function buildSignature(state: SignatureState): { ok: true; signature: SaveQuoteSignature | null } | { ok: false; error: string } {
  const limits = QUOTE_SIGNATURE_LIMITS;
  const checks: [string, string, number][] = [
    ['Họ tên', state.name.trim(), limits.name],
    ['Chức danh', state.title.trim(), limits.title],
    ['Điện thoại', state.phone.trim(), limits.phone],
    ['Email', state.email.trim(), limits.email],
  ];
  for (const [label, value, max] of checks) {
    if (value.length > max) return { ok: false, error: `${label} của chữ ký tối đa ${max} ký tự.` };
  }
  const lines = linesOf(state.lines);
  if (lines.length > limits.lines) return { ok: false, error: `Chữ ký chỉ có tối đa ${limits.lines} dòng tự do.` };
  if (lines.some((line) => line.length > limits.line)) return { ok: false, error: `Mỗi dòng tự do của chữ ký tối đa ${limits.line} ký tự.` };
  if (isSignatureStateEmpty(state)) return { ok: true, signature: null };
  return { ok: true, signature: { name: state.name.trim(), title: state.title.trim(), phone: state.phone.trim(), email: state.email.trim(), lines } };
}

/** Một dòng tóm tắt khi thu gọn. */
export function signatureSummary(state: SignatureState): string {
  const parts = [state.name.trim(), state.title.trim(), state.phone.trim()].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Chưa có chữ ký';
}

/** Chữ ký dựng sẵn cho xem trước báo giá chưa lưu. */
export function previewSignature(state: SignatureState | undefined): QuoteSignature | null {
  if (!state) return null;
  const built = buildSignature(state);
  if (!built.ok || !built.signature) return null;
  const { name, title, phone, email, lines } = built.signature;
  return { name: name ?? '', title: title ?? '', phone: phone ?? '', email: email ?? '', lines: lines ?? [] };
}
