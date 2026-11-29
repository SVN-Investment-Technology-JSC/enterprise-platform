'use client';

import type { MaintenanceFrequency, MaintenancePriority } from '@enterprise-platform/contracts-maintenance';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { useMemo } from 'react';
import { Checkbox } from '../ui/checkbox';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FormDialog } from '../ui/form-dialog';
import { SELECT_CLASS } from '../ui/select-class';
import { priorityRank, type FrequencyOption } from './matrix-draft';
import { cycleOf } from './matrix-start-date';
import { StartDateField } from './matrix-start-date-field';
import { Pill } from './occurrence-parts';
import type { MatrixImportReview, MatrixImportRow } from './matrix-import-review';

const PRIORITY_OPTIONS = [
  { value: '', label: 'Giữ nguyên' },
  { value: 'High', label: 'Cao' },
  { value: 'Normal', label: 'Thường' },
  { value: 'Low', label: 'Thấp' },
];

/**
 * Xem lại và sửa dữ liệu đọc từ file Excel trước khi nạp vào ma trận nháp. Dòng lỗi hiện rõ lý do (chữ xuống dòng, không
 * bị cắt) để người dùng sửa ngay trong bảng; chỉ các dòng hợp lệ được nạp.
 */
export function MatrixImportDialog({
  review,
  edited,
  assetOptions,
  frequencies,
  procedureOptions,
  busy,
  onPatchRow,
  onClose,
  onConfirm,
}: {
  readonly review: MatrixImportReview;
  /** Người dùng đã sửa ô nào đó: đóng khung sẽ hỏi lại. */
  readonly edited: boolean;
  readonly assetOptions: readonly { value: string; label: string }[];
  readonly frequencies: readonly FrequencyOption[];
  readonly procedureOptions: readonly { value: string; label: string }[];
  readonly busy: boolean;
  readonly onPatchRow: (index: number, patch: Partial<MatrixImportRow>) => void;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}) {
  const labelOf = useMemo(() => new Map(frequencies.map((entry) => [entry.id, entry.label])), [frequencies]);
  const indexOf = useMemo(() => new Map(review.rows.map((row, index) => [row.rowNumber, index])), [review.rows]);

  const columns = useMemo<readonly DataColumn<MatrixImportRow>[]>(
    () => [
      { key: 'row', header: 'Dòng', width: 72, sortValue: (row) => row.rowNumber, render: (row) => <strong>#{row.rowNumber}</strong> },
      {
        key: 'asset',
        header: 'Thiết bị',
        width: 240,
        sortValue: (row) => row.assetName ?? row.assetCode,
        render: (row) => (
          <SearchableSelect
            className={SELECT_CLASS}
            height={34}
            searchInDropdown
            options={assetOptions}
            value={row.assetCode}
            placeholder="Chọn thiết bị…"
            onChange={(value) => onPatchRow(indexOf.get(row.rowNumber) ?? 0, { assetCode: value })}
          />
        ),
      },
      {
        key: 'frequencies',
        header: 'Chu kỳ',
        width: 190,
        sortValue: (row) => row.frequencies.map((id) => labelOf.get(id) ?? id).join(', '),
        render: (row) => (
          <div role="group" aria-label={`Chu kỳ của dòng ${row.rowNumber}`} className="flex flex-wrap gap-x-3 gap-y-1.5">
            {frequencies.map((entry) => (
              <label key={entry.id} className="inline-flex cursor-pointer items-center gap-1.5 text-sm">
                <Checkbox
                  checked={row.frequencies.includes(entry.id)}
                  aria-label={`${entry.label}, dòng ${row.rowNumber}`}
                  onCheckedChange={(checked) => {
                    const next: MaintenanceFrequency[] = checked
                      ? [...row.frequencies, entry.id]
                      : row.frequencies.filter((id) => id !== entry.id);
                    onPatchRow(indexOf.get(row.rowNumber) ?? 0, { frequencies: next });
                  }}
                />
                {entry.label}
              </label>
            ))}
          </div>
        ),
      },
      {
        key: 'startDate',
        header: 'Ngày đến hạn đầu tiên',
        label: 'ngày đến hạn đầu tiên',
        width: 230,
        minWidth: 170,
        sortValue: (row) => row.startDate,
        render: (row) => (
          <StartDateField
            variant="cell"
            value={row.startDate ?? ''}
            emptyMeansToday
            allowClear
            height={32}
            cycles={row.frequencies.map((id) => ({ label: labelOf.get(id) ?? id, cycle: cycleOf(frequencies.find((entry) => entry.id === id) ?? { id }) }))}
            ariaLabel={`Ngày đến hạn đầu tiên, dòng ${row.rowNumber}`}
            onChange={(value) => onPatchRow(indexOf.get(row.rowNumber) ?? 0, { startDate: value || undefined })}
          />
        ),
      },
      {
        key: 'procedure',
        header: 'Quy trình',
        width: 220,
        sortValue: (row) => row.procedureCode,
        render: (row) => (
          <SearchableSelect
            className={SELECT_CLASS}
            height={34}
            searchInDropdown
            options={procedureOptions}
            value={row.procedureCode ?? ''}
            placeholder="Chưa gắn"
            onChange={(value) => {
              // Chọn theo mã quy trình; bản định danh được tra lại khi kiểm tra lại dòng.
              onPatchRow(indexOf.get(row.rowNumber) ?? 0, { procedureCode: value || undefined });
            }}
          />
        ),
      },
      {
        key: 'priority',
        header: 'Ưu tiên',
        width: 130,
        sortValue: (row) => (row.priority ? priorityRank(row.priority) : undefined),
        render: (row) => (
          <SearchableSelect
            className={SELECT_CLASS}
            height={34}
            searchInDropdown
            hideDropdownSearch
            clearable={false}
            options={PRIORITY_OPTIONS}
            value={row.priority ?? ''}
            onChange={(value) => onPatchRow(indexOf.get(row.rowNumber) ?? 0, { priority: (value as MaintenancePriority) || undefined })}
          />
        ),
      },
      {
        key: 'status',
        header: 'Kết quả kiểm tra',
        width: 240,
        sortValue: (row) => (row.errors.length === 0 ? 'Hợp lệ' : `Lỗi: ${row.errors.join('; ')}`),
        render: (row) =>
          row.errors.length === 0 ? (
            <Pill tone="green">Hợp lệ</Pill>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {row.errors.map((message) => (
                <li key={message} className="break-words rounded bg-red-50 px-2 py-1 text-xs font-medium text-red-800">
                  {message}
                </li>
              ))}
            </ul>
          ),
      },
    ],
    [assetOptions, frequencies, indexOf, labelOf, onPatchRow, procedureOptions],
  );

  const valid = review.validRows.length;
  return (
    <FormDialog
      open
      size="xl"
      title="Kiểm tra dữ liệu nhập từ Excel"
      subtitle={`${review.totalRows} dòng đọc được, ${valid} dòng hợp lệ${review.invalidRows.length ? `, ${review.invalidRows.length} dòng cần sửa` : ''}. Sửa ngay trong bảng nếu có lỗi; dòng lỗi sẽ bị bỏ qua khi nạp. Ngày đến hạn đầu tiên chỉ áp cho chu kỳ mới bật; chu kỳ đang chạy giữ hạn hiện tại.`}
      submitLabel={`Nạp ${valid}/${review.totalRows} dòng vào ma trận`}
      submitDisabled={valid === 0}
      busy={busy}
      dirty={edited}
      onClose={onClose}
      onSubmit={onConfirm}
    >
      <DataTable
        tableId="maintenance.matrix.import-review"
        aria-label="Dữ liệu nhập từ Excel"
        columns={columns}
        rows={review.rows}
        rowKey={(row) => String(row.rowNumber)}
        defaultSort={null}
        className="max-h-[55vh] rounded-md border border-slate-200"
      />
    </FormDialog>
  );
}
