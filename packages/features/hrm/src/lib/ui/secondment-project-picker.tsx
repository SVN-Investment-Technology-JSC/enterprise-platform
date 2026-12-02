'use client';

import { useMemo } from 'react';
import { X } from 'lucide-react';
import { HRM_SECONDMENT_MAX_PROJECTS, type HrmSecondmentProject } from '@enterprise-platform/contracts-hrm';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { SECONDMENT_CONTROL_HEIGHT } from './secondment-dialog';

export interface WorkspaceProjectOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  /** Trạng thái dự án Workspace (completed, cancelled, active...). */
  readonly status?: string;
}

const STATUS_NOTES: Readonly<Record<string, string>> = {
  completed: 'Đã hoàn thành',
  cancelled: 'Đã huỷ',
  on_hold: 'Tạm dừng',
};

export const projectOptionLabel = (project: Pick<WorkspaceProjectOption, 'code' | 'name'>): string =>
  `${project.code} - ${project.name}`;

/**
 * Ô chọn NHIỀU dự án liên quan (chỉ là thông tin lưu trữ): các dự án đã chọn hiện thành chip bỏ được, ô bên dưới là danh sách
 * xổ ra có ô tìm (không dấu, theo mã và tên) gồm TOÀN BỘ dự án người dùng xem được, kể cả dự án đã đóng. Dự án đã chọn không
 * còn trong danh sách xổ ra; tối đa 20 dự án.
 */
export function SecondmentProjectPicker({
  projects,
  value,
  onChange,
  loading = false,
  disabled = false,
}: {
  projects: readonly WorkspaceProjectOption[];
  value: readonly HrmSecondmentProject[];
  onChange: (next: HrmSecondmentProject[]) => void;
  loading?: boolean;
  disabled?: boolean;
}) {
  const selectedIds = useMemo(() => new Set(value.map((entry) => entry.id)), [value]);
  const full = value.length >= HRM_SECONDMENT_MAX_PROJECTS;
  const options = useMemo(
    () =>
      projects
        .filter((project) => !selectedIds.has(project.id))
        .map((project) => ({
          value: project.id,
          label: projectOptionLabel(project),
          ...(project.status && STATUS_NOTES[project.status] ? { badge: STATUS_NOTES[project.status] } : {}),
        })),
    [projects, selectedIds],
  );
  const add = (id: string) => {
    if (!id || selectedIds.has(id) || full) return;
    const project = projects.find((entry) => entry.id === id);
    if (project) onChange([...value, { id: project.id, label: projectOptionLabel(project) }]);
  };
  return (
    <div className="space-y-2.5" data-testid="secondment-project-picker">
      {value.length > 0 ? (
        <ul className="flex flex-wrap gap-2" aria-label="Dự án liên quan đã chọn">
          {value.map((entry) => (
            <li
              key={entry.id}
              className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 py-1 pr-1 pl-3 text-[13px] text-blue-900"
            >
              <span className="min-w-0 max-w-[420px] truncate" title={entry.label || entry.id}>
                {entry.label || entry.id}
              </span>
              <button
                type="button"
                aria-label={`Bỏ dự án ${entry.label || entry.id}`}
                disabled={disabled}
                className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-blue-500 hover:bg-blue-100 hover:text-blue-800 disabled:opacity-50"
                onClick={() => onChange(value.filter((item) => item.id !== entry.id))}
              >
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <SearchableSelect
        height={SECONDMENT_CONTROL_HEIGHT}
        options={options}
        value=""
        searchInDropdown
        disabled={disabled || full}
        placeholder={
          full
            ? `Đã chọn đủ ${HRM_SECONDMENT_MAX_PROJECTS} dự án`
            : loading
              ? 'Đang tải danh sách dự án…'
              : value.length
                ? 'Thêm dự án khác…'
                : 'Chọn dự án liên quan'
        }
        searchPlaceholder="Tìm theo mã hoặc tên dự án"
        emptyText={loading ? 'Đang tải…' : projects.length ? 'Không có dự án phù hợp.' : 'Chưa có dự án nào để chọn.'}
        dropdownMinWidth={420}
        onChange={add}
      />
      <p className="flex items-center justify-between gap-3 text-[12px] text-slate-500">
        <span>Chỉ là thông tin lưu trữ: không ảnh hưởng quyền, người duyệt hay quản lý tạm thời.</span>
        <span className="flex shrink-0 items-center gap-3">
          {value.length > 1 ? (
            <button type="button" className="text-blue-700 hover:underline disabled:opacity-50" disabled={disabled} onClick={() => onChange([])}>
              Bỏ chọn hết
            </button>
          ) : null}
          <span>
            Đã chọn {value.length}/{HRM_SECONDMENT_MAX_PROJECTS}
          </span>
        </span>
      </p>
    </div>
  );
}
