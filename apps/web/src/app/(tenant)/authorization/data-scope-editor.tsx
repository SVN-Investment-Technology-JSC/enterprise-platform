'use client';

import { SearchableSelect } from '@enterprise-platform/shared-ui';
import type { DataScopeSpec } from '@enterprise-platform/contracts-identity';
import { X } from 'lucide-react';
import { useMemo } from 'react';
import { draftToSpec, specToDraft, type ScopeDraft } from './data-scope-draft';

export interface ScopeOption {
  readonly value: string;
  readonly label: string;
}

interface DataScopeEditorProps {
  readonly actionKey: string;
  readonly spec: DataScopeSpec | undefined;
  readonly units: readonly ScopeOption[];
  readonly people: readonly ScopeOption[];
  readonly disabled?: boolean;
  readonly onChange: (spec: DataScopeSpec) => void;
}

const CHECK = 'flex cursor-pointer items-center gap-2 text-[13px] text-slate-700';

/**
 * Chọn phạm vi dữ liệu của một quyền: phòng ban mình, cấp dưới, đơn vị đích danh, cấp dưới của một người cụ thể,
 * hoặc toàn công ty. Không chọn gì thì theo quy tắc hiện tại của phân hệ (không phải xem tất cả).
 */
export function DataScopeEditor({ actionKey, spec, units, people, disabled, onChange }: DataScopeEditorProps) {
  const draft = useMemo(() => specToDraft(spec), [spec]);
  const unitLabel = useMemo(() => new Map(units.map((o) => [o.value, o.label])), [units]);
  const personLabel = useMemo(() => new Map(people.map((o) => [o.value, o.label])), [people]);
  const update = (patch: Partial<ScopeDraft>) => onChange(draftToSpec({ ...draft, ...patch }));
  const off = disabled || draft.all;

  return (
    <div
      data-testid={`scope-editor-${actionKey}`}
      className="mt-1.5 flex flex-col gap-2 rounded-md border border-[#eef0f3] bg-white p-2.5"
    >
      <span className="text-[12px] font-semibold text-slate-600">Xem dữ liệu của</span>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <label className={CHECK}>
          <input
            type="checkbox"
            className="size-4 accent-[#ea580c]"
            checked={draft.ownUnitTree}
            disabled={off}
            onChange={(e) => update({ ownUnitTree: e.target.checked })}
          />
          Phòng ban của mình (gồm đơn vị con)
        </label>
        <label className={CHECK}>
          <input
            type="checkbox"
            className="size-4 accent-[#ea580c]"
            checked={draft.reports}
            disabled={off}
            onChange={(e) => update({ reports: e.target.checked })}
          />
          Cấp dưới trực tiếp (Báo cáo cho)
        </label>
        <label className={CHECK}>
          <input
            type="checkbox"
            className="size-4 accent-[#ea580c]"
            checked={draft.all}
            disabled={disabled}
            onChange={(e) => update({ all: e.target.checked })}
          />
          Toàn công ty
        </label>
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-[12px] text-slate-600">Thêm đơn vị khác (gồm đơn vị con)</span>
        <SearchableSelect
          options={units.filter((o) => !draft.unitIds.includes(o.value))}
          value=""
          placeholder="Chọn đơn vị…"
          searchPlaceholder="Tìm đơn vị"
          emptyText="Không có đơn vị phù hợp"
          disabled={off}
          searchInDropdown
          height={34}
          onChange={(value) => value && update({ unitIds: [...draft.unitIds, value] })}
        />
        <Chips
          ids={draft.unitIds}
          label={(id) => unitLabel.get(id) ?? id}
          disabled={off}
          onRemove={(id) => update({ unitIds: draft.unitIds.filter((x) => x !== id) })}
        />
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-[12px] text-slate-600">Cấp dưới của một người cụ thể (vd. trợ lý xem theo sếp)</span>
        <SearchableSelect
          options={people.filter((o) => !draft.reportsOfUserIds.includes(o.value))}
          value=""
          placeholder="Chọn người…"
          searchPlaceholder="Tìm người"
          emptyText="Không có người phù hợp"
          disabled={off}
          searchInDropdown
          height={34}
          onChange={(value) => value && update({ reportsOfUserIds: [...draft.reportsOfUserIds, value] })}
        />
        <Chips
          ids={draft.reportsOfUserIds}
          label={(id) => personLabel.get(id) ?? id}
          disabled={off}
          onRemove={(id) => update({ reportsOfUserIds: draft.reportsOfUserIds.filter((x) => x !== id) })}
        />
      </div>
    </div>
  );
}

function Chips({
  ids,
  label,
  disabled,
  onRemove,
}: {
  readonly ids: readonly string[];
  readonly label: (id: string) => string;
  readonly disabled?: boolean;
  readonly onRemove: (id: string) => void;
}) {
  if (ids.length === 0) return null;
  return (
    <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
      {ids.map((id) => (
        <li
          key={id}
          className="flex items-center gap-1 rounded-full bg-orange-50 px-2 py-0.5 text-[12px] font-medium text-orange-900"
        >
          {label(id)}
          <button
            type="button"
            aria-label={`Bỏ ${label(id)}`}
            disabled={disabled}
            className="cursor-pointer text-orange-700 hover:text-orange-950 disabled:cursor-not-allowed"
            onClick={() => onRemove(id)}
          >
            <X className="size-3" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}
