import {
  defaultLoginTheme,
  loginThemeContrastIssues,
  resolveLoginTheme,
  sanitizeLoginThemeOverrides,
  type LoginThemeConfig,
  type LoginThemeResponse,
} from '@enterprise-platform/contracts-identity';
import { BadRequestException } from '@nestjs/common';
import type { LoginThemeStore } from './login-theme.store.js';

export interface LoginThemeAdminResponse extends LoginThemeConfig {
  /** Giao diện đã ghép (đúng thứ trang đăng nhập sẽ vẽ), để trang cấu hình xem trước. */
  readonly theme: LoginThemeResponse;
}

export interface LoginThemeServiceOptions {
  /** Thời gian giữ bản đọc từ DB trong bộ nhớ (ms); lưu xong thì xoá ngay. */
  readonly cacheMs?: number;
  /** Số lần đọc công khai tối đa mỗi IP trong một phút. */
  readonly perMinute?: number;
  readonly now?: () => number;
}

/**
 * Giao diện đăng nhập chung của nền tảng. Đọc công khai (không cần đăng nhập) chỉ trả `LoginThemeResponse`: màu, chữ đăng nhập,
 * cờ bật tắt, không có thông tin nào khác; lỗi DB hay chưa cấu hình thì trả mặc định trong code để trang đăng nhập không bao giờ hỏng.
 */
export class LoginThemeService {
  private cached: { readonly value: LoginThemeResponse; readonly expiresAt: number } | undefined;
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  private readonly cacheMs: number;
  private readonly perMinute: number;
  private readonly now: () => number;

  constructor(private readonly store: LoginThemeStore, options: LoginThemeServiceOptions = {}) {
    this.cacheMs = options.cacheMs ?? 30_000;
    this.perMinute = options.perMinute ?? 120;
    this.now = options.now ?? Date.now;
  }

  /** Giới hạn tốc độ đọc công khai theo IP (cửa sổ cố định 1 phút, trong bộ nhớ từng bản API). `false` là vượt giới hạn. */
  allow(ip: string): boolean {
    const now = this.now();
    if (this.hits.size > 5000) for (const [key, entry] of this.hits) if (entry.resetAt <= now) this.hits.delete(key);
    const entry = this.hits.get(ip);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(ip, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    entry.count += 1;
    return entry.count <= this.perMinute;
  }

  async publicTheme(): Promise<LoginThemeResponse> {
    const now = this.now();
    if (this.cached && this.cached.expiresAt > now) return this.cached.value;
    let value: LoginThemeResponse;
    try {
      value = resolveLoginTheme((await this.store.load()).overrides);
    } catch {
      value = defaultLoginTheme();
    }
    this.cached = { value, expiresAt: now + this.cacheMs };
    return value;
  }

  async get(): Promise<LoginThemeAdminResponse> {
    const config = await this.store.load();
    return { ...config, theme: resolveLoginTheme(config.overrides) };
  }

  /** Thay toàn bộ cấu hình; `{}` là đặt lại mặc định. Giá trị sai hoặc chữ khó đọc thì từ chối cả lượt (không ghi một phần). */
  async save(userId: string, input: unknown): Promise<LoginThemeAdminResponse> {
    const body = input && typeof input === 'object' ? (input as { overrides?: unknown }).overrides : undefined;
    const { value, errors } = sanitizeLoginThemeOverrides(body ?? {});
    if (errors.length > 0) throw new BadRequestException({ code: 'INVALID_LOGIN_THEME', message: errors[0], errors });
    const issues = loginThemeContrastIssues(value);
    if (issues.length > 0) {
      const first = issues[0];
      throw new BadRequestException({
        code: 'LOGIN_THEME_LOW_CONTRAST',
        message: `${first?.label} chưa đủ rõ (tương phản ${first?.ratio}:1, cần tối thiểu ${first?.min}:1). Hãy chọn màu tương phản hơn.`,
        errors: issues.map((issue) => `${issue.label}: ${issue.ratio}:1 (cần ${issue.min}:1)`),
      });
    }
    const config = await this.store.save(value, userId);
    this.cached = undefined;
    return { ...config, theme: resolveLoginTheme(config.overrides) };
  }
}
