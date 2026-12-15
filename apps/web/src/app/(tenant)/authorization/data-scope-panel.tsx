'use client';

import type {
  DataScopeArea,
  DataScopeAreaGroup,
  DataScopeGrant,
  DataScopeGranteeType,
  DataScopeTargetType,
} from '@enterprise-platform/contracts-identity';
import {
  DataGrid,
  MinimalPopupForm,
  Popconfirm,
  SearchableSelect,
  type DataGridColumn,
} from '@enterprise-platform/shared-ui';
import { ChevronDown, ChevronRight, Network, Plus, Search, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from '@/components/ui/sonner';
import { authorizationRequest } from './authorization-client';

interface Options {
  units: { id: string; name: string; path: string }[];
  users: { id: string; name: string; email: string }[];
  roles: { id: string; name: string }[];
  /** Khu vực dữ liệu theo phân hệ, do máy chủ trả (mỗi phân hệ tự khai báo). */
  areaGroups: DataScopeAreaGroup[];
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

const EMPTY: Omit<Draft, 'areas'> = {
  granteeType: 'user',
  granteeIds: [],
  targetType: 'UNITS',
  unitIds: [],
  note: '',
};

/** Phạm vi mới: chọn sẵn mọi khu vực của các phân hệ đang bật (bỏ bớt bằng ô "chọn cả phân hệ"). */
export function defaultAreas(groups: readonly DataScopeAreaGroup[]): DataScopeArea[] {
  return groups.filter((g) => g.enabled).flatMap((g) => g.areas.map((a) => a.key));
}

/** Bỏ dấu, chữ thường: tìm "hop dong" ra "Hợp đồng". */
export function foldText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

/**
 * Nhóm hiện trong hộp thoại: phân hệ đang bật, cộng phân hệ chưa bật mà phạm vi đang sửa còn giữ khu vực của nó (để gỡ
 * được). Có chữ tìm thì chỉ giữ khu vực khớp tên/mô tả, hoặc cả nhóm nếu khớp tên phân hệ.
 */
export function visibleGroups(
  groups: readonly DataScopeAreaGroup[],
  selected: readonly string[],
  query: string,
): DataScopeAreaGroup[] {
  const needle = foldText(query);
  return groups
    .filter((g) => g.enabled || g.areas.some((a) => selected.includes(a.key)))
    .map((g) => {
      if (!needle || foldText(g.label).includes(needle)) return g;
      return { ...g, areas: g.areas.filter((a) => foldText(`${a.label} ${a.description}`).includes(needle)) };
    })
    .filter((g) => g.areas.length > 0);
}

/** Trạng thái ô "chọn cả phân hệ". */
export function groupState(group: Pick<DataScopeAreaGroup, 'areas'>, selected: readonly string[]): 'none' | 'some' | 'all' {
  const n = group.areas.filter((a) => selected.includes(a.key)).length;
  return n === 0 ? 'none' : n === group.areas.length ? 'all' : 'some';
}

function areaIndex(groups: readonly DataScopeAreaGroup[]) {
  return new Map(groups.flatMap((g) => g.areas.map((a) => [a.key, a] as const)));
}

/** Xếp theo thứ tự danh mục; khoá không có trong danh mục giữ nguyên ở cuối. */
function ordered(groups: readonly DataScopeAreaGroup[], keys: ReadonlySet<string>): string[] {
  const known = groups.flatMap((g) => g.areas.map((a) => a.key));
  return [...known.filter((k) => keys.has(k)), ...[...keys].filter((k) => !known.includes(k))];
}

/**
 * Bật/tắt một khu vực. Bật thì kéo theo khu vực bắt buộc (vd Hợp đồng cần Hồ sơ cơ bản); tắt thì bỏ luôn khu vực đang
 * phụ thuộc vào nó.
 */
export function toggleArea(groups: readonly DataScopeAreaGroup[], selected: readonly string[], key: string): string[] {
  const index = areaIndex(groups);
  const next = new Set(selected);
  if (next.has(key)) {
    const drop = (k: string) => {
      next.delete(k);
      for (const [other, area] of index) if (next.has(other) && area.requires?.includes(k)) drop(other);
    };
    drop(key);
  } else {
    const add = (k: string) => {
      if (next.has(k)) return;
      next.add(k);
      for (const required of index.get(k)?.requires ?? []) add(required);
    };
    add(key);
  }
  return ordered(groups, next);
}

/** Ô "chọn cả phân hệ": đang chọn đủ thì bỏ hết, chưa đủ thì chọn đủ (chỉ các khu vực đang hiện theo ô tìm). */
export function toggleGroup(
  groups: readonly DataScopeAreaGroup[],
  selected: readonly string[],
  group: Pick<DataScopeAreaGroup, 'areas'>,
): string[] {
  let next = [...selected];
  if (groupState(group, selected) === 'all') {
    for (const area of group.areas) if (next.includes(area.key)) next = toggleArea(groups, next, area.key);
  } else {
    for (const area of group.areas) if (!next.includes(area.key)) next = toggleArea(groups, next, area.key);
  }
  return next;
}

/** Tóm tắt khu vực của một phạm vi cho bảng: "Nhân sự: 3 · Quy trình: 1" (đủ cả phân hệ thì "tất cả"). */
export function areaSummary(groups: readonly DataScopeAreaGroup[], areas: readonly string[]): string {
  const parts = groups
    .map((g) => {
      const n = g.areas.filter((a) => areas.includes(a.key)).length;
      if (!n) return null;
      return `${g.label}: ${n === g.areas.length && n > 1 ? 'tất cả' : n}`;
    })
    .filter((p): p is string => !!p);
  const known = new Set(groups.flatMap((g) => g.areas.map((a) => a.key)));
  const unknown = areas.filter((a) => !known.has(a)).length;
  if (unknown) parts.push(`Khác: ${unknown}`);
  return parts.join(' · ');
}

/** Danh sách đầy đủ tên khu vực (để hiện khi rê chuột vào tóm tắt). */
export function areaLabels(groups: readonly DataScopeAreaGroup[], areas: readonly string[]): string {
  const index = areaIndex(groups);
  return areas.map((key) => index.get(key)?.label ?? key).join(', ');
}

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

function TriCheckbox({
  state,
  label,
  onChange,
}: {
  state: 'none' | 'some' | 'all';
  label: string;
  onChange: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      className="size-4 cursor-pointer accent-blue-600"
      checked={state === 'all'}
      onChange={onChange}
    />
  );
}

/** Nhóm có nhiều khu vực hơn số này thì thu gọn sẵn (trừ khi đang tìm). */
const COLLAPSE_OVER = 6;

/**
 * Chọn "Dữ liệu được xem": khu vực chia nhóm theo phân hệ (danh mục do máy chủ trả, phân hệ tự khai báo), mỗi nhóm có ô
 * chọn cả phân hệ (nửa chọn khi chọn một phần) và thu gọn được; ô tìm lọc theo tên, mô tả (gõ không dấu được).
 */
function AreaPicker({
  groups,
  selected,
  onChange,
}: {
  groups: readonly DataScopeAreaGroup[];
  selected: readonly string[];
  onChange: (areas: string[]) => void;
}) {
  const [query, setQuery] = useState('');
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const shown = visibleGroups(groups, selected, query);
  const total = groups.filter((g) => g.enabled).reduce((n, g) => n + g.areas.length, 0);
  const searching = Boolean(query.trim());
  const isOpen = (g: DataScopeAreaGroup) => searching || (g.areas.length <= COLLAPSE_OVER) !== toggled.has(g.module);
  const flip = (module: string) =>
    setToggled((current) => {
      const next = new Set(current);
      if (next.has(module)) next.delete(module);
      else next.add(module);
      return next;
    });

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <span className="text-sm font-semibold text-slate-700">Dữ liệu được xem</span>
        <span className="text-xs text-slate-500">
          {selected.length}/{total}
        </span>
        <span className="flex-1" />
        {total > 6 && (
          <label className="flex h-8 w-52 items-center gap-1.5 rounded border border-slate-300 px-2 focus-within:border-blue-600">
            <Search className="size-3.5 text-slate-400" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Tìm chức năng…"
              aria-label="Tìm chức năng"
              className="min-w-0 flex-1 text-[13px] outline-none"
            />
          </label>
        )}
      </div>
      <div className="max-h-72 overflow-y-auto rounded border border-slate-200">
        {!shown.length && (
          <div className="px-3 py-4 text-center text-[13px] text-slate-500">
            {groups.length ? 'Không có chức năng nào khớp.' : 'Chưa có phân hệ nào hỗ trợ phạm vi xem.'}
          </div>
        )}
        {shown.map((group) => {
          const open = isOpen(group);
          const full = groups.find((g) => g.module === group.module) ?? group;
          const picked = full.areas.filter((a) => selected.includes(a.key)).length;
          return (
            <div key={group.module} className="border-b border-slate-100 last:border-b-0">
              <div className="sticky top-0 z-[1] flex items-center gap-2 bg-slate-50 px-2 py-1.5">
                <button
                  type="button"
                  aria-label={open ? `Thu gọn ${group.label}` : `Mở ${group.label}`}
                  aria-expanded={open}
                  onClick={() => flip(group.module)}
                  disabled={searching}
                  className="cursor-pointer rounded p-0.5 text-slate-500 hover:bg-slate-200 disabled:cursor-default"
                >
                  {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                </button>
                <TriCheckbox
                  state={groupState(group, selected)}
                  label={`Chọn cả phân hệ ${group.label}`}
                  onChange={() => onChange(toggleGroup(groups, selected, group))}
                />
                <button
                  type="button"
                  onClick={() => flip(group.module)}
                  disabled={searching}
                  className="flex-1 cursor-pointer text-left text-[13px] font-semibold text-slate-800 disabled:cursor-default"
                >
                  {group.label}
                  {!group.enabled && <span className="ml-1.5 text-xs font-normal text-amber-700">(ứng dụng chưa bật)</span>}
                </button>
                <span className="text-xs text-slate-500">
                  {picked}/{full.areas.length}
                </span>
              </div>
              {open && (
                <div className="flex flex-col gap-1.5 px-3 py-2 pl-9">
                  {group.areas.map((area) => (
                    <label key={area.key} className="flex cursor-pointer items-start gap-2 text-[13px]">
                      <input
                        type="checkbox"
                        className="mt-0.5 size-4 accent-blue-600"
                        checked={selected.includes(area.key)}
                        onChange={() => onChange(toggleArea(groups, selected, area.key))}
                      />
                      <span>
                        <span className="font-medium text-slate-800">{area.label}</span>
                        <span className="block text-xs text-slate-500">{area.description}</span>
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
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

        <AreaPicker groups={options.areaGroups} selected={draft.areas} onChange={(areas) => set({ areas })} />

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
  const [options, setOptions] = useState<Options>({ units: [], users: [], roles: [], areaGroups: [] });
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
        sortValue: (g) => areaSummary(options.areaGroups, g.areas),
        render: (g) => <span title={areaLabels(options.areaGroups, g.areas)}>{areaSummary(options.areaGroups, g.areas)}</span>,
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
    [options.areaGroups],
  );

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Cho người hoặc vai trò xem dữ liệu (nhân sự, quy trình, dự án…) của cả một nhánh đơn vị"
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
              onClick={() => setEditing({ ...EMPTY, areas: defaultAreas(options.areaGroups) })}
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
