/**
 * Kho tệp riêng theo công ty, áp dụng cho MỌI phân hệ (chat, quy trình, CRM, nhân sự…): khoá `tenants/<id>/…` của công ty
 * có khai trong `S3_TENANT_STORES` được đọc ghi ở kho đó thay vì kho chung của nền tảng.
 *
 * `S3_TENANT_STORES` là JSON: {"<tenantId>": {"internalEndpoint","publicEndpoint","bucket","accessKeyId","secretAccessKey","region"?}}
 * Giá trị cũng nhận dạng base64 của JSON đó, để không bị hỏng dấu ngoặc khi đi qua tệp .env của máy chủ.
 *
 * Cấu hình sai thì báo lỗi ngay, không lặng lẽ quay về kho chung: công ty khai kho riêng chính vì không muốn tệp nằm ở đó.
 */
export interface TenantStoreConfig {
  readonly internalEndpoint: string;
  readonly publicEndpoint: string;
  readonly region?: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

const REQUIRED = ['internalEndpoint', 'publicEndpoint', 'bucket', 'accessKeyId', 'secretAccessKey'] as const;
const TENANT_KEY = /^tenants\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/i;

export function tenantStoresFromEnv(raw = process.env['S3_TENANT_STORES']): ReadonlyMap<string, TenantStoreConfig> {
  const stores = new Map<string, TenantStoreConfig>();
  if (!raw?.trim()) return stores;
  let parsed: unknown;
  const text = raw.trim();
  try {
    parsed = JSON.parse(text.startsWith('{') ? text : Buffer.from(text, 'base64').toString('utf8'));
  } catch {
    // Không kèm lỗi gốc: thông báo của JSON.parse trích lại đoạn đầu vào, có thể lộ khoá kho.
    throw new Error('S3_TENANT_STORES không phải JSON hợp lệ.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('S3_TENANT_STORES phải là object theo tenantId.');
  for (const [tenantId, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!TENANT_KEY.test(`tenants/${tenantId}`)) throw new Error(`S3_TENANT_STORES: "${tenantId}" không phải tenantId.`);
    const entry = (value ?? {}) as Record<string, unknown>;
    const missing = REQUIRED.filter((field) => typeof entry[field] !== 'string' || !(entry[field] as string).trim());
    if (missing.length > 0) throw new Error(`S3_TENANT_STORES: tenant ${tenantId} thiếu ${missing.join(', ')}.`);
    stores.set(tenantId.toLowerCase(), entry as unknown as TenantStoreConfig);
  }
  return stores;
}

/** tenantId của một khoá tệp `tenants/<id>/…`; khoá không thuộc công ty nào thì `undefined`. */
export function tenantIdOfKey(key: string): string | undefined {
  return TENANT_KEY.exec(key)?.[1]?.toLowerCase();
}
