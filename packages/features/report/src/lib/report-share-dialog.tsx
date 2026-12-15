'use client';

import type { ReportShare, ReportShareTarget } from '@enterprise-platform/contracts-report';
import { MinimalPopupForm, SearchableSelect } from '@enterprise-platform/shared-ui';
import { X } from 'lucide-react';
import { useState } from 'react';
import type { ReportOptions } from './report-api';

const TYPE_LABEL: Record<ReportShareTarget, string> = { user: 'Người', unit: 'Đơn vị', role: 'Vai trò' };

/** Chia sẻ báo cáo cho người, đơn vị (gồm đơn vị con) hoặc vai trò; tuỳ chọn cho sửa. */
export function ReportShareDialog({
  initial,
  options,
  saving,
  onSave,
  onClose,
}: {
  initial: readonly ReportShare[];
  options: ReportOptions;
  saving: boolean;
  onSave: (shares: ReportShare[]) => void;
  onClose: () => void;
}) {
  const [shares, setShares] = useState<ReportShare[]>([...initial]);
  const [type, setType] = useState<ReportShareTarget>('user');
  const nameOf = (s: Pick<ReportShare, 'targetType' | 'targetId'>) =>
    s.targetType === 'user'
      ? options.people.find((p) => p.userId === s.targetId)?.name
      : s.targetType === 'unit'
        ? options.units.find((u) => u.id === s.targetId)?.path
        : options.roles.find((r) => r.id === s.targetId)?.name;
  const taken = new Set(shares.filter((s) => s.targetType === type).map((s) => s.targetId));
  const choices =
    type === 'user'
      ? options.people.map((p) => ({ value: p.userId, label: p.name }))
      : type === 'unit'
        ? options.units.map((u) => ({ value: u.id, label: u.name, description: u.path }))
        : options.roles.map((r) => ({ value: r.id, label: r.name }));
  const update = (i: number, patch: Partial<ReportShare>) => setShares(shares.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  return (
    <MinimalPopupForm isOpen title="Chia sẻ báo cáo" subtitle="Người được chia sẻ chỉ thấy số liệu trong quyền của chính họ." onClose={saving ? () => undefined : onClose} maxWidth={620}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-slate-300 bg-white p-0.5 text-[13px]">
            {(['user', 'unit', 'role'] as const).map((t) => (
              <button
                key={t}
                type="button"
                aria-pressed={type === t}
                onClick={() => setType(t)}
                className={type === t ? 'cursor-pointer rounded bg-blue-600 px-3 py-1 font-semibold text-white' : 'cursor-pointer rounded px-3 py-1 text-slate-600 hover:bg-slate-100'}
              >
                {TYPE_LABEL[t]}
              </button>
            ))}
          </div>
          <SearchableSelect
            className="min-w-[240px] flex-1"
            options={choices.filter((c) => !taken.has(c.value))}
            value=""
            placeholder={`Thêm ${TYPE_LABEL[type].toLowerCase()}…`}
            onChange={(id) => id && setShares([...shares, { targetType: type, targetId: id, includeChildren: true, canEdit: false }])}
          />
        </div>
        {shares.length === 0 ? (
          <p className="m-0 py-3 text-center text-sm text-slate-500">Chưa chia sẻ cho ai.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {shares.map((s, i) => (
              <li key={`${s.targetType}:${s.targetId}`} className="flex flex-wrap items-center gap-2 rounded border border-slate-200 bg-white px-2.5 py-1.5 text-[13px]">
                <span className="rounded bg-slate-100 px-1.5 text-xs text-slate-600">{TYPE_LABEL[s.targetType]}</span>
                <span className="min-w-0 flex-1 font-medium text-slate-800">{nameOf(s) ?? s.targetName ?? s.targetId}</span>
                {s.targetType === 'unit' && (
                  <label className="flex cursor-pointer items-center gap-1 text-slate-600">
                    <input type="checkbox" className="accent-blue-600" checked={s.includeChildren} onChange={(e) => update(i, { includeChildren: e.target.checked })} />
                    gồm đơn vị con
                  </label>
                )}
                <label className="flex cursor-pointer items-center gap-1 text-slate-600">
                  <input type="checkbox" className="accent-blue-600" checked={s.canEdit} onChange={(e) => update(i, { canEdit: e.target.checked })} />
                  cho sửa
                </label>
                <button type="button" aria-label="Bỏ chia sẻ" onClick={() => setShares(shares.filter((_, j) => j !== i))} className="cursor-pointer rounded p-0.5 text-slate-500 hover:bg-slate-100">
                  <X className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-1 flex justify-end gap-3 border-t border-slate-200 pt-4">
          <button type="button" disabled={saving} onClick={onClose} className="h-9 cursor-pointer rounded border border-slate-300 px-4 text-sm text-slate-600 hover:bg-slate-100">
            Huỷ
          </button>
          <button type="button" disabled={saving} onClick={() => onSave(shares)} className="h-9 cursor-pointer rounded bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700 disabled:bg-blue-300">
            {saving ? 'Đang lưu…' : 'Lưu chia sẻ'}
          </button>
        </div>
      </div>
    </MinimalPopupForm>
  );
}
