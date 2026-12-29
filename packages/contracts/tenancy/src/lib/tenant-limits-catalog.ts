/**
 * Hạn mức và tính năng theo tenant (gói dịch vụ cho doanh nghiệp nhỏ / startup).
 *
 * Super admin đặt cho từng tenant: số người dùng, số quy trình, số dự án (tổng hoặc theo tháng), dung lượng, và bật/tắt
 * tính năng. Mỗi mục có ba chế độ: giới hạn (có con số), không giới hạn, hoặc chặn (0). Khi vượt hạn mức: chặn cứng,
 * hoặc cho vượt nhưng ghi nhận để tính phí.
 *
 * Thứ tự áp dụng cho một tài nguyên: ghi đè theo tenant > gói đang dùng > mặc định của danh mục. Mặc định của danh mục
 * là KHÔNG GIỚI HẠN (trừ dung lượng giữ 50 GB như cũ) để tenant đang chạy không bị chặn khi nâng cấp hệ thống.
 */

export type LimitPeriod = 'total' | 'monthly' | 'daily';

/** `count` đếm số bản ghi đang có; `flow` đếm số lần phát sinh trong kỳ; `size` là dung lượng (GB). */
export type LimitKind = 'count' | 'flow' | 'size';

export interface LimitResourceDefinition {
  readonly key: string;
  readonly label: string;
  readonly description: string;
  /** Đơn vị hiển thị: "người dùng", "quy trình", "GB"... */
  readonly unit: string;
  readonly kind: LimitKind;
  /** `total`: số đang có tại thời điểm hiện tại. `monthly`: số phát sinh trong tháng dương lịch (giờ Việt Nam). */
  readonly period: LimitPeriod;
  /** Nhóm hiển thị trên màn super admin. */
  readonly group: 'people' | 'procedure' | 'workspace' | 'storage' | 'communication' | 'other';
  /** Phân hệ sở hữu; tenant chưa bật phân hệ thì dòng này ẩn. `null` là chung. */
  readonly moduleKey: string | null;
  /**
   * `true`: đã có chỗ chặn/đếm thật trong code. `false`: khai báo trước, super admin đặt được nhưng chưa tác dụng; màn
   * hình ghi rõ "chưa áp dụng".
   */
  readonly enforced: boolean;
}

export interface FeatureDefinition {
  readonly key: string;
  readonly label: string;
  readonly description: string;
  readonly group: 'communication' | 'data' | 'branding' | 'integration' | 'ai' | 'other';
  readonly moduleKey: string | null;
  readonly enforced: boolean;
  /**
   * Giá trị khi gói, ghi đè tenant và mặc định hệ thống đều chưa nói gì. Bỏ trống = bật (như mọi tính năng cũ). `false` cho tính
   * năng phải được bật tường minh cho từng tenant hoặc gói (ERP Connect: chi phí OTP, mở cổng ra Internet; Google Drive cá nhân:
   * tích hợp bên ngoài); gói "không giới hạn mặc định" cũng không tự bật.
   */
  readonly defaultEnabled?: boolean;
}

export const LIMIT_RESOURCES: readonly LimitResourceDefinition[] = [
  {
    key: 'active_users',
    label: 'Người dùng đang hoạt động',
    description: 'Tài khoản đang bật trong công ty (không tính tài khoản đã khoá). Thêm người dùng mới bị chặn khi hết suất.',
    unit: 'người dùng',
    kind: 'count',
    period: 'total',
    group: 'people',
    moduleKey: null,
    enforced: true,
  },
  {
    key: 'procedure_definitions',
    label: 'Số quy trình',
    description: 'Quy trình chưa xoá (nháp, đã công bố, đã lưu trữ chưa xoá). Tạo mới hoặc nhân bản bị chặn khi hết suất.',
    unit: 'quy trình',
    kind: 'count',
    period: 'total',
    group: 'procedure',
    moduleKey: 'procedure-engine',
    enforced: true,
  },
  {
    key: 'procedure_from_standard',
    label: 'Quy trình tạo từ quy trình chuẩn',
    description: 'Số quy trình được nhân bản từ thư viện quy trình chuẩn của nhà cung cấp. Thư viện này chưa có nên chưa áp dụng.',
    unit: 'quy trình',
    kind: 'count',
    period: 'total',
    group: 'procedure',
    moduleKey: 'procedure-engine',
    enforced: false,
  },
  {
    key: 'procedure_instances_month',
    label: 'Hồ sơ quy trình mỗi tháng',
    description: 'Số hồ sơ (lượt chạy quy trình) được khởi tạo trong tháng dương lịch.',
    unit: 'hồ sơ / tháng',
    kind: 'flow',
    period: 'monthly',
    group: 'procedure',
    moduleKey: 'procedure-engine',
    enforced: true,
  },
  {
    key: 'projects_total',
    label: 'Số dự án đang có',
    description: 'Dự án chưa xoá và chưa huỷ tại thời điểm hiện tại.',
    unit: 'dự án',
    kind: 'count',
    period: 'total',
    group: 'workspace',
    moduleKey: 'workspace',
    enforced: true,
  },
  {
    key: 'projects_month',
    label: 'Dự án tạo mới mỗi tháng',
    description: 'Số dự án được tạo trong tháng dương lịch (kể cả dự án sau đó bị xoá, để không lách bằng cách tạo rồi xoá).',
    unit: 'dự án / tháng',
    kind: 'flow',
    period: 'monthly',
    group: 'workspace',
    moduleKey: 'workspace',
    enforced: true,
  },
  {
    key: 'storage_gb',
    label: 'Dung lượng tệp',
    description: 'Tổng dung lượng tệp của mọi phân hệ cộng chung. Đã áp dụng ở Kho tài liệu và Mạng nội bộ.',
    unit: 'GB',
    kind: 'size',
    period: 'total',
    group: 'storage',
    moduleKey: 'shared',
    enforced: true,
  },
  {
    key: 'call_participants_max',
    label: 'Số người tối đa trong một cuộc gọi / họp',
    description: 'Trần số người tham gia cùng lúc trong một phòng gọi hoặc họp.',
    unit: 'người / phòng',
    kind: 'count',
    period: 'total',
    group: 'communication',
    moduleKey: null,
    enforced: true,
  },
  {
    key: 'customers_total',
    label: 'Số khách hàng',
    description: 'Khách hàng ở phân hệ Khách hàng. Khai báo trước, chưa áp dụng.',
    unit: 'khách hàng',
    kind: 'count',
    period: 'total',
    group: 'other',
    moduleKey: 'crm',
    enforced: false,
  },
  {
    key: 'connect_customers_total',
    label: 'Số khách trong ERP Connect',
    description: 'Tài khoản khách (chưa xoá) của kênh chat với khách hàng. Đăng ký khách mới bị chặn khi hết suất.',
    unit: 'khách',
    kind: 'count',
    period: 'total',
    group: 'communication',
    moduleKey: null,
    enforced: true,
  },
  {
    key: 'connect_otp_day',
    label: 'Mã OTP gửi mỗi ngày (ERP Connect)',
    description: 'Số mã OTP gửi cho khách của công ty trong ngày (giờ Việt Nam). SVN trả phí tin Zalo nên cần giới hạn theo công ty.',
    unit: 'mã / ngày',
    kind: 'flow',
    period: 'daily',
    group: 'communication',
    moduleKey: null,
    enforced: true,
  },
  {
    key: 'connect_otp_month',
    label: 'Mã OTP gửi mỗi tháng (ERP Connect)',
    description: 'Số mã OTP gửi cho khách của công ty trong tháng dương lịch (giờ Việt Nam).',
    unit: 'mã / tháng',
    kind: 'flow',
    period: 'monthly',
    group: 'communication',
    moduleKey: null,
    enforced: true,
  },
  {
    key: 'connect_file_max_mb',
    label: 'Dung lượng tối đa mỗi tệp khách gửi (ERP Connect)',
    description: 'Trần dung lượng của MỘT tệp trong hội thoại với khách (MB). Không giới hạn thì dùng trần của hệ thống.',
    unit: 'MB / tệp',
    kind: 'size',
    period: 'total',
    group: 'communication',
    moduleKey: null,
    enforced: true,
  },
  {
    key: 'connect_storage_mb',
    label: 'Dung lượng tệp của kênh khách (ERP Connect)',
    description: 'Tổng dung lượng tệp trong các hội thoại với khách (MB), cộng chung vào dung lượng của công ty.',
    unit: 'MB',
    kind: 'size',
    period: 'total',
    group: 'communication',
    moduleKey: null,
    enforced: true,
  },
  {
    key: 'ai_requests_month',
    label: 'Lượt dùng trợ lý AI mỗi tháng',
    description: 'Số lượt hỏi trợ lý AI trong tháng. Khai báo trước, chưa áp dụng.',
    unit: 'lượt / tháng',
    kind: 'flow',
    period: 'monthly',
    group: 'other',
    moduleKey: 'assistant',
    enforced: false,
  },
] as const;

export const LIMIT_FEATURES: readonly FeatureDefinition[] = [
  {
    key: 'feature.video_call',
    label: 'Gọi thoại / video nội bộ',
    description: 'Cuộc gọi 1-1 và nhóm trong chat.',
    group: 'communication',
    moduleKey: null,
    enforced: true,
  },
  {
    key: 'feature.meeting_link',
    label: 'Họp bằng link',
    description: 'Tạo phòng họp có link để mời người trong công ty.',
    group: 'communication',
    moduleKey: null,
    enforced: true,
  },
  {
    key: 'feature.call_recording',
    label: 'Ghi âm / ghi hình cuộc gọi',
    description: 'Cho phép ghi cuộc gọi và cuộc họp (tốn dung lượng).',
    group: 'communication',
    moduleKey: null,
    enforced: true,
  },
  {
    key: 'feature.connect',
    label: 'ERP Connect (chat với khách hàng)',
    description: 'Cổng khách hàng, mời khách bằng link/QR, hộp thư khách và nhóm chat với khách. Mặc định TẮT, bật cho từng công ty.',
    group: 'communication',
    moduleKey: null,
    enforced: true,
    defaultEnabled: false,
  },
  {
    key: 'feature.data_export',
    label: 'Xuất dữ liệu ra tệp',
    description: 'Xuất Excel/CSV các danh sách và báo cáo.',
    group: 'data',
    moduleKey: null,
    enforced: false,
  },
  {
    key: 'feature.data_import',
    label: 'Nhập dữ liệu hàng loạt',
    description: 'Nhập Excel nhân sự, khách hàng, kho...',
    group: 'data',
    moduleKey: null,
    enforced: false,
  },
  {
    key: 'feature.custom_branding',
    label: 'Tuỳ biến thương hiệu',
    description: 'Logo, màu, khối chào ở trang chủ.',
    group: 'branding',
    moduleKey: null,
    enforced: false,
  },
  {
    key: 'feature.api_access',
    label: 'API và tích hợp',
    description: 'Cho hệ thống ngoài gọi API / webhook. Khai báo trước.',
    group: 'integration',
    moduleKey: null,
    enforced: false,
  },
  {
    key: 'feature.google_drive',
    label: 'Google Drive cá nhân',
    description: 'Người dùng tự kết nối Google Drive của mình: lối tắt tới tệp trên Drive, xem ngay trong khu Tài liệu, nhập bản sao, xuất tệp lên Drive. Mặc định tắt.',
    group: 'integration',
    moduleKey: 'shared',
    enforced: true,
    defaultEnabled: false,
  },
  {
    key: 'feature.amis_accounting',
    label: 'Kết nối AMIS Kế toán',
    description: 'Kho lấy danh mục, tồn kho từ MISA AMIS Kế toán. Mặc định tắt.',
    group: 'integration',
    moduleKey: 'inventory',
    enforced: true,
    defaultEnabled: false,
  },
  {
    key: 'feature.ai_assistant',
    label: 'Trợ lý AI',
    description: 'Các tính năng dùng AI. Khai báo trước.',
    group: 'ai',
    moduleKey: 'assistant',
    enforced: false,
  },
  {
    // Cùng chuỗi với `CHAT_PUSH_HIDE_PREVIEW_FEATURE` (contracts-chat), worker đọc khi gửi thông báo đẩy.
    key: 'feature.push_hide_preview',
    label: 'Ẩn nội dung trong thông báo đẩy',
    description: 'Thông báo đẩy của chat nội bộ, chat công việc và chat khách chỉ ghi "Tin nhắn mới từ <tên>".',
    group: 'communication',
    moduleKey: null,
    enforced: true,
    defaultEnabled: false,
  },
] as const;

/**
 * Giá trị KHỞI TẠO của mặc định hệ thống (không giới hạn, trừ dung lượng): chỉ dùng khi bảng
 * `subscription_schema.platform_limit_defaults` chưa có dòng cho tài nguyên đó. Super admin sửa được ở
 * `PUT /api/platform/v1/limits/defaults`.
 */
export const LIMIT_CATALOG_DEFAULTS: Readonly<
  Record<string, { readonly mode: LimitMode; readonly limitValue: number | null; readonly enforcement: LimitEnforcementPolicy }>
> = {
  storage_gb: { mode: 'limited', limitValue: 50, enforcement: 'hard' },
};

export type LimitMode = 'limited' | 'unlimited' | 'blocked';

/** `hard`: chặn khi vượt. `soft`: vẫn cho làm, ghi nhận phần vượt (có thể tính phí theo `overageUnitPrice`). */
export type LimitEnforcementPolicy = 'hard' | 'soft';

export type LimitSource = 'override' | 'plan' | 'default';

/** Hạn mức hiệu lực của một tài nguyên (đã gộp ghi đè > gói > mặc định, đã cộng gói mua thêm). */
export interface EffectiveLimit {
  readonly resourceKey: string;
  readonly mode: LimitMode;
  /** `null` khi `unlimited`; `0` khi `blocked`. Đã cộng `addOnValue`. */
  readonly limitValue: number | null;
  readonly enforcement: LimitEnforcementPolicy;
  readonly source: LimitSource;
  readonly planKey?: string;
  readonly addOnValue: number;
  /** Đơn giá mỗi đơn vị vượt (VND), `null` nếu không tính phí. Chỉ có nghĩa với `soft`. */
  readonly overageUnitPrice: number | null;
  /** Ghi đè hết hạn lúc này thì quay về gói / mặc định. */
  readonly expiresAt: string | null;
}

/** Tính năng đã giải quyết (ghi đè > gói > mặc định: bật). */
export interface EffectiveFeature {
  readonly featureKey: string;
  readonly enabled: boolean;
  readonly source: LimitSource;
  /** Ghi đè hết hạn lúc này thì quay về gói / mặc định. */
  readonly expiresAt: string | null;
}

/**
 * Thân `GET /api/platform/internal/v1/tenant-limits/:tenantId`. `limits` giữ mọi trường của `TenantResourceLimit` cũ
 * (resourceKey, limitValue, enforcement, source, planKey, addOnValue) nên phân hệ cũ đọc được như trước; chỉ khác là
 * `limitValue` là `null` khi không giới hạn và `source` có thêm `override`.
 */
export interface TenantLimitsInternalResponse {
  readonly tenantId: string;
  readonly limits: readonly EffectiveLimit[];
  readonly features: readonly EffectiveFeature[];
}

export interface TenantLimitUsage {
  readonly resourceKey: string;
  readonly used: number;
  /** Số vượt hạn mức (>= 0); 0 khi không giới hạn. */
  readonly overage: number;
  /** `ok` dưới 80%, `warning` từ 80%, `exceeded` từ 100%. `unlimited` khi không giới hạn. */
  readonly state: 'ok' | 'warning' | 'exceeded' | 'unlimited';
  /** Kỳ đếm (YYYY-MM) với tài nguyên theo tháng; `null` với tài nguyên tổng. */
  readonly periodKey: string | null;
}

/** Ngưỡng cảnh báo khởi tạo; sửa được ở mặc định hệ thống và theo từng tenant. */
export const LIMIT_WARN_PERCENT = 80;

/** Kết quả hỏi "có được thêm N đơn vị tài nguyên này không". */
export interface LimitCheckRequest {
  readonly resourceKey: string;
  /** Số đơn vị định thêm, mặc định 1. */
  readonly adding?: number;
}

export interface LimitCheckResponse {
  readonly allowed: boolean;
  readonly resourceKey: string;
  readonly limit: EffectiveLimit;
  readonly used: number;
  readonly adding: number;
  /** Phần vượt nếu cho phép (chế độ `soft`); 0 nếu không vượt. */
  readonly overageAfter: number;
  /** Mã lỗi khi `allowed=false`. */
  readonly code?: 'TENANT_LIMIT_EXCEEDED' | 'TENANT_TRIAL_EXPIRED';
  /** Tiếng Việt, hiển thị thẳng cho người dùng. */
  readonly message?: string;
}

export interface FeatureCheckResponse {
  readonly featureKey: string;
  readonly enabled: boolean;
  readonly source: LimitSource;
  readonly expiresAt: string | null;
  readonly code?: 'TENANT_FEATURE_DISABLED';
  readonly message?: string;
}

/** Thân lỗi HTTP chuẩn khi vượt hạn mức: status 402. Web và mobile hiển thị `message` và gợi ý liên hệ nâng gói. */
export interface TenantLimitErrorBody {
  readonly statusCode: 402;
  /** `TENANT_TRIAL_EXPIRED`: hết dùng thử và tenant được cấu hình `block_create`. */
  readonly code: 'TENANT_LIMIT_EXCEEDED' | 'TENANT_TRIAL_EXPIRED';
  readonly resourceKey: string;
  readonly limitValue: number | null;
  readonly used: number;
  readonly message: string;
}

/** Thân lỗi HTTP khi tính năng bị tắt: status 403. */
export interface TenantFeatureErrorBody {
  readonly statusCode: 403;
  readonly code: 'TENANT_FEATURE_DISABLED';
  readonly featureKey: string;
  readonly message: string;
}

/** Gói mua thêm cho một tài nguyên (ví dụ +5 người dùng, 50.000 đ/người/tháng). */
export interface TenantLimitAddon {
  readonly id: string;
  readonly resourceKey: string;
  readonly amount: number;
  readonly startsOn: string;
  readonly endsOn: string | null;
  /** Đơn giá mỗi đơn vị theo `pricePeriod` (VND); `null` = tặng. */
  readonly unitPrice: number | null;
  readonly pricePeriod: 'monthly' | 'once';
  readonly note: string | null;
  readonly createdAt: string;
}

/** Một dòng trên màn "Hạn mức và tính năng" của super admin cho một tenant. */
export interface TenantLimitRow {
  readonly definition: LimitResourceDefinition;
  readonly effective: EffectiveLimit;
  readonly usage: TenantLimitUsage;
  /** Ghi đè riêng của tenant (nếu có); `null` = đang theo gói / mặc định. */
  readonly override: {
    readonly mode: LimitMode;
    readonly limitValue: number | null;
    readonly enforcement: LimitEnforcementPolicy;
    readonly overageUnitPrice: number | null;
    readonly expiresAt: string | null;
    readonly note: string | null;
    readonly updatedAt: string;
  } | null;
  /** Giá trị của gói để so sánh; `null` nếu gói không khai báo. */
  readonly planValue: {
    readonly mode: LimitMode;
    readonly limitValue: number | null;
    readonly enforcement: LimitEnforcementPolicy;
  } | null;
}

export interface TenantFeatureRow {
  readonly definition: FeatureDefinition;
  readonly enabled: boolean;
  readonly source: LimitSource;
  readonly override: { readonly enabled: boolean; readonly expiresAt: string | null; readonly note: string | null } | null;
  readonly planEnabled: boolean | null;
}

export interface TenantLimitsAdminView {
  readonly tenantId: string;
  readonly subscription: {
    readonly planKey: string | null;
    readonly planName: string | null;
    readonly status: string;
    readonly trialEndsAt: string | null;
    readonly subscriptionState: SubscriptionState;
  };
  /** Ngưỡng cảnh báo (%) hiệu lực (ghi đè tenant > mặc định hệ thống > `LIMIT_WARN_PERCENT`). */
  readonly warnPercent: number;
  readonly onTrialExpired: TrialExpiredPolicy;
  readonly fallbackPlanKey: string | null;
  readonly customLimitMessage: string | null;
  /** `true` khi đang áp hạn mức của gói dự phòng vì hết dùng thử (`fallback_plan`). */
  readonly fallbackApplied: boolean;
  /** Cấu hình riêng của tenant (`null` từng trường = theo mặc định hệ thống). */
  readonly settingsOverride: TenantLimitSettingsOverride;
  /** Chỉ có trong phản hồi `PUT /tenants/:tenantId/subscription` khi `enableModules`: phân hệ vừa được kích hoạt. */
  readonly enabledModules?: readonly string[];
  /** Liên hệ riêng của tenant (`null` khi chưa có) và bản đã gộp mà người dùng công ty thấy. */
  readonly supportContactOverride: TenantSupportContactView['override'];
  readonly supportContact: PlatformSupportContact;
  readonly resources: readonly TenantLimitRow[];
  readonly features: readonly TenantFeatureRow[];
  readonly addons: readonly TenantLimitAddon[];
  /** Ước tính phí tháng này từ gói mua thêm và phần vượt có đơn giá (VND). */
  readonly estimate: TenantBillingEstimate;
}

export interface TenantBillingEstimate {
  readonly periodKey: string;
  readonly currency: 'VND';
  readonly addonTotal: number;
  readonly overageTotal: number;
  readonly total: number;
  readonly lines: readonly {
    readonly kind: 'addon' | 'overage';
    readonly resourceKey: string;
    readonly quantity: number;
    readonly unitPrice: number;
    readonly amount: number;
    readonly note: string | null;
  }[];
}

export interface SetTenantLimitOverrideRequest {
  readonly mode: LimitMode;
  /** Bắt buộc khi `mode='limited'` (số nguyên >= 0). Bỏ qua với `unlimited` và `blocked`. */
  readonly limitValue?: number | null;
  readonly enforcement?: LimitEnforcementPolicy;
  readonly overageUnitPrice?: number | null;
  readonly expiresAt?: string | null;
  readonly note?: string | null;
}

export interface SetTenantFeatureOverrideRequest {
  readonly enabled: boolean;
  readonly expiresAt?: string | null;
  readonly note?: string | null;
}

export interface CreateTenantLimitAddonRequest {
  readonly resourceKey: string;
  readonly amount: number;
  readonly startsOn?: string;
  readonly endsOn?: string | null;
  readonly unitPrice?: number | null;
  readonly pricePeriod?: 'monthly' | 'once';
  readonly note?: string | null;
}

export interface SetTenantSubscriptionRequest {
  readonly planKey: string | null;
  readonly trialEndsAt?: string | null;
  /**
   * `true`: với mỗi phân hệ của gói mà công ty CHƯA có entitlement, kích hoạt bằng đúng luồng cấp phân hệ hiện có
   * (provisioning job như khi super admin bật phân hệ). Không bao giờ thu hồi phân hệ đang chạy. Mặc định `false`.
   */
  readonly enableModules?: boolean;
}

/** Phân hệ khả dụng để chọn cho gói: `GET /api/platform/v1/plans/modules` → `{ modules: PlanModuleOption[] }`. */
export interface PlanModuleOption {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly icon: string | null;
}

/** Gói dịch vụ đầy đủ (thay cho PlanSummary cũ khi có API thật). */
export interface PlanDetail {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly description: string | null;
  readonly version: number;
  readonly status: 'active' | 'archived';
  readonly limits: readonly {
    readonly resourceKey: string;
    readonly mode: LimitMode;
    readonly limitValue: number | null;
    readonly enforcement: LimitEnforcementPolicy;
    readonly overageUnitPrice: number | null;
  }[];
  readonly features: readonly { readonly featureKey: string; readonly enabled: boolean }[];
  /** Key phân hệ (`module_registry_schema.modules.key`) của gói. */
  readonly modules: readonly string[];
  readonly tenantCount: number;
  /**
   * Tài nguyên/tính năng KHÔNG khai báo rõ trong gói đều không giới hạn / bật (thay vì rơi xuống mặc định hệ thống). Gói
   * `full` của tenant đang chạy có cờ này; cờ của `full` không đổi được.
   */
  readonly unlimitedByDefault: boolean;
}

export interface SavePlanRequest {
  readonly key?: string;
  /** Key phân hệ có thật trong registry. Không gửi = giữ nguyên khi sửa, rỗng khi tạo. */
  readonly modules?: readonly string[];
  /** Bỏ qua (giữ nguyên) khi không gửi; gói `full` không đổi được. */
  readonly unlimitedByDefault?: boolean;
  readonly name: string;
  readonly description?: string | null;
  readonly status?: 'active' | 'archived';
  readonly limits: readonly {
    readonly resourceKey: string;
    readonly mode: LimitMode;
    readonly limitValue?: number | null;
    readonly enforcement?: LimitEnforcementPolicy;
    readonly overageUnitPrice?: number | null;
  }[];
  readonly features: readonly { readonly featureKey: string; readonly enabled: boolean }[];
}

/**
 * Thông tin liên hệ quản trị nền tảng do super admin nhập (một bộ chung cho mọi công ty). Giao diện công ty hiện bảng
 * "Liên hệ quản trị" với thông tin này khi hết hạn dùng thử, hết hạn mức hoặc tính năng bị tắt. Mọi trường tuỳ chọn.
 */
export interface PlatformSupportContact {
  readonly displayName: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly zalo: string | null;
  readonly website: string | null;
  readonly workingHours: string | null;
  readonly message: string | null;
  readonly updatedAt: string | null;
}

/** Thân `PUT /api/platform/v1/platform-settings/support-contact`; chuỗi rỗng hoặc `null` = xoá trường. */
export type SetPlatformSupportContactRequest = Partial<Omit<PlatformSupportContact, 'updatedAt'>>;

/**
 * Trạng thái đăng ký gói của tenant: `none` chưa gắn gói; `active` đang dùng; `trial` đang dùng thử (còn hạn);
 * `trial_expired` hết hạn dùng thử. Mặc định `trial_expired` chỉ để hiển thị/cảnh báo; việc có chặn hay chuyển gói
 * phụ thuộc `TrialExpiredPolicy` (hệ thống hoặc tenant).
 */
export type SubscriptionState = 'none' | 'active' | 'trial' | 'trial_expired';

/**
 * Việc làm khi hết hạn dùng thử (cấu hình mặc định hệ thống, ghi đè theo tenant):
 *  - `warn` (mặc định): chỉ hiển thị cảnh báo;
 *  - `block_create`: chặn mọi thao tác tạo mới đi qua `check` (402, code `TENANT_TRIAL_EXPIRED`);
 *  - `fallback_plan`: dùng hạn mức/tính năng của gói `fallbackPlanKey` thay cho gói đang gắn.
 */
export type TrialExpiredPolicy = 'warn' | 'block_create' | 'fallback_plan';

/** Cấu hình hành vi của tenant. Mỗi trường `null` = theo mặc định hệ thống. */
export interface TenantLimitSettingsOverride {
  readonly warnPercent: number | null;
  readonly onTrialExpired: TrialExpiredPolicy | null;
  readonly fallbackPlanKey: string | null;
  /** Văn bản nối thêm vào thông báo 402/403 của tenant này (ví dụ "Liên hệ chị Lan: 09xx"). */
  readonly customLimitMessage: string | null;
}

/** Thân `PUT /tenants/:tenantId/limit-settings`; mọi trường tuỳ chọn, `null` = theo mặc định hệ thống. */
export type SetTenantLimitSettingsRequest = Partial<TenantLimitSettingsOverride>;

/** Cấu hình hành vi mặc định toàn hệ thống. */
export interface PlatformLimitSettings {
  readonly warnPercent: number;
  readonly onTrialExpired: TrialExpiredPolicy;
  readonly fallbackPlanKey: string | null;
  /** `false` khi chưa có dòng nào trong bảng (đang dùng giá trị khởi tạo). */
  readonly isCustom: boolean;
  readonly updatedAt: string | null;
}

/** Mặc định hệ thống sửa được: hạn mức, tính năng và hành vi. Thứ tự: ghi đè tenant > gói > cái này > hằng khởi tạo. */
export interface PlatformLimitDefaults {
  readonly resources: readonly {
    readonly resourceKey: string;
    readonly mode: LimitMode;
    readonly limitValue: number | null;
    readonly enforcement: LimitEnforcementPolicy;
    readonly overageUnitPrice: number | null;
    /** `false`: chưa có dòng, đang là hằng khởi tạo của danh mục. */
    readonly isCustom: boolean;
    readonly updatedAt: string | null;
  }[];
  readonly features: readonly {
    readonly featureKey: string;
    readonly enabled: boolean;
    readonly isCustom: boolean;
    readonly updatedAt: string | null;
  }[];
  readonly settings: PlatformLimitSettings;
}

/**
 * Thân `PUT /api/platform/v1/limits/defaults`: sửa từng phần. Dòng `reset: true` xoá dòng tuỳ chỉnh (về hằng khởi tạo).
 */
export interface SetPlatformLimitDefaultsRequest {
  readonly resources?: readonly (
    | { readonly resourceKey: string; readonly reset: true }
    | {
        readonly resourceKey: string;
        readonly mode: LimitMode;
        readonly limitValue?: number | null;
        readonly enforcement?: LimitEnforcementPolicy;
        readonly overageUnitPrice?: number | null;
      }
  )[];
  readonly features?: readonly (
    | { readonly featureKey: string; readonly reset: true }
    | { readonly featureKey: string; readonly enabled: boolean }
  )[];
  readonly settings?: {
    readonly warnPercent?: number;
    readonly onTrialExpired?: TrialExpiredPolicy;
    readonly fallbackPlanKey?: string | null;
  };
}

/** Liên hệ riêng của một tenant: trường `null` thì lấy của hệ thống. */
export type TenantSupportContactOverride = Omit<PlatformSupportContact, 'updatedAt'>;

/** `GET/PUT/DELETE /tenants/:tenantId/support-contact`. */
export interface TenantSupportContactView {
  /** Ghi đè riêng của tenant; `null` khi chưa có. */
  readonly override: (TenantSupportContactOverride & { readonly updatedAt: string | null }) | null;
  /** Bản đã gộp (trường của tenant, thiếu thì lấy của hệ thống) mà người dùng công ty nhìn thấy. */
  readonly effective: PlatformSupportContact;
}

/** Tenant admin xem hạn mức và mức dùng của chính công ty mình (chỉ đọc). */
export interface TenantOwnLimitsView {
  readonly planName: string | null;
  readonly trialEndsAt: string | null;
  /** Số ngày còn lại của dùng thử (làm tròn lên, tối thiểu 0); `null` khi không dùng thử. */
  readonly daysLeft: number | null;
  readonly subscriptionState: SubscriptionState;
  /** Thông tin liên hệ quản trị (đã gộp ghi đè theo tenant) để hiện khi bị chặn hoặc hết dùng thử. */
  readonly contact: PlatformSupportContact;
  /** Ngưỡng cảnh báo (%) của tenant này; giao diện tô vàng từ ngưỡng này (đã áp trong `state`). */
  readonly warnPercent: number;
  /** Việc làm khi hết dùng thử (đã gộp mặc định hệ thống). */
  readonly onTrialExpired: TrialExpiredPolicy;
  /** Văn bản super admin đặt riêng cho tenant này, đã nối vào thông báo 402/403. */
  readonly customLimitMessage: string | null;
  readonly resources: readonly {
    readonly resourceKey: string;
    readonly label: string;
    readonly unit: string;
    readonly period: LimitPeriod;
    readonly mode: LimitMode;
    readonly limitValue: number | null;
    readonly used: number;
    readonly state: TenantLimitUsage['state'];
    readonly enforcement: LimitEnforcementPolicy;
  }[];
  readonly features: readonly { readonly featureKey: string; readonly label: string; readonly enabled: boolean }[];
}

export function limitResource(key: string): LimitResourceDefinition | undefined {
  return LIMIT_RESOURCES.find((item) => item.key === key);
}

export function limitFeature(key: string): FeatureDefinition | undefined {
  return LIMIT_FEATURES.find((item) => item.key === key);
}

/** Trạng thái của mức dùng so với hạn mức hiệu lực. */
export function limitState(
  used: number,
  limit: Pick<EffectiveLimit, 'mode' | 'limitValue'>,
  /** Ngưỡng cảnh báo (%) của tenant; mặc định `LIMIT_WARN_PERCENT` (cấu hình được ở super admin). */
  warnPercent: number = LIMIT_WARN_PERCENT,
): TenantLimitUsage['state'] {
  if (limit.mode === 'unlimited' || limit.limitValue === null) return 'unlimited';
  if (limit.limitValue <= 0) return used > 0 ? 'exceeded' : limit.mode === 'blocked' ? 'exceeded' : 'ok';
  const percent = (used / limit.limitValue) * 100;
  if (percent >= 100) return 'exceeded';
  return percent >= warnPercent ? 'warning' : 'ok';
}

/** Tạo thông báo tiếng Việt khi vượt hạn mức. */
export function limitExceededMessage(
  definition: Pick<LimitResourceDefinition, 'label' | 'unit' | 'period'>,
  limitValue: number | null,
  used: number,
): string {
  const scope = definition.period === 'monthly' ? ' trong tháng này' : definition.period === 'daily' ? ' trong ngày hôm nay' : '';
  return (
    `Công ty đã dùng ${used}/${limitValue ?? 0} ${definition.unit}${scope} (${definition.label}). ` +
    'Đã hết hạn mức của gói hiện tại; hãy liên hệ quản trị hệ thống để nâng gói hoặc mua thêm.'
  );
}

/** Thông báo tiếng Việt khi gói không cho dùng tài nguyên này (chế độ `blocked`). */
export function limitBlockedMessage(definition: Pick<LimitResourceDefinition, 'label'>): string {
  return (
    `Gói hiện tại của công ty không bao gồm "${definition.label}". ` +
    'Hãy liên hệ quản trị hệ thống để nâng gói hoặc mua thêm.'
  );
}

/** Thông báo tiếng Việt khi tính năng bị tắt. */
export function featureDisabledMessage(definition: Pick<FeatureDefinition, 'label'>): string {
  return (
    `Tính năng "${definition.label}" chưa được bật cho công ty. ` +
    'Hãy liên hệ quản trị hệ thống để nâng gói hoặc bật tính năng này.'
  );
}

/** Thông báo tiếng Việt khi hết hạn dùng thử và tenant được cấu hình chặn tạo mới (`block_create`). */
export function trialExpiredMessage(): string {
  return (
    'Gói dùng thử của công ty đã hết hạn nên chưa thể tạo mới. ' +
    'Hãy liên hệ quản trị hệ thống để chuyển sang gói chính thức.'
  );
}

/** `GET /plans/:planId/tenants`: tenant đang dùng gói. */
export interface PlanTenantRef {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly trialEndsAt: string | null;
}

/** Thân `POST /plans/:planId/preview` là `SavePlanRequest` (gói chưa lưu). */
export interface PlanPreviewResult {
  readonly planId: string;
  readonly tenants: readonly {
    readonly tenantId: string;
    readonly slug: string;
    readonly name: string;
    /** Tài nguyên sẽ vượt hạn mức mới (mức dùng thật) nếu lưu. Tenant có ghi đè cho tài nguyên đó không bị tính. */
    readonly exceeded: readonly {
      readonly resourceKey: string;
      readonly used: number;
      readonly newLimitValue: number | null;
      readonly newMode: LimitMode;
      readonly newEnforcement: LimitEnforcementPolicy;
    }[];
    /** Tính năng sẽ bị tắt so với hiện tại. */
    readonly featuresDisabled: readonly string[];
  }[];
}

/** Thân `POST /plans/:planId/clone`. */
export interface ClonePlanRequest {
  readonly key: string;
  readonly name?: string;
}

/** Thân `POST /plans/:planId/assign`. */
export interface AssignPlanRequest {
  readonly tenantIds: readonly string[];
  readonly trialEndsAt?: string | null;
  /** Như `SetTenantSubscriptionRequest.enableModules`. */
  readonly enableModules?: boolean;
}

export interface AssignPlanResult {
  readonly assigned: readonly string[];
  readonly failed: readonly { readonly tenantId: string; readonly reason: string }[];
  /** Phân hệ vừa được kích hoạt cho từng công ty (khi `enableModules`). */
  readonly enabledModules: readonly { readonly tenantId: string; readonly modules: readonly string[] }[];
}

/** `DELETE /tenants/:tenantId/overrides`: đã xoá những ghi đè nào. */
export interface ClearTenantOverridesResult {
  readonly removedLimits: readonly string[];
  readonly removedFeatures: readonly string[];
  readonly view: TenantLimitsAdminView;
}

/** `GET /api/platform/v1/usage-overview?month=YYYY-MM` (chỉ super admin): mức dùng và ước tính phí mọi tenant đang hoạt động. */
export interface UsageOverview {
  /** Tháng (YYYY-MM, giờ Việt Nam) mà tài nguyên theo tháng và ước tính phí tính cho. */
  readonly periodKey: string;
  /** Tháng quá khứ: tài nguyên TỔNG (người dùng, dự án đang có...) vẫn đếm ở hiện tại; ghi chú để giao diện nói rõ. */
  readonly note: string | null;
  readonly generatedAt: string;
  readonly tenants: readonly UsageOverviewTenant[];
}

export interface UsageOverviewTenant {
  readonly tenantId: string;
  readonly slug: string;
  readonly name: string;
  readonly status: string;
  readonly planKey: string | null;
  readonly planName: string | null;
  readonly subscriptionState: SubscriptionState;
  readonly trialEndsAt: string | null;
  readonly daysLeft: number | null;
  readonly resources: readonly {
    readonly resourceKey: string;
    readonly used: number;
    readonly overage: number;
    readonly limitValue: number | null;
    readonly mode: LimitMode;
    readonly state: TenantLimitUsage['state'];
  }[];
  readonly estimate: TenantBillingEstimate;
  /** Có khi không đếm được tenant này (quá 5 giây hoặc lỗi); khi đó `resources` rỗng. */
  readonly error?: string;
}
