export interface TenantMember {
  readonly userId: string;
  readonly displayName: string;
}

/**
 * Danh sách nhân sự cho ô chọn người phụ trách: mỗi người một dòng. Sơ đồ tổ chức của lõi có thể trả cùng một người
 * nhiều lần (người thuộc nhiều đơn vị, kiêm nhiệm nhiều vị trí); ô chọn không được hiện trùng. Bỏ dòng thiếu mã hoặc
 * tên, xếp theo tên tiếng Việt.
 */
export function uniqueMembers(members: readonly Partial<TenantMember>[] | undefined): TenantMember[] {
  const byId = new Map<string, TenantMember>();
  for (const member of members ?? []) {
    const userId = member.userId?.trim();
    const displayName = member.displayName?.trim();
    if (!userId || !displayName) continue;
    const key = userId.toLowerCase();
    if (!byId.has(key)) byId.set(key, { userId, displayName });
  }
  return [...byId.values()].sort((left, right) => left.displayName.localeCompare(right.displayName, 'vi', { sensitivity: 'base' }));
}
