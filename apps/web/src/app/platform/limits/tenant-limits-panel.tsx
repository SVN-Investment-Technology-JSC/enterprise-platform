'use client';

import type { PlanDetail } from '@enterprise-platform/contracts-tenancy';
import { Popconfirm, SearchableSelect } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import type {
  TenantBillingEstimate,
  TenantFeatureRow,
  TenantLimitAddon,
  TenantLimitRow,
  TenantLimitsAdminView,
} from '@enterprise-platform/contracts-tenancy';
import { Plus, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { ResetToPlanDialog, TenantContactBlock, TenantSettingsBlock } from './tenant-settings-blocks';
import { SupportContactReminder } from './support-contact-form';
import {
  describeSubscriptionState,
  resolveSubscriptionState,
} from './support-contact-model';
import { AddonDialog, FeatureOverrideDialog, LimitOverrideDialog } from './limit-dialogs';
import { deleteTenantAddon, fetchPlans, fetchTenantLimits, putTenantSubscription } from './limits-api';
import {
  Badge,
  ErrorNote,
  Field,
  NoticeNote,
  PrimaryButton,
  Spinner,
  WarningNote,
} from './limits-controls';
import {
  describeAddOn,
  describeLimit,
  ESTIMATE_KIND_LABELS,
  estimateLineSortValue,
  featureRowSortValue,
  formatDay,
  formatMoney,
  formatNumber,
  formatPeriodKey,
  groupFeatureRows,
  groupResourceRows,
  limitRowSortValue,
  PRICE_PERIOD_LABELS,
  resourceLabel,
  SOURCE_LABELS,
  subscriptionToRequest,
  todayDay,
  USAGE_TONE_CLASS,
  usageRatio,
  validateSubscription,
  expiresAtToDay,
  modulesToEnable,
  featureOverrideDiffers,
  limitOverrideDiffers,
  planValueText,
} from './limits-model';
import { ResizableTable, type GridColumn } from './resizable-table';
import { cn } from '@/lib/utils';

/** Tên phân hệ đã cấp cho tenant, để ẩn các dòng hạn mức của phân hệ chưa cấp. */
export interface ModuleAvailability {
  readonly key: string;
  readonly name?: string;
  readonly enabled: boolean;
}

function SectionCard({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div className="min-w-0">
          <h2 className="text-lg font-bold text-slate-900">{title}</h2>
          {description ? <p className="mt-0.5 text-sm text-slate-500">{description}</p> : null}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

const SOURCE_TONE = { override: 'blue', plan: 'emerald', default: 'slate' } as const;

export function TenantLimitsPanel({
  tenantId,
  modules,
}: {
  tenantId: string;
  modules: readonly ModuleAvailability[];
}) {
  const [view, setView] = useState<TenantLimitsAdminView>();
  const [plans, setPlans] = useState<PlanDetail[]>([]);
  const [loadError, setLoadError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [editLimit, setEditLimit] = useState<TenantLimitRow>();
  const [editFeature, setEditFeature] = useState<TenantFeatureRow>();
  const [addAddon, setAddAddon] = useState(false);
  const [showAllRows, setShowAllRows] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);

  const load = useCallback(async () => {
    setLoadError(undefined);
    try {
      const next = await fetchTenantLimits(tenantId);
      setView(next);
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : 'Không tải được hạn mức của tenant.');
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => {
    void load();
    fetchPlans()
      .then(setPlans)
      .catch(() => setPlans([]));
  }, [load]);

  function afterSave(message: string) {
    setEditLimit(undefined);
    setEditFeature(undefined);
    setAddAddon(false);
    setResetOpen(false);
    setActionError(undefined);
    setNotice(message);
    void load();
  }

  const disabledModules = useMemo(
    () => new Set(modules.filter((module) => !module.enabled).map((module) => module.key)),
    [modules],
  );
  const isHiddenRow = useCallback(
    (moduleKey: string | null) => !showAllRows && moduleKey !== null && disabledModules.has(moduleKey),
    [disabledModules, showAllRows],
  );
  const resourceRows = useMemo(
    () => (view?.resources ?? []).filter((row) => !isHiddenRow(row.definition.moduleKey)),
    [view, isHiddenRow],
  );
  const featureRows = useMemo(
    () => (view?.features ?? []).filter((row) => !isHiddenRow(row.definition.moduleKey)),
    [view, isHiddenRow],
  );
  const hiddenCount = view
    ? view.resources.length + view.features.length - resourceRows.length - featureRows.length
    : 0;

  async function removeAddon(addon: TenantLimitAddon) {
    setActionError(undefined);
    try {
      await deleteTenantAddon(tenantId, addon.id);
      setNotice('Đã gỡ gói mua thêm.');
      await load();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : 'Không gỡ được gói mua thêm.');
    }
  }

  if (loading) return <Spinner label="Đang tải hạn mức và tính năng..." />;
  if (!view) {
    return (
      <div className="space-y-3">
        <ErrorNote message={loadError ?? 'Không tải được hạn mức của tenant.'} />
        <Button onClick={() => { setLoading(true); void load(); }} variant="outline">
          <RefreshCw />
          Thử lại
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <ErrorNote message={actionError ?? loadError} />
      <NoticeNote message={notice} />
      <SupportContactReminder />

      <SubscriptionBlock
        onReset={() => setResetOpen(true)}
        onSaved={afterSave}
        overrideCount={view.resources.filter((row) => row.override).length + view.features.filter((row) => row.override).length}
        modules={modules}
        plans={plans}
        tenantId={tenantId}
        view={view}
      />

      <TenantSettingsBlock onSaved={afterSave} plans={plans} tenantId={tenantId} tenantView={view} />

      <SectionCard
        action={
          hiddenCount > 0 || showAllRows ? (
            <Button onClick={() => setShowAllRows((value) => !value)} size="sm" variant="ghost">
              {showAllRows ? 'Ẩn mục của phân hệ chưa cấp' : `Hiện thêm ${hiddenCount} mục của phân hệ chưa cấp`}
            </Button>
          ) : null
        }
        description="Hạn mức hiệu lực lấy theo thứ tự: ghi đè riêng của tenant, gói đang dùng, mặc định hệ thống. Chưa đặt gì thì không giới hạn."
        title="Hạn mức"
      >
        <LimitsTable onEdit={setEditLimit} planName={view.subscription.planName} rows={resourceRows} />
      </SectionCard>

      <SectionCard description="Bật hoặc tắt từng tính năng cho riêng tenant; chưa đặt thì theo gói." title="Tính năng">
        <FeaturesTable onEdit={setEditFeature} rows={featureRows} />
      </SectionCard>

      <SectionCard
        action={
          <PrimaryButton onClick={() => setAddAddon(true)} size="sm">
            <Plus />
            Thêm gói mua thêm
          </PrimaryButton>
        }
        description="Cộng thêm vào hạn mức trong khoảng ngày đã chọn, có thể tính tiền theo tháng hoặc một lần."
        title="Gói mua thêm"
      >
        <AddonsTable addons={view.addons} onRemove={(addon) => void removeAddon(addon)} />
      </SectionCard>

      <SectionCard
        description="Tính từ gói mua thêm có đơn giá và phần vượt hạn mức ở chế độ cho vượt. Chỉ để tham khảo."
        title={`Ước tính phí tháng ${formatPeriodKey(view.estimate.periodKey)}`}
      >
        <EstimateBlock estimate={view.estimate} />
      </SectionCard>

      <TenantContactBlock onSaved={afterSave} tenantId={tenantId} tenantView={view} />

      {resetOpen ? (
        <ResetToPlanDialog
          features={view.features}
          onClose={() => setResetOpen(false)}
          onDone={afterSave}
          resources={view.resources}
          tenantId={tenantId}
        />
      ) : null}
      {editLimit ? (
        <LimitOverrideDialog
          onClose={() => setEditLimit(undefined)}
          onSaved={afterSave}
          row={editLimit}
          tenantId={tenantId}
        />
      ) : null}
      {editFeature ? (
        <FeatureOverrideDialog
          onClose={() => setEditFeature(undefined)}
          onSaved={afterSave}
          row={editFeature}
          tenantId={tenantId}
        />
      ) : null}
      {addAddon ? (
        <AddonDialog
          onClose={() => setAddAddon(false)}
          onSaved={afterSave}
          resources={view.resources}
          tenantId={tenantId}
        />
      ) : null}
    </div>
  );
}

/* --------------------------------------------------------- gói dịch vụ */

function SubscriptionBlock({
  tenantId,
  view,
  plans,
  modules,
  overrideCount,
  onReset,
  onSaved,
}: {
  overrideCount: number;
  onReset: () => void;
  tenantId: string;
  view: TenantLimitsAdminView;
  plans: readonly PlanDetail[];
  modules: readonly ModuleAvailability[];
  onSaved: (message: string) => void;
}) {
  const currentKey = view.subscription.planKey ?? '';
  const currentTrial = expiresAtToDay(view.subscription.trialEndsAt);
  const [planKey, setPlanKey] = useState(currentKey);
  const [trialEndsOn, setTrialEndsOn] = useState(currentTrial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [enableModules, setEnableModules] = useState(false);

  // Dữ liệu tải lại sau khi lưu: đồng bộ lại ô nhập.
  useEffect(() => {
    setPlanKey(currentKey);
    setTrialEndsOn(currentTrial);
  }, [currentKey, currentTrial]);

  const options = useMemo(() => {
    const list = plans
      .filter((plan) => plan.status === 'active' || plan.key === currentKey)
      .map((plan) => ({
        value: plan.key,
        label: plan.status === 'archived' ? `${plan.name} (đã lưu trữ)` : plan.name,
      }));
    if (currentKey && !list.some((item) => item.value === currentKey)) {
      list.push({ value: currentKey, label: view.subscription.planName ?? currentKey });
    }
    return [{ value: '', label: 'Không gói' }, ...list];
  }, [plans, currentKey, view.subscription.planName]);

  const dirty = planKey !== currentKey || trialEndsOn !== currentTrial;
  const validation = validateSubscription(trialEndsOn);
  const selectedPlan = plans.find((plan) => plan.key === planKey);
  const enabledModules = useMemo(() => new Set(modules.filter((module) => module.enabled).map((module) => module.key)), [modules]);
  const missingModules = selectedPlan?.modules ? modulesToEnable(selectedPlan.modules, enabledModules) : [];
  const stateLabel = describeSubscriptionState(
    resolveSubscriptionState(view.subscription),
    view.subscription.trialEndsAt,
  );
  const trialActive = view.subscription.trialEndsAt !== null && new Date(view.subscription.trialEndsAt).getTime() > Date.now();

  async function save() {
    if (validation) {
      setError(validation);
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      await putTenantSubscription(tenantId, subscriptionToRequest(planKey, trialEndsOn, enableModules));
      setEnableModules(false);
      onSaved(planKey ? 'Đã lưu gói dịch vụ của tenant.' : 'Tenant đã chuyển về không gói, dùng hạn mức mặc định.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được gói dịch vụ.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <SectionCard
      action={
        <Button disabled={overrideCount === 0} onClick={onReset} size="sm" variant="outline">
          Đặt lại theo gói{overrideCount > 0 ? ` (${overrideCount} ghi đè)` : ''}
        </Button>
      }
      description="Chọn gói là cách chính để chỉnh hạn mức và tính năng; ghi đè riêng cho tenant chỉ là ngoại lệ."
      title="Gói dịch vụ"
    >
      <div className="grid gap-4 px-5 py-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] md:items-end">
        <Field label="Gói đang dùng">
          <SearchableSelect
            emptyText="Chưa có gói nào"
            hideDropdownSearch
            onChange={setPlanKey}
            options={options}
            placeholder="Chọn gói"
            searchInDropdown
            value={planKey}
          />
        </Field>
        <Field label="Dùng thử đến hết ngày" hint={trialActive ? 'Tenant đang trong thời gian dùng thử.' : undefined}>
          <DatePickerInput
            aria-label="Ngày hết dùng thử"
            height={38}
            min={todayDay()}
            onChange={setTrialEndsOn}
            value={trialEndsOn}
          />
        </Field>
        <PrimaryButton busy={saving} disabled={!dirty} onClick={() => void save()}>
          Lưu gói
        </PrimaryButton>
      </div>
      {missingModules.length > 0 ? (
        <div className="px-5 pb-3">
          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm">
            <input
              checked={enableModules}
              className="mt-0.5 size-4 accent-blue-600"
              onChange={(event) => setEnableModules(event.target.checked)}
              type="checkbox"
            />
            <span>
              <span className="font-semibold text-slate-900">Bật luôn các phân hệ của gói cho tenant này</span>
              <span className="block text-xs text-slate-500">
                Sẽ bật thêm: {missingModules.map((key) => modules.find((module) => module.key === key)?.name ?? key).join(', ')}. Không bao giờ thu hồi phân hệ tenant đang chạy. Mặc định không chọn.
              </span>
            </span>
          </label>
        </div>
      ) : null}
      <div className="space-y-2 px-5 pb-4">
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
          <span>Trạng thái:</span>
          <Badge tone={stateLabel.tone}>{stateLabel.label}</Badge>
          <span className="text-xs text-slate-500">
            {view.subscription.planName ? `Gói hiện tại: ${view.subscription.planName}.` : 'Chưa có gói.'}
          </span>
        </div>
        {stateLabel.note ? <WarningNote message={stateLabel.note} /> : null}
        <ErrorNote message={error} />
      </div>
    </SectionCard>
  );
}

/* ------------------------------------------------------------ hạn mức */

function NotEnforcedBadge() {
  return <Badge tone="amber">Chưa áp dụng</Badge>;
}

function UsageCell({ row }: { row: TenantLimitRow }) {
  const { usage, effective, definition } = row;
  const ratio = usageRatio(usage.used, effective);
  const tone = USAGE_TONE_CLASS[usage.state];
  const periodText = definition.period === 'monthly' && usage.periodKey ? ` (tháng ${formatPeriodKey(usage.periodKey)})` : '';
  if (ratio === null) {
    return (
      <div className="space-y-1">
        <p className={cn('font-medium', tone.text)}>
          {formatNumber(usage.used)} {definition.unit}
        </p>
        <p className="text-xs text-slate-500">Không giới hạn{periodText}</p>
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      <div
        aria-label={`Mức dùng ${definition.label}`}
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={Math.round(ratio * 100)}
        className="h-2 w-full max-w-48 overflow-hidden rounded-full bg-slate-100"
        role="progressbar"
      >
        <div className={cn('h-full rounded-full', tone.bar)} style={{ width: `${Math.round(ratio * 100)}%` }} />
      </div>
      <p className={cn('text-xs font-medium', tone.text)}>
        {formatNumber(usage.used)} / {formatNumber(effective.limitValue ?? 0)} {definition.unit}
        {periodText}
      </p>
      {usage.overage > 0 ? (
        <p className="text-xs font-semibold text-red-700">
          Vượt {formatNumber(usage.overage)} {definition.unit}
          {effective.enforcement === 'soft' ? ', ghi nhận để tính phí' : ''}
        </p>
      ) : null}
    </div>
  );
}

function EffectiveCell({ row, planName }: { row: TenantLimitRow; planName: string | null }) {
  const { effective, definition } = row;
  const addOn = describeAddOn(effective, definition.unit);
  const sourcePlan = effective.source === 'plan' ? (planName ?? effective.planKey) : undefined;
  const expiry = row.override?.expiresAt;
  return (
    <div className="space-y-1">
      <p className="font-semibold text-slate-900">{describeLimit(effective, definition.unit)}</p>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={SOURCE_TONE[effective.source]}>
          {SOURCE_LABELS[effective.source]}
          {sourcePlan ? `: ${sourcePlan}` : ''}
        </Badge>
        {effective.mode === 'limited' ? (
          <span className="text-xs text-slate-500">
            {effective.enforcement === 'soft'
              ? `cho vượt${effective.overageUnitPrice !== null ? `, ${formatMoney(effective.overageUnitPrice)}/${definition.unit}` : ''}`
              : 'chặn khi vượt'}
          </span>
        ) : null}
      </div>
      {addOn ? <p className="text-xs text-slate-500">{addOn}</p> : null}
      {limitOverrideDiffers(row) ? (
        <p className="text-xs font-semibold text-amber-800">Khác gói: {planValueText(row).toLocaleLowerCase('vi')}</p>
      ) : null}
      {expiry ? <p className="text-xs text-slate-500">Ghi đè đến hết {formatDay(expiry)}</p> : null}
      {row.override?.note ? <p className="text-xs text-slate-500 italic">{row.override.note}</p> : null}
    </div>
  );
}

function LimitsTable({ rows, planName, onEdit }: { rows: readonly TenantLimitRow[]; planName: string | null; onEdit: (row: TenantLimitRow) => void }) {
  const groups = useMemo(() => groupResourceRows(rows), [rows]);
  const columns = useMemo<GridColumn<TenantLimitRow>[]>(
    () => [
      {
        key: 'resource',
        title: 'Tài nguyên',
        width: 320,
        render: (row) => (
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-900">{row.definition.label}</span>
              {row.definition.enforced ? null : <NotEnforcedBadge />}
            </div>
            <p className="text-xs leading-snug text-slate-500">{row.definition.description}</p>
          </div>
        ),
      },
      { key: 'usage', title: 'Mức dùng', width: 230, render: (row) => <UsageCell row={row} /> },
      { key: 'effective', title: 'Hạn mức hiệu lực', width: 280, render: (row) => <EffectiveCell planName={planName} row={row} /> },
      {
        key: 'actions',
        title: 'Thao tác',
        width: 96,
        sortable: false,
        align: 'right',
        render: (row) => (
          <Button aria-label={`Sửa hạn mức ${row.definition.label}`} onClick={() => onEdit(row)} size="sm" variant="outline">
            Sửa
          </Button>
        ),
      },
    ],
    [onEdit, planName],
  );
  return (
    <ResizableTable
      aria-label="Hạn mức của tenant"
      columns={columns}
      emptyText="Chưa có tài nguyên nào để đặt hạn mức."
      groups={groups}
      rowClassName={(row) => (limitOverrideDiffers(row) ? 'bg-amber-50/60 shadow-[inset_3px_0_0_0_#f59e0b]' : undefined)}
      rowKey={(row) => row.definition.key}
      sortValueOf={limitRowSortValue}
      tableId="platform.tenant-limits"
    />
  );
}

/* ----------------------------------------------------------- tính năng */

function FeaturesTable({ rows, onEdit }: { rows: readonly TenantFeatureRow[]; onEdit: (row: TenantFeatureRow) => void }) {
  const groups = useMemo(() => groupFeatureRows(rows), [rows]);
  const columns = useMemo<GridColumn<TenantFeatureRow>[]>(
    () => [
      {
        key: 'feature',
        title: 'Tính năng',
        width: 340,
        render: (row) => (
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-900">{row.definition.label}</span>
              {row.definition.enforced ? null : <NotEnforcedBadge />}
            </div>
            <p className="text-xs leading-snug text-slate-500">{row.definition.description}</p>
          </div>
        ),
      },
      {
        key: 'state',
        title: 'Trạng thái',
        width: 150,
        render: (row) => (
          <span className="inline-flex items-center gap-2">
            <span aria-hidden className={cn('size-2 rounded-full', row.enabled ? 'bg-emerald-500' : 'bg-slate-300')} />
            <span className="font-semibold text-slate-900">{row.enabled ? 'Bật' : 'Tắt'}</span>
          </span>
        ),
      },
      {
        key: 'source',
        title: 'Nguồn',
        width: 170,
        render: (row) => (
          <div className="space-y-1">
            <Badge tone={SOURCE_TONE[row.source]}>{SOURCE_LABELS[row.source]}</Badge>
            {row.planEnabled !== null ? (
              <p className={cn('text-xs', featureOverrideDiffers(row) ? 'font-semibold text-amber-800' : 'text-slate-500')}>
                {featureOverrideDiffers(row) ? 'Khác gói: gói ' : 'Gói '}
                {row.planEnabled ? 'bật' : 'tắt'}
              </p>
            ) : null}
          </div>
        ),
      },
      {
        key: 'expires',
        title: 'Hết hiệu lực và ghi chú',
        width: 240,
        render: (row) =>
          row.override ? (
            <div className="space-y-1 text-xs text-slate-500">
              <p>{row.override.expiresAt ? `Đến hết ${formatDay(row.override.expiresAt)}` : 'Không hết hạn'}</p>
              {row.override.note ? <p className="italic">{row.override.note}</p> : null}
            </div>
          ) : (
            <span className="text-xs text-slate-400">—</span>
          ),
      },
      {
        key: 'actions',
        title: 'Thao tác',
        width: 96,
        sortable: false,
        align: 'right',
        render: (row) => (
          <Button aria-label={`Sửa tính năng ${row.definition.label}`} onClick={() => onEdit(row)} size="sm" variant="outline">
            Sửa
          </Button>
        ),
      },
    ],
    [onEdit],
  );
  return (
    <ResizableTable
      aria-label="Tính năng của tenant"
      columns={columns}
      emptyText="Chưa có tính năng nào để bật hoặc tắt."
      groups={groups}
      rowClassName={(row) => (featureOverrideDiffers(row) ? 'bg-amber-50/60 shadow-[inset_3px_0_0_0_#f59e0b]' : undefined)}
      rowKey={(row) => row.definition.key}
      sortValueOf={featureRowSortValue}
      tableId="platform.tenant-features"
    />
  );
}

/* ---------------------------------------------------------- gói mua thêm */

function addonSortValue(addon: TenantLimitAddon, key: string): string | number | null {
  switch (key) {
    case 'resource':
      return resourceLabel(addon.resourceKey);
    case 'amount':
      return addon.amount;
    case 'period':
      return addon.startsOn;
    case 'price':
      return addon.unitPrice;
    case 'note':
      return addon.note;
    default:
      return null;
  }
}

function AddonsTable({ addons, onRemove }: { addons: readonly TenantLimitAddon[]; onRemove: (addon: TenantLimitAddon) => void }) {
  const groups = useMemo(() => [{ key: 'all', label: '', items: addons }], [addons]);
  const columns = useMemo<GridColumn<TenantLimitAddon>[]>(
    () => [
      {
        key: 'resource',
        title: 'Tài nguyên',
        width: 260,
        render: (addon) => <span className="font-semibold text-slate-900">{resourceLabel(addon.resourceKey)}</span>,
      },
      {
        key: 'amount',
        title: 'Số lượng',
        width: 120,
        render: (addon) => `+${formatNumber(addon.amount)}`,
      },
      {
        key: 'period',
        title: 'Thời gian',
        width: 210,
        render: (addon) => `${formatDay(addon.startsOn)} đến ${addon.endsOn ? formatDay(addon.endsOn) : 'không giới hạn'}`,
      },
      {
        key: 'price',
        title: 'Đơn giá',
        width: 200,
        render: (addon) =>
          addon.unitPrice === null
            ? 'Tặng'
            : `${formatMoney(addon.unitPrice)} / đơn vị, ${PRICE_PERIOD_LABELS[addon.pricePeriod].toLocaleLowerCase('vi')}`,
      },
      { key: 'note', title: 'Ghi chú', width: 220, render: (addon) => addon.note ?? '—' },
      {
        key: 'actions',
        title: 'Thao tác',
        width: 96,
        sortable: false,
        align: 'right',
        render: (addon) => (
          <Popconfirm
            cancelText="Giữ lại"
            description="Hạn mức của tenant giảm tương ứng ngay sau khi gỡ."
            okText="Gỡ"
            okType="danger"
            onConfirm={() => onRemove(addon)}
            placement="left"
            title="Gỡ gói mua thêm này?"
          >
            <Button aria-label={`Gỡ gói mua thêm ${resourceLabel(addon.resourceKey)}`} size="sm" variant="outline">
              Gỡ
            </Button>
          </Popconfirm>
        ),
      },
    ],
    [onRemove],
  );
  return (
    <ResizableTable
      aria-label="Gói mua thêm của tenant"
      columns={columns}
      emptyText="Tenant chưa mua thêm gói nào."
      groups={groups}
      rowKey={(addon) => addon.id}
      sortValueOf={addonSortValue}
      tableId="platform.tenant-addons"
    />
  );
}

/* ------------------------------------------------------------ ước tính */

function EstimateBlock({ estimate }: { estimate: TenantBillingEstimate }) {
  type Line = TenantBillingEstimate['lines'][number] & { readonly id: string };
  const groups = useMemo(
    () => [{ key: 'all', label: '', items: estimate.lines.map((line, index): Line => ({ ...line, id: String(index) })) }],
    [estimate.lines],
  );
  const columns = useMemo<GridColumn<Line>[]>(
    () => [
      { key: 'kind', title: 'Loại', width: 150, render: (line) => ESTIMATE_KIND_LABELS[line.kind] },
      {
        key: 'resource',
        title: 'Tài nguyên',
        width: 260,
        render: (line) => <span className="font-semibold text-slate-900">{resourceLabel(line.resourceKey)}</span>,
      },
      { key: 'quantity', title: 'Số lượng', width: 120, align: 'right', render: (line) => formatNumber(line.quantity) },
      { key: 'unitPrice', title: 'Đơn giá (đ)', width: 150, align: 'right', render: (line) => formatNumber(line.unitPrice) },
      { key: 'amount', title: 'Thành tiền (đ)', width: 160, align: 'right', render: (line) => <span className="font-semibold">{formatNumber(line.amount)}</span> },
      { key: 'note', title: 'Ghi chú', width: 220, render: (line) => line.note ?? '—' },
    ],
    [],
  );
  return (
    <div>
      <ResizableTable
        aria-label="Ước tính phí tháng này"
        columns={columns}
        emptyText="Chưa phát sinh khoản nào trong tháng này."
        groups={groups}
        rowKey={(line) => line.id}
        sortValueOf={estimateLineSortValue}
        tableId="platform.tenant-estimate"
      />
      <div className="flex flex-wrap items-end justify-between gap-4 border-t border-slate-200 bg-slate-50 px-5 py-4">
        <p className="max-w-md text-xs text-slate-500">
          Đây là số ước tính, chưa phải hoá đơn. Hệ thống chưa xuất hoá đơn; dùng số liệu này để lập hoá đơn bên ngoài.
        </p>
        <dl className="grid grid-cols-[auto_auto] gap-x-6 gap-y-1 text-sm">
          <dt className="text-slate-600">Gói mua thêm</dt>
          <dd className="text-right font-medium text-slate-900">{formatMoney(estimate.addonTotal)}</dd>
          <dt className="text-slate-600">Phần vượt hạn mức</dt>
          <dd className="text-right font-medium text-slate-900">{formatMoney(estimate.overageTotal)}</dd>
          <dt className="font-bold text-slate-900">Tổng ước tính</dt>
          <dd className="text-right text-base font-bold text-slate-900">{formatMoney(estimate.total)}</dd>
        </dl>
      </div>
    </div>
  );
}
