'use client';

import { CONNECT_CALL_SETTINGS_LIMITS, type ConnectCallSettings } from '@enterprise-platform/contracts-connect';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { useEffect, useState } from 'react';
import { Hint } from '../ui-parts';
import ui from '../ui.module.css';
import { staffMeetingsApi, type StaffMeetingsApi } from './connect-meetings-api';

const REMINDERS = [0, 5, 10, 15, 30, 60, 120, 1440] as const;
const reminderLabel = (m: number) => (m === 0 ? 'Không nhắc' : m < 60 ? `${m} phút trước` : m === 1440 ? '1 ngày trước' : `${m / 60} giờ trước`);

/**
 * Mục "Cuộc gọi & họp online" trong Cài đặt Khách hàng (quản trị): gọi nhóm, khách được "Thêm người", số người tối đa, khách tự tạo cuộc họp, nhắc trước giờ họp,
 * giới hạn lên lịch, thẻ biên bản, ghi vào hồ sơ CRM. Mọi giá trị lưu theo công ty (`PUT call-settings`), không cứng trong mã.
 */
export function StaffCallSettingsSection({ api = staffMeetingsApi }: { readonly api?: Pick<StaffMeetingsApi, 'settings' | 'saveSettings'> }) {
  const [value, setValue] = useState<ConnectCallSettings>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    void api
      .settings()
      .then(setValue)
      .catch(() => setError('Không tải được cài đặt cuộc gọi.'));
  }, [api]);
  const save = (patch: Partial<ConnectCallSettings>) =>
    void api
      .saveSettings(patch)
      .then((next) => {
        setValue(next);
        setError(undefined);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không lưu được.'));
  const number = (key: 'groupCallMax' | 'meetingMaxScheduleDays', raw: string) => {
    const n = Math.round(Number(raw));
    const { min, max } = CONNECT_CALL_SETTINGS_LIMITS[key];
    if (Number.isFinite(n) && n >= min && n <= max && value && n !== value[key]) save({ [key]: n });
  };
  if (!value) return error ? <p className={ui.err} role="alert">{error}</p> : null;
  return (
    <div className={ui.box} aria-label="Cuộc gọi và họp online">
      <b>Cuộc gọi &amp; họp online</b>
      <label className={ui.switchRow}>
        <input type="checkbox" checked={value.groupCallsEnabled} onChange={(e) => save({ groupCallsEnabled: e.target.checked })} /> Gọi nhóm và thêm người vào cuộc gọi
        <Hint text="Gọi trong nhóm khách; nhân viên đang gọi mời thêm đồng nghiệp hoặc khách của cuộc trò chuyện." />
      </label>
      <label className={ui.switchRow}>
        <input type="checkbox" checked={value.customerAddPeople} disabled={!value.groupCallsEnabled} onChange={(e) => save({ customerAddPeople: e.target.checked })} /> Khách được "Thêm người"
        <Hint text="Khách chỉ mời được người của chính cuộc trò chuyện." />
      </label>
      <label className={ui.field}>
        <span className={ui.label}>Số người tối đa một cuộc gọi nhóm</span>
        <input className={ui.input} type="number" min={CONNECT_CALL_SETTINGS_LIMITS.groupCallMax.min} max={CONNECT_CALL_SETTINGS_LIMITS.groupCallMax.max} defaultValue={value.groupCallMax} onBlur={(e) => number('groupCallMax', e.target.value)} />
      </label>
      <label className={ui.switchRow}>
        <input type="checkbox" checked={value.customerMeetingsEnabled} onChange={(e) => save({ customerMeetingsEnabled: e.target.checked })} /> Khách tự tạo cuộc họp (Họp ngay, Lên lịch họp)
      </label>
      <label className={ui.field}>
        <span className={ui.label}>Nhắc trước giờ họp</span>
        <SearchableSelect
          searchInDropdown
          hideDropdownSearch
          clearable={false}
          options={[...new Set([...REMINDERS, value.meetingReminderMinutes])].sort((a, b) => a - b).map((m) => ({ value: String(m), label: reminderLabel(m) }))}
          value={String(value.meetingReminderMinutes)}
          onChange={(v) => save({ meetingReminderMinutes: Number(v) })}
        />
      </label>
      <label className={ui.field}>
        <span className={ui.label}>Lên lịch xa nhất (ngày)</span>
        <input className={ui.input} type="number" min={CONNECT_CALL_SETTINGS_LIMITS.meetingMaxScheduleDays.min} max={CONNECT_CALL_SETTINGS_LIMITS.meetingMaxScheduleDays.max} defaultValue={value.meetingMaxScheduleDays} onBlur={(e) => number('meetingMaxScheduleDays', e.target.value)} />
      </label>
      <label className={ui.field}>
        <span className={ui.label}>Thời lượng họp mặc định</span>
        <SearchableSelect
          searchInDropdown
          hideDropdownSearch
          clearable={false}
          options={[...new Set([15, 30, 45, 60, 90, 120, 180, value.meetingDefaultMinutes])].sort((a, b) => a - b).map((m) => ({ value: String(m), label: `${m} phút` }))}
          value={String(value.meetingDefaultMinutes)}
          onChange={(v) => save({ meetingDefaultMinutes: Number(v) })}
        />
      </label>
      <label className={ui.switchRow}>
        <input type="checkbox" checked={value.meetingSummaryCard} onChange={(e) => save({ meetingSummaryCard: e.target.checked })} /> Gửi thẻ "Biên bản họp" vào cuộc trò chuyện sau mỗi phiên họp
      </label>
      <label className={ui.switchRow}>
        <input type="checkbox" checked={value.crmActivityEnabled} onChange={(e) => save({ crmActivityEnabled: e.target.checked })} /> Ghi cuộc gọi và cuộc họp vào hồ sơ khách hàng CRM
      </label>
      {error ? (
        <p className={ui.err} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
