'use client';

import type { MaintenancePriority } from '@enterprise-platform/contracts-maintenance';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { useMemo, useState } from 'react';
import { FormDialog, FormField } from '../ui/form-dialog';
import { SELECT_CLASS } from '../ui/select-class';
import { cn } from '../utils';
import {
  BULK_NO_ASSIGNEE,
  bulkPlanIsEmpty,
  emptyBulkPlan,
  localToday,
  type BulkFrequencyChoice,
  type BulkPlan,
  type FrequencyOption,
} from './matrix-draft';
import { cycleOf } from './matrix-start-date';
import { StartDateField } from './matrix-start-date-field';

const CHOICES: ReadonlyArray<{ value: BulkFrequencyChoice; label: string }> = [
  { value: 'keep', label: 'Giữ nguyên' },
  { value: 'on', label: 'Bật' },
  { value: 'off', label: 'Tắt' },
];

const PRIORITY_OPTIONS = [
  { value: '', label: 'Giữ nguyên' },
  { value: 'High', label: 'Cao' },
  { value: 'Normal', label: 'Thường' },
  { value: 'Low', label: 'Thấp' },
];

/**
 * Gán lịch cho nhiều thiết bị cùng lúc: chọn chu kỳ cần bật hoặc tắt, ngày bắt đầu, ưu tiên, quy trình, người phụ trách.
 * Chỉ áp vào bản nháp trên ma trận; chưa ghi gì cho tới khi người dùng bấm "Lưu thay đổi" ở màn ma trận.
 */
export function MatrixBulkDialog({
  open,
  count,
  frequencies,
  procedureOptions,
  members,
  onClose,
  onApply,
}: {
  readonly open: boolean;
  readonly count: number;
  readonly frequencies: readonly FrequencyOption[];
  /** Quy trình chọn được (đã công bố), không gồm mục "chưa gắn". */
  readonly procedureOptions: readonly { value: string; label: string }[];
  readonly members: readonly { userId: string; displayName: string }[];
  readonly onClose: () => void;
  readonly onApply: (plan: BulkPlan) => void;
}) {
  const [plan, setPlan] = useState<BulkPlan>(() => emptyBulkPlan(localToday()));
  const empty = bulkPlanIsEmpty(plan);
  const onCycles = useMemo(
    () =>
      frequencies
        .filter((entry) => plan.frequencies[entry.id] === 'on')
        .map((entry) => ({ label: entry.label, cycle: cycleOf(entry) })),
    [frequencies, plan.frequencies],
  );
  const turningOn = onCycles.length > 0;

  const procedureChoices = useMemo(() => [{ value: '', label: 'Giữ nguyên' }, ...procedureOptions], [procedureOptions]);
  const assigneeChoices = useMemo(
    () => [
      { value: '', label: 'Giữ nguyên' },
      { value: BULK_NO_ASSIGNEE, label: 'Bỏ người phụ trách' },
      ...members.map((member) => ({ value: member.userId, label: member.displayName })),
    ],
    [members],
  );

  const setChoice = (id: string, choice: BulkFrequencyChoice) =>
    setPlan((current) => ({ ...current, frequencies: { ...current.frequencies, [id]: choice } }));

  return (
    <FormDialog
      open={open}
      size="lg"
      title={`Gán lịch cho ${count} thiết bị`}
      subtitle="Thay đổi chỉ áp vào bảng nháp. Kiểm tra lại rồi bấm Lưu thay đổi trên ma trận để ghi."
      submitLabel={`Áp cho ${count} thiết bị`}
      submitDisabled={empty}
      dirty={!empty}
      onClose={onClose}
      onSubmit={() => onApply(plan)}
    >
      <FormField label="Chu kỳ bảo trì" hint="Chọn Bật để thêm chu kỳ, Tắt để tạm dừng (không xoá lịch). Không chọn gì thì giữ nguyên.">
        <div role="group" aria-label="Chu kỳ bảo trì" className="flex flex-col divide-y divide-slate-100 rounded-md border border-slate-200">
          {frequencies.map((entry) => (
            <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span className="min-w-0 break-words text-sm font-medium text-slate-800">{entry.label}</span>
              <div role="radiogroup" aria-label={`Chu kỳ ${entry.label}`} className="inline-flex overflow-hidden rounded-md border border-slate-300">
                {CHOICES.map((choice) => {
                  const selected = (plan.frequencies[entry.id] ?? 'keep') === choice.value;
                  return (
                    <button
                      key={choice.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={cn(
                        'cursor-pointer border-0 border-l border-slate-300 px-3 py-1.5 text-sm first:border-l-0',
                        selected
                          ? choice.value === 'off'
                            ? 'bg-amber-100 font-semibold text-amber-900'
                            : choice.value === 'on'
                              ? 'bg-blue-600 font-semibold text-white'
                              : 'bg-slate-100 font-semibold text-slate-800'
                          : 'bg-white text-slate-600 hover:bg-slate-50',
                      )}
                      onClick={() => setChoice(entry.id, choice.value)}
                    >
                      {choice.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </FormField>

      {turningOn ? (
        <FormField
          label="Ngày đến hạn đầu tiên"
          hint="Phiếu đầu tiên sinh khi tới ngày này, các phiếu sau cộng một chu kỳ kể từ chính ngày đó. Chỉ áp cho chu kỳ bật mới; chu kỳ đang chạy giữ nguyên hạn hiện tại."
        >
          <StartDateField
            variant="full"
            value={plan.startDate}
            cycles={onCycles}
            ariaLabel="Ngày đến hạn đầu tiên"
            onChange={(value) => setPlan((current) => ({ ...current, startDate: value || localToday() }))}
          />
        </FormField>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Mức ưu tiên">
          <SearchableSelect
            className={SELECT_CLASS}
            height={36}
            searchInDropdown
            hideDropdownSearch
            clearable={false}
            options={PRIORITY_OPTIONS}
            value={plan.priority}
            onChange={(value) => setPlan((current) => ({ ...current, priority: value as '' | MaintenancePriority }))}
          />
        </FormField>
        <FormField label="Người phụ trách" hint="Phiếu định kỳ sinh ra sẽ giao cho người này.">
          <SearchableSelect
            className={SELECT_CLASS}
            height={36}
            searchInDropdown
            clearable={false}
            options={assigneeChoices}
            value={plan.assigneeId}
            onChange={(value) => setPlan((current) => ({ ...current, assigneeId: value }))}
          />
        </FormField>
      </div>

      <FormField label="Quy trình khi tạo phiếu" hint="Chỉ chọn được quy trình đang công bố.">
        <SearchableSelect
          className={SELECT_CLASS}
          height={36}
          searchInDropdown
          clearable={false}
          options={procedureChoices}
          value={plan.procedureDefinitionId}
          onChange={(value) => setPlan((current) => ({ ...current, procedureDefinitionId: value }))}
        />
      </FormField>
    </FormDialog>
  );
}
