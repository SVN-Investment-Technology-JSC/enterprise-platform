import { composeTenantEmail, normalizeTenantEmailSuffix } from '@enterprise-platform/contracts-identity';

export function organizationNamePatch(name: string) {
  return { name };
}

export function tenantSlugPatch(slug: string) {
  const databaseIdentifier = slug.replaceAll('-', '_');
  return {
    slug,
    databaseName: databaseIdentifier,
    secretRef: slug
      ? `TENANT_${databaseIdentifier.toUpperCase()}_DATABASE_URL`
      : '',
  };
}

export function sanitizeEmailLocal(value: string): string {
  return value.split('@', 1)[0];
}

/** Ô đuôi khi đang gõ: chỉ chữ cái và dấu chấm, bỏ chấm đầu (giữ chấm cuối để gõ tiếp `com.vn`). */
export function sanitizeEmailSuffix(value: string): string {
  return value.toLowerCase().replace(/[^a-z.]/g, '').replace(/^\.+/, '').replace(/\.{2,}/g, '.');
}

/** Email quản trị viên `<local>@<slug>.<đuôi>`; đuôi tuỳ công ty (.com, .vn, .com.vn...), mặc định `com`. */
export function tenantAdminEmail(local: string, tenantSlug: string, suffix = 'com'): string {
  return composeTenantEmail(local, tenantSlug, normalizeTenantEmailSuffix(suffix));
}
