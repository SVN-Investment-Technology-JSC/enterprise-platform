'use client';

import type { CalendarFleetPermissionHolders, CalendarFleetRequestSettings, CalendarPeopleTree } from '@enterprise-platform/contracts-calendar';
import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CalendarApi } from './calendar-api';
import { CheckRow, Field, Notice } from './fields';
import { PermissionHolders } from './fleet-permission-holders';
import { PeoplePick } from './fleet-request-parts';
import ui from './calendar-ui.module.css';
import parts from './fleet-requests.module.css';

/**
 * Cài đặt, tab "Duyệt xe": bật tắt đăng ký xe, người nhận thông báo mỗi đăng ký mới (chỉ để biết), và hai danh sách người giữ quyền: "Người duyệt đăng ký xe"
 * và "Người điều chỉnh lịch điều xe (đã duyệt)". Hai quyền này KHÁC nhau và quyền thật nằm ở Phân quyền; danh sách chỉ là cách xem và cấp nhanh
 * (quyền bổ sung gán trực tiếp, chỉ quản trị tenant).
 */
export function SettingsFleetFlow({ api, onChanged }: { readonly api: CalendarApi; readonly onChanged?: () => void }) {
  const [loaded, setLoaded] = useState<CalendarFleetRequestSettings | null>(null);
  const [holders, setHolders] = useState<CalendarFleetPermissionHolders | null>(null);
  const [people, setPeople] = useState<CalendarPeopleTree['people']>([]);
  const [enabled, setEnabled] = useState(true);
  const [notifyUsers, setNotifyUsers] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const apply = (settings: CalendarFleetRequestSettings) => {
    setLoaded(settings);
    setEnabled(settings.enabled);
    setNotifyUsers(settings.notifyUsers.map((person) => person.userId));
  };
  useEffect(() => {
    let alive = true;
    void Promise.all([api.fleetRequestSettings(), api.fleetPermissionHolders(), api.peopleTree()])
      .then(([settings, grants, tree]) => {
        if (!alive) return;
        apply(settings);
        setHolders(grants);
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
      apply(await api.updateFleetRequestSettings({ enabled, notifyUserIds: [...notifyUsers] }));
      setSaved(true);
      onChanged?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được. Vui lòng thử lại.');
    } finally {
      setBusy(false);
    }
  };

  const change = (list: 'approve' | 'adjust') => async (userId: string, grant: boolean) => {
    const next = await api.setFleetPermission({ list, userId, grant });
    setHolders(next);
    onChanged?.();
  };

  if (!loaded && !error) {
    return (
      <p className={parts.empty}>
        <Loader2 size={16} className={ui.spin} aria-hidden /> Đang tải...
      </p>
    );
  }
  const unavailable = loaded !== null && !loaded.available;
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
      <Field label="Người nhận thông báo mỗi đăng ký mới (chỉ để biết)" hint="Ví dụ lãnh đạo muốn nắm mọi đăng ký xe. Người duyệt luôn được báo; ai cần biết riêng một chuyến thì được chọn thêm ngay trong đăng ký.">
        {() => <PeoplePick people={people} value={notifyUsers} placeholder="Chọn người nhận thông báo" disabled={unavailable} onChange={(next) => { setNotifyUsers(next); setSaved(false); }} />}
      </Field>
      <div>
        <button type="button" className={ui.btnPrimary} disabled={busy || unavailable} onClick={() => void save()}>
          {busy ? <Loader2 size={16} className={ui.spin} aria-hidden /> : null}
          Lưu
        </button>
      </div>
      {holders ? (
        <>
          <PermissionHolders
            title="Người duyệt đăng ký xe"
            hint="Xem mọi đăng ký, chọn xe và tài xế để duyệt, từ chối, trả lại. Không gồm quyền điều chỉnh lịch đã duyệt."
            permissionName="Duyệt đăng ký xe"
            holders={holders.approve}
            people={people}
            canGrant={holders.canGrant}
            onChange={change('approve')}
          />
          <PermissionHolders
            title="Người điều chỉnh lịch điều xe (đã duyệt)"
            hint="Đổi xe, tài xế, giờ, điểm đến, huỷ hoặc khôi phục chuyến, thêm chuyến trực tiếp (ví dụ trưởng phòng Hành chính). Mọi thay đổi ghi lịch sử kèm lý do. Không gồm quyền duyệt đăng ký."
            permissionName="Điều chỉnh lịch điều xe"
            holders={holders.adjust}
            people={people}
            canGrant={holders.canGrant}
            onChange={change('adjust')}
          />
        </>
      ) : null}
    </div>
  );
}
