'use client';

import {
  APPROVAL_KIND_LABELS,
  APPROVAL_MODE_LABELS,
  APPROVAL_MODES,
  BUSINESS_PLAN_DEVIATION_MODE_LABELS,
  type ApprovalBinding,
  type ApprovalKind,
  type ApprovalMode,
  type BusinessPlanDeviationMode,
  type ProcedureDefinitionOption,
  type QuoteApprovalSettings,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, toast, VnNumberInput } from '@enterprise-platform/shared-ui';
import { GitPullRequestArrow, Scale, ShieldCheck, Workflow } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Field } from '../components/crm-ui';
import {
  errorMessage,
  listApprovalBindings,
  listProcedureOptions,
  loadBusinessPlanSettings,
  loadQuoteApprovalSettings,
  saveApprovalBinding,
  saveBusinessPlanSettings,
  saveQuoteApprovalSettings,
} from '../crm-api';
import { useCrm } from '../crm-context';
import { parseInputNumber } from '../pricing/pricing.model';
import styles from '../sales.module.scss';
import { Callout, Card, ChipGroup, ErrorState, FieldGroup, FormSection, HelpTip, LoadingState, Steps, useFormState } from '../ui';
import { quoteApprovalFlow, roleLimitLadder, roleLimitWarnings, ROLE_TIER_HINTS } from './approval.model';
import { SettingsFormCard, SettingsHeader, useSettingsDirty } from './settings-kit';
import local from './settings.module.scss';
import { numberText } from './settings.model';

/**
 * Cấu hình duyệt (T3-17, `crm.manage`): luồng duyệt báo giá (xem trực quan), hạn mức chiết khấu theo vai trò người lập
 * và biên tối thiểu; so lệch phương án kinh doanh; cách duyệt từng loại (trực tiếp trong Bán hàng hoặc qua một quy
 * trình đã công bố). Server kiểm quy trình có thật và đã công bố trước khi lưu.
 */
export function ApprovalSettingsPage() {
  const [thresholds, setThresholds] = useState<QuoteApprovalSettings>();
  const [bindings, setBindings] = useState<readonly ApprovalBinding[]>([]);
  const [bindingsLoaded, setBindingsLoaded] = useState(false);
  const [bindingError, setBindingError] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setBindingError(undefined);
    listApprovalBindings()
      .then((rows) => {
        setBindings(rows);
        setBindingsLoaded(true);
      })
      .catch((cause) => setBindingError(errorMessage(cause, 'Không tải được cách duyệt.')));
  }, [attempt]);

  const quoteBinding = bindings.find((binding) => binding.kind === 'QUOTE');
  const flow = useMemo(() => quoteApprovalFlow(thresholds, quoteBinding), [thresholds, quoteBinding]);

  return (
    <>
      <SettingsHeader tab="approval" />
      <Card title="Luồng duyệt báo giá" icon={<GitPullRequestArrow size={16} aria-hidden />}>
        <Steps
          aria-label="Các bước duyệt báo giá"
          steps={flow.map((step) => ({ id: step.id, label: step.label, sub: step.sub, state: step.id === 'approve' ? 'current' : 'pending' }))}
        />
      </Card>
      <div className={local.columns}>
        <ThresholdSettings onLoaded={setThresholds} />
        <BusinessPlanSettings />
      </div>
      <ApprovalBindings
        bindings={bindings}
        loaded={bindingsLoaded}
        error={bindingError}
        onRetry={() => setAttempt((value) => value + 1)}
        onSaved={setBindings}
      />
    </>
  );
}

type ThresholdField = 'staff' | 'teamLead' | 'manager' | 'margin';

/** Lỗi tại ô: hạn mức trống là không giới hạn; có nhập thì là số 0 đến 100; biên tối thiểu bắt buộc. */
export function thresholdErrors(values: Readonly<Record<ThresholdField, string>>): Partial<Record<ThresholdField, string>> {
  const errors: Partial<Record<ThresholdField, string>> = {};
  const check = (field: ThresholdField, required: boolean) => {
    const text = values[field].trim();
    if (!text) {
      if (required) errors[field] = 'Vui lòng nhập biên lợi nhuận tối thiểu.';
      return;
    }
    const value = parseInputNumber(text);
    if (value === undefined || value < 0 || value > 100) errors[field] = 'Phải là số từ 0 đến 100.';
  };
  check('staff', false);
  check('teamLead', false);
  check('manager', false);
  check('margin', true);
  return errors;
}

function limitOf(text: string): number | null {
  return text.trim() ? (parseInputNumber(text) ?? Number.NaN) : null;
}

function thresholdForm(value: QuoteApprovalSettings): Record<ThresholdField, string> {
  return {
    staff: numberText(value.roleLimits.staff),
    teamLead: numberText(value.roleLimits.teamLead),
    manager: numberText(value.roleLimits.manager),
    margin: numberText(value.minMarginPercent),
  };
}

function ThresholdSettings({ onLoaded }: { onLoaded: (value: QuoteApprovalSettings) => void }) {
  const form = useFormState<Record<ThresholdField, string>>({ staff: '', teamLead: '', manager: '', margin: '' });
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [errors, setErrors] = useState<Partial<Record<ThresholdField, string>>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const { reset } = form;

  useEffect(() => {
    setLoadError(undefined);
    loadQuoteApprovalSettings()
      .then((value) => {
        reset(thresholdForm(value));
        onLoaded(value);
        setLoaded(true);
      })
      .catch((cause) => setLoadError(errorMessage(cause, 'Không tải được ngưỡng duyệt.')));
  }, [attempt, reset, onLoaded]);

  const live = useMemo(
    () => ({ staff: limitOf(form.values.staff), teamLead: limitOf(form.values.teamLead), manager: limitOf(form.values.manager) }),
    [form.values.staff, form.values.teamLead, form.values.manager],
  );
  const shown = {
    staff: Number.isNaN(live.staff) ? null : live.staff,
    teamLead: Number.isNaN(live.teamLead) ? null : live.teamLead,
    manager: Number.isNaN(live.manager) ? null : live.manager,
  };
  const ladder = roleLimitLadder(shown);
  const warnings = roleLimitWarnings(shown);

  async function save() {
    const invalid = thresholdErrors(form.values);
    setErrors(invalid);
    if (Object.keys(invalid).length) return;
    setSaving(true);
    setError(undefined);
    try {
      const body: QuoteApprovalSettings = { roleLimits: live, minMarginPercent: parseInputNumber(form.values.margin) ?? Number.NaN };
      const next = (await saveQuoteApprovalSettings(body)) ?? body;
      reset(thresholdForm(next));
      onLoaded(next);
      toast.success('Đã lưu ngưỡng duyệt báo giá.');
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được ngưỡng duyệt.'));
    } finally {
      setSaving(false);
    }
  }

  const title = 'Ngưỡng duyệt báo giá';
  if (!loaded) {
    return (
      <Card title={title} icon={<ShieldCheck size={16} aria-hidden />}>
        {loadError ? <ErrorState compact message={loadError} onRetry={() => setAttempt((value) => value + 1)} /> : <LoadingState lines={4} />}
      </Card>
    );
  }

  const percentInput = (field: ThresholdField, label: string, help: string, placeholder?: string) => (
    <Field label={label} help={help} error={errors[field]}>
      <VnNumberInput
        className={styles.input}
        maxDecimals={2}
        value={form.values[field]}
        placeholder={placeholder}
        aria-invalid={errors[field] ? true : undefined}
        onChange={(value) => form.set(field, value)}
      />
    </Field>
  );

  return (
    <SettingsFormCard
      title={title}
      icon={<ShieldCheck size={16} aria-hidden />}
      dirty={form.dirty}
      saving={saving}
      error={error}
      submitLabel="Lưu ngưỡng duyệt"
      onSubmit={() => void save()}
      onReset={() => {
        form.reset();
        setErrors({});
        setError(undefined);
      }}
    >
      <FormSection title="Hạn mức chiết khấu (%)" columns={3}>
        {percentInput('staff', 'Nhân viên', ROLE_TIER_HINTS.staff, 'Không giới hạn')}
        {percentInput('teamLead', 'Trưởng nhóm', ROLE_TIER_HINTS.teamLead, 'Không giới hạn')}
        {percentInput('manager', 'Quản lý', ROLE_TIER_HINTS.manager, 'Không giới hạn')}
        <div className={local.ladder} aria-label="Hạn mức theo vai trò">
          {ladder.map((step) => (
            <div key={step.tier} className={local.ladderStep}>
              <span className={local.ladderRole}>{step.role}</span>
              <span className={local.ladderValue}>{step.value}</span>
              <span className={local.ladderNote}>{step.note}</span>
            </div>
          ))}
        </div>
      </FormSection>
      {warnings.length ? (
        <Callout tone="warning" title="Kiểm tra lại hạn mức">
          {warnings.join(' ')}
        </Callout>
      ) : null}
      <FormSection title="Biên lợi nhuận" columns={3}>
        {percentInput('margin', 'Biên lợi nhuận tối thiểu (%)', 'Thấp hơn thì luôn phải duyệt')}
      </FormSection>
    </SettingsFormCard>
  );
}

/**
 * Cấu hình so lệch phương án kinh doanh (chỉ `crm.manage`): sửa báo giá đã có phương án đã duyệt, nếu lợi nhuận giảm
 * (hoặc tỷ lệ chiết khấu tăng) quá ngưỡng thì phải trình duyệt lại. Bằng đúng ngưỡng thì không cần.
 */
function BusinessPlanSettings() {
  const { capabilities } = useCrm();
  const allowed = capabilities.isTenantAdmin || capabilities.canManage;
  const form = useFormState<{ mode: BusinessPlanDeviationMode; threshold: string }>({ mode: 'PROFIT', threshold: '' });
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [fieldError, setFieldError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const { reset } = form;

  useEffect(() => {
    if (!allowed) return;
    setLoadError(undefined);
    loadBusinessPlanSettings()
      .then((value) => {
        reset({ mode: value.mode, threshold: numberText(value.thresholdPercent) });
        setLoaded(true);
      })
      .catch((cause) => setLoadError(errorMessage(cause, 'Không tải được cấu hình so lệch phương án kinh doanh.')));
  }, [allowed, attempt, reset]);

  if (!allowed) return null;

  async function save() {
    const value = parseInputNumber(form.values.threshold);
    if (value === undefined || value < 0 || value > 100) return setFieldError('Ngưỡng phải là số từ 0 đến 100.');
    setFieldError(undefined);
    setSaving(true);
    setError(undefined);
    try {
      const saved = await saveBusinessPlanSettings({ mode: form.values.mode, thresholdPercent: value });
      reset({ mode: saved.mode, threshold: numberText(saved.thresholdPercent) });
      toast.success('Đã lưu cấu hình so lệch phương án kinh doanh.');
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được cấu hình so lệch phương án kinh doanh.'));
    } finally {
      setSaving(false);
    }
  }

  const title = 'So lệch phương án kinh doanh';
  if (!loaded) {
    return (
      <Card title={title} icon={<Scale size={16} aria-hidden />}>
        {loadError ? <ErrorState compact message={loadError} onRetry={() => setAttempt((value) => value + 1)} /> : <LoadingState lines={3} />}
      </Card>
    );
  }
  const profit = form.values.mode === 'PROFIT';
  return (
    <SettingsFormCard
      title={title}
      icon={<Scale size={16} aria-hidden />}
      dirty={form.dirty}
      saving={saving}
      error={error}
      submitLabel="Lưu cấu hình so lệch"
      onSubmit={() => void save()}
      onReset={() => {
        form.reset();
        setFieldError(undefined);
        setError(undefined);
      }}
    >
      <FormSection columns={1}>
        <FieldGroup
          label="Chế độ so lệch"
          help={profit ? 'So lợi nhuận: giảm quá ngưỡng (%) thì trình duyệt lại.' : 'So tỷ lệ chiết khấu: tăng quá ngưỡng (điểm %) thì trình duyệt lại.'}
        >
          <ChipGroup
            aria-label="Chế độ so lệch"
            options={(Object.keys(BUSINESS_PLAN_DEVIATION_MODE_LABELS) as BusinessPlanDeviationMode[]).map((mode) => ({
              value: mode,
              label: BUSINESS_PLAN_DEVIATION_MODE_LABELS[mode],
            }))}
            value={form.values.mode}
            onChange={(mode) => form.set('mode', mode)}
          />
        </FieldGroup>
        <Field label="Ngưỡng lệch (%)" required error={fieldError}>
          <VnNumberInput
            className={styles.input}
            maxDecimals={2}
            value={form.values.threshold}
            aria-invalid={fieldError ? true : undefined}
            onChange={(value) => form.set('threshold', value)}
          />
        </Field>
      </FormSection>
    </SettingsFormCard>
  );
}

/** Chú thích riêng của từng loại gắn duyệt (D3-30). */
export const APPROVAL_KIND_HINTS: Readonly<Partial<Record<ApprovalKind, string>>> = {
  BUSINESS_PLAN: 'Chỉ áp dụng cho PAKD trình riêng; PAKD đi kèm báo giá theo kết quả duyệt báo giá.',
};

const MODE_OPTIONS = APPROVAL_MODES.map((mode) => ({ value: mode, label: APPROVAL_MODE_LABELS[mode] }));

function ApprovalBindings({
  bindings,
  loaded,
  error,
  onRetry,
  onSaved,
}: {
  bindings: readonly ApprovalBinding[];
  loaded: boolean;
  error?: string;
  onRetry: () => void;
  onSaved: (next: ApprovalBinding[]) => void;
}) {
  const [procedures, setProcedures] = useState<readonly ProcedureDefinitionOption[]>([]);
  const [procedureError, setProcedureError] = useState<string>();

  useEffect(() => {
    listProcedureOptions()
      .then(setProcedures)
      .catch((cause) => setProcedureError(errorMessage(cause, 'Không tải được danh sách quy trình.')));
  }, []);

  return (
    <Card flush title="Cách duyệt" icon={<Workflow size={16} aria-hidden />}>
      {procedureError ? (
        <div className={local.cardNotice}>
          <Callout tone="warning">{procedureError}</Callout>
        </div>
      ) : null}
      {error ? (
        <ErrorState compact message={error} onRetry={onRetry} />
      ) : !loaded ? (
        <div className={local.cardNotice}>
          <LoadingState lines={4} />
        </div>
      ) : (
        <div className={local.bindingList}>
          {bindings.map((binding) => (
            <BindingRow key={binding.kind} binding={binding} procedures={procedures} onSaved={onSaved} />
          ))}
        </div>
      )}
    </Card>
  );
}

function BindingRow({
  binding,
  procedures,
  onSaved,
}: {
  binding: ApprovalBinding;
  procedures: readonly ProcedureDefinitionOption[];
  onSaved: (next: ApprovalBinding[]) => void;
}) {
  const form = useFormState<{ mode: ApprovalMode; definitionId: string }>({ mode: binding.mode, definitionId: binding.procedureDefinitionId ?? '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const { reset } = form;
  useSettingsDirty(form.dirty && !saving);

  useEffect(() => {
    reset({ mode: binding.mode, definitionId: binding.procedureDefinitionId ?? '' });
  }, [binding.mode, binding.procedureDefinitionId, reset]);

  // Quy trình đang gắn có thể không còn trong danh sách (đã lưu trữ): vẫn hiện tên đã lưu.
  const options = procedures.map((item) => ({ value: item.id, label: item.name, badge: item.code }));
  if (binding.procedureDefinitionId && !procedures.some((item) => item.id === binding.procedureDefinitionId)) {
    options.push({ value: binding.procedureDefinitionId, label: binding.procedureDefinitionName ?? 'Quy trình đã gắn', badge: '' });
  }
  const { mode, definitionId } = form.values;

  async function save() {
    if (mode === 'PROCEDURE' && !definitionId) return setError('Vui lòng chọn quy trình duyệt.');
    setSaving(true);
    setError(undefined);
    try {
      onSaved(await saveApprovalBinding(binding.kind, { mode, procedureDefinitionId: mode === 'PROCEDURE' ? definitionId : null }));
      toast.success('Đã lưu cách duyệt.');
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được cách duyệt.'));
    } finally {
      setSaving(false);
    }
  }

  const hint = APPROVAL_KIND_HINTS[binding.kind];
  // Có luồng duyệt Hoạt động (Phê duyệt → Quy trình duyệt): luồng quyết định ai duyệt nên không chọn cách duyệt ở đây.
  if (binding.flowId) {
    return (
      <div className={local.binding}>
        <div className={local.bindingHead}>
          <h3 className={local.bindingTitle}>
            {APPROVAL_KIND_LABELS[binding.kind]}
            {hint ? <HelpTip text={hint} /> : null}
          </h3>
        </div>
        <div className={local.bindingBody}>
          <Callout
            tone="info"
            title={`Đang duyệt theo quy trình “${binding.flowName ?? 'Quy trình duyệt'}”`}
            actions={
              <a className={styles.buttonGhost} href={`#settings/approval-flows/${binding.flowId}`}>
                Mở quy trình duyệt
              </a>
            }
          >
            Người duyệt do quy trình quyết định. Tạm dừng quy trình để quay về cách duyệt theo ngưỡng.
          </Callout>
        </div>
      </div>
    );
  }
  return (
    <form
      noValidate
      className={local.binding}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className={local.bindingHead}>
        <h3 className={local.bindingTitle}>
          {APPROVAL_KIND_LABELS[binding.kind]}
          {hint ? <HelpTip text={hint} /> : null}
        </h3>
      </div>
      <div className={local.bindingBody}>
        <ChipGroup
          aria-label={`Cách duyệt ${APPROVAL_KIND_LABELS[binding.kind]}`}
          options={MODE_OPTIONS}
          value={mode}
          onChange={(next) => {
            form.set('mode', next);
            setError(undefined);
          }}
        />
        {mode === 'PROCEDURE' ? (
          <Field label="Quy trình duyệt" required error={error}>
            <SearchableSelect
              options={options}
              value={definitionId}
              placeholder="Chọn quy trình đã công bố"
              emptyText="Chưa có quy trình đã công bố"
              onChange={(value) => {
                form.set('definitionId', value);
                setError(undefined);
              }}
            />
          </Field>
        ) : null}
        {error && mode !== 'PROCEDURE' ? <p className={local.bindingError}>{error}</p> : null}
      </div>
      <div className={local.bindingActions}>
        <button type="submit" className={styles.buttonPrimary} disabled={saving || !form.dirty}>
          {saving ? 'Đang lưu…' : 'Lưu'}
        </button>
      </div>
    </form>
  );
}
