export const WORKSPACE_USER_SETTINGS_STORE = 'WORKSPACE_USER_SETTINGS_STORE';

/** Một dòng `workspace_schema.user_settings` (migration 0054): tuỳ chọn riêng của một người dùng theo khoá. */
export interface StoredUserSetting {
  readonly value: unknown;
  readonly updatedAt: Date;
}

/**
 * Kho tuỳ chọn riêng của người dùng. Mọi hàm nhận `userId` do service lấy từ người gọi đã xác minh (không bao giờ từ dữ liệu
 * request), nên không có đường đọc / ghi tuỳ chọn của người khác.
 */
export interface WorkspaceUserSettingsStore {
  get(tenantId: string, userId: string, key: string): Promise<StoredUserSetting | undefined>;
  /** Ghi đè (tạo nếu chưa có); trả bản vừa lưu. */
  put(tenantId: string, userId: string, key: string, value: unknown): Promise<StoredUserSetting>;
}
