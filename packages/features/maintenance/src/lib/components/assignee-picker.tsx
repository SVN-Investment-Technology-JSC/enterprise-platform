'use client';

import type { MaintenanceOccurrence } from '@enterprise-platform/contracts-maintenance';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Pencil } from 'lucide-react';
import { useMemo, useState } from 'react';
import { describeError } from '../maintenance-messages';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { SELECT_CLASS } from '../ui/select-class';
import { cn } from '../utils';

export interface AssigneeMember {
  readonly userId: string;
  readonly displayName: string;
}

/** Giao người (hoặc `null` là bỏ người) cho một phiếu; ném lỗi nếu máy chủ từ chối. */
export type AssignOccurrenceHandler = (id: string, assignee: AssigneeMember | null) => Promise<void>;

/** Giá trị của dòng "Chưa giao người" trong danh sách (không trùng id người dùng nào). */
const NONE = '__none__';

/** Giao hoặc đổi người chỉ cho phiếu chưa đóng, và chỉ người có quyền xử lý phiếu. */
export function canAssignOccurrence(occurrence: MaintenanceOccurrence, canHandle: boolean, onAssign?: AssignOccurrenceHandler): boolean {
  return Boolean(canHandle && onAssign && occurrence.status !== 'completed');
}

/**
 * Ô chọn người phụ trách của một phiếu. Chọn là lưu ngay (không có nút Lưu); lỗi hiện ngay dưới ô để chọn lại.
 * Dòng đầu "Chưa giao người" dùng để bỏ người đang phụ trách.
 */
export function AssigneeSelect({
  occurrence,
  members,
  onAssign,
  onDone,
  className,
}: {
  occurrence: MaintenanceOccurrence;
  members: readonly AssigneeMember[];
  onAssign: AssignOccurrenceHandler;
  /** Gọi sau khi lưu xong (đóng popover). */
  onDone?: () => void;
  className?: string;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const current = occurrence.assigneeId ?? NONE;

  const options = useMemo(() => {
    const list = [{ value: NONE, label: 'Chưa giao người' }, ...members.map((member) => ({ value: member.userId, label: member.displayName }))];
    // Người đang phụ trách đã rời tổ chức (không còn trong danh sách): vẫn hiện tên để biết phiếu đang giao cho ai.
    if (occurrence.assigneeId && !members.some((member) => member.userId === occurrence.assigneeId)) {
      list.push({ value: occurrence.assigneeId, label: occurrence.assigneeName ?? 'Người đã được giao' });
    }
    return list;
  }, [members, occurrence.assigneeId, occurrence.assigneeName]);

  const change = async (value: string) => {
    if (saving || value === current) return;
    const member = value === NONE ? null : (members.find((entry) => entry.userId === value) ?? undefined);
    if (member === undefined) return;
    setSaving(true);
    setError('');
    try {
      await onAssign(occurrence.id, member);
      onDone?.();
    } catch (cause) {
      setError(describeError(cause, 'Không giao được người phụ trách.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={cn('flex min-w-0 flex-col gap-1', className)}>
      <SearchableSelect
        className={SELECT_CLASS}
        height={36}
        options={options}
        value={current}
        placeholder="Tìm tên người phụ trách…"
        emptyText="Không tìm thấy nhân sự phù hợp"
        disabled={saving}
        clearable={false}
        onChange={(value) => void change(value)}
      />
      {saving ? <small className="text-xs text-slate-500">Đang lưu…</small> : null}
      {error ? (
        <small role="alert" className="break-words text-xs text-red-700">
          {error}
        </small>
      ) : null}
    </div>
  );
}

/**
 * Ô "Người phụ trách" của một dòng trong bảng. Có quyền giao thì bấm vào tên để đổi ngay tại dòng (không thêm cột);
 * không có quyền hoặc phiếu đã đóng thì chỉ hiện tên.
 */
export function AssigneeCell({
  occurrence,
  members,
  editable,
  onAssign,
}: {
  occurrence: MaintenanceOccurrence;
  members: readonly AssigneeMember[];
  editable: boolean;
  onAssign?: AssignOccurrenceHandler;
}) {
  const [open, setOpen] = useState(false);
  const label = occurrence.assigneeName ? (
    <span className="break-words text-slate-800">{occurrence.assigneeName}</span>
  ) : (
    <span className="text-slate-400">Chưa giao người</span>
  );
  if (!editable || !onAssign) return label;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={`Đổi người phụ trách: ${occurrence.title}`}
            className="group inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded border-0 bg-transparent p-0 text-left text-sm hover:underline focus-visible:outline-2 focus-visible:outline-blue-600"
            onClick={(event) => event.stopPropagation()}
          />
        }
      >
        {label}
        <Pencil className="size-3 shrink-0 text-slate-400 group-hover:text-blue-700" aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent className="w-72" onClick={(event) => event.stopPropagation()}>
        <div className="flex flex-col gap-2">
          <span className="text-sm font-semibold text-slate-800">Giao người phụ trách</span>
          <AssigneeSelect occurrence={occurrence} members={members} onAssign={onAssign} onDone={() => setOpen(false)} />
          <small className="text-xs text-slate-500">Chọn người để lưu ngay. Chọn “Chưa giao người” để bỏ người phụ trách.</small>
        </div>
      </PopoverContent>
    </Popover>
  );
}
