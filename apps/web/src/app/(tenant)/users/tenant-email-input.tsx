'use client';

import { sanitizeTenantEmailSuffix, splitTenantEmailInput } from './tenant-user-email';

/**
 * Ô email tài khoản trong tenant: `[tên] @<slug>. [đuôi]`. Slug cố định (đăng nhập tìm tenant theo nhãn sau @), đuôi
 * sửa được vì mỗi công ty dùng một đuôi riêng (.com, .vn, .com.vn...).
 */
export function TenantEmailInput({
  id,
  tenantSlug,
  local,
  suffix,
  readOnly,
  required,
  onChange,
}: {
  readonly id?: string;
  readonly tenantSlug: string;
  readonly local: string;
  readonly suffix: string;
  readonly readOnly?: boolean;
  readonly required?: boolean;
  readonly onChange: (next: { local: string; suffix: string }) => void;
}) {
  return (
    <span className="flex items-center overflow-hidden rounded-md border border-[#e5e7eb] focus-within:border-[#ffc90a]">
      <input
        id={id}
        required={required}
        autoComplete="username"
        aria-label={id ? undefined : "Tên email"}
        readOnly={readOnly}
        className="h-9 min-w-0 flex-1 bg-white px-2.5 text-[14px] outline-none read-only:bg-[#f6f7f9] read-only:text-slate-600"
        value={local}
        onChange={(e) => {
          const next = splitTenantEmailInput(e.target.value, tenantSlug);
          onChange({ local: next.local, suffix: next.suffix ?? suffix });
        }}
      />
      <span className="flex h-9 shrink-0 items-center border-l border-[#e5e7eb] bg-[#f6f7f9] pl-2.5 text-[14px] text-slate-500">
        @{tenantSlug}.
      </span>
      <input
        aria-label="Đuôi tên miền email"
        title="Đuôi tên miền email, ví dụ com, vn, com.vn"
        required={required}
        readOnly={readOnly}
        size={Math.max(3, suffix.length + 1)}
        className="h-9 w-auto max-w-[96px] shrink-0 bg-[#f6f7f9] pr-2.5 text-[14px] text-slate-700 outline-none read-only:text-slate-500"
        value={suffix}
        onChange={(e) => onChange({ local, suffix: sanitizeTenantEmailSuffix(e.target.value) })}
      />
    </span>
  );
}
