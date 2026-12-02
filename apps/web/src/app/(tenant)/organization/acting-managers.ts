'use client';

import type { OrganizationActingManager } from '@enterprise-platform/contracts-organization';
import { authFetch } from '@enterprise-platform/shared-ui';
import { useEffect, useState } from 'react';

const short = (value: string) => {
  const [, m, d] = value.split('-');
  return `${d}/${m}`;
};

/** Nhãn ngoài cây: "QLTT: Nguyễn A (05/12–20/12)". */
export function actingManagerLabel(acting: Pick<OrganizationActingManager, 'managerName' | 'fromDate' | 'toDate'>): string {
  return `QLTT: ${acting.managerName ?? 'Quản lý tạm thời'} (${short(acting.fromDate)}–${short(acting.toDate)})`;
}

/**
 * Quản lý trực tiếp tạm thời (lệnh điều động đã có hiệu lực) chưa kết thúc, theo nhân viên. Lỗi hoặc chưa có quyền xem tổ chức
 * thì rỗng: nhãn chỉ là thông tin thêm, không chặn màn hình.
 */
export function useActingManagers(userId?: string): ReadonlyMap<string, readonly OrganizationActingManager[]> {
  const [byUser, setByUser] = useState<ReadonlyMap<string, readonly OrganizationActingManager[]>>(new Map());
  useEffect(() => {
    let alive = true;
    const query = userId ? `?userId=${encodeURIComponent(userId)}` : '';
    void authFetch(`/api/platform/v1/tenant-organization/acting-managers${query}`, { cache: 'no-store' })
      .then(async (response) => (response.ok ? ((await response.json()) as OrganizationActingManager[]) : []))
      .catch(() => [] as OrganizationActingManager[])
      .then((rows) => {
        if (!alive) return;
        const map = new Map<string, OrganizationActingManager[]>();
        for (const row of Array.isArray(rows) ? rows : []) map.set(row.userId, [...(map.get(row.userId) ?? []), row]);
        setByUser(map);
      });
    return () => {
      alive = false;
    };
  }, [userId]);
  return byUser;
}
