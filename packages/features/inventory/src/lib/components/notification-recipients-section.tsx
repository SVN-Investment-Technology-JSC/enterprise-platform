'use client';

import {
  INVENTORY_NOTIFICATION_KEYS,
  INVENTORY_NOTIFICATION_LABEL,
  type ApprovalPositionOption,
  type InventoryNotificationKey,
  type InventoryNotificationRecipientsSettings,
  type InventoryNotificationRoute,
  type InventorySettingsSnapshot,
} from '@enterprise-platform/contracts-inventory';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { BellRing, TriangleAlert, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { loadApprovalPositions, saveInventorySetting } from '../inventory-api';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../ui/data-table';
import { loadDirectoryPeople, type DirectoryPerson } from '../user-names';
import { FormError, submitErrorMessage } from './form-error';

type Routes = Partial<Record<InventoryNotificationKey, InventoryNotificationRoute>>;

interface Row {
  readonly key: InventoryNotificationKey;
  readonly label: string;
  readonly description: string;
  readonly positionIds: readonly string[];
  readonly userIds: readonly string[];
}

const EMPTY: InventoryNotificationRecipientsSettings = { routes: {} };

/** Khóa để màn cha gắn vào component: đổi phiên bản cấu hình thì bản nháp được tạo lại từ cấu hình đã lưu. */
export function notificationRecipientsSectionKey(settings: InventorySettingsSnapshot | undefined): string {
  return String(settings?.['notifications.recipients']?.version ?? 0);
}

/** Bỏ dòng không còn ai nhận để so sánh với bản đã lưu (server cũng bỏ dòng rỗng). */
function compact(routes: Routes): Routes {
  const result: Routes = {};
  for (const key of INVENTORY_NOTIFICATION_KEYS) {
    const route = routes[key];
    if (route && (route.positionIds.length > 0 || route.userIds.length > 0)) result[key] = route;
  }
  return result;
}

function Chips({
  ids,
  nameOf,
  onRemove,
  disabled,
}: {
  ids: readonly string[];
  nameOf: (id: string) => string;
  onRemove: (id: string) => void;
  disabled: boolean;
}) {
  if (ids.length === 0) return null;
  return (
    <ul className="m-0 flex list-none flex-wrap gap-1 p-0">
      {ids.map((id) => (
        <li key={id} className="inline-flex max-w-full items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-800">
          <span className="min-w-0 break-words">{nameOf(id)}</span>
          <button
            type="button"
            aria-label={`Bỏ ${nameOf(id)}`}
            disabled={disabled}
            onClick={() => onRemove(id)}
            className="inline-flex shrink-0 items-center text-slate-500 hover:text-slate-800 disabled:opacity-50"
          >
            <X size={12} aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * Cài đặt "Người nhận thông báo" của Kho: mỗi loại thông báo chọn nhiều chức danh (người đang giữ chức danh nhận) và/hoặc
 * nhân viên cụ thể. Loại chưa chọn ai thì thông báo KHÔNG gửi tới ai (không rơi về "người có quyền ghi phiếu").
 * Tự lưu bằng nút riêng; màn cha gắn `key={notificationRecipientsSectionKey(settings)}` để dựng lại bản nháp sau khi lưu.
 */
export function NotificationRecipientsSection({
  settings,
  canManage,
  onSaved,
}: {
  settings: InventorySettingsSnapshot | undefined;
  canManage: boolean;
  onSaved: (message: string) => void;
}) {
  const entry = settings?.['notifications.recipients'];
  const stored = compact((entry?.value ?? EMPTY).routes);
  const [draft, setDraft] = useState<Routes>(stored);
  const [positions, setPositions] = useState<readonly ApprovalPositionOption[]>([]);
  const [people, setPeople] = useState<readonly DirectoryPerson[]>([]);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    void Promise.allSettled([loadApprovalPositions(), loadDirectoryPeople()]).then(([positionResult, peopleResult]) => {
      if (cancelled) return;
      if (positionResult.status === 'fulfilled') setPositions(positionResult.value);
      if (peopleResult.status === 'fulfilled') setPeople(peopleResult.value);
      const failed = [
        positionResult.status === 'rejected' ? 'chức danh (sơ đồ tổ chức)' : '',
        peopleResult.status === 'rejected' ? 'nhân viên' : '',
      ].filter(Boolean);
      setLoadError(failed.length ? `Không tải được danh sách ${failed.join(' và ')}. Vui lòng thử lại sau.` : '');
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const positionName = useMemo(() => new Map(positions.map((item) => [item.id, item.name])), [positions]);
  const personName = useMemo(() => new Map(people.map((item) => [item.userId, item.name])), [people]);
  const positionLabel = (id: string) => positionName.get(id) ?? 'Chức danh không còn trong sơ đồ tổ chức';
  const personLabel = (id: string) => personName.get(id) ?? 'Nhân viên không còn trong danh bạ';

  const dirty = JSON.stringify(compact(draft)) !== JSON.stringify(stored);
  const change = (key: InventoryNotificationKey, field: keyof InventoryNotificationRoute, next: readonly string[]) =>
    setDraft((current) => {
      const route = current[key] ?? { positionIds: [], userIds: [] };
      return { ...current, [key]: { ...route, [field]: next } };
    });

  const save = async () => {
    setSaving(true);
    setError(undefined);
    try {
      await saveInventorySetting('notifications.recipients', { routes: compact(draft) }, entry?.version ?? 0);
      onSaved('Đã lưu người nhận thông báo của Kho.');
    } catch (cause) {
      setError(submitErrorMessage(cause, 'Không lưu được người nhận thông báo.'));
    } finally {
      setSaving(false);
    }
  };

  const rows: Row[] = INVENTORY_NOTIFICATION_KEYS.map((key) => ({
    key,
    ...INVENTORY_NOTIFICATION_LABEL[key],
    positionIds: draft[key]?.positionIds ?? [],
    userIds: draft[key]?.userIds ?? [],
  }));
  const missing = rows.filter((row) => row.positionIds.length === 0 && row.userIds.length === 0).length;

  const columns: DataColumn<Row>[] = [
    {
      key: 'label',
      header: 'Loại thông báo',
      width: 260,
      minWidth: 180,
      sortValue: (row) => row.label,
      render: (row) => (
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium text-slate-800">{row.label}</span>
          <span className="text-xs text-slate-500">{row.description}</span>
        </div>
      ),
    },
    {
      key: 'positions',
      header: 'Chức danh nhận',
      width: 300,
      minWidth: 200,
      sortValue: (row) => row.positionIds.map(positionLabel).join(', '),
      render: (row) => (
        <div className="flex flex-col gap-1.5" role="group" aria-label={`Chức danh nhận: ${row.label}`}>
          <SearchableSelect
            options={positions.filter((item) => !row.positionIds.includes(item.id)).map((item) => ({ value: item.id, label: item.name }))}
            value=""
            placeholder="Tìm và thêm chức danh (Thủ kho, Trưởng kho...)"
            disabled={!canManage || saving}
            height={32}
            onChange={(value) => value && change(row.key, 'positionIds', [...row.positionIds, value])}
          />
          <Chips ids={row.positionIds} nameOf={positionLabel} disabled={!canManage || saving} onRemove={(id) => change(row.key, 'positionIds', row.positionIds.filter((item) => item !== id))} />
        </div>
      ),
    },
    {
      key: 'users',
      header: 'Nhân viên nhận',
      width: 300,
      minWidth: 200,
      sortValue: (row) => row.userIds.map(personLabel).join(', '),
      render: (row) => (
        <div className="flex flex-col gap-1.5" role="group" aria-label={`Nhân viên nhận: ${row.label}`}>
          <SearchableSelect
            options={people.filter((item) => !row.userIds.includes(item.userId)).map((item) => ({ value: item.userId, label: item.name }))}
            value=""
            placeholder="Tìm và thêm nhân viên"
            disabled={!canManage || saving}
            height={32}
            onChange={(value) => value && change(row.key, 'userIds', [...row.userIds, value])}
          />
          <Chips ids={row.userIds} nameOf={personLabel} disabled={!canManage || saving} onRemove={(id) => change(row.key, 'userIds', row.userIds.filter((item) => item !== id))} />
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Tình trạng',
      width: 220,
      minWidth: 160,
      sortValue: (row) => row.positionIds.length + row.userIds.length,
      render: (row) =>
        row.positionIds.length + row.userIds.length === 0 ? (
          <span role="alert" className="inline-flex items-start gap-1 text-xs text-amber-800">
            <TriangleAlert size={14} className="mt-0.5 shrink-0" aria-hidden />
            Chưa có người nhận — thông báo sẽ không gửi tới ai
          </span>
        ) : (
          <span className="text-xs text-slate-600">
            {row.positionIds.length} chức danh, {row.userIds.length} nhân viên
          </span>
        ),
    },
  ];

  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-xl border border-slate-200 bg-white px-5 py-[1.1rem] shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 inline-flex items-center gap-1.5 text-sm font-semibold text-slate-800">
          <BellRing size={16} className="text-blue-600" aria-hidden />
          Người nhận thông báo
        </h3>
        {missing > 0 ? (
          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">{missing} loại chưa có người nhận</span>
        ) : null}
      </header>
      <p className="m-0 text-sm leading-normal text-slate-500">
        Chọn chức danh (người đang giữ chức danh sẽ nhận) và/hoặc nhân viên cụ thể cho từng loại thông báo của Kho. Loại nào chưa
        chọn thì thông báo không gửi tới ai; Kho không tự gửi cho mọi người có quyền ghi phiếu.
      </p>
      {loadError ? (
        <p role="alert" className="m-0 text-xs text-red-600">
          {loadError}
        </p>
      ) : null}
      <DataTable
        tableId="inventory.settings.notification-recipients"
        aria-label="Người nhận thông báo của Kho"
        columns={columns}
        rows={rows}
        rowKey={(row) => row.key}
        pagination={false}
      />
      <FormError error={error} />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" disabled={!canManage || saving || !dirty} onClick={() => void save()} className="h-9 px-3 text-xs">
          {saving ? 'Đang lưu…' : 'Lưu người nhận thông báo'}
        </Button>
        {!canManage ? <span className="text-xs text-slate-500">Chỉ quản trị Kho mới sửa được.</span> : null}
      </div>
    </section>
  );
}
