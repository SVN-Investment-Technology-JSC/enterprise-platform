'use client';

import type { PlanDetail } from '@enterprise-platform/contracts-tenancy';
import Link from 'next/link';
import { Copy, Plus, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { moduleIcon } from '../tenants/[tenantId]/tenant-entitlements';
import {
  fetchModuleRegistry,
  fetchPlans,
  fetchPlanTenants,
  savePlan,
  type ModuleOption,
  type PlanTenantView,
} from '../limits/limits-api';
import {
  Badge,
  ErrorNote,
  Field,
  FormDialog,
  INPUT_CLASS,
  NoticeNote,
  PrimaryButton,
  SegmentedControl,
  Spinner,
} from '../limits/limits-controls';
import {
  applyPlanTemplate,
  duplicatePlanDraft,
  emptyPlanDraft,
  enabledFeatureCount,
  PLAN_TEMPLATES,
  planDraftFromDetail,
  planDraftToRequest,
  planImpactChange,
  planKeyFromName,
  planLimitSummary,
  samePlanDraft,
  validatePlanDraft,
  type PlanDraft,
} from '../limits/limits-model';
import { PlanLimitsEditor } from '../limits/plan-limits-editor';
import { ResizableTable, type GridColumn } from '../limits/resizable-table';

function planSortValue(plan: PlanDetail, key: string): string | number | null {
  switch (key) {
    case 'name':
      return plan.name;
    case 'status':
      return plan.status;
    case 'tenants':
      return plan.tenantCount;
    case 'modules':
      return plan.modules?.length ?? 0;
    case 'users':
      return plan.limits.find((item) => item.resourceKey === 'active_users')?.limitValue ?? null;
    case 'storage':
      return plan.limits.find((item) => item.resourceKey === 'storage_gb')?.limitValue ?? null;
    case 'features':
      return enabledFeatureCount(plan);
    default:
      return null;
  }
}

type Editing = { readonly kind: 'edit'; readonly plan: PlanDetail } | { readonly kind: 'new'; readonly copyOf?: PlanDetail };

export function PlansManagement() {
  const [plans, setPlans] = useState<PlanDetail[]>();
  const [modules, setModules] = useState<ModuleOption[]>([]);
  const [modulesError, setModulesError] = useState<string>();
  const [loadError, setLoadError] = useState<string>();
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState<string>();
  const [editing, setEditing] = useState<Editing>();

  const load = useCallback(async () => {
    setLoadError(undefined);
    try {
      setPlans(await fetchPlans());
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : 'Không tải được danh sách gói.');
    }
  }, []);

  useEffect(() => {
    void load();
    fetchModuleRegistry()
      .then((list) => {
        setModules(list);
        setModulesError(undefined);
      })
      .catch((cause) => setModulesError(cause instanceof Error ? cause.message : 'Không tải được danh sách phân hệ.'));
  }, [load]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase('vi');
    if (!plans) return [];
    if (!needle) return plans;
    return plans.filter((plan) => `${plan.name} ${plan.description ?? ''}`.toLocaleLowerCase('vi').includes(needle));
  }, [plans, search]);
  const groups = useMemo(() => [{ key: 'all', label: '', items: filtered }], [filtered]);

  const columns = useMemo<GridColumn<PlanDetail>[]>(
    () => [
      {
        key: 'name',
        title: 'Gói',
        width: 300,
        render: (plan) => (
          <div className="space-y-0.5">
            <p className="font-semibold text-slate-900">{plan.name}</p>
            {plan.description ? <p className="text-xs leading-snug text-slate-500">{plan.description}</p> : null}
          </div>
        ),
      },
      {
        key: 'status',
        title: 'Trạng thái',
        width: 120,
        render: (plan) =>
          plan.status === 'active' ? <Badge tone="emerald">Đang dùng</Badge> : <Badge tone="slate">Đã lưu trữ</Badge>,
      },
      {
        key: 'tenants',
        title: 'Tenant đang dùng',
        width: 130,
        align: 'right',
        render: (plan) => <span className="font-semibold text-slate-900">{plan.tenantCount}</span>,
      },
      {
        key: 'modules',
        title: 'Phân hệ cho phép',
        width: 150,
        render: (plan) => (plan.modules ? `${plan.modules.length} phân hệ` : '—'),
      },
      { key: 'users', title: 'Người dùng', width: 140, render: (plan) => planLimitSummary(plan, 'active_users') },
      { key: 'storage', title: 'Dung lượng', width: 140, render: (plan) => planLimitSummary(plan, 'storage_gb') },
      {
        key: 'features',
        title: 'Tính năng bật',
        width: 120,
        render: (plan) => (plan.features.length === 0 ? 'Mặc định' : `${enabledFeatureCount(plan)} / ${plan.features.length}`),
      },
      {
        key: 'actions',
        title: 'Thao tác',
        width: 190,
        sortable: false,
        align: 'right',
        render: (plan) => (
          <div className="flex justify-end gap-1.5">
            <Button aria-label={`Sửa gói ${plan.name}`} onClick={() => setEditing({ kind: 'edit', plan })} size="sm" variant="outline">
              Sửa
            </Button>
            <Button aria-label={`Nhân bản gói ${plan.name}`} onClick={() => setEditing({ kind: 'new', copyOf: plan })} size="sm" variant="outline">
              <Copy />
              Nhân bản
            </Button>
          </div>
        ),
      },
    ],
    [],
  );

  function afterSave(plan: PlanDetail, created: boolean) {
    setEditing(undefined);
    setNotice(created ? `Đã tạo gói "${plan.name}".` : `Đã lưu gói "${plan.name}".`);
    void load();
  }

  return (
    <div className="space-y-4">
      <NoticeNote message={notice} />

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
        <div className="relative w-full max-w-md">
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
          <Input
            aria-label="Tìm gói dịch vụ"
            className="h-9 border-slate-300 bg-white pl-9 text-sm"
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Tìm theo tên hoặc mô tả gói..."
            value={search}
          />
        </div>
        <PrimaryButton onClick={() => setEditing({ kind: 'new' })}>
          <Plus />
          Tạo gói dịch vụ
        </PrimaryButton>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        {plans === undefined && !loadError ? <Spinner label="Đang tải danh sách gói..." /> : null}
        {loadError ? (
          <div className="space-y-3 p-5">
            <ErrorNote message={loadError} />
            <Button onClick={() => void load()} variant="outline">
              <RefreshCw />
              Thử lại
            </Button>
          </div>
        ) : null}
        {plans ? (
          <>
            <ResizableTable
              aria-label="Danh sách gói dịch vụ"
              columns={columns}
              emptyText={
                plans.length === 0
                  ? 'Chưa có gói dịch vụ nào. Bấm "Tạo gói dịch vụ" để tạo gói đầu tiên.'
                  : 'Không có gói nào khớp từ khoá tìm kiếm.'
              }
              groups={groups}
              rowKey={(plan) => plan.id}
              sortValueOf={planSortValue}
              tableId="platform.plans"
            />
            <p className="border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-500">
              {filtered.length} gói, {plans.reduce((sum, plan) => sum + plan.tenantCount, 0)} tenant đang dùng gói.
            </p>
          </>
        ) : null}
      </div>

      {editing && plans ? (
        <PlanDialog
          editing={editing}
          existingKeys={plans.map((plan) => plan.key)}
          modules={modules}
          modulesError={modulesError}
          onClose={() => setEditing(undefined)}
          onSaved={afterSave}
        />
      ) : null}
    </div>
  );
}

/* --------------------------------------------------------- hộp tạo/sửa gói */

function ModulePicker({
  modules,
  error,
  selected,
  onChange,
}: {
  modules: readonly ModuleOption[];
  error?: string;
  selected: readonly string[];
  onChange: (next: string[]) => void;
}) {
  const chosen = new Set(selected);
  // Khoá đã lưu trong gói nhưng không còn trong danh sách phân hệ hiện có: vẫn hiện để người dùng gỡ được.
  const unknown = selected.filter((key) => !modules.some((module) => module.key === key));
  const toggle = (key: string) => onChange(chosen.has(key) ? selected.filter((item) => item !== key) : [...selected, key]);
  return (
    <section className="overflow-hidden rounded-lg border border-slate-200">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2.5">
        <div>
          <h3 className="text-base font-bold text-slate-900">Phân hệ gói cho phép</h3>
          <p className="text-xs text-slate-500">
            Chỉ là phân hệ gói cho phép. Bật phân hệ thật cho tenant vẫn làm ở trang quản lý module của tenant, hoặc tích chọn khi gán gói.
          </p>
        </div>
        <div className="flex gap-1.5">
          <Button onClick={() => onChange(modules.map((module) => module.key))} size="sm" type="button" variant="outline">
            Chọn tất cả
          </Button>
          <Button onClick={() => onChange([])} size="sm" type="button" variant="outline">
            Bỏ hết
          </Button>
        </div>
      </header>
      {error ? (
        <div className="p-4">
          <ErrorNote message={error} />
        </div>
      ) : modules.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-slate-500">Đang tải danh sách phân hệ...</p>
      ) : (
        <ul className="grid gap-2 p-3 sm:grid-cols-2 lg:grid-cols-3">
          {modules.map((module) => {
            const Icon = moduleIcon(module.key);
            const checked = chosen.has(module.key);
            return (
              <li key={module.key}>
                <label
                  className={cn(
                    'flex h-full cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm transition-colors',
                    checked ? 'border-blue-600 bg-blue-50/60' : 'border-slate-200 hover:bg-slate-50',
                  )}
                >
                  <input
                    checked={checked}
                    className="mt-1 size-4 accent-blue-600"
                    onChange={() => toggle(module.key)}
                    type="checkbox"
                  />
                  <Icon className="mt-0.5 size-4 shrink-0 text-slate-600" />
                  <span className="min-w-0">
                    <span className="block font-semibold text-slate-900">{module.name}</span>
                    {module.description ? <span className="block text-xs leading-snug text-slate-500">{module.description}</span> : null}
                  </span>
                </label>
              </li>
            );
          })}
          {unknown.map((key) => (
            <li key={key}>
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-sm">
                <input checked className="mt-1 size-4 accent-blue-600" onChange={() => toggle(key)} type="checkbox" />
                <span>
                  <span className="block font-semibold text-slate-900">{key}</span>
                  <span className="block text-xs text-amber-800">Không còn trong danh sách phân hệ của hệ thống</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PlanDialog({
  editing,
  existingKeys,
  modules,
  modulesError,
  onClose,
  onSaved,
}: {
  editing: Editing;
  existingKeys: readonly string[];
  modules: readonly ModuleOption[];
  modulesError?: string;
  onClose: () => void;
  onSaved: (plan: PlanDetail, created: boolean) => void;
}) {
  const plan = editing.kind === 'edit' ? editing.plan : null;
  const copyOf = editing.kind === 'new' ? editing.copyOf : undefined;
  const initial = useMemo(
    () => (plan ? planDraftFromDetail(plan) : copyOf ? duplicatePlanDraft(copyOf) : emptyPlanDraft()),
    [plan, copyOf],
  );
  const [draft, setDraft] = useState<PlanDraft>(initial);
  const [keyEdited, setKeyEdited] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [tenants, setTenants] = useState<PlanTenantView[]>();
  const [tenantsError, setTenantsError] = useState<string>();

  const tenantCount = plan?.tenantCount ?? 0;
  const keyLocked = tenantCount > 0;
  const dirty = !samePlanDraft(draft, initial);
  const validation = validatePlanDraft(draft, existingKeys, plan?.key);
  const keyError = validation !== null && /mã gói/i.test(validation) ? validation : null;

  // Gói mới hoặc nhân bản: mã gợi ý từ tên, tới khi người dùng tự sửa mã.
  useEffect(() => {
    if (plan || keyEdited) return;
    setDraft((current) => ({ ...current, key: planKeyFromName(current.name) }));
  }, [plan, keyEdited, draft.name]);

  // Gói đang có tenant dùng: nạp danh sách tenant (kèm mức dùng) để liệt kê và tính ảnh hưởng.
  useEffect(() => {
    if (!plan || plan.tenantCount === 0) return undefined;
    let cancelled = false;
    fetchPlanTenants(plan.key)
      .then((list) => {
        if (!cancelled) setTenants(list);
      })
      .catch((cause) => {
        if (!cancelled) setTenantsError(cause instanceof Error ? cause.message : 'Không tải được danh sách tenant.');
      });
    return () => {
      cancelled = true;
    };
  }, [plan]);

  const impact = useMemo(
    () =>
      tenants
        ? planImpactChange(
            initial,
            draft,
            tenants.map((tenant) => ({ id: tenant.id, name: tenant.name, resources: tenant.view.resources, features: tenant.view.features })),
          )
        : [],
    [initial, draft, tenants],
  );
  const blockedTenants = useMemo(() => [...new Set(impact.map((line) => line.tenantName))], [impact]);

  const warning = useMemo(() => {
    if (!plan || tenantCount === 0 || !dirty || validation) return null;
    const names = tenants?.map((tenant) => tenant.name);
    const who = names
      ? `${names.length} tenant sẽ bị ảnh hưởng: ${names.slice(0, 6).join(', ')}${names.length > 6 ? `, và ${names.length - 6} tenant khác` : ''}.`
      : `${tenantCount} tenant đang dùng gói này sẽ bị ảnh hưởng.`;
    const blocked = blockedTenants.length > 0 ? ` Trong đó ${blockedTenants.length} tenant sẽ bị chặn tạo mới hoặc mất tính năng (xem chi tiết bên dưới).` : '';
    return `${who}${blocked} Thay đổi áp dụng ngay.`;
  }, [plan, tenantCount, dirty, validation, tenants, blockedTenants]);

  async function submit() {
    if (validation) {
      setError(validation);
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      // Mã gói chỉ gửi khi tạo mới hoặc đổi mã của gói chưa có tenant dùng.
      const sendKey = plan ? (!keyLocked && draft.key !== plan.key ? draft.key : undefined) : draft.key;
      const saved = await savePlan(plan?.id ?? null, planDraftToRequest(draft, sendKey));
      onSaved(saved, !plan);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được gói dịch vụ.');
    } finally {
      setSaving(false);
    }
  }

  const title = plan ? `Sửa gói: ${plan.name}` : copyOf ? `Nhân bản gói: ${copyOf.name}` : 'Tạo gói dịch vụ';

  return (
    <FormDialog
      busy={saving}
      description="Gói quyết định hạn mức và tính năng cho mọi tenant đang dùng gói. Mục chọn Theo mặc định hệ thống là gói không đặt riêng mục đó."
      dirty={dirty}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
      open
      submitDisabled={!dirty}
      submitLabel={plan ? (tenantCount > 0 && dirty ? `Lưu và áp dụng cho ${tenantCount} tenant` : 'Lưu gói') : 'Tạo gói'}
      title={title}
      warning={warning}
      widthClass="sm:max-w-5xl"
    >
      {!plan ? (
        <section aria-label="Mẫu điền nhanh" className="space-y-2">
          <p className="text-sm font-semibold text-slate-700">Điền nhanh theo mẫu (chỉ điền vào form, chưa lưu; sửa số thoải mái)</p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {PLAN_TEMPLATES.map((template) => (
              <button
                className="rounded-lg border border-slate-200 bg-white p-3 text-left transition-colors hover:border-blue-600 hover:bg-blue-50/40 focus-visible:ring-2 focus-visible:ring-blue-600/40 focus-visible:outline-none"
                key={template.id}
                onClick={() =>
                  setDraft((current) => applyPlanTemplate(current, template, modules.map((module) => module.key)))
                }
                type="button"
              >
                <span className="block text-sm font-semibold text-slate-900">{template.label}</span>
                <span className="mt-0.5 block text-xs leading-snug text-slate-500">{template.description}</span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Tên gói">
          <input
            autoFocus
            className={INPUT_CLASS}
            maxLength={120}
            onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
            placeholder="Ví dụ: Gói Khởi nghiệp"
            value={draft.name}
          />
        </Field>
        <Field
          hint={
            keyLocked
              ? `Đã có ${tenantCount} tenant dùng gói nên không đổi được mã.`
              : plan
                ? 'Đổi mã chỉ được khi chưa có tenant nào dùng gói.'
                : 'Tự gợi ý từ tên gói, sửa được. Không đổi được sau khi đã có tenant dùng.'
          }
          label="Mã gói"
        >
          <input
            aria-invalid={draft.key !== '' && keyError ? true : undefined}
            className={`${INPUT_CLASS} font-mono aria-[invalid=true]:border-red-500`}
            disabled={keyLocked}
            maxLength={48}
            onChange={(event) => {
              setKeyEdited(true);
              setDraft((current) => ({ ...current, key: event.target.value.trim().toLowerCase() }));
            }}
            placeholder="goi-khoi-nghiep"
            value={draft.key}
          />
          {draft.key !== '' && keyError ? (
            <span className="text-xs font-medium text-red-700" role="alert">
              {keyError}
            </span>
          ) : null}
        </Field>
        <Field className="md:col-span-2" label="Mô tả">
          <Textarea
            className="min-h-16 border-slate-300 text-sm"
            maxLength={500}
            onChange={(event) => setDraft((current) => ({ ...current, description: event.target.value }))}
            placeholder="Gói dành cho ai, gồm những gì"
            rows={2}
            value={draft.description}
          />
        </Field>
        <Field label="Trạng thái">
          <SegmentedControl
            aria-label="Trạng thái gói"
            onChange={(status) => setDraft((current) => ({ ...current, status }))}
            options={[
              { value: 'active', label: 'Đang dùng' },
              { value: 'archived', label: 'Lưu trữ' },
            ]}
            value={draft.status}
          />
          {draft.status === 'archived' ? (
            <span className="text-xs text-slate-500">Gói lưu trữ không còn được chọn cho tenant mới.</span>
          ) : null}
        </Field>
      </div>

      <ModulePicker
        error={modulesError}
        modules={modules}
        onChange={(next) => setDraft((current) => ({ ...current, modules: next }))}
        selected={draft.modules}
      />

      <PlanLimitsEditor draft={draft} setDraft={setDraft} unsetLabel="Theo mặc định hệ thống" />

      {plan && tenantCount > 0 ? (
        <section className="overflow-hidden rounded-lg border border-slate-200">
          <h3 className="border-b border-slate-200 bg-white px-4 py-2.5 text-base font-bold text-slate-900">
            Tenant đang dùng gói ({tenantCount})
          </h3>
          <div className="space-y-3 p-4">
            {tenantsError ? <ErrorNote message={tenantsError} /> : null}
            {!tenants && !tenantsError ? <Spinner label="Đang tải danh sách tenant..." /> : null}
            {tenants ? (
              <ul className="flex flex-wrap gap-2">
                {tenants.map((tenant) => (
                  <li key={tenant.id}>
                    <Link
                      className="inline-flex rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-sm font-medium text-blue-700 hover:underline"
                      href={`/platform/tenants/${tenant.id}?tab=limits` as never}
                      target="_blank"
                    >
                      {tenant.name}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
            {impact.length > 0 ? (
              <div className="space-y-1.5">
                <p className="text-sm font-semibold text-amber-900">
                  Với thay đổi hiện tại, {blockedTenants.length} tenant sẽ bị chặn tạo mới hoặc mất tính năng:
                </p>
                <ul className="space-y-1 text-sm text-slate-800">
                  {impact.map((line, index) => (
                    <li className="rounded-md border border-amber-200 bg-amber-50 px-3 py-1.5 break-words" key={`${line.tenantId}:${index}`}>
                      <strong>{line.tenantName}</strong>: {line.text}
                    </li>
                  ))}
                </ul>
              </div>
            ) : tenants && dirty ? (
              <p className="text-sm text-slate-600">
                Không tenant nào bị chặn bởi thay đổi này (tính theo mức dùng hiện tại, bỏ qua mục tenant đã ghi đè riêng).
              </p>
            ) : null}
          </div>
        </section>
      ) : null}
    </FormDialog>
  );
}
