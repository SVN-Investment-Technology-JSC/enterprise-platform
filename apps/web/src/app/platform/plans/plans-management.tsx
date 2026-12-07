'use client';

import { SearchableSelect } from '@enterprise-platform/shared-ui';
import {
  LIMIT_FEATURES,
  LIMIT_RESOURCES,
  type FeatureDefinition,
  type LimitResourceDefinition,
  type PlanDetail,
} from '@enterprise-platform/contracts-tenancy';
import { Plus, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { fetchPlans, savePlan } from '../limits/limits-api';
import {
  Badge,
  ErrorNote,
  Field,
  FormDialog,
  INPUT_CLASS,
  MoneyInput,
  NoticeNote,
  PrimaryButton,
  SegmentedControl,
  Spinner,
} from '../limits/limits-controls';
import {
  EMPTY_PLAN_LIMIT_DRAFT,
  emptyPlanDraft,
  enabledFeatureCount,
  groupDefinitions,
  MODE_LABELS,
  planDraftFromDetail,
  planDraftToRequest,
  planFeatureDraft,
  planKeyFromName,
  planLimitDraft,
  planLimitSummary,
  samePlanDraft,
  validatePlanDraft,
  type PlanDraft,
  type PlanFeatureDraft,
  type PlanLimitDraft,
  type PlanLimitDraftMode,
} from '../limits/limits-model';
import { ResizableTable, type GridColumn } from '../limits/resizable-table';

function planSortValue(plan: PlanDetail, key: string): string | number | null {
  switch (key) {
    case 'name':
      return plan.name;
    case 'status':
      return plan.status;
    case 'tenants':
      return plan.tenantCount;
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

export function PlansManagement() {
  const [plans, setPlans] = useState<PlanDetail[]>();
  const [loadError, setLoadError] = useState<string>();
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState<string>();
  const [editing, setEditing] = useState<PlanDetail | 'new'>();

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
        width: 320,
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
        width: 130,
        render: (plan) =>
          plan.status === 'active' ? <Badge tone="emerald">Đang dùng</Badge> : <Badge tone="slate">Đã lưu trữ</Badge>,
      },
      {
        key: 'tenants',
        title: 'Tenant đang dùng',
        width: 140,
        align: 'right',
        render: (plan) => <span className="font-semibold text-slate-900">{plan.tenantCount}</span>,
      },
      { key: 'users', title: 'Người dùng', width: 150, render: (plan) => planLimitSummary(plan, 'active_users') },
      { key: 'storage', title: 'Dung lượng', width: 150, render: (plan) => planLimitSummary(plan, 'storage_gb') },
      {
        key: 'features',
        title: 'Tính năng bật',
        width: 130,
        render: (plan) => (plan.features.length === 0 ? 'Mặc định' : `${enabledFeatureCount(plan)} / ${plan.features.length}`),
      },
      {
        key: 'actions',
        title: 'Thao tác',
        width: 100,
        sortable: false,
        align: 'right',
        render: (plan) => (
          <Button aria-label={`Sửa gói ${plan.name}`} onClick={() => setEditing(plan)} size="sm" variant="outline">
            Sửa
          </Button>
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
        <PrimaryButton onClick={() => setEditing('new')}>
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

      {editing ? (
        <PlanDialog
          onClose={() => setEditing(undefined)}
          onSaved={afterSave}
          plan={editing === 'new' ? null : editing}
        />
      ) : null}
    </div>
  );
}

/* --------------------------------------------------------- hộp tạo/sửa gói */

const LIMIT_MODE_SELECT = [
  { value: 'unset', label: 'Mặc định (không đặt)' },
  { value: 'limited', label: MODE_LABELS.limited },
  { value: 'unlimited', label: MODE_LABELS.unlimited },
  { value: 'blocked', label: MODE_LABELS.blocked },
] as const;

const ENFORCEMENT_SELECT = [
  { value: 'hard', label: 'Chặn khi vượt' },
  { value: 'soft', label: 'Cho vượt, tính phí' },
] as const;

const FEATURE_SELECT = [
  { value: 'unset', label: 'Mặc định' },
  { value: 'on', label: 'Bật' },
  { value: 'off', label: 'Tắt' },
] as const;

function PlanDialog({
  plan,
  onClose,
  onSaved,
}: {
  plan: PlanDetail | null;
  onClose: () => void;
  onSaved: (plan: PlanDetail, created: boolean) => void;
}) {
  const initial = useMemo(() => (plan ? planDraftFromDetail(plan) : emptyPlanDraft()), [plan]);
  const [draft, setDraft] = useState<PlanDraft>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const dirty = !samePlanDraft(draft, initial);
  const validation = validatePlanDraft(draft);
  const tenantCount = plan?.tenantCount ?? 0;
  const warning =
    plan && tenantCount > 0 && dirty && !validation
      ? `Gói đang được ${tenantCount} tenant dùng. Thay đổi áp dụng ngay cho các tenant này; tenant đang dùng vượt hạn mức mới sẽ bị chặn tạo mới.`
      : null;

  const setLimit = useCallback((resourceKey: string, patch: Partial<PlanLimitDraft>) => {
    setDraft((current) => ({
      ...current,
      limits: { ...current.limits, [resourceKey]: { ...planLimitDraft(current, resourceKey), ...patch } },
    }));
  }, []);
  const setFeature = useCallback((featureKey: string, value: PlanFeatureDraft) => {
    setDraft((current) => ({ ...current, features: { ...current.features, [featureKey]: value } }));
  }, []);

  async function submit() {
    if (validation) {
      setError(validation);
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      const request = planDraftToRequest(draft, plan ? undefined : planKeyFromName(draft.name));
      const saved = await savePlan(plan?.id ?? null, request);
      onSaved(saved, !plan);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được gói dịch vụ.');
    } finally {
      setSaving(false);
    }
  }

  const limitGroups = useMemo(() => groupDefinitions(LIMIT_RESOURCES, 'resource'), []);
  const featureGroups = useMemo(() => groupDefinitions(LIMIT_FEATURES, 'feature'), []);

  const limitColumns = useMemo<GridColumn<LimitResourceDefinition>[]>(
    () => [
      {
        key: 'resource',
        title: 'Tài nguyên',
        width: 250,
        render: (definition) => (
          <div className="space-y-0.5">
            <p className="font-semibold text-slate-900">{definition.label}</p>
            {definition.enforced ? null : <Badge tone="amber">Chưa áp dụng</Badge>}
          </div>
        ),
      },
      {
        key: 'mode',
        title: 'Chế độ',
        width: 190,
        render: (definition) => (
          <SearchableSelect
            height={32}
            hideDropdownSearch
            onChange={(value) => setLimit(definition.key, { mode: value as PlanLimitDraftMode })}
            options={LIMIT_MODE_SELECT}
            searchInDropdown
            value={planLimitDraft(draft, definition.key).mode}
          />
        ),
      },
      {
        key: 'amount',
        title: 'Số lượng',
        width: 150,
        render: (definition) => {
          const limit = planLimitDraft(draft, definition.key);
          if (limit.mode !== 'limited') return <span className="text-slate-400">—</span>;
          return (
            <div className="space-y-0.5">
              <MoneyInput
                aria-label={`Số lượng ${definition.label}`}
                invalid={limit.limitValue.trim() === ''}
                onChange={(limitValue) => setLimit(definition.key, { limitValue })}
                value={limit.limitValue}
              />
              <p className="text-xs text-slate-500">{definition.unit}</p>
            </div>
          );
        },
      },
      {
        key: 'enforcement',
        title: 'Khi vượt',
        width: 180,
        render: (definition) => {
          const limit = planLimitDraft(draft, definition.key);
          if (limit.mode !== 'limited') return <span className="text-slate-400">—</span>;
          return (
            <SearchableSelect
              height={32}
              hideDropdownSearch
              onChange={(value) => setLimit(definition.key, { enforcement: value as PlanLimitDraft['enforcement'] })}
              options={ENFORCEMENT_SELECT}
              searchInDropdown
              value={limit.enforcement}
            />
          );
        },
      },
      {
        key: 'price',
        title: 'Đơn giá vượt (đ)',
        width: 160,
        render: (definition) => {
          const limit = planLimitDraft(draft, definition.key);
          if (limit.mode !== 'limited' || limit.enforcement !== 'soft') return <span className="text-slate-400">—</span>;
          return (
            <MoneyInput
              aria-label={`Đơn giá vượt ${definition.label}`}
              onChange={(overageUnitPrice) => setLimit(definition.key, { overageUnitPrice })}
              placeholder="0"
              value={limit.overageUnitPrice}
            />
          );
        },
      },
    ],
    [draft, setLimit],
  );

  const featureColumns = useMemo<GridColumn<FeatureDefinition>[]>(
    () => [
      {
        key: 'feature',
        title: 'Tính năng',
        width: 340,
        render: (definition) => (
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-900">{definition.label}</span>
              {definition.enforced ? null : <Badge tone="amber">Chưa áp dụng</Badge>}
            </div>
            <p className="text-xs leading-snug text-slate-500">{definition.description}</p>
          </div>
        ),
      },
      {
        key: 'state',
        title: 'Trạng thái',
        width: 260,
        render: (definition) => (
          <SegmentedControl
            aria-label={`Trạng thái ${definition.label}`}
            onChange={(value) => setFeature(definition.key, value)}
            options={FEATURE_SELECT}
            size="sm"
            value={planFeatureDraft(draft, definition.key)}
          />
        ),
      },
    ],
    [draft, setFeature],
  );

  const limitSort = useCallback((definition: LimitResourceDefinition, key: string): string | number | null => {
    if (key === 'resource') return definition.label;
    const limit = draft.limits[definition.key] ?? EMPTY_PLAN_LIMIT_DRAFT;
    if (key === 'mode') return limit.mode === 'unset' ? '' : MODE_LABELS[limit.mode];
    if (key === 'amount') return limit.mode === 'limited' ? Number(limit.limitValue) || 0 : null;
    if (key === 'enforcement') return limit.mode === 'limited' ? limit.enforcement : null;
    if (key === 'price') return limit.mode === 'limited' && limit.enforcement === 'soft' ? Number(limit.overageUnitPrice) || 0 : null;
    return null;
  }, [draft.limits]);
  const featureSort = useCallback((definition: FeatureDefinition, key: string): string | number | null => {
    if (key === 'feature') return definition.label;
    const value = draft.features[definition.key] ?? 'unset';
    return value === 'unset' ? '' : value;
  }, [draft.features]);

  return (
    <FormDialog
      busy={saving}
      description="Hạn mức và tính năng chọn Mặc định nghĩa là gói không đặt riêng mục đó: không giới hạn, tính năng bật (riêng dung lượng giữ 50 GB)."
      dirty={dirty}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
      open
      submitDisabled={!dirty}
      submitLabel={plan ? (tenantCount > 0 && dirty ? `Lưu và áp dụng cho ${tenantCount} tenant` : 'Lưu gói') : 'Tạo gói'}
      title={plan ? `Sửa gói: ${plan.name}` : 'Tạo gói dịch vụ'}
      warning={warning}
      widthClass="sm:max-w-5xl"
    >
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
      </div>

      <section className="overflow-hidden rounded-lg border border-slate-200">
        <h3 className="border-b border-slate-200 bg-white px-4 py-2.5 text-base font-bold text-slate-900">Hạn mức</h3>
        <ResizableTable
          aria-label="Hạn mức của gói"
          columns={limitColumns}
          emptyText="Chưa có tài nguyên nào."
          groups={limitGroups}
          rowKey={(definition) => definition.key}
          sortValueOf={limitSort}
          tableId="platform.plan-limits"
        />
      </section>

      <section className="overflow-hidden rounded-lg border border-slate-200">
        <h3 className="border-b border-slate-200 bg-white px-4 py-2.5 text-base font-bold text-slate-900">Tính năng</h3>
        <ResizableTable
          aria-label="Tính năng của gói"
          columns={featureColumns}
          emptyText="Chưa có tính năng nào."
          groups={featureGroups}
          rowKey={(definition) => definition.key}
          sortValueOf={featureSort}
          tableId="platform.plan-features"
        />
      </section>
    </FormDialog>
  );
}
