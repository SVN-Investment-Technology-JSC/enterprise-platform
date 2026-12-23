'use client';

import {
  formatSlaTarget,
  MAINTENANCE_PRIORITIES,
  MAINTENANCE_PRIORITY_LABEL,
  normalizeIncidentSlaPolicy,
  type MaintenanceIncidentSlaPolicy,
  type MaintenancePriority,
  type MaintenanceSettingsEntry,
} from '@enterprise-platform/contracts-maintenance';
import { useEffect, useState } from 'react';
import { saveMaintenanceSetting } from '../maintenance-api';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';

/**
 * Cài đặt Bảo trì → "SLA sự cố": thời hạn phản hồi và xử lý theo mức ưu tiên (Khẩn cấp mặc định 30 phút · 4 giờ). Áp cho sự cố ghi nhận
 * từ lúc lưu (phiếu cũ giữ hạn đã tính). Tự lưu riêng khoá `incident.sla` (nút "Lưu SLA"), không đụng nút lưu chung của trang cài đặt.
 */
export function IncidentSlaEditor({ entry, disabled, onSaved }: {
  readonly entry: MaintenanceSettingsEntry<MaintenanceIncidentSlaPolicy> | undefined;
  readonly disabled?: boolean;
  readonly onSaved?: (saved: MaintenanceSettingsEntry<MaintenanceIncidentSlaPolicy>) => void;
}) {
  const [draft, setDraft] = useState<MaintenanceIncidentSlaPolicy>(() => normalizeIncidentSlaPolicy(entry?.value));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState(false);
  useEffect(() => setDraft(normalizeIncidentSlaPolicy(entry?.value)), [entry]);

  const setMinutes = (priority: MaintenancePriority, field: 'responseMinutes' | 'resolveMinutes', minutes: number) =>
    setDraft((current) => ({ ...current, byPriority: { ...current.byPriority, [priority]: { ...current.byPriority[priority], [field]: minutes } } }));
  const dirty = JSON.stringify(draft) !== JSON.stringify(normalizeIncidentSlaPolicy(entry?.value));

  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const saved = await saveMaintenanceSetting('incident.sla', normalizeIncidentSlaPolicy(draft), entry?.version ?? 0);
      onSaved?.(saved as MaintenanceSettingsEntry<MaintenanceIncidentSlaPolicy>);
      setDone(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được SLA.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-testid="incident-sla-editor">
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <Checkbox checked={draft.enabled} disabled={disabled || busy} onCheckedChange={(value: boolean) => setDraft((current) => ({ ...current, enabled: value === true }))} aria-label="Tính SLA cho sự cố" />
        Tính hạn SLA cho sự cố mới (phản hồi và xử lý xong)
      </label>
      <table className="w-full max-w-xl border-collapse text-sm">
        <thead>
          <tr className="text-left text-slate-500">
            <th className="py-1.5 font-medium">Mức</th>
            <th className="py-1.5 font-medium">Phản hồi (phút)</th>
            <th className="py-1.5 font-medium">Xử lý xong (giờ)</th>
            <th className="py-1.5 font-medium">Hiển thị</th>
          </tr>
        </thead>
        <tbody>
          {MAINTENANCE_PRIORITIES.map((priority) => {
            const target = draft.byPriority[priority];
            return (
              <tr key={priority} className="border-t border-slate-100">
                <td className="py-1.5 pr-3 font-medium text-slate-800">{MAINTENANCE_PRIORITY_LABEL[priority]}</td>
                <td className="py-1.5 pr-3">
                  <Input
                    type="number"
                    min={1}
                    aria-label={`Phản hồi ${MAINTENANCE_PRIORITY_LABEL[priority]} (phút)`}
                    value={target.responseMinutes}
                    disabled={disabled || busy || !draft.enabled}
                    onChange={(event) => setMinutes(priority, 'responseMinutes', Math.max(1, Math.round(Number(event.target.value) || 1)))}
                  />
                </td>
                <td className="py-1.5 pr-3">
                  <Input
                    type="number"
                    min={0.5}
                    step={0.5}
                    aria-label={`Xử lý xong ${MAINTENANCE_PRIORITY_LABEL[priority]} (giờ)`}
                    value={Math.round((target.resolveMinutes / 60) * 10) / 10}
                    disabled={disabled || busy || !draft.enabled}
                    onChange={(event) => setMinutes(priority, 'resolveMinutes', Math.max(30, Math.round((Number(event.target.value) || 0.5) * 60)))}
                  />
                </td>
                <td className="py-1.5 text-xs text-slate-500">{formatSlaTarget(target)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {error ? <p role="alert" className="m-0 text-sm text-red-700">{error}</p> : null}
      {done && !dirty ? <p className="m-0 text-sm text-green-700">Đã lưu SLA.</p> : null}
      <div>
        <Button type="button" size="sm" disabled={disabled || busy || !dirty} onClick={() => void save()}>
          {busy ? 'Đang lưu…' : 'Lưu SLA'}
        </Button>
      </div>
    </div>
  );
}
