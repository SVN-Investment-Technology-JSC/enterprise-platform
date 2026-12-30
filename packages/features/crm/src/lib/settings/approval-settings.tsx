'use client';

import { BUSINESS_PLAN_DEVIATION_MODE_LABELS, type BusinessPlanDeviationMode, type QuoteApprovalSettings } from '@enterprise-platform/contracts-crm';
import { toast, VnNumberInput } from '@enterprise-platform/shared-ui';
import { Scale, ShieldCheck } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Field } from '../components/crm-ui';
import { errorMessage, loadBusinessPlanSettings, loadQuoteApprovalSettings, saveBusinessPlanSettings, saveQuoteApprovalSettings } from '../crm-api';
import { useCrm } from '../crm-context';
import { parseInputNumber } from '../pricing/pricing.model';
import styles from '../sales.module.scss';
import { Callout, Card, ChipGroup, ErrorState, FieldGroup, FormSection, LoadingState, useFormState } from '../ui';
import { roleLimitLadder, roleLimitWarnings, ROLE_TIER_HINTS } from './approval.model';
import { SettingsFormCard } from './settings-kit';
import local from './settings.module.scss';
import { numberText } from './settings.model';

/**
 * Ngưỡng của luồng duyệt Báo giá: "khi nào báo giá phải duyệt" (hạn mức chiết khấu theo vai trò người lập, biên lợi nhuận tối
 * thiểu) và cách so lệch phương án kinh doanh. Là MỘT bộ cho Báo giá của công ty, chỉ hiện ở trang "Ngưỡng duyệt" (nút ở
 * đầu trang Quy trình duyệt). Người duyệt không cấu hình ở đây mà ở sơ đồ luồng. Sửa cần quyền cấu hình
 * Quy trình duyệt (`crm.approval_flow.write`) hoặc quản trị bán hàng (`crm.manage`); xem cần quyền xem Quy trình duyệt hoặc
 * quản trị bán hàng. Server kiểm quyền lại.
 */
export function ApprovalThresholdsPanel() {
  return (
    <div className={local.columns}>
      <ThresholdSettings onLoaded={noop} />
      <BusinessPlanSettings />
    </div>
  );
}

function noop(): void {
  return undefined;
}

/** Người xem sửa được ngưỡng không (khớp `requireThresholdEditor` ở server). */
function useCanEditThresholds(): boolean {
  const { capabilities } = useCrm();
  return capabilities.isTenantAdmin || capabilities.canManage || capabilities.canWriteApprovalFlow === true;
}

type ThresholdField = 'staff' | 'teamLead' | 'manager' | 'margin';

type ThresholdForm = Record<ThresholdField, string> & { freeLines: boolean };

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

function thresholdForm(value: QuoteApprovalSettings): ThresholdForm {
  return {
    staff: numberText(value.roleLimits.staff),
    teamLead: numberText(value.roleLimits.teamLead),
    manager: numberText(value.roleLimits.manager),
    margin: numberText(value.minMarginPercent),
    freeLines: value.requireApprovalForFreeLines === true,
  };
}

function ThresholdSettings({ onLoaded }: { onLoaded: (value: QuoteApprovalSettings) => void }) {
  const canEdit = useCanEditThresholds();
  const form = useFormState<ThresholdForm>({ staff: '', teamLead: '', manager: '', margin: '', freeLines: false });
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
      const body: QuoteApprovalSettings = {
        roleLimits: live,
        minMarginPercent: parseInputNumber(form.values.margin) ?? Number.NaN,
        requireApprovalForFreeLines: form.values.freeLines,
      };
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
      submitDisabled={!canEdit}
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
      <FormSection title="Dòng tự do" columns={1}>
        <label className={styles.checkbox}>
          <input type="checkbox" checked={form.values.freeLines} disabled={!canEdit} onChange={(event) => form.set('freeLines', event.target.checked)} />
          Báo giá có dòng tự do phải duyệt
        </label>
        <span className={styles.fieldHint}>Khi đang dùng quy trình, lựa chọn này chỉ có tác dụng qua điều kiện “Vượt ngưỡng duyệt hiện hành”.</span>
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
  const allowed = capabilities.isTenantAdmin || capabilities.canManage || capabilities.canReadApprovalFlow === true;
  const canEdit = useCanEditThresholds();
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
      submitDisabled={!canEdit}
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
