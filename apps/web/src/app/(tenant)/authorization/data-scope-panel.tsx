'use client';

import {
  DATA_SCOPE_AREAS,
  type DataScopeArea,
  type DataScopeGrant,
  type DataScopeGranteeType,
  type DataScopeTargetType,
} from '@enterprise-platform/contracts-identity';
import {
  DataGrid,
  MinimalPopupForm,
  Popconfirm,
  SearchableSelect,
  type DataGridColumn,
} from '@enterprise-platform/shared-ui';
import { Network, Plus, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from '@/components/ui/sonner';
import { authorizationRequest } from './authorization-client';

interface Options {
  units: { id: string; name: string; path: string }[];
  users: { id: string; name: string; email: string }[];
  roles: { id: string; name: string }[];
}

interface Draft {
  id?: string;
  granteeType: DataScopeGranteeType;
  granteeIds: string[];
  targetType: DataScopeTargetType;
  unitIds: string[];
  areas: DataScopeArea[];
  note: string;
}

const AREA_LABEL = Object.fromEntries(DATA_SCOPE_AREAS.map((a) => [a.key, a.label])) as Record<DataScopeArea, string>;
const EMPTY: Draft = {
  granteeType: 'user',
  granteeIds: [],
  targetType: 'UNITS',
  unitIds: [],
  areas: DATA_SCOPE_AREAS.map((a) => a.key),
  note: '',
};

/** Mô tả nhánh của một phạm vi, dùng cho bảng. */
export function branchLabel(grant: Pick<DataScopeGrant, 'targetType' | 'unitNames'>): string {
  if (grant.targetType === 'OWN_UNIT') return 'Đơn vị của chính người đó';
  return grant.unitNames.length ? grant.unitNames.join(', ') : '(đơn vị đã xoá)';
}

/** Dữ liệu gửi lên cho từng người/vai trò được chọn (thêm mới một lần cho nhiều người: mỗi người một phạm vi). */
export function draftPayloads(draft: Draft) {
  return draft.granteeIds.map((granteeId) => ({
    granteeType: draft.granteeType,
    granteeId,
    targetType: draft.targetType,
    unitIds: draft.targetType === 'UNITS' ? draft.unitIds : [],
    areas: draft.areas,
    note: draft.note.trim() || null,
  }));
}

export function draftProblem(draft: Draft): string | null {
  if (!draft.granteeIds.length) return draft.granteeType === 'user' ? 'Chọn người được cấp.' : 'Chọn vai trò được cấp.';
  if (draft.targetType === 'UNITS' && !draft.unitIds.length) return 'Chọn ít nhất một đơn vị.';
  if (!draft.areas.length) return 'Chọn ít nhất một loại dữ liệu.';
  return null;
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
  disabled,
}: {
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="inline-flex rounded-md border border-slate-300 bg-white p-0.5 text-[13px]">
      {options.map(([key, label]) => (
        <button
          key={key}
          type="button"
          disabled={disabled}
          aria-pressed={value === key}
          onClick={() => onChange(key)}
          className={
            value === key
              ? 'cursor-pointer rounded px-3 py-1 font-semibold text-white bg-blue-600'
              : 'cursor-pointer rounded px-3 py-1 text-slate-600 hover:bg-slate-100 disabled:cursor-default'
          }
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function Chips({ items, onRemove }: { items: { id: string; label: string }[]; onRemove: (id: string) => void }) {
  if (!items.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((item) => (
        <span key={item.id} className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-0.5 text-[13px] text-blue-800">
          {item.label}
          <button
            type="button"
            aria-label={`Bỏ ${item.label}`}
            onClick={() => onRemove(item.id)}
            className="cursor-pointer rounded-full p-0.5 hover:bg-blue-100"
          >
            <X className="size-3" />
          </button>
        </span>
      ))}
    </div>
  );
}

function GrantForm({
  initial,
  options,
  onClose,
  onSaved,
}: {
  initial: Draft;
  options: Options;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(initial);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ unitCount: number; memberCount: number }>();
  const editing = Boolean(initial.id);
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

  const unitKey = draft.unitIds.join(',');
  useEffect(() => {
    if (draft.targetType !== 'UNITS' || !unitKey) {
      setPreview(undefined);
      return;
    }
    let active = true;
    authorizationRequest<{ unitCount: number; memberCount: number }>(
      `data-scope-grants/preview?unitIds=${encodeURIComponent(unitKey)}`,
    )
      .then((value) => active && setPreview(value))
      .catch(() => active && setPreview(undefined));
    return () => {
      active = false;
    };
  }, [draft.targetType, unitKey]);

  const granteeOptions = (draft.granteeType === 'user'
    ? options.users.map((u) => ({ value: u.id, label: u.name, description: u.email }))
    : options.roles.map((r) => ({ value: r.id, label: r.name }))
  ).filter((o) => !draft.granteeIds.includes(o.value));
  const granteeName = (id: string) =>
    (draft.granteeType === 'user' ? options.users : options.roles).find((x) => x.id === id)?.name ?? id;
  const unitPath = (id: string) => options.units.find((u) => u.id === id)?.path ?? id;

  const save = async () => {
    const problem = draftProblem(draft);
    if (problem) {
      toast.error(problem);
      return;
    }
    setBusy(true);
    try {
      const payloads = draftPayloads(draft);
      for (const payload of payloads)
        await authorizationRequest(
          `data-scope-grants${initial.id ? `/${initial.id}` : ''}`,
          initial.id ? 'PATCH' : 'POST',
          payload,
        );
      toast.success(editing ? 'Đã lưu phạm vi.' : `Đã cấp phạm vi cho ${payloads.length} ${draft.granteeType === 'user' ? 'người' : 'vai trò'}.`);
      onSaved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không lưu được phạm vi.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <MinimalPopupForm
      isOpen
      title={editing ? 'Sửa phạm vi xem' : 'Thêm phạm vi xem'}
      subtitle="Người được cấp XEM được dữ liệu của mọi nhân sự trong nhánh (gồm đơn vị con). Không được duyệt hay sửa."
      onClose={busy ? () => undefined : onClose}
      isSubmitting={busy}
      maxWidth={600}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold text-slate-700">Cấp cho</span>
          <Segmented
            value={draft.granteeType}
            disabled={editing}
            options={[
              ['user', 'Người'],
              ['role', 'Vai trò'],
            ]}
            onChange={(granteeType) => set({ granteeType, granteeIds: [] })}
          />
          {!(editing && draft.granteeIds.length) && (
            <SearchableSelect
              options={granteeOptions}
              value=""
              placeholder={draft.granteeType === 'user' ? 'Tìm người (gõ không dấu được)…' : 'Tìm vai trò…'}
              onChange={(value) => value && set({ granteeIds: editing ? [value] : [...draft.granteeIds, value] })}
            />
          )}
          <Chips
            items={draft.granteeIds.map((id) => ({ id, label: granteeName(id) }))}
            onRemove={(id) => set({ granteeIds: draft.granteeIds.filter((x) => x !== id) })}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold text-slate-700">Nhánh được xem</span>
          <Segmented
            value={draft.targetType}
            options={[
              ['UNITS', 'Đơn vị chọn sẵn'],
              ['OWN_UNIT', 'Đơn vị của chính người đó'],
            ]}
            onChange={(targetType) => set({ targetType })}
          />
          {draft.targetType === 'UNITS' ? (
            <>
              <SearchableSelect
                options={options.units
                  .filter((u) => !draft.unitIds.includes(u.id))
                  .map((u) => ({ value: u.id, label: u.name, description: u.path }))}
                value=""
                placeholder="Tìm đơn vị…"
                onChange={(value) => value && set({ unitIds: [...draft.unitIds, value] })}
              />
              <Chips
                items={draft.unitIds.map((id) => ({ id, label: unitPath(id) }))}
                onRemove={(id) => set({ unitIds: draft.unitIds.filter((x) => x !== id) })}
              />
              {preview && (
                <span className="text-xs text-slate-500">
                  Gồm {preview.unitCount} đơn vị (tính cả đơn vị con), hiện có {preview.memberCount} nhân sự.
                </span>
              )}
            </>
          ) : (
            <span className="text-xs text-slate-500">
              Lấy theo chức danh người đó đang giữ, tự đổi khi họ chuyển đơn vị. Hợp với vai trò như Trưởng văn phòng.
            </span>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold text-slate-700">Dữ liệu được xem</span>
          <div className="grid gap-2 sm:grid-cols-2">
            {DATA_SCOPE_AREAS.map((area) => {
              const checked = draft.areas.includes(area.key);
              return (
                <label key={area.key} className="flex cursor-pointer items-start gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 accent-blue-600"
                    checked={checked}
                    onChange={() =>
                      set({
                        areas: checked
                          ? draft.areas.filter((a) => a !== area.key)
                          : DATA_SCOPE_AREAS.map((a) => a.key).filter((k) => k === area.key || draft.areas.includes(k)),
                      })
                    }
                  />
                  <span>
                    <span className="font-medium text-slate-800">{area.label}</span>
                    <span className="block text-xs text-slate-500">{area.description}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold text-slate-700">Ghi chú</span>
          <input
            value={draft.note}
            maxLength={500}
            onChange={(event) => set({ note: event.target.value })}
            placeholder="Ví dụ: theo yêu cầu Giám đốc ngày 14/12"
            className="h-10 rounded border border-slate-300 px-3 text-sm focus:border-blue-600 focus:outline-none"
          />
        </label>

        <div className="mt-1 flex justify-end gap-3 border-t border-slate-200 pt-4">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="h-9 cursor-pointer rounded border border-slate-300 px-4 text-sm text-slate-600 hover:bg-slate-100"
          >
            Huỷ
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={busy}
            className="h-9 cursor-pointer rounded bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700 disabled:bg-blue-300"
          >
            {busy ? 'Đang lưu…' : 'Lưu phạm vi'}
          </button>
        </div>
      </div>
    </MinimalPopupForm>
  );
}

/**
 * Nút "Phạm vi xem" trên màn Phân quyền: mở danh sách phạm vi xem theo nhánh sơ đồ tổ chức, thêm, sửa, xoá ngay tại chỗ.
 */
export function DataScopePanel() {
  const [open, setOpen] = useState(false);
  const [grants, setGrants] = useState<DataScopeGrant[]>([]);
  const [options, setOptions] = useState<Options>({ units: [], users: [], roles: [] });
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<Draft>();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [list, opts] = await Promise.all([
        authorizationRequest<{ grants: DataScopeGrant[] }>('data-scope-grants'),
        authorizationRequest<Options>('data-scope-grants/options'),
      ]);
      setGrants(list.grants);
      setOptions(opts);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không tải được phạm vi xem.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const remove = async (grant: DataScopeGrant) => {
    try {
      await authorizationRequest(`data-scope-grants/${grant.id}`, 'DELETE');
      toast.success(`Đã gỡ phạm vi của ${grant.granteeName}.`);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không gỡ được phạm vi.');
    }
  };

  const columns = useMemo<DataGridColumn<DataScopeGrant>[]>(
    () => [
      {
        key: 'grantee',
        title: 'Cấp cho',
        width: 190,
        sortValue: (g) => g.granteeName,
        render: (g) => (
          <span>
            <span className="font-medium">{g.granteeName}</span>
            {g.granteeType === 'role' && <span className="ml-1.5 rounded bg-violet-100 px-1.5 text-[11px] text-violet-700">Vai trò</span>}
          </span>
        ),
      },
      { key: 'branch', title: 'Nhánh được xem', width: 220, sortValue: (g) => branchLabel(g) },
      {
        key: 'areas',
        title: 'Dữ liệu',
        width: 230,
        sortValue: (g) => g.areas.map((a) => AREA_LABEL[a]).join(', '),
      },
      { key: 'note', title: 'Ghi chú', width: 180, sortValue: (g) => g.note ?? '' },
      {
        key: 'actions',
        title: '',
        width: 110,
        render: (g) => (
          <span className="flex gap-1.5" onClick={(event) => event.stopPropagation()}>
            <button
              type="button"
              className="cursor-pointer rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-100"
              onClick={() =>
                setEditing({
                  id: g.id,
                  granteeType: g.granteeType,
                  granteeIds: [g.granteeId],
                  targetType: g.targetType,
                  unitIds: g.unitIds,
                  areas: g.areas,
                  note: g.note ?? '',
                })
              }
            >
              Sửa
            </button>
            <Popconfirm
              title="Gỡ phạm vi này?"
              description={`${g.granteeName} sẽ không còn xem được dữ liệu của nhánh này.`}
              okText="Gỡ"
              cancelText="Huỷ"
              okType="danger"
              onConfirm={() => void remove(g)}
            >
              <button type="button" className="cursor-pointer rounded border border-red-200 px-2 py-0.5 text-xs text-red-700 hover:bg-red-50">
                Gỡ
              </button>
            </Popconfirm>
          </span>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Cho người hoặc vai trò xem đơn từ, lịch công tác, chấm công, dự án của cả một nhánh đơn vị"
        className="flex h-[38px] cursor-pointer items-center gap-1.5 rounded-lg border border-[#eef0f3] bg-white px-3 text-[14px] font-semibold text-slate-700 hover:bg-[#f4f6f9]"
      >
        <Network className="size-3.5" />
        Phạm vi xem
      </button>
      <MinimalPopupForm
        isOpen={open && !editing}
        title="Phạm vi xem theo đơn vị"
        subtitle="Cho một người hoặc một vai trò xem dữ liệu của cả một nhánh sơ đồ tổ chức. Chỉ xem, không có lương."
        onClose={() => setOpen(false)}
        maxWidth={980}
      >
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <span className="text-[13px] text-slate-500">{loading ? 'Đang tải…' : `${grants.length} phạm vi`}</span>
            <span className="flex-1" />
            <button
              type="button"
              onClick={() => setEditing({ ...EMPTY })}
              className="flex h-8 cursor-pointer items-center gap-1 rounded bg-blue-600 px-3 text-[13px] font-bold text-white hover:bg-blue-700"
            >
              <Plus className="size-3.5" />
              Thêm phạm vi
            </button>
          </div>
          <DataGrid
            columns={columns}
            rows={grants}
            rowKey={(g) => g.id}
            maxHeight="60vh"
            empty="Chưa cấp phạm vi nào. Bấm Thêm phạm vi để cho một người xem dữ liệu của cả một chi nhánh."
          />
        </div>
      </MinimalPopupForm>
      {editing && (
        <GrantForm
          initial={editing}
          options={options}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            void load();
          }}
        />
      )}
    </>
  );
}
