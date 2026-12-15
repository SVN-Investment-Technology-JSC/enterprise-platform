import {
  formatMaterialCode,
  materialCodeParts,
  nextMaterialCodeNumber,
  type MaterialCodeGroup,
  type MaterialCodeParts,
} from '@enterprise-platform/contracts-inventory';
import type { InventoryStore } from './inventory-store.port.js';
import { INVENTORY_SETTINGS_DEFAULTS, normalizeInventorySetting } from './inventory-settings.js';

/** Năm và tháng theo giờ Việt Nam, để mã `{NAM}`, `{THANG}` đổi đúng lúc nửa đêm của tenant. */
function localYearMonth(now: Date): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: 'numeric' }).formatToParts(
    now,
  );
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return { year: pick('year') || now.getFullYear(), month: pick('month') || now.getMonth() + 1 };
}

/**
 * Cấp mã tự động cho mặt hàng theo quy tắc ở Cài đặt > Đánh số mã.
 *
 * Số kế tiếp là số lớn nhất trong các mã đã có cùng phần đầu và cuối, cộng một (mã gõ tay không khớp mẫu bị bỏ qua,
 * mã gõ tay khớp mẫu được tính để dãy không quay lại). Một đối tượng giữ bộ đếm trong bộ nhớ nên nhập hàng loạt hàng
 * nghìn dòng chỉ đọc danh sách mã một lần; hai người tạo cùng lúc có thể cùng chọn một số, khi đó ràng buộc UNIQUE của
 * DB chặn người sau và nơi gọi gọi `reset()` rồi xin số mới.
 */
export class MaterialCodeAllocator {
  private readonly cursors = new Map<string, { parts: MaterialCodeParts; next: number }>();

  constructor(
    private readonly store: InventoryStore,
    private readonly tenantId: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Mã dự kiến mà không giữ chỗ (cho màn xem trước). */
  async peek(group: MaterialCodeGroup): Promise<string> {
    const cursor = await this.cursor(group);
    return formatMaterialCode(cursor.parts, cursor.next);
  }

  /** Cấp mã kế tiếp của nhóm và tăng bộ đếm. */
  async next(group: MaterialCodeGroup): Promise<string> {
    const cursor = await this.cursor(group);
    const code = formatMaterialCode(cursor.parts, cursor.next);
    cursor.next += 1;
    return code;
  }

  /** Bỏ bộ đếm đã nhớ để lần sau đọc lại các mã đang có (sau khi bị trùng mã do người khác vừa tạo). */
  reset(): void {
    this.cursors.clear();
  }

  private async cursor(group: MaterialCodeGroup): Promise<{ parts: MaterialCodeParts; next: number }> {
    const { year, month } = localYearMonth(this.now());
    const stored = await this.store.settings.get(this.tenantId, 'numbering.material');
    const rule = normalizeInventorySetting('numbering.material', stored?.value ?? INVENTORY_SETTINGS_DEFAULTS['numbering.material']);
    const template = group === 'SERVICE' ? rule.service.template : rule.goods.template;
    const parts = materialCodeParts(template, { year, month });
    const key = `${parts.prefix}|${parts.suffix}|${parts.width}`;
    const cached = this.cursors.get(key);
    if (cached) return cached;
    const existing = await this.store.material.codesMatching(this.tenantId, parts.prefix, parts.suffix);
    const created = { parts, next: nextMaterialCodeNumber(parts, existing) };
    this.cursors.set(key, created);
    return created;
  }
}
