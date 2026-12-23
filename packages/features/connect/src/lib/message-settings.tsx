'use client';

import { CONNECT_MESSAGE_SETTINGS_BOUNDS, recallWindowText, type ConnectMessageSettings, type StaffMessageSettingsView } from '@enterprise-platform/contracts-connect';
import { useEffect, useState } from 'react';
import { staffMessageApi } from './message-actions-api';
import mx from './message-actions.module.css';
import { QuickRepliesManager } from './quick-replies';
import { Hint } from './ui-parts';
import ui from './ui.module.css';

const FIELDS: ReadonlyArray<{ key: keyof ConnectMessageSettings; label: string; hint: string }> = [
  { key: 'recallWindowMinutes', label: 'Thu hồi tin trong (phút)', hint: 'Khách và nhân viên chỉ thu hồi được tin trong khoảng này sau khi gửi; 0 = không giới hạn. Người có quyền "Thu hồi quá hạn" không bị giới hạn.' },
  { key: 'quickReplyPersonalMax', label: 'Mẫu trả lời riêng tối đa mỗi người', hint: 'Số mẫu trả lời nhanh riêng mỗi nhân viên được tạo.' },
  { key: 'quickReplySharedMax', label: 'Mẫu trả lời dùng chung tối đa', hint: 'Số mẫu dùng chung của cả công ty.' },
  { key: 'savedMessagesMax', label: 'Tin đã lưu tối đa mỗi người', hint: 'Mỗi khách/nhân viên lưu được tối đa bấy nhiêu tin ("⭐ Lưu tin nhắn").' },
];

/**
 * Mục "Tin nhắn" trong Cài đặt Khách hàng (quản trị): thời hạn thu hồi (mặc định 15 phút) và các hạn mức; nút mở "Mẫu trả lời nhanh" (mẫu dùng chung).
 * Đọc/ghi `GET|PUT chat/message-settings` phía nhân viên.
 */
export function MessageSettingsSection() {
  const [value, setValue] = useState<StaffMessageSettingsView>();
  const [draft, setDraft] = useState<Record<keyof ConnectMessageSettings, string>>();
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [templates, setTemplates] = useState(false);
  useEffect(() => {
    staffMessageApi
      .settings()
      .then((v) => {
        setValue(v);
        setDraft(Object.fromEntries(FIELDS.map((f) => [f.key, String(v[f.key])])) as Record<keyof ConnectMessageSettings, string>);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tải được cấu hình tin nhắn.'));
  }, []);
  const dirty = Boolean(value && draft && FIELDS.some((f) => draft[f.key] !== String(value[f.key])));
  const save = () => {
    if (!draft) return;
    setSaved(false);
    staffMessageApi
      .saveSettings(Object.fromEntries(FIELDS.map((f) => [f.key, Number(draft[f.key])])) as Partial<ConnectMessageSettings>)
      .then((v) => {
        setValue(v);
        setError(undefined);
        setSaved(true);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không lưu được.'));
  };
  return (
    <div className={ui.box} data-message-settings="">
      <div className={ui.boxHead}><span>Tin nhắn</span></div>
      {value && draft ? (
        <>
          {FIELDS.map((field) => (
            <label key={field.key} className={mx.numberRow}>
              <span style={{ display: 'flex', gap: 4, alignItems: 'center' }}>{field.label} <Hint text={field.hint} /></span>
              <input
                className={ui.input}
                type="number"
                inputMode="numeric"
                min={CONNECT_MESSAGE_SETTINGS_BOUNDS[field.key].min}
                max={CONNECT_MESSAGE_SETTINGS_BOUNDS[field.key].max}
                value={draft[field.key]}
                disabled={!value.canConfigure}
                aria-label={field.label}
                onChange={(e) => setDraft({ ...draft, [field.key]: e.target.value })}
              />
            </label>
          ))}
          <span className={ui.muted} style={{ fontSize: 12.5 }}>{recallWindowText(value.recallWindowMinutes)}; tin đã thu hồi hiển thị “Tin nhắn đã bị thu hồi”.</span>
          <div className={ui.actions}>
            <button type="button" className={ui.btn} onClick={() => setTemplates(true)}>Mẫu trả lời nhanh…</button>
            {value.canConfigure ? <button type="button" className={`${ui.btn} ${ui.primary}`} disabled={!dirty} onClick={save}>Lưu</button> : null}
          </div>
          {saved ? <span className={ui.muted} role="status" style={{ fontSize: 12.5 }}>Đã lưu.</span> : null}
        </>
      ) : !error ? <p className={ui.muted}>Đang tải…</p> : null}
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
      {templates ? <QuickRepliesManager initialTab="shared" onClose={() => setTemplates(false)} /> : null}
    </div>
  );
}
