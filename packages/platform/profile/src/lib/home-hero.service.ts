import {
  buildHomeHeroResponse,
  homeHeroContrastIssues,
  isTenantAdmin,
  mergeHomeHero,
  sanitizeHomeHeroOverrides,
  tenantActionHeld,
  type HomeHeroOverrides,
  type HomeHeroResponse,
  type TenantUserPrincipal,
} from '@enterprise-platform/contracts-identity';
import type { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { loadHomeHero, saveHomeHero } from './home-hero.store.js';

/**
 * Khối chào Trang chủ: tuỳ chỉnh theo người dùng (ai cũng chỉnh được của mình) và mặc định chung của công ty
 * (quản trị tenant hoặc người có `core.appearance.manage`). Chữ không đạt tương phản thì bị từ chối khi lưu.
 */
export class HomeHeroService {
  constructor(private readonly access: Pick<TenantCoreAccess, 'pool' | 'transaction'>) {}

  async get(principal: TenantUserPrincipal): Promise<HomeHeroResponse> {
    const rows = await loadHomeHero(await this.access.pool(principal.tenantId), principal.userId);
    return buildHomeHeroResponse(rows.company, rows.user, rows.updatedAt);
  }

  /** Thay toàn bộ tuỳ chỉnh của chính mình; `{}` là về mặc định. Giá trị sai thì từ chối cả lượt. */
  async saveMine(principal: TenantUserPrincipal, input: unknown): Promise<HomeHeroResponse> {
    const settings = this.parse(input);
    return this.access.transaction(principal.tenantId, async (db) => {
      const rows = await loadHomeHero(db, principal.userId);
      this.requireReadable(mergeHomeHero(rows.company, settings));
      await saveHomeHero(db, principal.userId, settings, principal.userId);
      const after = await loadHomeHero(db, principal.userId);
      return buildHomeHeroResponse(after.company, after.user, after.updatedAt);
    });
  }

  /** Đặt mặc định chung cho cả công ty; người dùng ghi đè được. */
  async saveCompany(principal: TenantUserPrincipal, input: unknown): Promise<HomeHeroResponse> {
    if (!isTenantAdmin(principal.roles) && !principal.permissions.includes('tenant.manage') && !tenantActionHeld(principal.permissions, 'core.appearance.manage')) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', message: 'Bạn không có quyền đặt mặc định khối chào cho công ty.' });
    }
    const settings = this.parse(input);
    this.requireReadable(mergeHomeHero(settings, undefined));
    return this.access.transaction(principal.tenantId, async (db) => {
      await saveHomeHero(db, null, settings, principal.userId);
      const after = await loadHomeHero(db, principal.userId);
      return buildHomeHeroResponse(after.company, after.user, after.updatedAt);
    });
  }

  private parse(input: unknown): HomeHeroOverrides {
    const body = input && typeof input === 'object' ? (input as { settings?: unknown }).settings : undefined;
    const { value, errors } = sanitizeHomeHeroOverrides(body ?? {});
    if (errors.length > 0) throw new BadRequestException({ code: 'INVALID_HOME_HERO', message: errors[0], errors });
    return value;
  }

  private requireReadable(settings: ReturnType<typeof mergeHomeHero>): void {
    const issues = homeHeroContrastIssues(settings);
    if (issues.length === 0) return;
    const first = issues[0];
    throw new BadRequestException({
      code: 'HOME_HERO_LOW_CONTRAST',
      message: `${first?.label} chưa đủ rõ trên nền (tương phản ${first?.ratio}:1, cần tối thiểu ${first?.min}:1). Hãy chọn màu chữ tương phản hơn.`,
      errors: issues.map((issue) => `${issue.label}: ${issue.ratio}:1 (cần ${issue.min}:1)`),
    });
  }
}
