'use client';

import { OrgPeopleBrowser, pruneUnitsToIds, type TreePerson } from '@enterprise-platform/shared-ui';
import { useMemo, useState, type ReactNode } from 'react';
import styles from './chat.module.scss';
import { useOrganizationIndex } from './people-directory';
import { UserAvatar } from './user-avatar';

type ViewMode = 'flat' | 'unit';
const NO_OMIT: ReadonlySet<string> = new Set();

/**
 * Thành viên của một nhóm, xem theo hai cách: "Danh sách" (phẳng) và "Theo phòng ban" (nhóm theo đơn vị của sơ đồ tổ chức,
 * thu gọn được, hiện số người mỗi đơn vị, kèm chức danh). Người không còn trong danh bạ (đã nghỉ) vào mục "Chưa có đơn vị".
 * Nút mời ra (nếu có quyền) do nơi dùng vẽ qua `renderRemove`.
 */
export function GroupMembers({
  memberIds,
  me,
  nameOf,
  canRemove,
  renderRemove,
  renderRow,
}: {
  readonly memberIds: readonly string[];
  readonly me: string;
  readonly nameOf: (userId: string) => string;
  /** Có quyền mời người ra (chủ nhóm). */
  readonly canRemove: boolean;
  readonly renderRemove: (userId: string) => ReactNode;
  /** Thay cả dòng thành viên (hộp "Thành viên nhóm" của Thông tin hội thoại vẽ nhãn vai trò và menu riêng); vắng thì dòng mặc định. */
  readonly renderRow?: (userId: string, position?: string | null) => ReactNode;
}) {
  const [mode, setMode] = useState<ViewMode>('flat');
  const { index, status } = useOrganizationIndex(mode === 'unit', NO_OMIT);
  const isMe = (userId: string) => userId.toLowerCase() === me.toLowerCase();
  const memberSet = useMemo(() => new Set(memberIds.map((id) => id.toLowerCase())), [memberIds]);

  const tree = useMemo(() => {
    if (!index) return null;
    const units = pruneUnitsToIds(index.roots, memberSet);
    const loose: TreePerson[] = index.unassigned.filter((person) => memberSet.has(person.userId));
    // Thành viên không có trong danh bạ (tài khoản đã khoá): vẫn hiện, xếp vào "Chưa có đơn vị".
    for (const id of memberIds) if (!index.byId.has(id.toLowerCase())) loose.push({ userId: id.toLowerCase(), name: nameOf(id), positionName: null });
    return { units, loose };
  }, [index, memberSet, memberIds, nameOf]);

  const row = (userId: string, position?: string | null) =>
    renderRow ? (
      renderRow(userId, position)
    ) : (
    <>
      <UserAvatar userId={userId} size={30} />
      <span className={styles.memberName}>
        {nameOf(userId)}
        {isMe(userId) ? ' (bạn)' : ''}
        {position ? <small> · {position}</small> : null}
      </span>
      {canRemove && !isMe(userId) ? renderRemove(userId) : null}
    </>
    );

  return (
    <div className={styles.groupMembers}>
      <div className={styles.pickTabs} role="tablist" aria-label="Cách xem thành viên">
        <button type="button" role="tab" aria-selected={mode === 'flat'} className={mode === 'flat' ? `${styles.pickTab} ${styles.pickTabOn}` : styles.pickTab} onClick={() => setMode('flat')}>
          Danh sách
        </button>
        <button type="button" role="tab" aria-selected={mode === 'unit'} className={mode === 'unit' ? `${styles.pickTab} ${styles.pickTabOn}` : styles.pickTab} onClick={() => setMode('unit')}>
          Theo phòng ban
        </button>
      </div>
      <div className={styles.groupMembersScroll}>
        {mode === 'flat' ? (
          memberIds.map((userId) =>
            renderRow ? (
              <div key={userId}>{row(userId)}</div>
            ) : (
              <div key={userId} className={styles.memberRow}>
                {row(userId)}
              </div>
            ),
          )
        ) : tree ? (
          <OrgPeopleBrowser
            units={tree.units}
            loose={tree.loose}
            openAll={memberIds.length <= 60}
            renderPerson={(person) => row(person.userId, person.positionName)}
          />
        ) : status === 'error' ? (
          <p className={styles.emptyList} role="alert">
            Không tải được sơ đồ tổ chức. Chuyển về "Danh sách" để xem thành viên.
          </p>
        ) : (
          <p className={styles.emptyList}>Đang tải sơ đồ tổ chức…</p>
        )}
      </div>
    </div>
  );
}
