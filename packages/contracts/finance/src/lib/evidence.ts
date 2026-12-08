import type {
  AssistantExtractDocument,
  AssistantExtractField,
  AssistantExtractFieldType,
  AssistantExtractResponse,
  AssistantExtractValue,
} from '@enterprise-platform/contracts-assistant';
import { FINANCE_ASSISTANT_EXTRACTS } from './assistant-extracts.js';
import { FINANCE_MAX_AMOUNT, roundMoney } from './contracts-finance.js';

/** Kết quả đọc chứng từ của Trợ lý, cho màn hình Tài chính dùng mà không cần phụ thuộc thẳng contracts-assistant. */
export type FinanceExtractResponse = AssistantExtractResponse;
export type FinanceExtractDocument = AssistantExtractDocument;
export type FinanceExtractValue = AssistantExtractValue;

/**
 * Đổi chữ Trợ lý chép từ chứng từ ra số tiền, ngày, mã số thuế và tính độ tin cậy. Trợ lý chỉ chép như in; mọi phép đổi và
 * so ở đây là mã, nên kết quả đúng tuyệt đối hoặc là null. Dùng chung cho form phiếu chi và màn duyệt.
 */

const CURRENCY = /đồng|vnđ|vnd|đ|₫/giu;
const SPACES = /\s/gu;

const occurrences = (text: string, part: string) => text.split(part).length - 1;

/** `1.234.567`: nhóm đầu 1–3 chữ số, các nhóm sau đủ 3 chữ số. */
function thousandsGrouped(text: string, separator: string): boolean {
  const [first, ...rest] = text.split(separator);
  return /^\d{1,3}$/.test(first) && rest.length > 0 && rest.every((group) => /^\d{3}$/.test(group));
}

/**
 * Số tiền viết kiểu Việt Nam hoặc kiểu quốc tế, trả null khi không chắc. Có cả `.` và `,` thì dấu đứng sau cùng là dấu
 * thập phân. Chỉ một loại dấu: các nhóm sau dấu đủ 3 chữ số là phân cách nghìn; riêng một dấu duy nhất theo sau 1–2 chữ số
 * là dấu thập phân. Khoảng trắng chỉ nhận làm dấu nghìn (`1 080 000`). Âm, ngoặc, chữ, quá 2 chữ số lẻ hay vượt
 * `FINANCE_MAX_AMOUNT` đều là null.
 */
export function parseVnMoney(text: string): number | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.normalize('NFC').replace(CURRENCY, '').replace(SPACES, ' ').trim();
  // Khoảng trắng (kể cả NBSP) chỉ được làm dấu nghìn của cả số: `1 080 000`. Hai số đứng cạnh nhau không được ghép lại.
  if (trimmed.includes(' ') && !/^\d{1,3}( \d{3})+$/.test(trimmed)) return null;
  const raw = trimmed.replace(/ /g, '');
  if (!/^\d[\d.,]*$/.test(raw) || !/\d$/.test(raw)) return null;

  let whole = raw;
  let fraction = '';
  const hasDot = raw.includes('.');
  const hasComma = raw.includes(',');
  if (hasDot && hasComma) {
    const decimal = raw.lastIndexOf('.') > raw.lastIndexOf(',') ? '.' : ',';
    const thousands = decimal === '.' ? ',' : '.';
    if (occurrences(raw, decimal) !== 1) return null;
    [whole, fraction] = raw.split(decimal);
    if (!thousandsGrouped(whole, thousands)) return null;
    whole = whole.split(thousands).join('');
  } else if (hasDot || hasComma) {
    const separator = hasDot ? '.' : ',';
    const groups = raw.split(separator);
    if (groups.length === 2 && groups[1].length <= 2) [whole, fraction] = groups;
    else if (thousandsGrouped(raw, separator)) whole = groups.join('');
    else return null;
  }
  if (!/^\d+$/.test(whole) || !/^\d{0,2}$/.test(fraction)) return null;

  const amount = Number(fraction ? `${whole}.${fraction}` : whole);
  if (!Number.isFinite(amount) || amount > FINANCE_MAX_AMOUNT) return null;
  return roundMoney(amount);
}

function isoDate(year: string, month: string, day: string): string | null {
  const y = Number(year.length === 2 ? `20${year}` : year);
  const m = Number(month);
  const d = Number(day);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (m < 1 || m > 12 || d < 1 || date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Ngày trên chứng từ ra `YYYY-MM-DD`. Nhận `dd/mm/yyyy`, `dd-mm-yyyy`, `dd.mm.yyyy`, `yyyy-mm-dd` và
 * `ngày d tháng m năm yyyy` (có hoặc không dấu, kể cả chữ tiếng Anh trong ngoặc của hoá đơn điện tử). Năm 2 chữ số là 20yy.
 * Không bao giờ hiểu theo kiểu mm/dd; ngày không có thật là null.
 */
export function parseVnDate(text: string): string | null {
  if (typeof text !== 'string') return null;
  const plain = text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+\d{1,2}:\d{2}(:\d{2})?$/, '')
    .replace(/\.$/, '');
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(plain);
  if (match) return isoDate(match[1], match[2], match[3]);
  match = /^(?:ngay )?(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})$/.exec(plain);
  if (match) return isoDate(match[4], match[3], match[1]);
  match = /^ngay ?(\d{1,2}) ?thang ?(\d{1,2}) ?nam ?(\d{4}|\d{2})$/.exec(plain);
  if (match) return isoDate(match[3], match[2], match[1]);
  return null;
}

/** Mã số thuế: bỏ khoảng trắng và dấu chấm; chỉ nhận 10 số, 10 số kèm `-` và 3 số (chi nhánh), hoặc 12 số. */
export function normalizeTaxCode(text: string): string | null {
  if (typeof text !== 'string') return null;
  const code = text.replace(/[\s.]/gu, '');
  return /^(\d{10}(-\d{3})?|\d{12})$/.test(code) ? code : null;
}

/** Số hoá đơn để so: viết hoa, bỏ khoảng trắng và số 0 ở đầu (`0000123` = `123`), giống cách tìm phiếu trùng hoá đơn. */
export function normalizeInvoiceNo(text: string): string {
  return typeof text === 'string' ? text.trim().toUpperCase().replace(SPACES, '').replace(/^0+/, '') : '';
}

/** Thuế suất `8`, `8%`, `10 %`, `5,5%`; `KCT`, `KKKNT` hay chữ khác là null. Nằm trong 0–100. */
export function parsePercent(text: string): number | null {
  if (typeof text !== 'string') return null;
  const match = /^(\d{1,3}(?:[.,]\d{1,2})?)%?$/.exec(text.replace(SPACES, ''));
  if (!match) return null;
  const rate = Number(match[1].replace(',', '.'));
  return rate >= 0 && rate <= 100 ? rate : null;
}

/** Hai số tiền coi là bằng nhau khi chênh dưới 1 đồng (do làm tròn). */
export function sameMoney(a: number, b: number): boolean {
  return Math.abs(roundMoney(a) - roundMoney(b)) < 1;
}

export type FinanceExtractConfidence = 'high' | 'medium' | 'low';

function convertible(text: string, type: AssistantExtractFieldType): boolean {
  switch (type) {
    case 'money':
      return parseVnMoney(text) !== null;
    case 'date':
      return parseVnDate(text) !== null;
    case 'percent':
      return parsePercent(text) !== null;
    case 'taxcode':
      return normalizeTaxCode(text) !== null;
    case 'code':
      return /[\p{L}\p{N}]/u.test(text);
    case 'text':
      return text.trim() !== '';
    default:
      return false;
  }
}

/**
 * Độ tin cậy của một ô do mã tính. `high`: đọc từ XML, hoặc từ lớp chữ của PDF, có nguyên văn trên trang và đổi kiểu được.
 * `medium`: đọc từ ảnh, nằm trong câu trích của chính mô hình và đổi kiểu được; đây không phải bằng chứng độc lập nên
 * người dùng phải kiểm. Còn lại (kể cả giá trị sai khung) là `low`.
 */
export function financeExtractConfidence(value: AssistantExtractValue, type: AssistantExtractFieldType): FinanceExtractConfidence {
  if (!value || typeof value.text !== 'string' || !value.text.trim()) return 'low';
  if (value.source === 'xml') return 'high';
  if (value.found !== true || !convertible(value.text, type)) return 'low';
  if (value.source === 'text') return 'high';
  return value.source === 'image' ? 'medium' : 'low';
}

const MONEY_PARTS = ['amountBeforeTax', 'vatAmount', 'totalPayment'] as const;

/**
 * Độ tin cậy của mọi ô đã khai trong một chứng từ (ô lạ bị bỏ). Đọc được đủ tiền hàng, tiền thuế và tổng thanh toán mà
 * tiền hàng + thuế khác tổng thì cả ba ô tiền xuống `low`: ít nhất một số đã chép sai.
 */
export function financeDocumentConfidence(
  document: AssistantExtractDocument,
  fields: Readonly<Record<string, AssistantExtractField>> = FINANCE_ASSISTANT_EXTRACTS.invoice.fields,
): Record<string, FinanceExtractConfidence> {
  const values: Readonly<Record<string, AssistantExtractValue>> =
    document && typeof document.fields === 'object' && document.fields !== null ? document.fields : {};
  const levels: Record<string, FinanceExtractConfidence> = {};
  for (const [name, value] of Object.entries(values))
    if (Object.hasOwn(fields, name)) levels[name] = financeExtractConfidence(value, fields[name].type);

  const [before, vat, total] = MONEY_PARTS.map((name) =>
    Object.hasOwn(fields, name) && typeof values[name]?.text === 'string' ? parseVnMoney(values[name].text) : null,
  );
  if (before !== null && vat !== null && total !== null && !sameMoney(before + vat, total))
    for (const name of MONEY_PARTS) levels[name] = 'low';
  return levels;
}
