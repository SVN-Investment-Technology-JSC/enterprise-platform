'use client';

import type { CalendarFleetRequestSettings, CalendarPeopleTree } from '@enterprise-platform/contracts-calendar';
import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CalendarApi } from './calendar-api';
import { CheckRow, Field, Notice } from './fields';
import { PeoplePick } from './fleet-request-parts';
import ui from './calendar-ui.module.css';
import parts from './fleet-requests.module.css';

/**
 * Cài đặt, tab "Duyệt xe": bật tắt luồng đăng ký xe, người phụ trách duyệt, người nhận thông báo đăng ký mới và người nhận khi đăng ký "cần báo
 * lãnh đạo". Quyền duyệt thật vẫn theo Phân quyền ("Duyệt đăng ký xe"); người được chọn mà chưa có quyền thì được cảnh báo ở đây.
 */
export function SettingsFleetFlow({ api, onChanged }: { readonly api: CalendarApi; readonly onChanged?: () => void }) {
  const [loaded, setLoaded] = useState<CalendarFleetRequestSettings | null>(null);
  const [people, setPeople] = useState<CalendarPeopleTree['people']>([]);
  const [enabled, setEnabled] = useState(true);
  const [approvers, setApprovers] = useState<readonly string[]>([]);
  const [notifyUsers, setNotifyUsers] = useState<readonly string[]>([]);
  const [bosses, setBosses] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const apply = (settings: CalendarFleetRequestSettings) => {
    setLoaded(settings);
    setEnabled(settings.enabled);
    setApprovers(settings.approvers.map((person) => person.userId));
    setNotifyUsers(settings.notifyUsers.map((person) => person.userId));
    setBosses(settings.bossUsers.map((person) => person.userId));
  };
  useEffect(() => {
    let alive = true;
    void Promise.all([api.fleetRequestSettings(), api.peopleTree()])
      .then(([settings, tree]) => {
        if (!alive) return;
        apply(settings);
        setPeople(tree.people);
      })
      .catch((cause: unknown) => alive && setError(cause instanceof Error ? cause.message : 'Không tải được cấu hình duyệt xe.'));
    return () => {
      alive = false;
    };
  }, [api]);

  const save = async () => {
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      apply(await api.updateFleetRequestSettings({ enabled, approverUserIds: [...approvers], notifyUserIds: [...notifyUsers], bossUserIds: [...bosses] }));
      setSaved(true);
      onChanged?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được. Vui lòng thử lại.');
    } finally {
      setBusy(false);
    }
  };

  if (!loaded && !error) {
    return (
      <p className={parts.empty}>
        <Loader2 size={16} className={ui.spin} aria-hidden /> Đang tải...
      </p>
    );
  }
  const unavailable = loaded !== null && !loaded.available;
  const nameOf = (id: string) => people.find((person) => person.userId === id)?.name ?? 'Người dùng';
  return (
    <div className={parts.settingsBlock}>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {unavailable ? <Notice kind="warning">Cơ sở dữ liệu chưa cập nhật cho tính năng đăng ký xe. Liên hệ quản trị hệ thống để cập nhật; Lịch biểu và điều xe trực tiếp vẫn dùng bình thường.</Notice> : null}
      {saved ? <Notice>Đã lưu cấu hình duyệt xe.</Notice> : null}
      <CheckRow
        label="Bật đăng ký xe"
        checked={enabled}
        disabled={unavailable}
        onChange={(next) => { setEnabled(next); setSaved(false); }}
        help="Tắt: không nhận đăng ký mới (đăng ký đang chờ vẫn duyệt được), điều xe trực tiếp không đổi. Người dùng chỉ thấy nút Đăng ký xe khi được cấp quyền Đăng ký xe ở Phân quyền."
      />
      <Field label="Người phụ trách duyệt xe" hint="Nhận thông báo mỗi đăng ký xe mới (cùng những người có quyền Duyệt đăng ký xe), ví dụ trưởng phòng Hành chính.">
        {() => <PeoplePick people={people} value={approvers} placeholder="Chọn người phụ trách duyệt xe" disabled={unavailable} onChange={(next) => { setApprovers(next); setSaved(false); }} />}
      </Field>
      {loaded && loaded.approversWithoutPermission.length > 0 ? (
        <Notice kind="warning">
          Chưa có quyền "Duyệt đăng ký xe" (cấp ở Phân quyền, gói "Điều xe: duyệt đăng ký xe"): {loaded.approversWithoutPermission.map(nameOf).join(', ')}. Họ nhận thông báo nhưng chưa mở được danh sách duyệt.
        </Notice>
      ) : null}
      <Field label="Người nhận thông báo mỗi đăng ký mới (chỉ để biết)" hint="Ví dụ lãnh đạo muốn nắm mọi đăng ký xe. Không phải bước duyệt.">
        {() => <PeoplePick people={people} value={notifyUsers} placeholder="Chọn người nhận thông báo" disabled={unavailable} onChange={(next) => { setNotifyUsers(next); setSaved(false); }} />}
      </Field>
      <Field label="Người nhận khi đăng ký chọn Cần báo lãnh đạo" hint="Nhận thông báo khi có đăng ký đó và khi đăng ký được duyệt. Chỉ để biết.">
        {() => <PeoplePick people={people} value={bosses} placeholder="Chọn lãnh đạo" disabled={unavailable} onChange={(next) => { setBosses(next); setSaved(false); }} />}
      </Field>
      <div>
        <button type="button" className={ui.btnPrimary} disabled={busy || unavailable} onClick={() => void save()}>
          {busy ? <Loader2 size={16} className={ui.spin} aria-hidden /> : null}
          Lưu
        </button>
      </div>
    </div>
  );
}
