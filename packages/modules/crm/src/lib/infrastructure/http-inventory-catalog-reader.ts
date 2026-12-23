import type { CrmWarehouseOption } from '@enterprise-platform/contracts-crm';
import type {
  CatalogFingerprint,
  CatalogMaterial,
  CatalogMaterialStock,
  CatalogPage,
  CatalogReader,
  CatalogSyncReader,
} from '../application/pricing-store.port.js';
import { CrmError } from '../domain/crm.error.js';

/** Kho không trả lời: không đoán giá vốn hay tồn. */
export const inventoryUnavailable = () =>
  new CrmError('INVENTORY_UNAVAILABLE', 'Không kết nối được Kho để lấy danh mục mặt hàng. Vui lòng thử lại sau.', 503);

/** Hàng tồn kho và dịch vụ; không truyền `kind` thì Kho chỉ trả STOCK (giữ hành vi cũ cho Quy trình). */
const ALL_KINDS = 'STOCK,SERVICE';
/** Số id tối đa một lần hỏi, để URL không quá dài. */
const IDS_PER_REQUEST = 100;

/** Dịch vụ thêm vào danh mục Kho (hình dạng `EnsureServicesRequest` của contracts-inventory; chép, không đổi). */
export interface CatalogServiceInput {
  readonly code: string;
  readonly name: string;
  readonly unit: string;
  readonly description?: string;
}

interface WireStock {
  warehouseId?: unknown;
  warehouseCode?: unknown;
  available?: unknown;
}

interface WireMaterial {
  id?: unknown;
  code?: unknown;
  name?: unknown;
  unit?: unknown;
  kind?: unknown;
  category?: unknown;
  avgCost?: unknown;
  totalAvailable?: unknown;
  availableByWarehouse?: unknown;
  warrantyMonths?: unknown;
  salePrice?: unknown;
  vatRate?: unknown;
  tradeCategory?: unknown;
  isActive?: unknown;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
const number = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

function toMaterial(row: WireMaterial): CatalogMaterial | null {
  const id = text(row.id);
  const code = text(row.code);
  if (!id || !code) return null;
  const stocks = Array.isArray(row.availableByWarehouse)
    ? (row.availableByWarehouse as WireStock[])
        .map((stock): CatalogMaterialStock | null => {
          const warehouseId = text(stock?.warehouseId);
          const available = number(stock?.available);
          return warehouseId && available !== null
            ? { warehouseId, warehouseCode: text(stock?.warehouseCode) ?? '', available }
            : null;
        })
        .filter((stock): stock is CatalogMaterialStock => stock !== null)
    : null;
  return {
    id: id.toLowerCase(),
    code,
    name: text(row.name) ?? code,
    unit: text(row.unit),
    kind: text(row.kind),
    category: text(row.category),
    avgCost: number(row.avgCost),
    totalAvailable: number(row.totalAvailable),
    availableByWarehouse: stocks,
    warrantyMonths: number(row.warrantyMonths),
    salePrice: number(row.salePrice),
    vatRate: number(row.vatRate),
    tradeCategory: text(row.tradeCategory),
    ...(typeof row.isActive === 'boolean' ? { isActive: row.isActive } : {}),
  };
}

/**
 * Danh mục mặt hàng của Kho qua `GET {INVENTORY_API_URL}/v1/internal/materials`
 * (header `x-service-token`, `x-tenant-id`), không đọc schema của Kho. Lỗi mạng,
 * token, 5xx đều thành 503 `INVENTORY_UNAVAILABLE`.
 */
export class HttpInventoryCatalogReader implements CatalogReader, CatalogSyncReader {
  constructor(
    private readonly baseUrl: string = process.env['INVENTORY_API_URL'] ?? 'http://localhost:3336/api/inventory',
    private readonly token: () => string | undefined = () => process.env['INTERNAL_SERVICE_TOKEN'],
  ) {}

  async materials(tenantId: string, ids: readonly string[]): Promise<ReadonlyMap<string, CatalogMaterial>> {
    const unique = [...new Set(ids.map((id) => id.toLowerCase()))];
    const result = new Map<string, CatalogMaterial>();
    for (let index = 0; index < unique.length; index += IDS_PER_REQUEST) {
      const chunk = unique.slice(index, index + IDS_PER_REQUEST);
      for (const material of await this.fetch(tenantId, { ids: chunk.join(','), kind: ALL_KINDS })) {
        result.set(material.id, material);
      }
    }
    return result;
  }

  /** `GET /v1/internal/materials?codes=`: khớp đúng mã, cả mặt hàng ngừng dùng; khoá kết quả là mã in hoa. */
  async materialsByCode(tenantId: string, codes: readonly string[]): Promise<ReadonlyMap<string, CatalogMaterial>> {
    const unique = [...new Set(codes.map((code) => code.trim()).filter(Boolean))];
    const result = new Map<string, CatalogMaterial>();
    for (let index = 0; index < unique.length; index += IDS_PER_REQUEST) {
      const chunk = unique.slice(index, index + IDS_PER_REQUEST);
      for (const material of await this.fetch(tenantId, { codes: chunk.join(','), kind: ALL_KINDS })) {
        result.set(material.code.toUpperCase(), material);
      }
    }
    return result;
  }

  search(
    tenantId: string,
    query: string,
    limit: number,
    options: { readonly cursor?: string; readonly kinds?: readonly string[]; readonly tradeCategory?: string } = {},
  ): Promise<CatalogMaterial[]> {
    return this.fetch(tenantId, {
      search: query.trim(),
      kind: options.kinds?.length ? options.kinds.join(',') : ALL_KINDS,
      limit: String(limit),
      cursor: options.cursor ?? '',
      tradeCategory: options.tradeCategory ?? '',
    });
  }

  /** Dấu vân tay danh mục (`GET /v1/internal/materials/fingerprint?kind=`), tính cả mặt hàng ngừng dùng. */
  async catalogFingerprint(tenantId: string, kinds: readonly string[]): Promise<CatalogFingerprint> {
    const body = await this.get<{ count?: unknown; fingerprint?: unknown }>(tenantId, '/v1/internal/materials/fingerprint', {
      kind: kinds.length ? kinds.join(',') : ALL_KINDS,
    });
    const count = number(body?.count);
    const fingerprint = text(body?.fingerprint);
    if (count === null || fingerprint === null) throw inventoryUnavailable();
    return { count, fingerprint };
  }

  /** Một trang danh mục theo mã (`cursor` là mã cuối trang trước); `includeInactive` lấy cả mặt hàng ngừng dùng. */
  async catalogPage(
    tenantId: string,
    query: { readonly kinds: readonly string[]; readonly cursor: string | null; readonly limit: number; readonly includeInactive: boolean },
  ): Promise<CatalogPage> {
    const body = await this.get<{ materials?: unknown; nextCursor?: unknown }>(tenantId, '/v1/internal/materials', {
      kind: query.kinds.length ? query.kinds.join(',') : ALL_KINDS,
      limit: String(query.limit),
      cursor: query.cursor ?? '',
      includeInactive: query.includeInactive ? 'true' : '',
    });
    if (!Array.isArray(body?.materials)) throw inventoryUnavailable();
    return {
      materials: (body.materials as WireMaterial[])
        .map(toMaterial)
        .filter((material): material is CatalogMaterial => material !== null),
      nextCursor: typeof body.nextCursor === 'string' && body.nextCursor ? body.nextCursor : null,
    };
  }

  /** `GET /v1/internal/material-trade-categories?kind=`. */
  async tradeCategories(tenantId: string, kinds: readonly string[]): Promise<string[]> {
    const body = await this.get<{ categories?: unknown }>(tenantId, '/v1/internal/material-trade-categories', {
      kind: kinds.length ? kinds.join(',') : ALL_KINDS,
    });
    if (!Array.isArray(body?.categories)) throw inventoryUnavailable();
    return body.categories.map(text).filter((name): name is string => name !== null);
  }

  /** Danh sách kho (T4-19) qua `GET /v1/internal/warehouses?search=&codes=`. */
  async warehouses(tenantId: string, query: { readonly search?: string; readonly codes?: readonly string[] }): Promise<CrmWarehouseOption[]> {
    const body = await this.get<{ warehouses?: unknown }>(tenantId, '/v1/internal/warehouses', {
      search: query.search?.trim() ?? '',
      codes: (query.codes ?? []).join(','),
    });
    if (!Array.isArray(body?.warehouses)) throw inventoryUnavailable();
    return (body.warehouses as { id?: unknown; code?: unknown; name?: unknown; isActive?: unknown }[])
      .map((row): CrmWarehouseOption | null => {
        const id = text(row?.id);
        const code = text(row?.code);
        return id && code ? { id, code, name: text(row?.name) ?? code, isActive: row?.isActive !== false } : null;
      })
      .filter((row): row is CrmWarehouseOption => row !== null);
  }

  /**
   * Thêm dịch vụ vào danh mục Kho (`POST /v1/internal/services`); mã đã có thì Kho giữ nguyên. Kho từ chối dữ liệu (400)
   * thì ném `CrmError` kèm lý do của Kho.
   */
  async ensureServices(tenantId: string, request: { readonly services: readonly CatalogServiceInput[]; readonly createdBy: string }): Promise<void> {
    const response = await this.request(tenantId, '/v1/internal/services', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    });
    if (response.ok) return;
    if (response.status !== 400) throw inventoryUnavailable();
    const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
    throw new CrmError('INVENTORY_REJECTED', text(body?.message) ?? 'Kho không nhận dịch vụ mới.', 400);
  }

  private async fetch(tenantId: string, params: Record<string, string>): Promise<CatalogMaterial[]> {
    const body = await this.get<{ materials?: unknown }>(tenantId, '/v1/internal/materials', params);
    if (!Array.isArray(body?.materials)) throw inventoryUnavailable();
    return (body.materials as WireMaterial[]).map(toMaterial).filter((material): material is CatalogMaterial => material !== null);
  }

  private async get<T>(tenantId: string, path: string, params: Record<string, string>): Promise<T> {
    const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value !== ''));
    const response = await this.request(tenantId, `${path}?${query}`);
    if (!response.ok) throw inventoryUnavailable();
    try {
      return (await response.json()) as T;
    } catch {
      throw inventoryUnavailable();
    }
  }

  private async request(tenantId: string, pathAndQuery: string, init: RequestInit = {}): Promise<Response> {
    const token = this.token();
    if (!token) throw inventoryUnavailable();
    try {
      return await fetch(`${this.baseUrl.replace(/\/$/, '')}${pathAndQuery}`, {
        ...init,
        headers: { ...init.headers, 'x-tenant-id': tenantId, 'x-service-token': token },
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw inventoryUnavailable();
    }
  }
}
