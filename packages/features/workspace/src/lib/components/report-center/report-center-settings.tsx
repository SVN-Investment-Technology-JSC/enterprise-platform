'use client';

import {
  REPORT_AUDIENCE_LABELS,
  type ReportCenterSetting,
  type ReportCenterSettingsView,
  type ReportCenterViewers,
} from '@enterprise-platform/contracts-workspace';
import { toast } from '@enterprise-platform/shared-ui';
import { useEffect, useState } from 'react';
import { Button } from '../../ui/button';
import * as api from '../../workspace-api';
import styles from '../../workspace.module.scss';

const VIEWER_LABELS: Record<ReportCenterViewers, string> = {
  default: 'Theo nhóm đối tượng của báo cáo (mỗi người chỉ thấy dữ liệu trong phạm vi của mình)',
  admins: 'Chỉ quản trị',
};

/**
 * Cài đặt "Trung tâm báo cáo": bật/tắt từng báo cáo dựng sẵn và giới hạn người xem. Quản trị chỉ THU HẸP được người xem; phạm vi dữ
 * liệu (dự án nào, có xem tiền không) luôn do server kẹp theo vai trò của từng người, cài đặt này không mở rộng được.
 */
export function ReportCenterSettings() {
  const [view, setView] = useState<ReportCenterSettingsView>();
  const [drafts, setDrafts] = useState<readonly ReportCenterSetting[]>([]);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api
      .loadReportCenterSettings()
      .then((loaded) => {
        setView(loaded);
        setDrafts(loaded.settings);
      })
      .catch((cause: { message?: string }) => setError(cause?.message ?? 'Không tải được cài đặt Trung tâm báo cáo.'));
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

  const changed = JSON.stringify(drafts) !== JSON.stringify(view.settings);
  const patch = (key: string, next: Partial<ReportCenterSetting>) => setDrafts((current) => current.map((entry) => (entry.key === key ? { ...entry, ...next } : entry)));

  const save = async () => {
    setSaving(true);
    setError(undefined);
    try {
      const saved = await api.saveReportCenterSettings({ settings: drafts });
      setView(saved);
      setDrafts(saved.settings);
      toast.success('Đã lưu cài đặt Trung tâm báo cáo.');
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? 'Không lưu được cài đặt.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <p className={styles.muted}>
        Báo cáo dựng sẵn dùng cho mọi công ty, nhóm theo đối tượng xem. Mặc định mọi báo cáo được bật; nhân viên thấy nhóm Nhân viên, người quản lý dự án hoặc trưởng phòng
        thấy thêm nhóm Quản lý, người có quyền xem toàn bộ báo cáo hoặc quản trị thấy cả nhóm Lãnh đạo.
      </p>
      {view.catalog.map((report) => {
        const draft = drafts.find((entry) => entry.key === report.key) ?? { key: report.key, enabled: true, viewers: 'default' as ReportCenterViewers };
        return (
          <section key={report.key} className={styles.gsCard} aria-label={report.name}>
            <header className={styles.gsHead}>
              <h3>{report.name}</h3>
              <span className={styles.muted}>{REPORT_AUDIENCE_LABELS[report.audience]}</span>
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
                  {(['default', 'admins'] as const).map((viewers) => (
                    <label key={viewers} className={`${styles.gsRadio} ${draft.viewers === viewers ? styles.gsRadioOn : ''}`}>
                      <input type="radio" className={styles.gsRadioInput} name={`viewers-${report.key}`} checked={draft.viewers === viewers} onChange={() => patch(report.key, { viewers })} />
                      <span className={styles.gsRadioDot} aria-hidden="true" />
                      <span className={styles.gsRadioText}>
                        <strong>{VIEWER_LABELS[viewers]}</strong>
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
