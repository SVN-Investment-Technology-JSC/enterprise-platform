import { isQuoteFreeMaterialId } from '@enterprise-platform/contracts-crm';
import type { CatalogReader } from './pricing-store.port.js';

/** Một mặt hàng đã chắc chắn không còn trong Kho. `codeInKho`: mã vẫn còn nhưng là bản ghi khác. */
export interface MissingMaterial {
  readonly codeInKho: boolean;
}

interface Entry {
  readonly at: number;
  /** `undefined`: còn ở Kho. */
  readonly missing?: MissingMaterial;
}

/** Cache ngắn: đủ để một lần mở đơn (nhiều lần đọc liên tiếp) chỉ hỏi Kho một lần. */
const TTL_MS = 30_000;
/** Kho không trả lời: không hỏi lại ngay (mỗi lần mở đơn khỏi chờ hết thời gian). */
const BACKOFF_MS = 10_000;
/** Chờ Kho tối đa bấy nhiêu; quá thì coi là không biết. */
const TIMEOUT_MS = 3_000;
const MAX_ENTRIES = 5_000;

/**
 * Kiểm vật tư của dòng đơn, dòng hợp đồng còn trong Kho không, qua `CatalogReader` (API nội bộ của Kho; Bán hàng
 * không đọc DB Kho). Hỏi theo lô cho cả đơn, cache ngắn theo tenant và id.
 *
 * Chỉ báo "không còn" khi Kho trả lời được mà không có id đó. Lỗi mạng, quá hạn, Kho lỗi: trả rỗng (không biết) và
 * không đánh dấu sai. Mặt hàng ngừng dùng vẫn còn trong Kho nên không bị đánh dấu.
 */
export class MaterialPresence {
  private readonly cache = new Map<string, Entry>();
  private readonly backoffUntil = new Map<string, number>();

  constructor(
    private readonly catalog: Pick<CatalogReader, 'materials' | 'materialsByCode'>,
    private readonly now: () => number = () => Date.now(),
    private readonly ttlMs = TTL_MS,
    private readonly timeoutMs = TIMEOUT_MS,
  ) {}

  /** Mặt hàng (theo id) không còn trong Kho, kèm việc mã có còn không. Không biết thì vắng. */
  async missing(
    tenantId: string,
    materials: readonly { readonly materialId: string; readonly materialCode: string }[],
  ): Promise<ReadonlyMap<string, MissingMaterial>> {
    const result = new Map<string, MissingMaterial>();
    const codeOf = new Map<string, string>();
    // Dòng tự do của báo giá chưa bao giờ có ở Kho: không hỏi Kho, không đánh dấu "không còn".
    for (const material of materials) if (!isQuoteFreeMaterialId(material.materialId)) codeOf.set(material.materialId.toLowerCase(), material.materialCode);
    const unknown: string[] = [];
    const now = this.now();
    for (const id of codeOf.keys()) {
      const entry = this.cache.get(this.key(tenantId, id));
      if (entry && now - entry.at < this.ttlMs) {
        if (entry.missing) result.set(id, entry.missing);
      } else {
        unknown.push(id);
      }
    }
    if (!unknown.length || (this.backoffUntil.get(tenantId) ?? 0) > now) return result;

    const known = await this.guarded(tenantId, () => this.catalog.materials(tenantId, unknown));
    if (!known) return result;
    const gone = unknown.filter((id) => !known.has(id));
    for (const id of unknown) {
      if (known.has(id)) this.remember(tenantId, id, { at: now });
    }
    // Mã còn ở Kho hay không: chỉ để chọn lời nhắc; không hỏi được thì coi như mã không còn.
    let byCode: ReadonlyMap<string, unknown> | undefined;
    if (gone.length && this.catalog.materialsByCode) {
      const codes = [...new Set(gone.map((id) => codeOf.get(id) as string))];
      byCode = await this.guarded(tenantId, () => (this.catalog.materialsByCode as NonNullable<CatalogReader['materialsByCode']>)(tenantId, codes), false);
    }
    for (const id of gone) {
      const missing: MissingMaterial = { codeInKho: byCode?.has((codeOf.get(id) as string).toUpperCase()) ?? false };
      this.remember(tenantId, id, { at: now, missing });
      result.set(id, missing);
    }
    return result;
  }

  private async guarded<T>(tenantId: string, work: () => Promise<T>, backoff = true): Promise<T | undefined> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        work(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), this.timeoutMs);
        }),
      ]);
    } catch {
      if (backoff) this.backoffUntil.set(tenantId, this.now() + BACKOFF_MS);
      return undefined;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private remember(tenantId: string, id: string, entry: Entry): void {
    if (this.cache.size >= MAX_ENTRIES) this.cache.clear();
    this.cache.set(this.key(tenantId, id), entry);
  }

  private key(tenantId: string, id: string): string {
    return `${tenantId}|${id}`;
  }
}

/** Gắn cờ vào các dòng; dòng còn hoặc không biết thì giữ nguyên (không thêm trường). */
export function flagMissingMaterials<T extends { readonly materialId: string }>(
  lines: readonly T[],
  missing: ReadonlyMap<string, MissingMaterial>,
): T[] {
  if (!missing.size) return [...lines];
  return lines.map((line) => {
    const gone = missing.get(line.materialId.toLowerCase());
    return gone ? { ...line, materialMissing: true, ...(gone.codeInKho ? { materialCodeInKho: true } : {}) } : line;
  });
}
