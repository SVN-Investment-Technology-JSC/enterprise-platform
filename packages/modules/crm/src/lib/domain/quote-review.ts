import {
  QUOTE_LINES_MAX,
  QUOTE_FREE_LINE_NAME_MAX,
  partsTotal,
  invalidSheetAmount,
  quoteSheetLine,
  type QuoteChangesRequest,
  type QuoteSheetRow,
  type QuoteSheetDecision,
  type QuoteVersion,
  type QuoteNoteRequest,
  type NewQuoteReview,
} from '@enterprise-platform/contracts-crm';
import { CrmValidationError, CrmConflictError, CrmForbiddenError } from './crm.error.js';
import { requiredText } from './fields.js';

function invalid(message: string): never {
  throw new CrmValidationError('QUOTE_REVIEW_INVALID', message);
}

export function reviewNote(input: QuoteNoteRequest, author: string, sales: boolean, manager: boolean): NewQuoteReview {
  const signal = input?.signal;
  if (signal === 'ADVICE' ? !manager : !sales || !['ACTIVE', 'LIKELY', 'HELP', 'ANSWERED'].includes(signal)) {
    throw new CrmForbiddenError('Bạn không có quyền gửi nội dung này.');
  }
  const nextAt = input.nextAt;
  if (
    nextAt !== null &&
    (typeof nextAt !== 'string' || !Number.isFinite(Date.parse(nextAt)) || !/^\d{4}-\d\d-\d\dT/.test(nextAt))
  ) {
    invalid('Thời gian hẹn không hợp lệ.');
  }
  const reduction = input.reduction ?? null;
  if (reduction !== null && (signal !== 'ADVICE' || !Number.isFinite(reduction) || reduction <= 0 || reduction >= 100)) {
    invalid('Tỷ lệ giảm phải lớn hơn 0 và nhỏ hơn 100%.');
  }
  return {
    author,
    signal,
    text: requiredText(input.text, 1500, 'nội dung'),
    nextAt: nextAt && new Date(nextAt).toISOString(),
    reduction,
  };
}

function sheetRow(raw: QuoteSheetRow): QuoteSheetRow {
  const { material, labor, quantity, code, amount } = raw;
  if (code !== undefined && (typeof code !== 'string' || code.trim().length > 100)) invalid('Mã vật tư không hợp lệ.');
  if (amount != null && (!Number.isFinite(amount) || amount < 0 || amount > Number.MAX_SAFE_INTEGER))
    invalid('Thành tiền không hợp lệ.');
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1e9 || Number(quantity.toFixed(3)) !== quantity)
    invalid('Số lượng phải dương và có tối đa 3 chữ số thập phân.');
  for (const price of [material, labor]) {
    if (price !== null && (!Number.isFinite(price) || price < 0 || price > 1e13 || Number(price.toFixed(2)) !== price))
      invalid('Giá không hợp lệ. Kiểm tra lại phần vật tư và nhân công.');
  }
  return {
    quantity,
    material,
    labor,
    ...(code !== undefined ? { code: code.trim() } : {}),
    ...(amount !== undefined ? { amount } : {}),
    name: requiredText(raw.name, QUOTE_FREE_LINE_NAME_MAX, 'tên hàng'),
    unit: requiredText(raw.unit, 50, 'đơn vị tính'),
    origin: raw.origin ? requiredText(raw.origin, 200, 'xuất xứ') : '',
  };
}

/** Chỉ tin giá trị gốc đọc từ server. Dòng vắng trong tệp không đồng nghĩa khách muốn xoá. */
export function reviewRows(input: QuoteChangesRequest, version: QuoteVersion) {
  if (
    !['INITIAL', 'FEEDBACK', 'EDIT'].includes(input?.source) ||
    version.status !== (input.source === 'FEEDBACK' ? 'SENT' : 'DRAFT') ||
    (input.source === 'INITIAL' && version.lines.length)
  ) {
    throw new CrmConflictError('QUOTE_REVIEW_STATUS', 'Chọn bản đã gửi để đối chiếu hoặc nháp trống để nhập lần đầu.');
  }
  if (!Array.isArray(input.rows) || !input.rows.length || input.rows.length > 2 * QUOTE_LINES_MAX)
    invalid('Danh sách thay đổi trống hoặc vượt giới hạn.');
  const byId = new Map(version.lines.map((line) => [line.id, line]));
  const seen = new Set<string>();
  let count = version.lines.length;
  const rows = input.rows.map((raw) => {
    if (!raw || typeof raw !== 'object') invalid('Dòng không hợp lệ.');
    const { lineId, quantity, price, add, remove } = raw;
    if (![quantity, price, add, remove].every((v) => typeof v === 'boolean')) invalid('Cần xác nhận thao tác từng dòng.');
    const line = lineId === null ? null : byId.get(lineId);
    if (line === undefined || (line && seen.has(line.id))) invalid('Dòng gốc bị trùng hoặc không thuộc báo giá này.');
    if (line) seen.add(line.id);
    const incoming = raw.incoming === null ? null : sheetRow(raw.incoming ?? invalid('Thiếu dòng cần đối chiếu.'));
    if (
      (!line && !incoming) ||
      (add && line) ||
      (remove && incoming) ||
      ((quantity || price) && (!line || !incoming)) ||
      (input.source === 'EDIT' && (!incoming || !line || (!quantity && !price))) ||
      (input.source === 'INITIAL' && !add)
    )
      invalid('Thao tác không phù hợp với dòng đã chọn.');
    if (incoming && (add || price) && ((incoming.material === null && incoming.labor === null) || partsTotal(incoming) > 1e13))
      invalid('Nhập đơn giá trước khi áp dụng. Để lại dòng chưa có giá để xử lý sau.');
    if (line && incoming && (price || quantity) && line.unit.trim().toLowerCase() !== incoming.unit.toLowerCase())
      invalid('Đơn vị tính khác nhau. Vui lòng kiểm tra lại trước khi ghép.');
    count += Number(add) - Number(remove);
    const original = line ? quoteSheetLine(version, line) : null;
    if (raw.acceptCode !== undefined && typeof raw.acceptCode !== 'boolean') invalid('Xác nhận mã không hợp lệ.');
    if (raw.acceptCode && (input.source !== 'FEEDBACK' || !line || !incoming?.code || incoming.unit.toLowerCase() !== line.unit.trim().toLowerCase()))
      invalid('Chỉ nhận mã vật tư trên dòng phản hồi đã ghép cùng đơn vị tính.');
    if (input.source !== 'EDIT' && invalidSheetAmount(incoming, original) && input.confirmAmounts !== true)
      invalid('Có thành tiền trống hoặc không khớp. Vui lòng xác nhận tính lại theo số lượng và đơn giá.');
    const checked: QuoteSheetDecision = {
      lineId, quantity, price, add, remove, incoming,
      ...(raw.acceptCode ? { acceptCode: true } : {}),
      ...(raw.keyChanged === true ? { keyChanged: true } : {}),
    };
    return { ...checked, original };
  });
  if (count < 1 || count > QUOTE_LINES_MAX) invalid(`Báo giá cần từ 1 đến ${QUOTE_LINES_MAX} dòng.`);
  return rows;
}
