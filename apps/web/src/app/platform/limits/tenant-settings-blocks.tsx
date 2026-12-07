'use client';

import { Popconfirm, SearchableSelect } from '@enterprise-platform/shared-ui';
import type { PlanDetail, PlatformLimitSettings, PlatformSupportContact, TenantFeatureRow, TenantLimitRow, TenantLimitsAdminView } from '@enterprise-platform/contracts-tenancy';
import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  clearTenantOverrides,
  deleteTenantContact,
  fetchSupportContact,
  fetchSystemDefaults,
  saveTenantContact,
  saveTenantSettings,
} from './limits-api';
import {
  Badge,
  ErrorNote,
  Field,
  FormDialog,
  MoneyInput,
  NoticeNote,
  PrimaryButton,
  SegmentedControl,
  Spinner,
} from './limits-controls';
import { listTenantOverrides } from './limits-model';
import { ContactFields, ContactPreview, PLACEHOLDERS } from './support-contact-form';
import {
  contactDraftFrom,
  contactDraftToRequest,
  CONTACT_FIELDS,
  sameContactDraft,
  validateContactDraft,
  type ContactField,
  type SupportContactDraft,
} from './support-contact-model';
import {
  describeTrialExpired,
  MESSAGE_MAX_LENGTH,
  sameSettingsDraft,
  settingSource,
  SETTING_SOURCE_LABELS,
  settingsDraftFrom,
  settingsDraftToRequest,
  TRIAL_EXPIRED_HINTS,
  TRIAL_EXPIRED_LABELS,
  validateSettingsDraft,
  tenantSettingsViewFrom,
  type TenantSettingsDraft,
  type TrialExpiredDraft,
} from './tenant-settings-model';

function Card({ title, description, action, children }: { title: string; description?: string; action?: ReactNode; children: ReactNode }) {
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

/** Dòng "đang dùng ... (nguồn)" dưới mỗi ô cài đặt. */
function InheritLine({ text, source }: { text: string; source: 'override' | 'system' }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
      Đang dùng: <strong className="text-slate-700">{text}</strong>
      <Badge tone={source === 'override' ? 'blue' : 'slate'}>{SETTING_SOURCE_LABELS[source]}</Badge>
    </span>
  );
}

/* ----------------------------------------------------------- cài đặt gói */

export function TenantSettingsBlock({
  tenantId,
  plans,
  tenantView,
  onSaved,
}: {
  tenantId: string;
  plans: readonly PlanDetail[];
  /** Hạn mức của tenant (đã tải ở tab); chứa `settingsOverride` và giá trị hiệu lực. */
  tenantView: TenantLimitsAdminView;
  onSaved: (message: string) => void;
}) {
  const [systemSettings, setSystem] = useState<PlatformLimitSettings>();
  const [draft, setDraft] = useState<TenantSettingsDraft>(settingsDraftFrom(tenantView.settingsOverride));
  const [loadError, setLoadError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const load = useCallback(async () => {
    setLoadError(undefined);
    try {
      setSystem((await fetchSystemDefaults()).settings);
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : 'Không tải được cài đặt gói.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setDraft(settingsDraftFrom(tenantView.settingsOverride));
  }, [tenantView]);

  const view = useMemo(() => (systemSettings ? tenantSettingsViewFrom(tenantView, systemSettings) : undefined), [tenantView, systemSettings]);
  const initial = useMemo(() => settingsDraftFrom(view?.override), [view]);
  const planName = useCallback((key: string) => plans.find((plan) => plan.key === key)?.name ?? key, [plans]);
  const planOptions = useMemo(
    () => plans.filter((plan) => plan.status === 'active').map((plan) => ({ value: plan.key, label: plan.name })),
    [plans],
  );

  if (loadError && !view) {
    return (
      <Card title="Cài đặt gói">
        <div className="space-y-3 p-5">
          <ErrorNote message={loadError} />
          <Button onClick={() => void load()} variant="outline">
            <RefreshCw />
            Thử lại
          </Button>
        </div>
      </Card>
    );
  }
  if (!view) {
    return (
      <Card title="Cài đặt gói">
        <Spinner label="Đang tải cài đặt gói..." />
      </Card>
    );
  }

  const dirty = !sameSettingsDraft(draft, initial);
  const validation = validateSettingsDraft(draft);
  const patch = (next: Partial<TenantSettingsDraft>) => {
    setNotice(undefined);
    setDraft((current) => ({ ...current, ...next }));
  };

  const effective = view.effective;
  const system = view.system;
  const trialSource = settingSource(view.override.onTrialExpired);

  async function save() {
    if (validation) {
      setError(validation);
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      await saveTenantSettings(tenantId, settingsDraftToRequest(draft));
      setNotice('Đã lưu cài đặt gói của tenant.');
      onSaved('Đã lưu cài đặt gói của tenant.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được cài đặt gói.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card
      description="Để trống hoặc chọn Theo mặc định hệ thống thì tenant dùng giá trị chung; chỉ đặt riêng khi là ngoại lệ."
      title="Cài đặt gói"
    >
      <div className="grid gap-5 px-5 py-4 lg:grid-cols-2">
        <Field label="Ngưỡng cảnh báo sắp hết hạn mức (%)">
          <MoneyInput
            aria-label="Ngưỡng cảnh báo"
            invalid={draft.warnPercent.trim() !== '' && validateSettingsDraft({ ...draft, onTrialExpired: 'inherit' })?.startsWith('Ngưỡng') === true}
            onChange={(warnPercent) => patch({ warnPercent })}
            placeholder={`${system.warnPercent} (theo hệ thống)`}
            value={draft.warnPercent}
          />
          <InheritLine source={settingSource(view.override.warnPercent)} text={`${effective.warnPercent}%`} />
        </Field>

        <Field label="Khi hết hạn dùng thử">
          <SegmentedControl<TrialExpiredDraft>
            aria-label="Khi hết hạn dùng thử"
            onChange={(onTrialExpired) => patch({ onTrialExpired })}
            options={[
              { value: 'inherit', label: 'Theo mặc định hệ thống' },
              { value: 'warn', label: TRIAL_EXPIRED_LABELS.warn },
              { value: 'block_create', label: TRIAL_EXPIRED_LABELS.block_create },
              { value: 'fallback_plan', label: TRIAL_EXPIRED_LABELS.fallback_plan },
            ]}
            value={draft.onTrialExpired}
          />
          {draft.onTrialExpired !== 'inherit' ? (
            <span className="text-xs text-slate-500">{TRIAL_EXPIRED_HINTS[draft.onTrialExpired]}</span>
          ) : null}
          <InheritLine
            source={trialSource}
            text={describeTrialExpired(effective.onTrialExpired, effective.fallbackPlanKey, planName)}
          />
        </Field>

        {draft.onTrialExpired === 'fallback_plan' ? (
          <Field label="Gói dự phòng">
            <SearchableSelect
              emptyText="Chưa có gói nào đang dùng"
              hideDropdownSearch
              onChange={(fallbackPlanKey) => patch({ fallbackPlanKey })}
              options={planOptions}
              placeholder="Chọn gói dự phòng"
              searchInDropdown
              value={draft.fallbackPlanKey}
            />
          </Field>
        ) : null}

        <Field
          className="lg:col-span-2"
          hint="Nối thêm vào thông báo khi tenant bị chặn do hết hạn mức hoặc tính năng bị tắt. Để trống nếu không cần."
          label="Lời nhắn riêng khi tenant bị chặn"
        >
          <Textarea
            className="min-h-16 border-slate-300 text-sm"
            maxLength={MESSAGE_MAX_LENGTH + 20}
            onChange={(event) => patch({ customLimitMessage: event.target.value })}
            placeholder="Ví dụ: Anh/chị liên hệ chị Lan để gia hạn gói trước ngày 31/12."
            rows={2}
            value={draft.customLimitMessage}
          />
        </Field>
      </div>
      <div className="space-y-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
        <NoticeNote message={notice} />
        <ErrorNote message={error} />
        <div className="flex justify-end">
          <PrimaryButton busy={saving} disabled={!dirty} onClick={() => void save()}>
            Lưu cài đặt gói
          </PrimaryButton>
        </div>
      </div>
    </Card>
  );
}

/* --------------------------------------------------------- liên hệ riêng */

export function TenantContactBlock({
  tenantId,
  tenantView,
  onSaved,
}: {
  tenantId: string;
  /** Hạn mức của tenant (đã tải ở tab); chứa `supportContactOverride` và bản đã gộp `supportContact`. */
  tenantView: TenantLimitsAdminView;
  onSaved: (message: string) => void;
}) {
  const [systemContact, setSystemContact] = useState<PlatformSupportContact>();
  const view = useMemo(
    () => (systemContact ? { override: tenantView.supportContactOverride, system: systemContact } : undefined),
    [tenantView, systemContact],
  );
  const [draft, setDraft] = useState<SupportContactDraft>(contactDraftFrom(tenantView.supportContactOverride));
  const [loadError, setLoadError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [touched, setTouched] = useState(false);

  const load = useCallback(async () => {
    setLoadError(undefined);
    try {
      setSystemContact(await fetchSupportContact());
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : 'Không tải được liên hệ riêng.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setDraft(contactDraftFrom(tenantView.supportContactOverride));
  }, [tenantView]);

  const initial = useMemo(() => contactDraftFrom(view?.override), [view]);
  const errors = useMemo(() => validateContactDraft(draft), [draft]);
  const system = useMemo(() => contactDraftFrom(view?.system), [view]);
  const placeholders = useMemo(() => {
    const next: Record<ContactField, string> = { ...PLACEHOLDERS };
    for (const field of CONTACT_FIELDS) if (system[field].trim() !== '') next[field] = `${system[field]} (theo hệ thống)`;
    return next;
  }, [system]);
  // Xem trước: ô nào để trống thì lấy của hệ thống, giống cách tenant sẽ thấy.
  const merged = useMemo(() => {
    const next: Record<ContactField, string> = { ...system };
    for (const field of CONTACT_FIELDS) if (draft[field].trim() !== '') next[field] = draft[field];
    return next as SupportContactDraft;
  }, [draft, system]);

  if (loadError && !view) {
    return (
      <Card title="Thông tin liên hệ riêng cho tenant này">
        <div className="space-y-3 p-5">
          <ErrorNote message={loadError} />
          <Button onClick={() => void load()} variant="outline">
            <RefreshCw />
            Thử lại
          </Button>
        </div>
      </Card>
    );
  }
  if (!view) {
    return (
      <Card title="Thông tin liên hệ riêng cho tenant này">
        <Spinner label="Đang tải thông tin liên hệ..." />
      </Card>
    );
  }

  const dirty = !sameContactDraft(draft, initial);
  const overrideCount = CONTACT_FIELDS.filter((field) => initial[field].trim() !== '').length;
  const hasErrors = Object.keys(errors).length > 0;

  async function save() {
    setTouched(true);
    if (hasErrors) return;
    setSaving(true);
    setError(undefined);
    try {
      await saveTenantContact(tenantId, contactDraftToRequest(draft));
      setTouched(false);
      setNotice('Đã lưu liên hệ riêng của tenant.');
      onSaved('Đã lưu liên hệ riêng của tenant.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được liên hệ riêng.');
    } finally {
      setSaving(false);
    }
  }

  async function clearOverride() {
    setSaving(true);
    setError(undefined);
    try {
      await deleteTenantContact(tenantId);
      setNotice('Tenant đã quay về dùng thông tin liên hệ của hệ thống.');
      onSaved('Tenant đã quay về dùng thông tin liên hệ của hệ thống.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không bỏ được liên hệ riêng.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card
      action={
        overrideCount > 0 ? (
          <Popconfirm
            cancelText="Giữ lại"
            description="Mọi ô liên hệ riêng của tenant bị xoá, tenant dùng thông tin chung của hệ thống."
            okText="Dùng của hệ thống"
            okType="danger"
            onConfirm={() => clearOverride()}
            placement="bottom-end"
            title="Bỏ liên hệ riêng?"
          >
            <Button disabled={saving} size="sm" variant="outline">
              Dùng của hệ thống
            </Button>
          </Popconfirm>
        ) : null
      }
      description="Để trống ô nào thì ô đó dùng thông tin chung của hệ thống (hiện mờ trong ô)."
      title="Thông tin liên hệ riêng cho tenant này"
    >
      <div className="grid gap-6 px-5 py-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-4">
          <p className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
            Đang dùng:
            <Badge tone={overrideCount > 0 ? 'blue' : 'slate'}>
              {overrideCount > 0 ? `Riêng tenant (${overrideCount} ô)` : 'Mặc định hệ thống'}
            </Badge>
          </p>
          <ContactFields
            draft={draft}
            errors={errors}
            onChange={(field, value) => {
              setNotice(undefined);
              setDraft((current) => ({ ...current, [field]: value }));
            }}
            placeholders={placeholders}
            touched={touched}
          />
        </div>
        <ContactPreview draft={merged} />
      </div>
      <div className="space-y-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
        <NoticeNote message={notice} />
        <ErrorNote message={error} />
        <div className="flex justify-end">
          <PrimaryButton busy={saving} disabled={!dirty} onClick={() => void save()}>
            Lưu liên hệ riêng
          </PrimaryButton>
        </div>
      </div>
    </Card>
  );
}

/* ---------------------------------------------------- đặt lại theo gói */

/** Hộp xác nhận "Đặt lại theo gói": liệt kê mọi ghi đè hạn mức và tính năng sẽ mất, rồi xoá từng cái. */
export function ResetToPlanDialog({
  tenantId,
  resources,
  features,
  onClose,
  onDone,
}: {
  tenantId: string;
  resources: readonly TenantLimitRow[];
  features: readonly TenantFeatureRow[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const overrides = useMemo(() => listTenantOverrides(resources, features), [resources, features]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function run() {
    setBusy(true);
    setError(undefined);
    try {
      const result = await clearTenantOverrides(tenantId);
      const done = (result.removedLimits?.length ?? 0) + (result.removedFeatures?.length ?? 0);
      onDone(`Đã xoá ${done} ghi đè, tenant dùng đúng theo gói.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không đặt lại được.');
      setBusy(false);
    }
  }

  return (
    <FormDialog
      busy={busy}
      description="Mọi ghi đè hạn mức và tính năng riêng của tenant bị xoá; tenant dùng đúng giá trị của gói. Không hoàn tác được."
      dirty={false}
      error={error}
      onClose={onClose}
      onSubmit={() => void run()}
      open
      submitDisabled={overrides.length === 0}
      submitLabel={`Đặt lại, xoá ${overrides.length} ghi đè`}
      title="Đặt lại theo gói"
      warning={
        overrides.length > 0
          ? 'Tenant có thể bị chặn ngay nếu mức đang dùng vượt hạn mức của gói sau khi xoá ghi đè.'
          : null
      }
    >
      {overrides.length === 0 ? (
        <p className="text-sm text-slate-600">Tenant không có ghi đè nào.</p>
      ) : (
        <>
          <p className="text-sm font-semibold text-slate-700">Các ghi đè sẽ mất:</p>
          <ul className="space-y-1.5 text-sm text-slate-800">
            {overrides.map((item) => (
              <li className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 break-words" key={`${item.kind}:${item.key}`}>
                {item.text}
              </li>
            ))}
          </ul>
        </>
      )}
    </FormDialog>
  );
}
