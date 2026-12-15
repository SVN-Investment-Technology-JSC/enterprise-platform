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
 * Cài đặt, tab "Duyệt xe": cấu hình luồng xe RIÊNG của Lịch biểu (không phải quyền chung ở Vai trò và phân quyền, vì không phải ai quản lý cũng được duyệt).
 * Bật tắt đăng ký xe; "Người duyệt đăng ký xe" (duyệt, từ chối, trả lại, xem mọi đăng ký); "Người điều chỉnh lịch điều xe (đã duyệt)" (đổi, huỷ, khôi phục chuyến,
 * điều xe trực tiếp, có lịch sử); "Người nhận thông báo mỗi đăng ký mới" (chỉ để biết). Quản trị tenant luôn làm được cả hai việc; danh sách trống thì chỉ quản trị tenant.
 * Màn hình giữ gọn: chỉ nhãn và các thông báo lỗi, chưa cập nhật cơ sở dữ liệu.
 */
export function SettingsFleetFlow({ api, onChanged }: { readonly api: CalendarApi; readonly onChanged?: () => void }) {
  const [loaded, setLoaded] = useState<CalendarFleetRequestSettings | null>(null);
  const [people, setPeople] = useState<CalendarPeopleTree['people']>([]);
  const [enabled, setEnabled] = useState(true);
  const [approvers, setApprovers] = useState<readonly string[]>([]);
  const [adjusters, setAdjusters] = useState<readonly string[]>([]);
  const [notifyUsers, setNotifyUsers] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const apply = (settings: CalendarFleetRequestSettings) => {
    setLoaded(settings);
    setEnabled(settings.enabled);
    setApprovers(settings.approvers.map((person) => person.userId));
    setAdjusters(settings.adjusters.map((person) => person.userId));
    setNotifyUsers(settings.notifyUsers.map((person) => person.userId));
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
      apply(
        await api.updateFleetRequestSettings({
          enabled,
          approverUserIds: [...approvers],
          ...(loaded?.adjustersAvailable ? { adjusterUserIds: [...adjusters] } : {}),
          notifyUserIds: [...notifyUsers],
        }),
      );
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
  const adjustersLocked = unavailable || loaded?.adjustersAvailable === false;
  const touch = <T,>(set: (next: T) => void) => (next: T) => {
    set(next);
    setSaved(false);
  };
  return (
    <div className={parts.settingsBlock}>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {unavailable ? <Notice kind="warning">Cơ sở dữ liệu chưa cập nhật cho tính năng đăng ký xe. Liên hệ quản trị hệ thống để cập nhật; Lịch biểu và điều xe trực tiếp vẫn dùng bình thường.</Notice> : null}
      {saved ? <Notice>Đã lưu cấu hình duyệt xe.</Notice> : null}
      <CheckRow
        label="Bật đăng ký xe"
        checked={enabled}
        disabled={unavailable}
        onChange={touch(setEnabled)}
      />
      <Field label="Người duyệt đăng ký xe">
        {() => <PeoplePick people={people} value={approvers} placeholder="Thêm người duyệt" disabled={unavailable} onChange={touch(setApprovers)} />}
      </Field>
      <Field label="Người điều chỉnh lịch điều xe (đã duyệt)">
        {() => <PeoplePick people={people} value={adjusters} placeholder="Thêm người điều chỉnh" disabled={adjustersLocked} onChange={touch(setAdjusters)} />}
      </Field>
      {loaded && loaded.available && !loaded.adjustersAvailable ? <Notice kind="warning">Cơ sở dữ liệu chưa cập nhật cho danh sách người điều chỉnh. Liên hệ quản trị hệ thống để cập nhật.</Notice> : null}
      <Field label="Người nhận thông báo mỗi đăng ký mới (chỉ để biết)">
        {() => <PeoplePick people={people} value={notifyUsers} placeholder="Thêm người nhận thông báo" disabled={unavailable} onChange={touch(setNotifyUsers)} />}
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
