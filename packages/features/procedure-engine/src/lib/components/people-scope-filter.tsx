'use client';

import type { TenantOrganizationSnapshot } from '@enterprise-platform/contracts-organization';
import { buildPeopleIndex, OrgPeopleTree, type PeopleIndex } from '@enterprise-platform/shared-ui';
import { ChevronDown, Users } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import styles from './people-scope-filter.module.scss';

/** Chỉ mục cây phòng ban và người từ sơ đồ tổ chức: mỗi người một lần (lấy đơn vị đầu tiên), bỏ node chức danh. */
export function buildScopeIndex(organization: TenantOrganizationSnapshot | undefined): PeopleIndex | null {
  if (!organization?.units || !organization.members) return null;
  const units = organization.units.filter((unit) => unit.typeCategory !== 'position');
  const seen = new Set<string>();
  const people = [];
  for (const member of organization.members) {
    if (seen.has(member.userId)) continue;
    seen.add(member.userId);
    people.push({ userId: member.userId, name: member.displayName, positionName: member.positionName ?? null, unitId: member.unitId ?? null });
  }
  return buildPeopleIndex({
    units: units.map((unit) => ({ id: unit.id, name: unit.name, parentId: unit.parentId ?? null, sortOrder: unit.sortOrder ?? 0 })),
    people,
  });
}

/** Nhãn nút: "Nhân viên / Phòng ban", hoặc tên người, hoặc "N người". */
export function scopeLabel(selected: readonly string[], index: PeopleIndex | null): string {
  if (selected.length === 0) return 'Nhân viên / Phòng ban';
  if (selected.length === 1) return index?.byId.get(selected[0])?.name ?? '1 người';
  return `${selected.length} người`;
}

/**
 * Lọc hồ sơ theo người tạo: mở cây sơ đồ tổ chức, tích cả phòng ban (gồm phòng con) hoặc từng nhân viên. Đóng khi bấm ra ngoài hoặc Esc.
 */
export function PeopleScopeFilter({
  organization,
  selected,
  onChange,
}: {
  readonly organization: TenantOrganizationSnapshot | undefined;
  readonly selected: readonly string[];
  readonly onChange: (next: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const index = useMemo(() => buildScopeIndex(organization), [organization]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event: MouseEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!index) return null;
  const active = selected.length > 0;
  return (
    <div ref={root} className={styles.root}>
      <button
        type="button"
        className={active ? `${styles.button} ${styles.buttonActive}` : styles.button}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Lọc theo người tạo: chọn nhân viên hoặc cả phòng ban"
        onClick={() => setOpen((value) => !value)}
      >
        <Users size={14} aria-hidden />
        <span className={styles.label}>{scopeLabel(selected, index)}</span>
        <ChevronDown size={14} aria-hidden />
      </button>
      {open ? (
        <div className={styles.panel} role="dialog" aria-label="Lọc theo nhân viên hoặc phòng ban">
          <div className={styles.head}>
            <strong>Người tạo</strong>
            <button type="button" className={styles.clear} disabled={!active} onClick={() => onChange([])}>
              Bỏ chọn
            </button>
          </div>
          <div className={styles.tree}>
            <OrgPeopleTree index={index} selected={selected} fill searchPlaceholder="Tìm phòng ban hoặc nhân viên" onChange={onChange} />
          </div>
        </div>
      ) : null}
    </div>
  );
}
