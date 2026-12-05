'use client';

import {
  CUSTOM_REPORT_AUDIENCE_LABELS,
  CUSTOM_REPORT_AUDIENCES,
  type CustomReportAudience,
  type CustomReportSetting,
  type CustomReportSettingsView,
} from '@enterprise-platform/contracts-workspace';
import { toast } from '@enterprise-platform/shared-ui';
import { useEffect, useState } from 'react';
import * as api from '../workspace-api';
import styles from '../workspace.module.scss';
import { Button } from '../ui/button';

/**
 * Cài đặt "Báo cáo riêng": trong số báo cáo mà công ty ĐƯỢC CẤP (do bên vận hành đặt, nội dung là code), bật/tắt từng báo cáo
 * và chọn ai xem. Công ty chưa được cấp báo cáo riêng nào thì chỉ thấy một dòng giải thích, không thấy tên báo cáo của công ty khác.
 */
export function CustomReportSettings() {
  const [view, setView] = useState<CustomReportSettingsView>();
  const [drafts, setDrafts] = useState<readonly CustomReportSetting[]>([]);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api
      .loadCustomReportSettings()
      .then((loaded) => {
        setView(loaded);
        setDrafts(loaded.settings);
      })
      .catch((cause: { message?: string }) => setError(cause?.message ?? 'Không tải được cài đặt báo cáo riêng.'));
  }, []);

  if (!view) {
    return error ? (
      <p role="alert" className={styles.alert}>
        {error}
      </p>
    ) : (
      <p className={styles.muted}>Đang tải cài đặt…</p>
    );
  }
  if (view.catalog.length === 0) {
    return <p className={styles.muted}>Công ty chưa có báo cáo riêng nào. Báo cáo riêng được thiết kế theo yêu cầu của từng công ty.</p>;
  }

  const changed = JSON.stringify(drafts) !== JSON.stringify(view.settings);
  const patch = (key: string, next: Partial<CustomReportSetting>) =>
    setDrafts((current) => current.map((entry) => (entry.key === key ? { ...entry, ...next } : entry)));

  const save = async () => {
    setSaving(true);
    setError(undefined);
    try {
      const saved = await api.saveCustomReportSettings({ settings: drafts });
      setView(saved);
      setDrafts(saved.settings);
      toast.success('Đã lưu cài đặt báo cáo riêng.');
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? 'Không lưu được cài đặt.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      {view.catalog.map((report) => {
        const draft = drafts.find((entry) => entry.key === report.key) ?? { key: report.key, enabled: false, audience: 'everyone' as CustomReportAudience };
        return (
          <section key={report.key} className={styles.gsCard} aria-label={report.name}>
            <header className={styles.gsHead}>
              <h3>{report.name}</h3>
            </header>
            <div className={styles.gsBody}>
              <div className={styles.gsRow}>
                <div className={styles.gsRowText}>
                  <strong>Bật báo cáo này</strong>
                  <span>{report.description}</span>
                </div>
                <div className={styles.gsRowControl}>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={draft.enabled}
                    aria-label={`Bật ${report.name}`}
                    disabled={!view.canEdit}
                    className={`${styles.gsSwitch} ${draft.enabled ? styles.gsSwitchOn : ''}`}
                    onClick={() => patch(report.key, { enabled: !draft.enabled })}
                  >
                    <span className={styles.gsSwitchThumb} />
                  </button>
                </div>
              </div>
              <div className={styles.gsRow}>
                <div className={styles.gsRowText}>
                  <strong>Ai được xem</strong>
                </div>
                <fieldset className={styles.gsRadios} disabled={!view.canEdit || !draft.enabled}>
                  {CUSTOM_REPORT_AUDIENCES.map((audience) => (
                    <label key={audience} className={`${styles.gsRadio} ${draft.audience === audience ? styles.gsRadioOn : ''}`}>
                      <input
                        type="radio"
                        className={styles.gsRadioInput}
                        name={`audience-${report.key}`}
                        checked={draft.audience === audience}
                        onChange={() => patch(report.key, { audience })}
                      />
                      <span className={styles.gsRadioDot} aria-hidden="true" />
                      <span className={styles.gsRadioText}>
                        <strong>{CUSTOM_REPORT_AUDIENCE_LABELS[audience]}</strong>
                      </span>
                    </label>
                  ))}
                </fieldset>
              </div>
            </div>
          </section>
        );
      })}
      {error ? (
        <p role="alert" className={styles.alert}>
          {error}
        </p>
      ) : null}
      {view.canEdit ? (
        <div style={{ marginTop: 14 }}>
          <Button type="button" disabled={!changed || saving} onClick={() => void save()}>
            {saving ? 'Đang lưu…' : 'Lưu cài đặt'}
          </Button>
        </div>
      ) : (
        <p className={styles.muted}>Chỉ quản trị mới đổi được cài đặt này.</p>
      )}
    </div>
  );
}
