import { BadRequestException } from '@nestjs/common';

export interface CorrectionPunch {
  readonly kind: 'IN' | 'OUT';
  /** Thời điểm ISO. */
  readonly at: string;
}

/**
 * Đọc mốc giờ giải trình công do client gửi (HÀM THUẦN, trừ `now` để kiểm tra không ở tương lai).
 * Mỗi đơn chỉ khai báo ĐÚNG MỘT mốc: giờ vào (IN) hoặc giờ ra (OUT), hợp lệ và không ở tương lai. Không gửi gì thì trả mảng rỗng
 * (đơn cũ khai báo theo phiên không còn được tạo mới).
 */
export function parseCorrectionPunches(
  value: unknown,
  now: number = Date.now(),
): CorrectionPunch[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length !== 1)
    throw new BadRequestException(
      'Mỗi đơn giải trình chỉ khai báo một giờ vào hoặc một giờ ra',
    );
  const [item] = value;
  const kind = (item as { kind?: unknown })?.kind;
  const at = (item as { at?: unknown })?.at;
  if (kind !== 'IN' && kind !== 'OUT')
    throw new BadRequestException('Mốc giờ phải chọn là giờ vào hoặc giờ ra');
  const ms = typeof at === 'string' ? Date.parse(at) : NaN;
  if (!Number.isFinite(ms) || ms > now)
    throw new BadRequestException('Giờ vào/ra không hợp lệ hoặc ở tương lai');
  return [{ kind, at: new Date(ms).toISOString() }];
}

/** Phần tử của `corrected_sessions` là mốc giờ (đơn theo từng mốc) hay cặp phiên (đơn cũ). */
export function isPunchList(value: unknown): value is CorrectionPunch[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((x) => x && typeof x === 'object' && 'kind' in x && 'at' in x)
  );
}

/**
 * Đơn giải trình cũ (nhập từ 1Office hoặc tạo trước khi có `corrected_sessions` theo mốc) chỉ lưu MỘT trong hai cột
 * `new_check_in_at` / `new_check_out_at` và để trống `corrected_sessions`. Đổi thành mốc giờ để duyệt như đơn mới.
 * Đủ cả hai cột thì không phải đơn một mốc (duyệt theo phiên vào-ra như trước) nên trả mảng rỗng.
 */
export function legacySinglePunches(row: {
  readonly new_check_in_at?: unknown;
  readonly new_check_out_at?: unknown;
}): CorrectionPunch[] {
  const toIso = (value: unknown): string | null => {
    if (value === null || value === undefined || value === '') return null;
    const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  };
  const inAt = toIso(row.new_check_in_at);
  const outAt = toIso(row.new_check_out_at);
  if (inAt && !outAt) return [{ kind: 'IN', at: inAt }];
  if (outAt && !inAt) return [{ kind: 'OUT', at: outAt }];
  return [];
}
