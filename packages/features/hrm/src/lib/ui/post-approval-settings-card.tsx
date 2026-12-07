'use client';
import { useCallback, useEffect, useState } from 'react';
import { PencilLine } from 'lucide-react';
import { hrmFetch } from '../hrm-api';
import { InfoNote, SettingsSection } from './settings-kit';

const LABELS: Record<string, string> = {
  leave: 'Nghỉ phép',
  ot: 'Làm thêm giờ',
  business_trip: 'Công tác',
  shift_change: 'Đổi ca',
  correction: 'Giải trình công',
  advance: 'Ứng lương',
};

interface Item {
  requestKind: string;
  approversMayEdit: boolean;
}

/**
 * "Cho phép sửa sau khi duyệt" theo loại đơn (mặc định bật). Tắt thì chỉ người có quyền "chỉnh sửa đơn đã duyệt" (nhân sự,
 * quản trị) sửa được loại đơn đó; người duyệt không tự sửa nữa. Lưu ngay khi đổi.
 */
export function PostApprovalSettingsCard() {
  const [items, setItems] = useState<Item[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    const res = await hrmFetch<{ data: { items: Item[] } }>('/post-approval-edit-settings');
    setItems(res.data.items);
  }, []);
  useEffect(() => {
    void load().catch((e) => setError(e instanceof Error ? e.message : 'Không tải được cấu hình'));
  }, [load]);

  async function toggle(item: Item) {
    setBusy(item.requestKind);
    setError('');
    try {
      const res = await hrmFetch<{ data: { items: Item[] } }>('/post-approval-edit-settings', {
        method: 'PUT',
        body: JSON.stringify({ requestKind: item.requestKind, approversMayEdit: !item.approversMayEdit }),
      });
      setItems(res.data.items);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không lưu được cấu hình');
    } finally {
      setBusy('');
    }
  }

  if (!items.length && !error) return null;
  return (
    <SettingsSection
      icon={PencilLine}
      tone="blue"
      title="Cho phép sửa sau khi duyệt"
      description="Người duyệt (quản lý, người duyệt song song, người đã duyệt) được sửa đơn đã duyệt của loại đơn bật mục này. Nhân sự và quản trị có quyền chỉnh sửa đơn đã duyệt luôn sửa được."
      bodyClassName="space-y-2"
    >
      <ul className="divide-y divide-slate-100">
        {items.map((item) => (
          <li key={item.requestKind} className="flex items-center justify-between gap-3 py-2">
            <span className="text-[14px] font-medium text-slate-800">{LABELS[item.requestKind] ?? item.requestKind}</span>
            <label className="flex items-center gap-2 text-[13px] text-slate-600">
              <input
                type="checkbox"
                aria-label={`Cho phép người duyệt sửa sau khi duyệt: ${LABELS[item.requestKind] ?? item.requestKind}`}
                checked={item.approversMayEdit}
                disabled={busy !== ''}
                onChange={() => void toggle(item)}
                className="size-4"
              />
              {item.approversMayEdit ? 'Bật' : 'Tắt'}
            </label>
          </li>
        ))}
      </ul>
      {error && (
        <InfoNote tone="red" role="alert">
          {error}
        </InfoNote>
      )}
    </SettingsSection>
  );
}
