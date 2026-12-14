'use client';

import {
  TENANT_PERMISSION_ACTIONS,
  TENANT_SCOPABLE_ACTIONS,
  type DataScopeSpec,
  type TenantRole,
  type TenantPermission,
  type TenantUserPermissionGrant,
} from '@enterprise-platform/contracts-identity';
import type { TenantOrganizationSnapshot } from '@enterprise-platform/contracts-organization';
import { useEffect, useMemo, useState } from 'react';
import { authFetch } from '@enterprise-platform/shared-ui';
import { ChevronDown, ChevronRight, Search } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from '@/components/ui/sonner';
import { useGetUserGrantsQuery, useGetUsersQuery, useSetUserGrantsMutation } from '@/store/tenant-api';
import { searchText } from './authorization-client';
import { DataScopeEditor, type ScopeOption } from './data-scope-editor';
import { DEFAULT_SCOPE, describeScope, isEmptyScope, sameScope } from './data-scope-draft';
import {
  actionLock,
  buildRoleSections,
  buildRoleSources,
  buildUnassignedGroups,
  describeLock,
  diffGrants,
  GRANTABLE_ACTIONS,
  toggleGrant,
  type ActionLock,
  type GrantableAction,
} from './permission-grants-model';

export function errorMessage(cause: unknown, fallback: string) {
  const message = (cause as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message ? message : fallback;
}

export const actionLabelOf = (key: string) =>
  TENANT_PERMISSION_ACTIONS.find((a) => a.key === key)?.label ?? key;

const ROLE_BADGE = 'rounded-md bg-blue-50 px-1.5 py-px text-[11px] font-semibold text-blue-700';
const GRANT_BADGE = 'rounded-md bg-orange-100 px-1.5 py-px text-[11px] font-semibold text-orange-800';

interface UserPermissionGrantsDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly userId: string;
  readonly userName: string;
  readonly roles: TenantRole[];
  readonly permissions: TenantPermission[];
  /** Vai trò đang chọn trong editor (có thể chưa lưu). */
  readonly selectedRoles: TenantRole[];
  /** Vai trò đang chọn khác bản đã lưu. */
  readonly rolesDirty: boolean;
}

const BTN =
  'h-9 cursor-pointer rounded-md px-3.5 text-[14px] font-semibold disabled:cursor-not-allowed disabled:opacity-60';
const BTN_SECONDARY = `${BTN} border border-[#e5e7eb] bg-white text-slate-700 hover:bg-[#f4f6f9]`;
const BTN_PRIMARY = `${BTN} bg-[#ffc90a] font-bold text-[#18181b] hover:bg-[#ffd84d]`;

export function UserPermissionGrantsDialog({ open, onOpenChange, ...rest }: UserPermissionGrantsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="permission-grants-dialog"
        className="flex max-h-[88vh] max-w-2xl flex-col gap-0 overflow-hidden rounded-[10px] p-0"
      >
        <GrantsBody {...rest} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function GrantsBody({
  userId,
  userName,
  roles,
  permissions,
  selectedRoles,
  rolesDirty,
  onClose,
}: Omit<UserPermissionGrantsDialogProps, 'open' | 'onOpenChange'> & { onClose: () => void }) {
  // Dữ liệu đã có trong bộ nhớ đệm thì hiện ngay; chỉ gọi API khi chưa có hoặc đã bị làm mới.
  const { data: loaded, error, refetch } = useGetUserGrantsQuery(userId);
  const [saveGrants, { isLoading: saving }] = useSetUserGrantsMutation();
  // Danh sách người dùng (đã có trong bộ nhớ đệm) để đổi mã người cấp thành tên.
  const { data: users } = useGetUsersQuery();
  const nameById = useMemo(() => new Map((users ?? []).map((u) => [u.id, u.fullName])), [users]);
  // Bản nháp chỉ tồn tại sau khi người dùng bấm chọn; trước đó lấy theo dữ liệu đã lưu.
  const [edited, setEdited] = useState<ReadonlySet<string>>();
  const draft: ReadonlySet<string> = edited ?? new Set(loaded?.actionKeys ?? []);
  const loadError = loaded ? '' : error?.message ?? '';
  const [query, setQuery] = useState('');
  const [openRoles, setOpenRoles] = useState<ReadonlySet<string>>(new Set());
  // Nhóm trong mục "Chưa gắn vào vai trò nào": mặc định gập, mở theo từng nhóm hoặc mở/gập tất cả.
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set());
  // Phạm vi dữ liệu của các quyền có thể giới hạn; chỉ có giá trị sau khi người dùng chỉnh, trước đó lấy theo bản đã lưu.
  const [scopeEdits, setScopeEdits] = useState<Readonly<Record<string, DataScopeSpec>>>({});
  const [organization, setOrganization] = useState<TenantOrganizationSnapshot>();
  useEffect(() => {
    let alive = true;
    void authFetch('/api/platform/v1/tenant-organization/snapshot', { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<TenantOrganizationSnapshot>) : undefined))
      .then((snapshot) => alive && setOrganization(snapshot))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const unitOptions = useMemo<ScopeOption[]>(
    () =>
      (organization?.units ?? [])
        .filter((u) => u.typeCategory !== 'position')
        .map((u) => ({ value: u.id, label: u.name }))
        .sort((a, b) => a.label.localeCompare(b.label, 'vi')),
    [organization],
  );
  const peopleOptions = useMemo<ScopeOption[]>(
    () => (users ?? []).map((u) => ({ value: u.id, label: u.fullName })).sort((a, b) => a.label.localeCompare(b.label, 'vi')),
    [users],
  );

  const sources = useMemo(() => buildRoleSources(selectedRoles, permissions), [selectedRoles, permissions]);
  const sections = useMemo(() => buildRoleSections(roles, permissions), [roles, permissions]);
  const unassigned = useMemo(() => buildUnassignedGroups(roles, permissions), [roles, permissions]);
  const grantInfo = useMemo(
    () => new Map<string, TenantUserPermissionGrant>((loaded?.grants ?? []).map((g) => [g.actionKey, g])),
    [loaded],
  );
  const savedKeys = loaded?.actionKeys ?? [];
  const diff = diffGrants(savedKeys, draft);
  const unitName = (id: string) => unitOptions.find((o) => o.value === id)?.label ?? id;
  const savedScope = (key: string): DataScopeSpec | undefined => grantInfo.get(key)?.scope;
  const scopeOf = (key: string): DataScopeSpec | undefined => scopeEdits[key] ?? savedScope(key);
  const scopeKeys = [...draft].filter((k) => TENANT_SCOPABLE_ACTIONS.has(k));
  const scopesChanged = scopeKeys.some((k) => !sameScope(scopeOf(k), savedScope(k)));
  // Quyền có phạm vi mà chưa chọn gì thì chỉ theo quy tắc cũ của module (không xem thêm được gì): bắt chọn.
  const scopeMissing = scopeKeys.some((k) => isEmptyScope(scopeOf(k)));
  const q = searchText(query.trim());
  const matches = (a: GrantableAction) =>
    !q || searchText(`${a.label} ${a.key} ${a.group}`).includes(q);

  async function save() {
    if (saving || !loaded || scopeMissing || !(diff.changed || scopesChanged)) return;
    try {
      const actionScopes = Object.fromEntries(
        scopeKeys.map((k) => [k, scopeOf(k) ?? ({ mode: 'module_default' } as DataScopeSpec)]),
      );
      await saveGrants({
        id: userId,
        actionKeys: [...draft],
        ...(scopeKeys.length > 0 ? { actionScopes } : {}),
      }).unwrap();
      toast.success(`Đã cập nhật quyền bổ sung cho nhân sự "${userName}".`);
      onClose();
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không thể lưu quyền bổ sung.'));
    }
  }

  const renderRow = (action: GrantableAction) => {
    const lock: ActionLock | undefined = actionLock(action.key, sources);
    const checked = draft.has(action.key);
    const info = grantInfo.get(action.key);
    // Action đã có từ vai trò thì khóa; riêng quyền bổ sung trùng vai trò vẫn bỏ chọn được để gỡ.
    const disabled = saving || !loaded || (lock !== undefined && !checked);
    return (
      <li key={action.key}>
        <label
          className={`flex items-start gap-2.5 rounded-[5px] px-2.5 py-1.5 ${
            disabled ? 'cursor-not-allowed opacity-70' : 'cursor-pointer hover:bg-[#f4f6f9]'
          } ${checked && !lock ? 'bg-orange-50' : ''}`}
        >
          <input
            type="checkbox"
            data-testid={`grant-action-${action.key}`}
            className="mt-0.5 size-4 shrink-0 accent-[#ea580c]"
            checked={checked}
            disabled={disabled}
            onChange={() => {
              // Vừa tích một quyền có phạm vi: chọn sẵn phương án đầu ("Phòng ban của mình") để không bị bỏ trống.
              if (!checked && TENANT_SCOPABLE_ACTIONS.has(action.key) && isEmptyScope(scopeOf(action.key)))
                setScopeEdits((cur) => ({ ...cur, [action.key]: DEFAULT_SCOPE }));
              setEdited(toggleGrant(draft, action.key));
            }}
          />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-[#18181b]">{action.label}</span>
              {checked && loaded?.actionKeys.includes(action.key) ? (
                <span className={GRANT_BADGE}>Bổ sung</span>
              ) : null}
              {checked && lock ? <span className={GRANT_BADGE}>Trùng với vai trò</span> : null}
            </span>
            {lock ? (
              <span className="text-[12px] text-slate-600">{describeLock(lock, actionLabelOf)}</span>
            ) : null}
            {info && checked ? (
              <span className="text-[12px] text-orange-800">
                Cấp
                {info.grantedBy && nameById.has(info.grantedBy) ? ` bởi ${nameById.get(info.grantedBy)}` : ''}
                {info.grantedAt ? ` ngày ${new Date(info.grantedAt).toLocaleDateString('vi-VN')}` : ''}
              </span>
            ) : null}
            {checked && TENANT_SCOPABLE_ACTIONS.has(action.key) ? (
              <span className="text-[12px] font-medium text-slate-700" data-testid={`scope-summary-${action.key}`}>
                {describeScope(scopeOf(action.key), unitName, (id) => nameById.get(id) ?? id)}
              </span>
            ) : null}
          </span>
        </label>
        {checked && TENANT_SCOPABLE_ACTIONS.has(action.key) ? (
          <div className="pb-1.5 pl-9 pr-2.5">
            <DataScopeEditor
              actionKey={action.key}
              spec={scopeOf(action.key)}
              units={unitOptions}
              people={peopleOptions}
              disabled={saving}
              onChange={(spec) => setScopeEdits((cur) => ({ ...cur, [action.key]: spec }))}
            />
          </div>
        ) : null}
      </li>
    );
  };

  const visibleSections = sections
    .map((s) => ({ ...s, shown: GRANTABLE_ACTIONS.filter((a) => s.actionKeys.includes(a.key) && matches(a)) }))
    .filter((s) => !q || s.shown.length > 0);
  const visibleGroups = unassigned
    .map((g) => ({ ...g, shown: g.actions.filter(matches) }))
    .filter((g) => g.shown.length > 0);
  const assignedNames = new Set(selectedRoles.map((r) => r.id));

  return (
    <>
      <DialogHeader className="shrink-0 border-b border-[#eef0f3] px-6 pt-5 pb-3">
        <DialogTitle className="text-[20px] font-bold">Bổ sung quyền hạn ngoài vai trò</DialogTitle>
        <DialogDescription>
          Nhân sự: <b className="text-[#18181b]">{userName}</b>
        </DialogDescription>
        <div className="mt-2 flex flex-wrap items-center gap-2.5">
          <label className="flex h-9 min-w-0 flex-[1_1_240px] items-center gap-2 rounded-md border border-[#e5e7eb] bg-white px-2.5 text-slate-500 focus-within:border-[#2563eb]">
            <Search className="size-4 shrink-0" aria-hidden />
            <input
              type="search"
              aria-label="Tìm quyền hạn"
              placeholder="Tìm theo tên hoặc mã quyền…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="min-w-0 flex-1 bg-transparent text-[14px] text-[#18181b] outline-none placeholder:text-slate-400"
            />
          </label>
          <span className="whitespace-nowrap text-[13px] text-slate-600" data-testid="grant-selected-count">
            Đã chọn: <b className="text-[#18181b]">{draft.size}</b> quyền
          </span>
        </div>
        {rolesDirty ? (
          <p className="m-0 mt-1 rounded-md bg-amber-50 px-2.5 py-1.5 text-[12px] text-amber-900">
            Vai trò đang chọn chưa lưu; mục &quot;đã có từ vai trò&quot; tính theo vai trò đang chọn.
          </p>
        ) : null}
      </DialogHeader>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-3 text-[13px]">
        {loadError ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-red-200 bg-red-50 p-3 text-red-700">
            <span className="min-w-0 flex-1">{loadError}</span>
            <button type="button" className={BTN_SECONDARY} onClick={() => void refetch()}>
              Thử lại
            </button>
          </div>
        ) : !loaded ? (
          <p className="m-0 p-3 text-slate-500">Đang tải quyền bổ sung…</p>
        ) : (
          <div className="flex flex-col gap-4">
            <section className="flex flex-col gap-2">
              <h3 className="m-0 text-[14px] font-bold text-[#18181b]">Theo vai trò</h3>
              {visibleSections.length === 0 ? (
                <p className="m-0 text-slate-500">Không có vai trò phù hợp.</p>
              ) : (
                visibleSections.map(({ role, actionKeys, shown }) => {
                  const expanded = q ? true : openRoles.has(role.id);
                  const picked = actionKeys.filter((k) => draft.has(k)).length;
                  return (
                    <div key={role.id} className="overflow-hidden rounded-md border border-[#eef0f3]">
                      <button
                        type="button"
                        data-testid={`grant-role-${role.id}`}
                        aria-expanded={expanded}
                        className="flex w-full cursor-pointer items-center gap-2 bg-[#fafbfc] px-3 py-2 text-left hover:bg-[#f4f6f9]"
                        onClick={() =>
                          setOpenRoles((cur) => {
                            const next = new Set(cur);
                            if (next.has(role.id)) next.delete(role.id);
                            else next.add(role.id);
                            return next;
                          })
                        }
                      >
                        {expanded ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                        <span className="font-semibold text-[#18181b]">{role.name}</span>
                        {assignedNames.has(role.id) ? <span className={ROLE_BADGE}>Đang gán</span> : null}
                        <span className="ml-auto text-[12px] text-slate-500">
                          {picked > 0 ? `${picked} đã chọn / ` : ''}
                          {actionKeys.length} quyền
                        </span>
                      </button>
                      {expanded ? <ul className="m-0 list-none p-1.5">{shown.map(renderRow)}</ul> : null}
                    </div>
                  );
                })
              )}
            </section>

            <section className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <h3 className="m-0 text-[14px] font-bold text-[#18181b]">Chưa gắn vào vai trò nào</h3>
                {visibleGroups.length > 0 && !q ? (
                  <button
                    type="button"
                    data-testid="grant-groups-toggle-all"
                    className="ml-auto cursor-pointer text-[12px] font-semibold text-blue-700 hover:underline"
                    onClick={() =>
                      setOpenGroups(
                        openGroups.size >= visibleGroups.length ? new Set() : new Set(visibleGroups.map((g) => g.group)),
                      )
                    }
                  >
                    {openGroups.size >= visibleGroups.length ? 'Thu gọn tất cả' : 'Mở tất cả'}
                  </button>
                ) : null}
              </div>
              {visibleGroups.length === 0 ? (
                <p className="m-0 text-slate-500">Không có quyền phù hợp.</p>
              ) : (
                visibleGroups.map((g) => {
                  const expanded = q ? true : openGroups.has(g.group);
                  const picked = g.actions.filter((a) => draft.has(a.key)).length;
                  return (
                    <div key={g.group} className="overflow-hidden rounded-md border border-[#eef0f3]">
                      <button
                        type="button"
                        data-testid={`grant-group-${g.group}`}
                        aria-expanded={expanded}
                        className="flex w-full cursor-pointer items-center gap-2 bg-[#fafbfc] px-3 py-1.5 text-left text-[12px] font-bold tracking-[0.3px] text-slate-600 hover:bg-[#f4f6f9]"
                        onClick={() =>
                          setOpenGroups((cur) => {
                            const next = new Set(cur);
                            if (next.has(g.group)) next.delete(g.group);
                            else next.add(g.group);
                            return next;
                          })
                        }
                      >
                        {expanded ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                        <span>{g.group}</span>
                        <span className="ml-auto font-normal text-slate-500">
                          {picked > 0 ? `${picked} đã chọn / ` : ''}
                          {g.actions.length} quyền
                        </span>
                      </button>
                      {expanded ? <ul className="m-0 list-none border-t border-[#eef0f3] p-1.5">{g.shown.map(renderRow)}</ul> : null}
                    </div>
                  );
                })
              )}
            </section>
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-end gap-3 border-t border-[#e5e7eb] px-6 py-4">
        {scopeMissing ? (
          <p role="status" data-testid="scope-missing-hint" className="m-0 mr-auto text-[13px] font-medium text-red-700">
            Chọn ít nhất một phạm vi cho quyền đã tích.
          </p>
        ) : null}
        <button type="button" className={BTN_SECONDARY} onClick={onClose} disabled={saving}>
          Hủy
        </button>
        <button
          type="button"
          data-testid="save-permission-grants"
          className={BTN_PRIMARY}
          disabled={saving || !loaded || scopeMissing || !(diff.changed || scopesChanged)}
          onClick={() => void save()}
        >
          {saving ? 'Đang lưu…' : 'Lưu quyền bổ sung'}
        </button>
      </div>
    </>
  );
}
