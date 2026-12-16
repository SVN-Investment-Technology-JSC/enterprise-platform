'use client';

import {
  TENANT_MODULE_PRESETS,
  TENANT_CONFIGURABLE_PERMISSION_ACTIONS,
  TENANT_PERMISSION_ACTIONS,
  impliedBySelection,
  tenantActionTier,
  tenantModulePermissions,
  type TenantPermission,
  type TenantRole,
} from '@enterprise-platform/contracts-identity';
import type { TenantModuleCatalogItem } from '@enterprise-platform/contracts-tenancy';
import { Popconfirm, SearchableSelect } from '@enterprise-platform/shared-ui';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  ShieldCheck,
  Shield,
  KeyRound,
  Plus,
  Pencil,
  Trash2,
  RefreshCw,
  Search,
  X,
  Users,
  Layers,
  ChevronLeft,
  ChevronRight,
  Copy,
  Loader2,
} from 'lucide-react';
import { toast } from '@/components/ui/sonner';
import { DataScopePanel } from './data-scope-panel';
import { cn } from '@/lib/utils';
import { panelButton } from '../side-panel';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ActionPicker } from './action-picker';
import { ActionSummaryPanel } from './action-summary-panel';
import {
  adjacentId,
  canSaveDraft,
  changeSummary,
  draftChanges,
  emptyDraft,
  type EditorDraft,
} from './authorization-editor-model';
// import { AuthorizationIntro } from './authorization-intro';
import { AuthorizationKpiSheet } from './authorization-kpi-sheet';
import { PermissionPicker } from './permission-picker';
import { RoleMembers, type RoleMemberUser } from './role-members';
import { authorizationRequest, searchText } from './authorization-client';

interface AuthorizationWorkspaceProps {
  readonly initialRoles: TenantRole[];
  readonly initialPermissions: TenantPermission[];
  readonly modules: TenantModuleCatalogItem[];
  readonly users: readonly RoleMemberUser[];
}

type Editor = EditorDraft;

const emptyEditor: Editor = emptyDraft;

const TAB_HINT = {
  roles: 'Vai trò là gói Permission, gán cho người dùng.',
  permissions: 'Permission là gói hành động đặt tên, dùng để ghép thành vai trò.',
} as const;

export function AuthorizationWorkspace({
  initialRoles,
  initialPermissions,
  modules,
  users,
}: AuthorizationWorkspaceProps) {
  const router = useRouter();
  const [roles, setRoles] = useState(initialRoles);
  const [permissions, setPermissions] = useState(initialPermissions);
  const [tab, setTab] = useState<'roles' | 'permissions'>('roles');
  const [selectedId, setSelectedId] = useState<string | undefined>(
    initialRoles[0]?.id,
  );
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [editor, setEditor] = useState<Editor>();
  // Bản gốc lúc mở form, để biết form có thay đổi chưa lưu hay không.
  const [baseline, setBaseline] = useState<Editor>();
  const [pendingLeave, setPendingLeave] = useState<{ run: () => void }>();
  const [busy, setBusy] = useState(false);
  const [detailPick, setDetailPick] = useState<{ id: string; tab: 'actions' | 'members' }>();
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [kpiSheet, setKpiSheet] = useState<'modules' | 'people'>();

  // Statistics calculation
  const stats = useMemo(() => {
    const totalRoles = roles.length;
    const systemRoles = roles.filter((r) => r.isSystem).length;
    const customRoles = totalRoles - systemRoles;
    const activeModules = modules.filter(
      (m) => m.entitlementStatus === 'active',
    ).length;
    const totalPermissions = permissions.length;
    const totalAssignedUsers = new Set(roles.flatMap((r) => r.userIds)).size;

    return {
      totalRoles,
      systemRoles,
      customRoles,
      activeModules,
      totalPermissions,
      totalAssignedUsers,
    };
  }, [roles, permissions, modules]);

  // Thẻ "Module gói cấp": module đang có hiệu lực trước, kèm số vai trò có quyền của module đó.
  const moduleRows = useMemo(
    () =>
      [...modules]
        .sort(
          (a, b) =>
            Number(b.entitlementStatus === 'active') - Number(a.entitlementStatus === 'active') ||
            a.name.localeCompare(b.name, 'vi'),
        )
        .map((m) => {
          // Quyền của module = các action mang tiền tố của module, gom theo nhóm như khi cấu hình vai trò.
          const keys = new Set(tenantModulePermissions(m.key));
          const groups: { group: string; items: { key: string; label: string }[] }[] = [];
          for (const def of TENANT_PERMISSION_ACTIONS) {
            if (!keys.has(def.key)) continue;
            let entry = groups.find((g) => g.group === def.group);
            if (!entry) {
              entry = { group: def.group, items: [] };
              groups.push(entry);
            }
            entry.items.push({ key: def.key, label: def.label });
          }
          return {
            module: m,
            groups,
            roleCount: roles.filter((r) => r.moduleKeys.includes('*') || r.moduleKeys.includes(m.key)).length,
          };
        }),
    [modules, roles],
  );

  // Số thao tác và tên module của từng vai trò, để hiện trong danh sách nhân sự.
  const roleSummary = useMemo(() => {
    const byPermission = new Map(permissions.map((p) => [p.id, p]));
    return new Map(
      roles.map((r) => {
        const keys = new Set(r.permissionIds.flatMap((id) => byPermission.get(id)?.actionKeys ?? []));
        const moduleNames = r.moduleKeys.includes('*')
          ? ['Tất cả module']
          : r.moduleKeys.map((k) => modules.find((m) => m.key === k)?.name ?? k);
        return [r.id, { actionCount: keys.size, moduleNames }] as const;
      }),
    );
  }, [roles, permissions, modules]);

  // Thẻ "Nhân sự phân quyền": người đã có vai trò (kèm tên các vai trò) và người chưa có vai trò nào.
  const peopleRows = useMemo(() => {
    const byId = new Map(users.map((u) => [u.id, u]));
    const rolesOf = new Map<string, TenantRole[]>();
    for (const r of roles)
      for (const id of r.userIds) rolesOf.set(id, [...(rolesOf.get(id) ?? []), r]);
    const assigned = [...rolesOf.entries()]
      .map(([id, rs]) => ({ id, user: byId.get(id), roles: rs }))
      .sort((a, b) => (a.user?.fullName ?? a.id).localeCompare(b.user?.fullName ?? b.id, 'vi'));
    const unassigned = users.filter((u) => !rolesOf.has(u.id));
    return { assigned, unassigned };
  }, [roles, users]);

  // Bấm một người: mở vai trò đầu tiên của họ ở tab Người dùng để gán/gỡ ngay.
  const openPerson = (first: TenantRole) => {
    // Hộp xác nhận bỏ thay đổi không được chồng lên ngăn kéo KPI: đóng ngăn kéo trước, hành động chờ vẫn chạy sau khi xác nhận.
    if (dirty) setKpiSheet(undefined);
    guard(() => openPersonNow(first));
  };
  const openPersonNow = (first: TenantRole) => {
    if (busy) return;
    const index = roles.findIndex((r) => r.id === first.id);
    setTab('roles');
    setQuery('');
    setFilter('all');
    closeEditor();
    setPage(Math.floor(Math.max(index, 0) / 12) + 1);
    setSelectedId(first.id);
    setDetailPick({ id: first.id, tab: 'members' });
    setKpiSheet(undefined);
  };

  // Filtered list of items
  const items = useMemo(() => {
    const source = tab === 'roles' ? roles : permissions;
    const q = searchText(query);

    return source.filter((item) => {
      const matchQuery =
        !q ||
        searchText(`${item.name} ${item.description}`).includes(q) ||
        ('key' in item && searchText(item.key).includes(q));

      if (!matchQuery) return false;

      if (tab === 'roles' && filter !== 'all') {
        const isSys = (item as TenantRole).isSystem;
        if (filter === 'system' && !isSys) return false;
        if (filter === 'custom' && isSys) return false;
      }

      return true;
    });
  }, [tab, roles, permissions, query, filter]);

  const pageSize = 12;
  const pages = Math.max(1, Math.ceil(items.length / pageSize));
  const currentPage = Math.min(page, pages);

  const selected = useMemo(() => {
    return items.find((item) => item.id === selectedId) ?? items[0];
  }, [items, selectedId]);

  const role = tab === 'roles' ? (selected as TenantRole | undefined) : undefined;
  const permission =
    tab === 'permissions' ? (selected as TenantPermission | undefined) : undefined;

  const actions = useMemo(() => {
    if (role) {
      return [
        ...new Set(
          permissions
            .filter((p) => role.permissionIds.includes(p.id))
            .flatMap((p) => p.actionKeys),
        ),
      ];
    }
    return permission?.actionKeys ?? [];
  }, [role, permission, permissions]);

  const used = role ? role.userIds.length : (permission?.roleIds.length ?? 0);
  // Quản trị tenant có toàn quyền nên chỉ hiện người giữ vai trò; vai trò khác chia tab để danh sách quyền dài không đẩy phần người dùng xuống.
  const showDetailTabs = !!role && role.key !== 'tenant-admin';
  const detailTab: 'actions' | 'members' = !role
    ? 'actions'
    : role.key === 'tenant-admin'
      ? 'members'
      : detailPick?.id === role.id
        ? detailPick.tab
        : 'actions';

  const changes = editor && baseline ? draftChanges(tab, baseline, editor) : undefined;
  const dirty = !!changes?.dirty;
  const canSave = !!editor && !!changes && canSaveDraft(tab, !editor.id, changes, editor);
  // Lý do "Lưu lại" đang tắt vì bản nháp không hợp lệ (đúng luật của isDraftValid).
  const invalidReason = !editor
    ? undefined
    : !editor.name.trim()
      ? 'Nhập tên'
      : tab === 'permissions' && editor.actionKeys.length === 0
        ? 'Chọn ít nhất một hành động'
        : undefined;

  /** Chạy thao tác rời form; còn thay đổi chưa lưu thì hỏi xác nhận trước. */
  function guard(run: () => void) {
    if (dirty) setPendingLeave({ run });
    else run();
  }

  // Tải lại vai trò và permission; trả về false khi lỗi, để nơi gọi tự quyết định thông báo.
  async function loadAll(): Promise<boolean> {
    try {
      const [r, p] = await Promise.all([
        authorizationRequest<{ roles: TenantRole[] }>('tenant-roles'),
        authorizationRequest<{ permissions: TenantPermission[] }>(
          'tenant-permissions',
        ),
      ]);
      setRoles(r.roles);
      setPermissions(p.permissions);
      router.refresh();
      return true;
    } catch {
      return false;
    }
  }

  /** Nút "Làm mới": báo kết quả làm mới. */
  async function reload() {
    setIsRefreshing(true);
    try {
      if (await loadAll()) toast.info('Đã làm mới dữ liệu phân quyền thành công.');
      else toast.error('Không thể tải lại dữ liệu phân quyền.');
    } finally {
      setIsRefreshing(false);
    }
  }

  /** Sau khi lưu hoặc xóa: đồng bộ lại danh sách, chỉ báo khi lỗi (đã có thông báo thành công riêng). */
  async function reloadSilently() {
    if (!(await loadAll())) toast.error('Không thể tải lại dữ liệu phân quyền.');
  }

  /** Tải lại vai trò sau khi gán/gỡ người dùng, không hiện thông báo làm mới. */
  async function refreshRoles() {
    const r = await authorizationRequest<{ roles: TenantRole[] }>('tenant-roles');
    setRoles(r.roles);
    router.refresh();
  }

  function openEditor(draft: Editor) {
    setBaseline(draft);
    setEditor({ ...draft });
  }

  function closeEditor() {
    setEditor(undefined);
    setBaseline(undefined);
  }

  function edit() {
    if (!selected) return;
    openEditor({
      ...emptyEditor,
      ...selected,
      key: 'key' in selected ? (selected as TenantRole).key : '',
      actionKeys: [...('actionKeys' in selected ? (selected as TenantPermission).actionKeys : [])],
      permissionIds: [...('permissionIds' in selected ? (selected as TenantRole).permissionIds : [])],
    });
  }

  function startCreate(target: 'roles' | 'permissions' = tab) {
    if (busy) return;
    if (target !== tab) {
      setTab(target);
      setQuery('');
      setPage(1);
      setSelectedId(undefined);
    }
    openEditor({ ...emptyEditor });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editor || busy) return;

    if (!canSave) return;

    setBusy(true);
    try {
      const body =
        tab === 'roles'
          ? {
            name: editor.name.trim(),
            description: editor.description.trim(),
            permissionIds: editor.permissionIds,
          }
          : {
            name: editor.name.trim(),
            description: editor.description.trim(),
            actionKeys: editor.actionKeys,
          };

      const result = await authorizationRequest<{ id: string }>(
        `tenant-${tab}${editor.id ? `/${editor.id}` : ''}`,
        editor.id ? 'PATCH' : 'POST',
        body,
      );

      closeEditor();
      setSelectedId(result.id);
      toast.success(
        `Đã lưu ${tab === 'roles' ? 'vai trò' : 'permission'} "${editor.name}" thành công!`,
      );
      await reloadSilently();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Không thể lưu.');
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!selected || busy) return;
    setBusy(true);

    try {
      await authorizationRequest(`tenant-${tab}/${selected.id}`, 'DELETE');
      toast.success(`Đã xóa ${tab === 'roles' ? 'vai trò' : 'permission'} thành công.`);
      // Chọn mục liền kề trong danh sách đang hiển thị thay vì quay về mục đầu.
      setSelectedId(adjacentId(ordered.map((item) => item.id), selected.id));
      await reloadSilently();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Không thể xóa mục này.');
    } finally {
      setBusy(false);
    }
  }

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    toast.success(`Đã sao chép mã "${text}" vào bộ nhớ tạm.`);
  };


  // Danh sách theo nhóm: vai trò chia hệ thống / tùy chỉnh (hệ thống lên trước),
  // permission một nhóm. Phân trang trên danh sách đã xếp nhóm.
  const ordered =
    tab === 'roles'
      ? [
        ...items.filter((item) => (item as TenantRole).isSystem),
        ...items.filter((item) => !(item as TenantRole).isSystem),
      ]
      : items;
  const pageItems = ordered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const listGroups = (
    tab === 'roles'
      ? [
        {
          id: 'system',
          title: 'Vai trò hệ thống',
          tone: 'bg-slate-100 text-slate-700',
          total: items.filter((item) => (item as TenantRole).isSystem).length,
          rows: pageItems.filter((item) => (item as TenantRole).isSystem),
        },
        {
          id: 'custom',
          title: 'Vai trò tùy chỉnh',
          tone: 'bg-[#fff6d6] text-[#8a6400]',
          total: items.filter((item) => !(item as TenantRole).isSystem).length,
          rows: pageItems.filter((item) => !(item as TenantRole).isSystem),
        },
      ]
      : [
        {
          id: 'permissions',
          title: 'Permission',
          tone: 'bg-indigo-100 text-indigo-700',
          total: items.length,
          rows: pageItems,
        },
      ]
  ).filter((group) => group.rows.length > 0);

  // Hành động gom theo nhóm của danh mục hệ thống (Tổ chức, HRM · Cá nhân…).
  const actionGroups = useMemo(() => {
    const groups: { group: string; items: { key: string; label: string }[] }[] = [];
    for (const key of actions) {
      const def = TENANT_PERMISSION_ACTIONS.find((item) => item.key === key);
      const group = def?.group ?? 'Khác';
      let entry = groups.find((item) => item.group === group);
      if (!entry) {
        entry = { group, items: [] };
        groups.push(entry);
      }
      entry.items.push({ key, label: def?.label ?? key });
    }
    return groups;
  }, [actions]);

  // Form thay hẳn danh sách khi mở; đưa con trỏ vào ô tên mà không cuộn trang.
  const nameRef = useRef<HTMLInputElement>(null);
  const editorKey = editor ? (editor.id ?? 'new') : undefined;
  useEffect(() => {
    if (editorKey) nameRef.current?.focus({ preventScroll: true });
  }, [editorKey]);

  // Chặn đóng tab hoặc tải lại trang khi còn thay đổi chưa lưu.
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const switchTab = (next: 'roles' | 'permissions') =>
    guard(() => {
      // Đổi tab thì bỏ form đang mở: lưu dựa vào tab hiện tại để chọn loại bản ghi.
      if (busy) return;
      if (next === tab && !editor) return;
      setTab(next);
      setQuery('');
      setPage(1);
      setSelectedId(undefined);
      closeEditor();
    });

  return (
    <div className="flex flex-col gap-4 text-[14px] text-[#18181b]">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0 flex-[1_1_420px]">
          <h1 className="m-0 text-[20px] font-bold tracking-[-0.3px]">Vai trò &amp; Phân quyền</h1>
        </div>
        <div className="flex gap-2">
          <DataScopePanel />
          <button
            type="button"
            disabled={isRefreshing}
            onClick={() => void reload()}
            className="flex h-[38px] cursor-pointer items-center gap-1.5 rounded-lg border border-[#eef0f3] bg-white px-3 text-[14px] font-semibold text-slate-700 hover:bg-[#f4f6f9] disabled:opacity-60"
          >
            <RefreshCw className={cn('size-3.5', isRefreshing && 'animate-spin')} />
            Làm mới
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => guard(() => startCreate())}
            className="flex h-[38px] cursor-pointer items-center gap-1.5 rounded-lg bg-[#ffc90a] px-3.5 text-[14px] font-bold text-[#18181b] hover:bg-[#ffd84d] disabled:opacity-60"
          >
            <Plus className="size-4" />
            Tạo {tab === 'roles' ? 'vai trò' : 'permission'}
          </button>
        </div>
      </div>

      {/* <AuthorizationIntro
        actionCount={TENANT_PERMISSION_ACTIONS.length}
        permissionCount={permissions.length}
        roleCount={roles.length}
        activeTab={tab}
        onJump={switchTab}
      /> */}

      <section
        aria-label="Tổng quan phân quyền"
        className="grid grid-cols-1 overflow-hidden rounded-[14px] border border-[#eef0f3] bg-white sm:grid-cols-2 xl:grid-cols-4"
      >
        <Kpi
          icon={<Shield className="size-4" />}
          tone="bg-blue-100 text-blue-800"
          label="TỔNG VAI TRÒ"
          value={stats.totalRoles}
          note={`(${stats.systemRoles} hệ thống / ${stats.customRoles} tự tạo)`}
        />
        <Kpi
          icon={<KeyRound className="size-4" />}
          tone="bg-indigo-100 text-indigo-700"
          label="PERMISSION"
          value={stats.totalPermissions}
          note="quyền tiêu chuẩn"
        />
        <Kpi
          icon={<Layers className="size-4" />}
          tone="bg-emerald-100 text-emerald-800"
          label="MODULE GÓI CẤP"
          value={stats.activeModules}
          valueClass="text-emerald-700"
          note={`/ ${modules.length} kích hoạt`}
          onClick={() => setKpiSheet('modules')}
          testId="auth-kpi-modules"
        />
        <Kpi
          icon={<Users className="size-4" />}
          tone="bg-violet-100 text-violet-700"
          label="NHÂN SỰ PHÂN QUYỀN"
          value={stats.totalAssignedUsers}
          note="người dùng"
          last
          onClick={() => setKpiSheet('people')}
          testId="auth-kpi-people"
        />
      </section>

      <AuthorizationKpiSheet
        activeModules={stats.activeModules}
        assigned={peopleRows.assigned}
        kind={kpiSheet}
        moduleRows={moduleRows}
        onClose={() => setKpiSheet(undefined)}
        onOpenRole={openPerson}
        roleSummary={roleSummary}
        roles={roles}
        totalModules={modules.length}
        unassigned={peopleRows.unassigned}
      />

      <div className="flex flex-wrap items-start gap-4">
        <section
          aria-label="Danh sách phân quyền"
          className="flex max-w-full flex-[1_1_360px] flex-col gap-3"
        >
          <div className="flex items-center gap-2.5">
            <div
              className="flex gap-0.5 rounded-[9px] bg-[#f1f3f6] p-[3px]"
              role="tablist"
              aria-label="Loại phân quyền"
            >
              {(
                [
                  ['roles', 'Vai trò', roles.length],
                  ['permissions', 'Permission', permissions.length],
                ] as const
              ).map(([value, label, count]) => {
                const active = tab === value;
                return (
                  <button
                    key={value}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => switchTab(value)}
                    className={cn(
                      'flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] px-3 text-sm font-medium',
                      active
                        ? 'bg-white font-semibold text-[#18181b] shadow-[0_1px_2px_rgba(0,0,0,.08)]'
                        : 'text-slate-500 hover:text-[#18181b]',
                    )}
                  >
                    {label}
                    <span
                      className={cn(
                        'rounded-full px-[7px] text-xs font-semibold',
                        active ? 'bg-[#ffc90a] text-[#18181b]' : 'bg-slate-200 text-slate-600',
                      )}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
            <span className="flex-1" />
            <span className="text-[13px] text-slate-500">{items.length} kết quả</span>
          </div>
          <p className="m-0 text-xs text-slate-500">{TAB_HINT[tab]}</p>

          <div className="flex items-center gap-2">
            <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border border-[#eef0f3] bg-white px-2.5 text-slate-500 focus-within:border-[#ffc90a]">
              <Search className="size-3.5 shrink-0" aria-hidden />
              <input
                type="search"
                aria-label="Tìm kiếm vai trò hoặc permission"
                placeholder="Tìm tên, mã, mô tả..."
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
                className="min-w-0 flex-1 bg-transparent text-[13px] text-[#18181b] outline-none placeholder:text-slate-400"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Xóa từ khóa tìm kiếm"
                  className="cursor-pointer text-slate-400 hover:text-slate-600"
                >
                  <X className="size-3.5" />
                </button>
              ) : null}
            </label>
            {tab === 'roles' && (
              <div className="w-[152px] shrink-0">
                <SearchableSelect
                  value={filter}
                  height={36}
                  clearable={false}
                  searchInDropdown
                  hideDropdownSearch
                  options={[
                    { value: 'all', label: 'Tất cả vai trò' },
                    { value: 'custom', label: 'Vai trò tùy chỉnh' },
                    { value: 'system', label: 'Vai trò hệ thống' },
                  ]}
                  onChange={(v) => {
                    setFilter(v);
                    setPage(1);
                  }}
                />
              </div>
            )}
          </div>

          {listGroups.map((group) => (
            <div
              key={group.id}
              className="overflow-hidden rounded-[14px] border border-[#eef0f3] bg-white"
            >
              <div className="flex items-center gap-2.5 bg-[#fafbfc] px-4 py-[11px]">
                <span
                  aria-hidden
                  className={`grid size-7 shrink-0 place-items-center rounded-[7px] ${group.tone}`}
                >
                  {tab === 'roles' ? <Shield className="size-3.5" /> : <KeyRound className="size-3.5" />}
                </span>
                <span className="flex-1 text-[14px] font-semibold">{group.title}</span>
                <span className="rounded-xl border border-[#eef0f3] bg-white px-2 py-0.5 text-xs font-semibold text-slate-500">
                  {group.total}
                </span>
              </div>
              {group.rows.map((item) => {
                const isSelected = selected?.id === item.id;
                const isRole = 'userIds' in item;
                return (
                  <button
                    type="button"
                    key={item.id}
                    onClick={() => {
                      if (busy) return;
                      setSelectedId(item.id);
                    }}
                    aria-pressed={isSelected}
                    className={cn(
                      'flex w-full cursor-pointer flex-col gap-1 border-t border-[#f1f3f6] px-4 py-[11px] text-left',
                      isSelected ? 'bg-[#fffbeb] shadow-[inset_3px_0_0_#ffc90a]' : 'bg-white hover:bg-[#f4f6f9]/60',
                    )}
                  >
                    <b className="text-[14px]">{item.name}</b>
                    {item.description ? (
                      <span className="line-clamp-2 text-xs text-slate-500">{item.description}</span>
                    ) : null}
                    <span className="flex flex-wrap gap-1">
                      {isRole ? (
                        <>
                          <Chip>{(item as TenantRole).userIds.length} người dùng</Chip>
                          <Chip>
                            {(item as TenantRole).moduleKeys.includes('*')
                              ? 'Tất cả module'
                              : `${(item as TenantRole).moduleKeys.length} module`}
                          </Chip>
                        </>
                      ) : (
                        <>
                          <Chip>{(item as TenantPermission).roleIds.length} vai trò</Chip>
                          <Chip>{(item as TenantPermission).actionKeys.length} hành động</Chip>
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}

          {!items.length && (
            <div className="flex flex-col items-center justify-center rounded-[14px] border border-dashed border-slate-200 bg-white p-8 text-center text-slate-400">
              <Search className="mb-2 size-8 opacity-30" />
              <p className="m-0 text-sm font-medium text-slate-600">Không tìm thấy dữ liệu</p>
            </div>
          )}

          {items.length > 0 && (
            <nav
              aria-label="Phân trang danh sách"
              className="flex items-center justify-between gap-2 rounded-[12px] border border-[#eef0f3] bg-white px-3.5 py-2 text-xs text-slate-500"
            >
              <span>
                Hiển thị{' '}
                <span className="font-semibold tabular-nums text-slate-700">
                  {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, items.length)}
                </span>{' '}
                / <span className="font-semibold tabular-nums text-slate-700">{items.length}</span>
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label="Trang trước"
                  title="Trang trước"
                  disabled={currentPage <= 1}
                  onClick={() => setPage(currentPage - 1)}
                  className="grid size-7 cursor-pointer place-items-center rounded-md text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent"
                >
                  <ChevronLeft className="size-4" aria-hidden />
                </button>
                {pages <= 5 ? (
                  Array.from({ length: pages }, (_, i) => i + 1).map((p) => (
                    <button
                      key={p}
                      type="button"
                      aria-current={p === currentPage ? 'page' : undefined}
                      onClick={() => setPage(p)}
                      className={cn(
                        'h-7 min-w-7 cursor-pointer rounded-md px-2 text-xs font-semibold tabular-nums transition-colors',
                        p === currentPage
                          ? 'bg-[#fff6d6] text-[#8a6400] ring-1 ring-inset ring-amber-200'
                          : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                      )}
                    >
                      {p}
                    </button>
                  ))
                ) : (
                  <span className="px-2 text-xs font-semibold tabular-nums text-slate-700">
                    {currentPage} / {pages}
                  </span>
                )}
                <button
                  type="button"
                  aria-label="Trang sau"
                  title="Trang sau"
                  disabled={currentPage >= pages}
                  onClick={() => setPage(currentPage + 1)}
                  className="grid size-7 cursor-pointer place-items-center rounded-md text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent"
                >
                  <ChevronRight className="size-4" aria-hidden />
                </button>
              </div>
            </nav>
          )}
        </section>

        <section
          aria-label="Chi tiết"
            className="flex min-w-0 flex-[999_1_480px] flex-col overflow-hidden rounded-[14px] border border-[#eef0f3] bg-white"
          >
            {selected ? (
              <>
                <div className="flex flex-wrap items-start gap-3 border-b border-[#eef0f3] px-5 py-[18px]">
                  <span
                    aria-hidden
                    className="grid size-10 shrink-0 place-items-center rounded-[10px] bg-[#fff6d6] text-[#8a6400]"
                  >
                    {role ? <ShieldCheck className="size-[18px]" /> : <KeyRound className="size-[18px]" />}
                  </span>
                  <div className="flex min-w-0 flex-[1_1_240px] flex-col gap-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <h2 className="m-0 text-lg font-bold">{selected.name}</h2>
                      {role ? (
                        <span
                          className={cn(
                            'rounded-full border px-2 text-[12px] font-semibold',
                            role.isSystem
                              ? 'border-slate-200 bg-slate-100 text-slate-600'
                              : 'border-amber-200 bg-[#fff6d6] text-[#8a6400]',
                          )}
                        >
                          {role.isSystem ? 'Hệ thống' : 'Vai trò tùy chỉnh'}
                        </span>
                      ) : null}
                    </span>
                    {role && (
                      <span className="flex items-center gap-1.5 text-xs text-slate-500">
                        Key:
                        <code className="rounded-[5px] bg-[#f1f3f6] px-1.5 font-mono text-slate-700">
                          {role.key}
                        </code>
                        <button
                          type="button"
                          onClick={() => copyToClipboard(role.key)}
                          className="grid size-6 cursor-pointer place-items-center rounded-[5px] text-slate-500 hover:bg-[#f4f6f9]"
                          aria-label="Sao chép key"
                        >
                          <Copy className="size-3.5" />
                        </button>
                      </span>
                    )}
                    {selected.description ? (
                      <p className="m-0 text-[14px] text-slate-600">{selected.description}</p>
                    ) : null}
                  </div>

                  {!role?.isSystem && (
                    <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1.5">
                      {used > 0 ? (
                        <span id="delete-blocked-reason" className="text-xs font-medium text-amber-800">
                          {role
                            ? `Đang có ${used} người dùng, gỡ hết trước khi xóa`
                            : `Đang được ${used} vai trò dùng, gỡ khỏi các vai trò trước khi xóa`}
                        </span>
                      ) : null}
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={edit}
                          className="flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] border border-[#eef0f3] bg-white px-2.5 text-[13px] font-semibold text-slate-700 hover:bg-[#f4f6f9] disabled:opacity-60"
                        >
                          <Pencil className="size-3.5" />
                          Chỉnh sửa
                        </button>
                        <Popconfirm
                          title="Xác nhận xóa phân quyền?"
                          description="Hành động này sẽ thu hồi quyền ngay lập tức và không thể khôi phục."
                          okText="Xóa mục này"
                          cancelText="Hủy"
                          okType="danger"
                          onConfirm={() => void remove()}
                        >
                          <button
                            type="button"
                            disabled={busy || used > 0}
                            aria-describedby={used > 0 ? 'delete-blocked-reason' : undefined}
                            className="flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] border border-red-200 bg-white px-2.5 text-[13px] font-semibold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Trash2 className="size-3.5" />
                            Xóa
                          </button>
                        </Popconfirm>
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex flex-col gap-[18px] px-5 py-[18px]">
                  {role?.key === 'tenant-admin' && (
                    <p className="m-0 rounded-[10px] bg-blue-50 px-3 py-2.5 text-[14px] text-blue-900">
                      Vai trò hệ thống có toàn bộ quyền, không sửa hoặc xóa được.
                    </p>
                  )}

                  {showDetailTabs && role ? (
                    <div
                      role="tablist"
                      aria-label="Chi tiết vai trò"
                      className="flex w-fit gap-0.5 rounded-[9px] bg-[#f1f3f6] p-[3px]"
                    >
                      {(
                        [
                          ['actions', 'Quyền thao tác', actions.length],
                          ['members', 'Người dùng', role.userIds.length],
                        ] as const
                      ).map(([value, label, count]) => {
                        const active = detailTab === value;
                        return (
                          <button
                            key={value}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => setDetailPick({ id: role.id, tab: value })}
                            className={cn(
                              'flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] px-3 text-sm font-medium',
                              active
                                ? 'bg-white font-semibold text-[#18181b] shadow-[0_1px_2px_rgba(0,0,0,.08)]'
                                : 'text-slate-500 hover:text-[#18181b]',
                            )}
                          >
                            {label}
                            <span
                              className={cn(
                                'rounded-full px-[7px] text-xs font-semibold',
                                active ? 'bg-[#ffc90a] text-[#18181b]' : 'bg-slate-200 text-slate-600',
                              )}
                            >
                              {count}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  {detailTab === 'actions' && (
                    <ActionSummaryPanel
                      actions={actionGroups.flatMap((g) =>
                        g.items.map((item) => ({ ...item, group: g.group })),
                      )}
                      itemId={selected.id}
                    />
                  )}

                  {role && detailTab === 'members' ? (
                    <RoleMembers role={role} users={users} onChanged={refreshRoles} />
                  ) : null}
                  {!role ? (
                    <div className="flex flex-col gap-2.5 rounded-[10px] border border-[#f1f3f6] bg-[#fafbfc] px-3.5 py-3">
                      <span className="flex flex-wrap items-center gap-2 text-[14px] font-bold">
                        <Users className="size-3.5" />
                        <span className="flex-1">Vai trò đang dùng permission</span>
                        <span className="text-[13px] font-medium text-slate-600">
                          {used} vai trò sử dụng permission
                        </span>
                      </span>
                      {used > 0 && !role ? (
                        <p className="m-0 rounded-lg border border-amber-200 bg-[#fffbeb] px-2.5 py-2 text-[13px] text-amber-800">
                          Gỡ permission khỏi <b>{used} vai trò</b> trước khi xóa.
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </>
            ) : (
              <div className="flex flex-col items-center justify-center p-8 text-center text-slate-400">
                <Shield className="mb-2 size-10 opacity-30" />
                <p className="m-0 text-sm font-medium text-slate-600">
                  Chọn một mục bên danh sách để xem chi tiết
                </p>
              </div>
            )}
        </section>
      </div>

      <Dialog
        open={!!editor && !!changes}
        onOpenChange={(open) => {
          if (!open && !busy) guard(closeEditor);
        }}
      >
        <DialogContent className="flex max-h-[88vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl">
          {editor && changes ? (
            <form
              onSubmit={save}
              aria-label={`${editor.id ? 'Chỉnh sửa' : 'Tạo mới'} ${tab === 'roles' ? 'vai trò người dùng' : 'permission'}`}
              className="flex min-h-0 flex-1 flex-col"
            >
              <DialogHeader className="flex-row items-center gap-2.5 border-b border-[#eef0f3] px-5 py-3.5 pr-12">
                <span
                  aria-hidden
                  className="grid size-8 shrink-0 place-items-center rounded-[9px] bg-[#fff6d6] text-[#8a6400]"
                >
                  {tab === 'roles' ? <ShieldCheck className="size-4" /> : <KeyRound className="size-4" />}
                </span>
                <DialogTitle className="min-w-0 flex-1 text-[15px] font-bold">
                  {editor.id ? 'Chỉnh sửa' : 'Tạo mới'}{' '}
                  {tab === 'roles' ? 'vai trò người dùng' : 'permission'}
                </DialogTitle>
                {changes.dirty ? (
                  <span className="rounded-full border border-amber-200 bg-[#fff6d6] px-2.5 py-0.5 text-[12px] font-semibold text-[#8a6400]">
                    Chưa lưu
                  </span>
                ) : null}
              </DialogHeader>

              <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
                <fieldset disabled={busy} className="m-0 border-0 p-0 text-[13px]">
                  <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                    <label className="flex flex-col gap-1">
                      <span className="font-semibold text-slate-700">
                        Tên {tab === 'roles' ? 'vai trò' : 'permission'}{' '}
                        <span className="text-red-600">*</span>
                      </span>
                      <input
                        ref={nameRef}
                        required
                        maxLength={180}
                        placeholder={
                          tab === 'roles'
                            ? 'Ví dụ: Quản lý Bảo trì, Nhân viên Kho...'
                            : 'Ví dụ: Kế toán kho, Quản lý dữ liệu người dùng...'
                        }
                        value={editor.name}
                        onChange={(e) => setEditor({ ...editor, name: e.target.value })}
                        className={FIELD}
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="font-semibold text-slate-700">Mô tả ngắn gọn</span>
                      <input
                        maxLength={2000}
                        placeholder={
                          tab === 'roles'
                            ? 'Mục đích sử dụng của vai trò này...'
                            : 'Mục đích sử dụng của permission này...'
                        }
                        value={editor.description}
                        onChange={(e) => setEditor({ ...editor, description: e.target.value })}
                        className={FIELD}
                      />
                    </label>
                  </div>
                </fieldset>

                <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col border-0 p-0 text-[13px]">
                  <section aria-labelledby="editor-picker-heading" className="flex flex-col gap-3">
                    <h3 id="editor-picker-heading" className="m-0 text-[14px] font-bold text-slate-800">
                      {tab === 'roles' ? '2. Chọn Permission' : '2. Danh mục hành động'}
                    </h3>
                    {tab === 'permissions' ? (
                      <>
                        <p className="m-0 text-xs text-slate-500">
                          Có hành động nào của module là vào được module đó. Kho, Bảo trì: quyền giao dịch hoặc xử lý đợt tự kèm quyền Xem.
                        </p>
                        <ActionPicker
                          key={editorKey}
                          actions={TENANT_CONFIGURABLE_PERMISSION_ACTIONS.map((a) => ({ ...a, tier: tenantActionTier(a.key) }))}
                          values={editor.actionKeys}
                          presets={TENANT_MODULE_PRESETS}
                          impliedBy={impliedBySelection(editor.actionKeys)}
                          onChange={(actionKeys) => setEditor({ ...editor, actionKeys })}
                        />
                      </>
                    ) : permissions.length === 0 ? (
                      <div className="flex flex-col items-center gap-2 rounded-[10px] border border-dashed border-[#e5e7eb] bg-[#fafbfc] px-4 py-8 text-center">
                        <KeyRound className="size-8 text-slate-300" aria-hidden />
                        <p className="m-0 text-sm font-medium text-slate-700">Chưa có Permission nào để gán cho vai trò.</p>
                        <p className="m-0 text-xs text-slate-500">
                          Tạo Permission trước (một gói hành động), rồi quay lại ghép vào vai trò.
                        </p>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => guard(() => startCreate('permissions'))}
                          className={`${panelButton.primary} mt-1 inline-flex items-center gap-1.5`}
                        >
                          <Plus className="size-4" aria-hidden />
                          Tạo permission
                        </button>
                      </div>
                    ) : (
                      <PermissionPicker
                        label="Permission"
                        options={permissions.map((p) => ({
                          id: p.id,
                          label: p.name,
                          description: p.description,
                        }))}
                        values={editor.permissionIds}
                        onChange={(permissionIds) => setEditor({ ...editor, permissionIds })}
                      />
                    )}
                  </section>
                </fieldset>
              </div>

              <DialogFooter className="flex-wrap items-center justify-between gap-3 border-t border-[#eef0f3] bg-white px-5 py-3 sm:justify-between">
                <p
                  role="status"
                  className={cn(
                    'm-0 text-[13px] font-medium',
                    changes.dirty ? 'text-[#8a6400]' : 'text-slate-500',
                  )}
                >
                  {changeSummary(changes)}
                </p>
                {invalidReason ? (
                  <p
                    id="authorization-save-hint"
                    className="m-0 flex-1 text-[13px] font-medium text-red-700"
                  >
                    {invalidReason}
                  </p>
                ) : null}
                <div className="flex gap-2">
                  <button
                    type="button"
                    className={panelButton.secondary}
                    onClick={() => guard(closeEditor)}
                    disabled={busy}
                  >
                    Hủy bỏ
                  </button>
                  <button
                    type="submit"
                    className={`${panelButton.primary} inline-flex items-center gap-1.5`}
                    disabled={busy || !canSave}
                    aria-describedby={invalidReason ? 'authorization-save-hint' : undefined}
                  >
                    {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                    {busy ? 'Đang lưu…' : 'Lưu lại'}
                  </button>
                </div>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!pendingLeave}
        onOpenChange={(open) => {
          if (!open) setPendingLeave(undefined);
        }}
      >
        <DialogContent className="gap-5 p-6 sm:max-w-md">
          <DialogHeader className="pr-8">
            <DialogTitle>Bỏ các thay đổi chưa lưu?</DialogTitle>
            <DialogDescription>
              Form đang có thay đổi chưa lưu. Nếu rời đi bây giờ, các thay đổi này sẽ mất.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 pt-1">
            <button
              type="button"
              className={panelButton.secondary}
              onClick={() => setPendingLeave(undefined)}
            >
              Tiếp tục chỉnh sửa
            </button>
            <button
              type="button"
              className="h-9 cursor-pointer rounded-lg bg-red-600 px-3.5 text-[14px] font-semibold text-white hover:bg-red-700"
              onClick={() => {
                const next = pendingLeave;
                setPendingLeave(undefined);
                next?.run();
              }}
            >
              Bỏ thay đổi
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const FIELD =
  'h-9 w-full rounded-[7px] border border-[#e5e7eb] bg-white px-2.5 text-[14px] text-[#18181b] outline-none focus:border-[#ffc90a]';

function Kpi({
  icon,
  tone,
  label,
  value,
  valueClass,
  note,
  last = false,
  onClick,
  testId,
}: {
  icon: ReactNode;
  tone: string;
  label: string;
  value: number;
  valueClass?: string;
  note: string;
  last?: boolean;
  /** Có thì thẻ bấm được (mở danh sách dữ liệu thẻ đang tổng hợp). */
  onClick?: () => void;
  testId?: string;
}) {
  const Wrapper = onClick ? 'button' : 'div';
  return (
    <Wrapper
      {...(onClick ? { type: 'button' as const, onClick } : {})}
      data-testid={testId}
      className={cn(
        'flex items-center gap-3 border-[#f1f3f6] px-[18px] py-3.5',
        !last && 'border-b xl:border-b-0 xl:border-r',
        onClick && 'cursor-pointer text-left hover:bg-[#fafbfc]',
      )}
    >
      <span aria-hidden className={`grid size-8 shrink-0 place-items-center rounded-lg ${tone}`}>
        {icon}
      </span>
      <div className="flex flex-col">
        <span className="text-[12px] font-bold tracking-[0.5px] text-slate-500">{label}</span>
        <span>
          <b className={cn('text-xl tabular-nums', valueClass)}>{value}</b>{' '}
          <span className="text-xs text-slate-500">{note}</span>
        </span>
      </div>
    </Wrapper>
  );
}

function Chip({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-md bg-[#f1f3f6] px-[7px] text-[12px] text-slate-600">{children}</span>
  );
}
