import {
  COSTING_METHODS,
  DEFAULT_NUMBERING_SETTINGS,
  DEFAULT_SERVICE_UNITS,
  DEFAULT_TRACKING_BY_CATEGORY,
  INVENTORY_APPROVAL_GROUPS,
  INVENTORY_NOTIFICATION_KEYS,
  INVENTORY_SETTINGS_KEYS,
  PURCHASE_APPROVAL_DEFAULTS,
  PURCHASE_APPROVAL_MODES,
  PURCHASE_RULES_DEFAULTS,
  isMaterialTrackingMode,
  materialCodeTemplateError,
  normalizeMaterialCodeTemplate,
  SUPPLIER_CATALOG_MAX_ITEMS,
  SUPPLIER_INPUT_MODES,
  SUPPLIER_NAME_MAX_LENGTH,
  type CostingMethod,
  type InventoryApprovalGroup,
  type InventoryApproverKey,
  type InventoryApproverRoute,
  type InventoryApprovalMode,
  type InventoryCatalogSettings,
  type InventoryDocumentApprovalSettings,
  type InventoryNotificationRecipientsSettings,
  type InventoryNotificationRoute,
  type InventorySettings,
  type InventorySettingsKey,
  type MaterialCategory,
  type MaterialTrackingMode,
  type PurchaseApprovalSettings,
  type SupplierInputMode,
  type TrackingDefaultsByCategory,
} from '@enterprise-platform/contracts-inventory';
import { normalizeLevelNames } from '../domain/storage-location-policy.js';
import { normalizeSupplierKey } from '../domain/supplier-catalog.js';

/**
 * Mặc định BẬT giá và bảo hành.
 *
 * Hai trường này được thêm theo yêu cầu 21/8, nên mặc định phải nhìn thấy —
 * tenant nào không dùng thì tự tắt. Để mặc định tắt thì người dùng nhập giá vào
 * rồi không thấy nó đâu, và tưởng hệ thống mất dữ liệu.
 *
 * `enabledStatuses` rỗng nghĩa là "dùng hết mọi trạng thái", không phải "không
 * trạng thái nào" — xem `statusOn` ở AssetCatalogEditor.
 */
const DEFAULT_CATALOG: InventoryCatalogSettings = {
  enabledAttributes: [],
  enabledStatuses: [],
  // Không có giá trị dựng sẵn: mỗi đơn vị gọi tên các trạng thái sử dụng một
  // khác, đoán hộ họ thì ô chọn mở ra toàn thứ không dùng tới.
  usageStates: [],
  types: [],
  priceFieldsEnabled: true,
  warrantyFieldsEnabled: true,
};

/**
 * Đơn vị tính dựng sẵn cho tenant mới.
 *
 * Chỉ là dữ liệu mặc định, không phải enum: admin thêm/xoá được, nên đừng để
 * chỗ nào trong code so sánh cứng với các giá trị này.
 */
const DEFAULT_UNITS = [
  'Cái',
  'Chiếc',
  'Bộ',
  'Mét',
  'Kg',
  'Lít',
  'Đôi',
  'Hộp',
  'Thùng',
  'Cuộn',
] as const;

/**
 * Giá trị dùng khi bảng chưa có dòng cho khoá đó.
 *
 * Nhờ có mặc định trong code, tenant mới không cần dữ liệu seed, và đổi mặc
 * định ở bản sau cũng không cần migration dữ liệu.
 */
export const INVENTORY_SETTINGS_DEFAULTS: InventorySettings = {
  // Rỗng nghĩa là "dùng thẻ defaultEnabled của catalog", xem resolveDashboardCards.
  'dashboard.cards': { cardIds: [] },
  'catalog.material': DEFAULT_CATALOG,
  'catalog.asset': DEFAULT_CATALOG,
  'catalog.unit': { units: DEFAULT_UNITS, serviceUnits: [...DEFAULT_SERVICE_UNITS] },
  // Mỗi nhóm một quy tắc đánh mã; người dùng vẫn được gõ mã tay.
  'numbering.material': DEFAULT_NUMBERING_SETTINGS,
  // Phân loại không có giá trị dựng sẵn: mỗi đơn vị phân loại hàng hóa theo một trục khác nhau.
  // Cách sử dụng dựng sẵn bốn mục của bản đầu để trang Hàng hóa dùng được ngay; admin thêm bớt tuỳ ý.
  'catalog.trade': {
    goodsCategories: [],
    serviceCategories: [],
    usageModes: ['Chỉ bán', 'Có thể bán và quà tặng', 'Chỉ tặng', 'Đi kèm combo', 'Chỉ dùng nội bộ'],
  },
  // Danh mục nhà cung cấp không có giá trị dựng sẵn: mỗi tenant có nhà cung cấp riêng.
  'catalog.supplier': { suppliers: [] },
  // Chỉ chọn từ danh mục, nhưng chỉ có hiệu lực khi danh mục không rỗng (xem buildSupplierPolicy).
  'supplier.input': { mode: 'CATALOG_ONLY' },
  // Q5: mặc định không tự duyệt, giống Tài chính.
  'documents.approval': { allowSelfApproval: false, mode: 'FIXED_APPROVER', overrides: {}, approvers: {} },
  // Không qua duyệt: gửi đơn mua là Đã duyệt ngay.
  'purchase.approval': PURCHASE_APPROVAL_DEFAULTS,
  // Đề xuất vật tư không qua duyệt: vào thẳng Chờ xử lý (giữ hành vi cũ).
  'proposal.approval': PURCHASE_APPROVAL_DEFAULTS,
  // Cho phép mua trước, đề xuất sau.
  'purchase.rules': PURCHASE_RULES_DEFAULTS,
  // D4: bình quân gia quyền tức thời. FIFO làm ở P2.
  'costing.method': { method: 'MOVING_AVERAGE' },
  // Không có cấp dựng sẵn: vị trí nhập thành một chuỗi cho tới khi tenant khai tên cấp (giao diện gợi ý mẫu Khu vực,
  // Dãy, Kệ, Tầng, Ô chứa để chọn nhanh).
  'warehouse.location.levels': { levels: [] },
  'tracking.defaultByCategory': DEFAULT_TRACKING_BY_CATEGORY,
  // Chưa chọn ai: thông báo của Kho không gửi tới ai (không rơi về người có quyền ghi).
  'notifications.recipients': { routes: {} },
};

export function isInventorySettingsKey(value: string): value is InventorySettingsKey {
  return (INVENTORY_SETTINGS_KEYS as readonly string[]).includes(value);
}

/** Trần số thẻ dashboard, chặn một payload hỏng làm phình màn hình. */
const MAX_DASHBOARD_CARDS = 12;

function normalizeStringList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (trimmed) seen.add(trimmed);
    if (seen.size >= max) break;
  }
  return [...seen];
}

/**
 * Danh mục nhà cung cấp: cắt khoảng trắng, bỏ mục rỗng, quá dài, và mục trùng khóa so sánh (khác hoa thường,
 * dấu, dấu câu), giữ mục đứng trước. Trùng theo khóa chứ không theo chữ, vì hai mục "Công ty A" và "CÔNG TY A"
 * trong danh mục sẽ làm việc nhận diện tên chuẩn mơ hồ.
 */
function normalizeSupplierList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const name = entry.trim().replace(/\s+/g, ' ');
    if (!name || name.length > SUPPLIER_NAME_MAX_LENGTH) continue;
    const key = normalizeSupplierKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(name);
    if (result.length >= SUPPLIER_CATALOG_MAX_ITEMS) break;
  }
  return result;
}

function normalizeCatalog(value: unknown): InventoryCatalogSettings {
  const raw = (value ?? {}) as Partial<InventoryCatalogSettings>;
  return {
    enabledAttributes: normalizeStringList(raw.enabledAttributes, 64),
    enabledStatuses: normalizeStringList(raw.enabledStatuses, 64),
    usageStates: normalizeStringList(raw.usageStates, 64),
    types: normalizeStringList(raw.types, 64),
    // Thiếu trường trong payload thì giữ mặc định BẬT, không rơi về tắt: một
    // client cũ gửi thiếu trường sẽ vô tình ẩn mất cột của cả tenant.
    priceFieldsEnabled: raw.priceFieldsEnabled !== false,
    warrantyFieldsEnabled: raw.warrantyFieldsEnabled !== false,
  };
}

const TRACKING_CATEGORIES: readonly MaterialCategory[] = ['SPARE_PART', 'CONSUMABLE', 'TOOL', 'ROTABLE'];

/** Mỗi nhóm một cách theo dõi hợp lệ; nhóm thiếu hoặc giá trị lạ rơi về mặc định của nhóm đó. */
function normalizeTrackingDefaults(value: unknown): TrackingDefaultsByCategory {
  const raw = (value ?? {}) as Partial<Record<MaterialCategory, unknown>>;
  const next = {} as Record<MaterialCategory, MaterialTrackingMode>;
  for (const category of TRACKING_CATEGORIES) {
    const candidate = raw[category];
    next[category] = isMaterialTrackingMode(candidate)
      ? candidate
      : DEFAULT_TRACKING_BY_CATEGORY[category];
  }
  return next;
}

/**
 * Một hàm chuẩn hoá cho mỗi khoá.
 *
 * Cố ý dùng bảng thay vì `switch`: TypeScript không thu hẹp được tham số kiểu
 * `K` bên trong `switch`, nên bản `switch` phải ép kiểu ở mọi nhánh — mà ép kiểu
 * chính là thứ khiến một khoá khai báo sai hình dạng lọt qua biên dịch. Tra bảng
 * theo `K` thì trình biên dịch tự khớp đúng kiểu trả về.
 */
const NORMALIZERS: {
  [K in InventorySettingsKey]: (value: unknown) => InventorySettings[K];
} = {
  'dashboard.cards': (value) => ({
    cardIds: normalizeStringList(
      (value as { cardIds?: unknown } | null)?.cardIds,
      MAX_DASHBOARD_CARDS,
    ),
  }),
  'catalog.material': normalizeCatalog,
  'catalog.asset': normalizeCatalog,
  'catalog.unit': (value) => {
    const units = normalizeStringList((value as { units?: unknown } | null)?.units, 64);
    // Danh mục rỗng sẽ khoá mất form tạo vật tư — không chọn được đơn vị nào thì
    // không lưu được gì. Rơi về mặc định thay vì tự khoá cả module.
    // Dịch vụ cũng vậy: bản lưu từ trước chưa có `serviceUnits` thì dùng đơn vị dựng sẵn của dịch vụ.
    const serviceUnits = normalizeStringList((value as { serviceUnits?: unknown } | null)?.serviceUnits, 64);
    return {
      units: units.length > 0 ? units : [...DEFAULT_UNITS],
      serviceUnits: serviceUnits.length > 0 ? serviceUnits : [...DEFAULT_SERVICE_UNITS],
    };
  },
  // Quy tắc không hợp lệ (hoặc thiếu) rơi về mặc định của nhóm, để việc tạo mã không bị chặn.
  'numbering.material': (value) => {
    const raw = (value ?? {}) as { goods?: { template?: unknown }; service?: { template?: unknown } };
    const pick = (entry: { template?: unknown } | undefined, fallback: string) => {
      const template = typeof entry?.template === 'string' ? normalizeMaterialCodeTemplate(entry.template) : '';
      return { template: template && !materialCodeTemplateError(template) ? template : fallback };
    };
    return {
      goods: pick(raw.goods, DEFAULT_NUMBERING_SETTINGS.goods.template),
      service: pick(raw.service, DEFAULT_NUMBERING_SETTINGS.service.template),
    };
  },
  'catalog.trade': (value) => {
    const raw = (value ?? {}) as Partial<Record<keyof InventorySettings['catalog.trade'], unknown>>;
    return {
      goodsCategories: normalizeStringList(raw.goodsCategories, 64),
      serviceCategories: normalizeStringList(raw.serviceCategories, 64),
      usageModes: normalizeStringList(raw.usageModes, 64),
    };
  },
  'catalog.supplier': (value) => ({
    suppliers: normalizeSupplierList((value as { suppliers?: unknown } | null)?.suppliers),
  }),
  // Giá trị lạ rơi về mặc định CATALOG_ONLY.
  'supplier.input': (value) => {
    const mode = (value as { mode?: unknown } | null)?.mode;
    return {
      mode: (SUPPLIER_INPUT_MODES as readonly unknown[]).includes(mode)
        ? (mode as SupplierInputMode)
        : 'CATALOG_ONLY',
    };
  },
  // Chỉ `true` thật mới bật; payload thiếu hay hỏng rơi về chặn tự duyệt.
  // Chỉ `NOT_APPLICABLE` thật mới bỏ bước duyệt (mặc định hoặc riêng từng nhóm); payload thiếu hay lạ rơi về REQUIRED (giữ ISS-BE-006).
  'documents.approval': (value) => ({
    allowSelfApproval: (value as { allowSelfApproval?: unknown } | null)?.allowSelfApproval === true,
    mode: normalizeApprovalMode((value as { mode?: unknown } | null)?.mode) ?? 'FIXED_APPROVER',
    overrides: normalizeApprovalOverrides((value as { overrides?: unknown } | null)?.overrides),
    approvers: normalizeApprovers((value as { approvers?: unknown } | null)?.approvers),
  }),
  'purchase.approval': normalizePurchaseApproval,
  'proposal.approval': normalizePurchaseApproval,
  'purchase.rules': (value) => ({ requireApprovedProposal: (value as { requireApprovedProposal?: unknown } | null)?.requireApprovedProposal === true }),
  // Giá trị lạ rơi về bình quân: chỉ phương pháp có trong union đóng mới được lưu.
  'costing.method': (value) => {
    const method = (value as { method?: unknown } | null)?.method;
    return {
      method: (COSTING_METHODS as readonly unknown[]).includes(method)
        ? (method as CostingMethod)
        : 'MOVING_AVERAGE',
    };
  },
  // Số cấp không giới hạn; chỉ cắt tên quá dài và bỏ mục rỗng.
  'warehouse.location.levels': (value) => ({
    levels: normalizeLevelNames((value as { levels?: unknown } | null)?.levels),
  }),
  'tracking.defaultByCategory': normalizeTrackingDefaults,
  'notifications.recipients': normalizeNotificationRecipients,
};

/**
 * Ép giá trị thô về đúng hình dạng của khoá.
 *
 * Dùng cho cả lúc đọc lẫn lúc ghi, cố ý: một dòng dữ liệu hỏng phải rơi về mặc
 * định chứ không được làm chết cả màn dashboard, và một payload lạ gửi lên
 * không được lưu nguyên trạng vào database.
 */
export function normalizeInventorySetting<K extends InventorySettingsKey>(
  key: K,
  value: unknown,
): InventorySettings[K] {
  return NORMALIZERS[key](value);
}


const MAX_ROUTE_ENTRIES = 50;

/** Giá trị lạ rơi về mặc định; người duyệt đích danh tối đa 2 người, id dạng UUID, không trùng. */
function normalizePurchaseApproval(value: unknown): PurchaseApprovalSettings {
  const raw = (value ?? {}) as Record<string, unknown>;
  const mode = (PURCHASE_APPROVAL_MODES as readonly unknown[]).includes(raw['mode'])
    ? (raw['mode'] as PurchaseApprovalSettings['mode'])
    : PURCHASE_APPROVAL_DEFAULTS.mode;
  const uuid = (id: unknown): string | undefined =>
    typeof id === 'string' && UUID_PATTERN.test(id) ? id.toLowerCase() : undefined;
  const positionId = uuid(raw['positionId']);
  const fallback = uuid(raw['fallbackPositionId']);
  const userIds = (Array.isArray(raw['userIds']) ? raw['userIds'] : [])
    .map(uuid)
    .filter((id, index, all): id is string => Boolean(id) && all.indexOf(id) === index)
    .slice(0, 2);
  const procedureDefinitionId = uuid(raw['procedureDefinitionId']);
  return {
    mode,
    requirement: raw['requirement'] === 'ALL' ? 'ALL' : 'ANY',
    allowSelfApproval: raw['allowSelfApproval'] === true,
    ...(positionId ? { positionId } : {}),
    ...(positionId && fallback && fallback !== positionId ? { fallbackPositionId: fallback } : {}),
    userIds,
    ...(mode === 'PROCEDURE' && procedureDefinitionId ? { procedureDefinitionId } : {}),
  };
}

/** Chỉ giữ loại thông báo hợp lệ, id dạng UUID, bỏ trùng; loại không còn ai nhận thì bỏ dòng. */
function normalizeNotificationRecipients(value: unknown): InventoryNotificationRecipientsSettings {
  const routes: Partial<Record<(typeof INVENTORY_NOTIFICATION_KEYS)[number], InventoryNotificationRoute>> = {};
  const raw = (value as { routes?: unknown } | null)?.routes;
  if (!raw || typeof raw !== 'object') return { routes };
  const ids = (list: unknown): string[] =>
    normalizeStringList(list, MAX_ROUTE_ENTRIES)
      .filter((id) => UUID_PATTERN.test(id))
      .map((id) => id.toLowerCase())
      .filter((id, index, all) => all.indexOf(id) === index);
  for (const key of INVENTORY_NOTIFICATION_KEYS) {
    const entry = (raw as Record<string, unknown>)[key] as { positionIds?: unknown; userIds?: unknown } | undefined;
    const positionIds = ids(entry?.positionIds);
    const userIds = ids(entry?.userIds);
    if (positionIds.length || userIds.length) routes[key] = { positionIds, userIds };
  }
  return { routes };
}

/** Chỉ giữ nhóm và chế độ hợp lệ; giá trị lạ bị bỏ để nhóm đó theo mặc định. */
function normalizeApprovalOverrides(value: unknown): InventoryDocumentApprovalSettings['overrides'] {
  const result: Partial<Record<InventoryApprovalGroup, InventoryApprovalMode>> = {};
  if (!value || typeof value !== 'object') return result;
  for (const group of INVENTORY_APPROVAL_GROUPS) {
    const mode = (value as Record<string, unknown>)[group];
    const normalized = normalizeApprovalMode(mode);
    if (normalized) result[group] = normalized;
  }
  return result;
}

/** `REQUIRED` là tên cũ của `FIXED_APPROVER` (đã lưu trước khi đổi tên). Giá trị lạ là không có. */
function normalizeApprovalMode(value: unknown): InventoryApprovalMode | undefined {
  if (value === 'REQUIRED') return 'FIXED_APPROVER';
  return value === 'FIXED_APPROVER' || value === 'PROCEDURE' || value === 'NOT_APPLICABLE' ? value : undefined;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Chỉ giữ khoá hợp lệ và chức danh có dạng id; chức danh dự phòng trùng chức danh chính thì bỏ. */
function normalizeApprovers(value: unknown): InventoryDocumentApprovalSettings['approvers'] {
  const result: Partial<Record<InventoryApproverKey, InventoryApproverRoute>> = {};
  if (!value || typeof value !== 'object') return result;
  for (const key of ['DEFAULT', ...INVENTORY_APPROVAL_GROUPS] as const) {
    const entry = (value as Record<string, unknown>)[key];
    const positionId = (entry as { positionId?: unknown } | null)?.positionId;
    if (typeof positionId !== 'string' || !UUID_PATTERN.test(positionId)) continue;
    const fallback = (entry as { fallbackPositionId?: unknown }).fallbackPositionId;
    result[key] =
      typeof fallback === 'string' && UUID_PATTERN.test(fallback) && fallback !== positionId
        ? { positionId, fallbackPositionId: fallback }
        : { positionId };
  }
  return result;
}
