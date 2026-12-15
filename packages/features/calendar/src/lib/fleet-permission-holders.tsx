'use client';

import type { CalendarFleetPermissionHolder, CalendarPeopleTree } from '@enterprise-platform/contracts-calendar';
import { Popconfirm, SearchableSelect } from '@enterprise-platform/shared-ui';
import { Loader2, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { HelpTip, Notice } from './fields';
import ui from './calendar-ui.module.css';
import parts from './fleet-requests.module.css';

/** Nguồn quyền của một người, để hiện cạnh tên: "gán trực tiếp", "theo vai trò X", "theo quyền Cấu hình Lịch biểu". */
export function holderSources(holder: Pick<CalendarFleetPermissionHolder, 'direct' | 'roles' | 'viaSettings'>): string {
  return [
    holder.direct ? 'gán trực tiếp' : '',
    holder.roles.length > 0 ? `theo vai trò ${holder.roles.join(', ')}` : '',
    holder.viaSettings ? 'theo quyền Cấu hình Lịch biểu' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * Danh sách người giữ một quyền (Duyệt đăng ký xe hoặc Điều chỉnh lịch điều xe): người theo vai trò hiện mờ kèm tên vai trò (chỉ đổi ở Vai trò và
 * phân quyền); người gán trực tiếp có nút gỡ. Quản trị tenant thêm người bằng cách cấp quyền bổ sung gán trực tiếp (đúng cơ chế màn Phân quyền, có
 * ghi nhật ký); người khác chỉ xem. Mỗi thay đổi hỏi xác nhận trước.
 */
export function PermissionHolders({
  title,
  help,
  permissionName,
  holders,
  people,
  canGrant,
  onChange,
}: {
  readonly title: string;
  /** Giải thích quyền, chỉ hiện trong tooltip dấu ?. */
  readonly help: string;
  /** Tên quyền trong câu xác nhận, ví dụ "Điều chỉnh lịch điều xe (đã duyệt)". */
  readonly permissionName: string;
  readonly holders: readonly CalendarFleetPermissionHolder[];
  readonly people: CalendarPeopleTree['people'];
  readonly canGrant: boolean;
  /** Cấp (true) hoặc gỡ (false) quyền gán trực tiếp cho một người; ném lỗi tiếng Việt khi không được. */
  readonly onChange: (userId: string, grant: boolean) => Promise<void>;
}) {
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const held = useMemo(() => new Set(holders.map((holder) => holder.userId)), [holders]);
  const candidates = people.filter((person) => !held.has(person.userId.toLowerCase()));
  const pickedName = people.find((person) => person.userId === picked)?.name ?? '';

  const run = async (userId: string, grant: boolean) => {
    setBusy(true);
    setError('');
    try {
      await onChange(userId, grant);
      setPicked('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được. Vui lòng thử lại.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={parts.holderBlock} aria-label={title}>
      <span className={ui.labelRow}>
        <strong>{title}</strong>
        <HelpTip text={help} />
      </span>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {holders.length === 0 ? <p className={ui.mutedText}>Chưa có ai.</p> : null}
      <div className={parts.holderChips}>
        {holders.map((holder) => {
          const sources = holderSources(holder);
          return (
            <span key={holder.userId} className={`${parts.holderChip} ${holder.direct ? '' : parts.holderChipFixed}`} title={sources}>
              <span className={parts.holderName}>{holder.name}</span>
              <span className={parts.holderSource}>{sources}</span>
              {holder.direct && canGrant ? (
                <Popconfirm title={`Gỡ quyền ${permissionName} của ${holder.name}?`} description="Chỉ gỡ quyền gán trực tiếp; quyền theo vai trò (nếu có) giữ nguyên." okText="Gỡ quyền" cancelText="Giữ lại" disabled={busy} onConfirm={() => run(holder.userId, false)}>
                  <button type="button" className={parts.holderRemove} aria-label={`Gỡ quyền của ${holder.name}`} disabled={busy}>
                    <X size={13} aria-hidden />
                  </button>
                </Popconfirm>
              ) : null}
            </span>
          );
        })}
      </div>
      {canGrant ? (
        <div>
          <SearchableSelect
            options={candidates.map((person) => ({ value: person.userId, label: [person.name, person.positionName].filter(Boolean).join(' · ') }))}
            value={picked}
            placeholder="Thêm người"
            searchPlaceholder="Tìm người"
            emptyText="Không còn ai để thêm"
            disabled={busy}
            onChange={setPicked}
          />
          {picked ? (
            <div className={parts.toolRow} role="group" aria-label="Xác nhận cấp quyền">
              <span>
                Cấp quyền <strong>{permissionName}</strong> cho <strong>{pickedName}</strong>?
              </span>
              <button type="button" className={ui.btnPrimary} disabled={busy} onClick={() => void run(picked, true)}>
                {busy ? <Loader2 size={16} className={ui.spin} aria-hidden /> : null}
                Cấp quyền
              </button>
              <button type="button" className={ui.btnGhost} disabled={busy} onClick={() => setPicked('')}>
                Bỏ qua
              </button>
            </div>
          ) : null}
        </div>
      ) : (
        <p className={ui.mutedText}>Cần quản trị phân quyền để thay đổi.</p>
      )}
    </section>
  );
}
