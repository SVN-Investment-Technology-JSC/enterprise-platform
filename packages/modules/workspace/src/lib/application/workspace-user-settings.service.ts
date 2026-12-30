import {
  PROJECT_TABS_SETTING_KEY,
  PROJECT_TAB_CONFIG_MAX_BYTES,
  parseProjectTabConfig,
  projectTabConfigBytes,
  type WorkspaceUserSettingResponse,
} from '@enterprise-platform/contracts-workspace';
import { WorkspaceError, WorkspaceValidationError } from '../domain/workspace.error.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { StoredUserSetting, WorkspaceUserSettingsStore } from './workspace-user-settings.port.js';

/** Một khoá tuỳ chọn được phép lưu: đọc / chuẩn hoá giá trị, trả lỗi tiếng Việt khi sai dạng hoặc quá cỡ. */
interface SettingDefinition {
  readonly normalize: (raw: unknown) => unknown;
}

/** Chỉ các khoá liệt kê ở đây; khoá lạ coi như không có (404), để kho không thành chỗ chứa dữ liệu tuỳ ý. */
const SETTINGS: Readonly<Record<string, SettingDefinition>> = {
  [PROJECT_TABS_SETTING_KEY]: {
    normalize: (raw) => {
      const config = parseProjectTabConfig(raw);
      if (!config) throw new WorkspaceValidationError('Cấu hình tab không đúng dạng.');
      if (projectTabConfigBytes(config) > PROJECT_TAB_CONFIG_MAX_BYTES) {
        throw new WorkspaceValidationError('Cấu hình tab quá lớn: bớt tab tự tạo hoặc điều kiện lọc.');
      }
      return config;
    },
  },
};

class UserSettingNotFoundError extends WorkspaceError {
  constructor() {
    super('NOT_FOUND', 'Không có tuỳ chọn này.', 404);
    Object.setPrototypeOf(this, UserSettingNotFoundError.prototype);
  }
}

/**
 * Tuỳ chọn riêng của người dùng trong Workspace (hiện có tab Danh sách dự án). Chỉ đọc / ghi tuỳ chọn của CHÍNH người gọi:
 * `userId` luôn lấy từ người gọi đã xác minh, request không chọn được người khác. Không cần quyền ghi dự án: đây là tuỳ chọn
 * hiển thị của riêng người đó, ai dùng được Workspace cũng lưu được.
 */
export class WorkspaceUserSettingsService {
  constructor(private readonly store: WorkspaceUserSettingsStore) {}

  async get(actor: WorkspaceActor, key: string): Promise<WorkspaceUserSettingResponse> {
    const definition = this.definition(key);
    const stored = await this.store.get(actor.tenantId, actor.userId, key);
    if (!stored) return this.response(key, undefined);
    try {
      return this.response(key, { ...stored, value: definition.normalize(stored.value) });
    } catch {
      // Dữ liệu cũ hỏng thì coi như chưa lưu (web dùng mặc định), không báo lỗi khi đọc.
      return this.response(key, undefined);
    }
  }

  async put(actor: WorkspaceActor, key: string, body: unknown): Promise<WorkspaceUserSettingResponse> {
    const definition = this.definition(key);
    if (!body || typeof body !== 'object' || !('value' in body)) {
      throw new WorkspaceValidationError('Thiếu giá trị cần lưu.');
    }
    const value = definition.normalize((body as { value: unknown }).value);
    const stored = await this.store.put(actor.tenantId, actor.userId, key, value);
    return this.response(key, stored);
  }

  private definition(key: string): SettingDefinition {
    const definition = Object.prototype.hasOwnProperty.call(SETTINGS, key) ? SETTINGS[key] : undefined;
    if (!definition) throw new UserSettingNotFoundError();
    return definition;
  }

  private response(key: string, stored: StoredUserSetting | undefined): WorkspaceUserSettingResponse {
    return stored
      ? { key, value: stored.value, updatedAt: stored.updatedAt.toISOString() }
      : { key, value: null, updatedAt: null };
  }
}
