'use client';

import {
  BUSINESS_PLAN_COST_KINDS_MAX,
  BUSINESS_PLAN_COST_TREATMENT_LABELS,
  BUSINESS_PLAN_COST_TREATMENTS,
  BUSINESS_PLAN_MODES,
  BUSINESS_PLAN_MODE_LABELS,
  DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS,
  type BusinessPlanCostTreatment,
  type BusinessPlanProcessSettings,
  type QuoteType,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, toast, VnNumberInput } from '@enterprise-platform/shared-ui';
import { ClipboardList, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Field } from '../components/crm-ui';
import { errorMessage, listQuoteTypes, loadBusinessPlanProcess, saveBusinessPlanProcess } from '../crm-api';
import { useCrm } from '../crm-context';
import { formatPercent } from '../pricing/pricing.model';
import { clearBusinessPlanProcessCache } from '../quotes/business-plan-process';
import { formatMoney } from '../sales.model';
import styles from '../sales.module.scss';
import { Callout, Card, ChipGroup, ConfirmDecision, ErrorState, FieldGroup, FormSection, IconAction, LoadingState, useFormState } from '../ui';
import {
  BUSINESS_PLAN_MODE_HINTS,
  processBody,
  processForm,
  suggestCostKindCode,
  type CostKindRow,
} from './business-plan-process.model';
import { SettingsFormCard } from './settings-kit';

const TITLE = 'Phương án kinh doanh';
const TREATMENT_OPTIONS = BUSINESS_PLAN_COST_TREATMENTS.map((value) => ({ value, label: BUSINESS_PLAN_COST_TREATMENT_LABELS[value] }));
let rowSeq = 0;

/**
 * Quy định của công ty về phương án kinh doanh (PAKD): dùng hay không, khi nào bắt buộc, mức lợi nhuận tối thiểu và các loại
 * chi phí. Sửa cần quyền quản trị bán hàng (server kiểm lại). Lưu áp cho cả công ty nên luôn hỏi xác nhận.
 */
export function BusinessPlanProcessCard() {
  const { capabilities } = useCrm();
  const canEdit = capabilities.isTenantAdmin || capabilities.canManage;
  const form = useFormState(processForm(DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS));
  const [types, setTypes] = useState<readonly QuoteType[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState<BusinessPlanProcessSettings>();
  const { reset } = form;

  useEffect(() => {
    let active = true;
    setLoadError(undefined);
    Promise.all([loadBusinessPlanProcess(), listQuoteTypes(true).catch(() => [])])
      .then(([value, nextTypes]) => {
        if (!active) return;
        reset(processForm(value));
        setTypes(nextTypes);
        setLoaded(true);
      })
      .catch((cause) => active && setLoadError(errorMessage(cause, 'Không tải được cấu hình phương án kinh doanh.')));
    return () => {
      active = false;
    };
  }, [attempt, reset]);

  if (!loaded) {
    return (
      <Card title={TITLE} icon={<ClipboardList size={16} aria-hidden />}>
        {loadError ? <ErrorState compact message={loadError} onRetry={() => setAttempt((value) => value + 1)} /> : <LoadingState lines={4} />}
      </Card>
    );
  }

  const { mode, kinds, quoteTypeIds } = form.values;
  const savedMode = form.initial.mode;
  const shownTypes = types.filter((type) => type.active !== false || quoteTypeIds.includes(type.id));

  const setKinds = (next: readonly CostKindRow[]) => form.set('kinds', next);
  function patchKind(key: string, change: Partial<CostKindRow>) {
    setKinds(
      kinds.map((row) => {
        if (row.key !== key) return row;
        const next = { ...row, ...change };
        if (change.label !== undefined && !next.saved && !next.codeTouched) {
          next.code = suggestCostKindCode(
            next.label,
            kinds.filter((other) => other.key !== key).map((other) => other.code),
          );
        }
        return next;
      }),
    );
  }

  function ask() {
    const built = processBody(form.values);
    if (!built.ok) return setError(built.message);
    setError(undefined);
    setPending(built.body);
  }

  async function save() {
    if (!pending) return;
    const saved = (await saveBusinessPlanProcess(pending)) ?? pending;
    clearBusinessPlanProcessCache();
    reset(processForm(saved));
    toast.success('Đã lưu cấu hình phương án kinh doanh.');
  }

  return (
    <>
      <SettingsFormCard
        title={TITLE}
        icon={<ClipboardList size={16} aria-hidden />}
        dirty={form.dirty}
        error={error}
        submitLabel="Lưu cấu hình phương án"
        submitDisabled={!canEdit}
        onSubmit={ask}
        onReset={() => {
          form.reset();
          setError(undefined);
        }}
      >
        <FormSection columns={1}>
          <FieldGroup label="Công ty có dùng phương án kinh doanh">
            <ChipGroup
              aria-label="Cách dùng phương án kinh doanh"
              options={BUSINESS_PLAN_MODES.map((value) => ({ value, label: BUSINESS_PLAN_MODE_LABELS[value] }))}
              value={mode}
              onChange={(value) => canEdit && form.set('mode', value)}
            />
          </FieldGroup>
          <span className={styles.fieldHint}>{BUSINESS_PLAN_MODE_HINTS[mode]}</span>
        </FormSection>

        {mode === 'REQUIRED' ? (
          <FormSection title="Báo giá bắt buộc có phương án" columns={2}>
            <FieldGroup label="Loại báo giá" hint="Không chọn loại nào thì áp cho mọi loại.">
              {shownTypes.length ? (
                shownTypes.map((type) => (
                  <label key={type.id} className={styles.checkbox}>
                    <input
                      type="checkbox"
                      disabled={!canEdit}
                      checked={quoteTypeIds.includes(type.id)}
                      onChange={(event) =>
                        form.set('quoteTypeIds', event.target.checked ? [...quoteTypeIds, type.id] : quoteTypeIds.filter((id) => id !== type.id))
                      }
                    />
                    {type.name}
                  </label>
                ))
              ) : (
                <span className={styles.muted}>Chưa có loại báo giá nào.</span>
              )}
            </FieldGroup>
            <Field label="Giá trị chưa VAT từ (đ)" help="Để trống thì áp cho mọi giá trị.">
              <VnNumberInput
                className={styles.input}
                maxDecimals={0}
                disabled={!canEdit}
                aria-label="Giá trị chưa VAT từ"
                value={form.values.minAmount}
                onChange={(value) => form.set('minAmount', value)}
              />
            </Field>
          </FormSection>
        ) : null}

        {mode !== 'OFF' ? (
          <>
            <FormSection title="Lợi nhuận" columns={2}>
              <Field label="Tỷ suất lợi nhuận tối thiểu (%)" help="Để trống là không xét.">
                <VnNumberInput
                  className={styles.input}
                  maxDecimals={2}
                  disabled={!canEdit}
                  aria-label="Tỷ suất lợi nhuận tối thiểu"
                  value={form.values.minMargin}
                  onChange={(value) => form.set('minMargin', value)}
                />
              </Field>
            </FormSection>
            <FormSection title="Loại chi phí" columns={1}>
              {kinds.map((row, index) => (
                <div key={row.key} role="group" aria-label={`Loại chi phí ${index + 1}`} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                  <input
                    className={styles.input}
                    style={{ flex: '2 1 200px' }}
                    aria-label="Tên loại chi phí"
                    placeholder="Tên loại chi phí"
                    maxLength={100}
                    disabled={!canEdit}
                    value={row.label}
                    onChange={(event) => patchKind(row.key, { label: event.target.value })}
                  />
                  <input
                    className={styles.input}
                    style={{ flex: '1 1 160px' }}
                    aria-label="Mã"
                    placeholder="Mã"
                    maxLength={20}
                    disabled={!canEdit}
                    readOnly={row.saved}
                    value={row.code}
                    onChange={(event) => patchKind(row.key, { code: event.target.value.toUpperCase(), codeTouched: true })}
                  />
                  <span style={{ flex: '1 1 220px' }}>
                    <SearchableSelect
                      name="Cách tính"
                      options={TREATMENT_OPTIONS}
                      value={row.treatment}
                      clearable={false}
                      disabled={!canEdit || row.saved}
                      height={38}
                      onChange={(value) => patchKind(row.key, { treatment: value as BusinessPlanCostTreatment })}
                    />
                  </span>
                  <label className={styles.checkbox}>
                    <input type="checkbox" disabled={!canEdit} checked={row.active} onChange={(event) => patchKind(row.key, { active: event.target.checked })} />
                    Đang dùng
                  </label>
                  {row.saved ? null : (
                    <IconAction label="Bỏ loại chi phí" icon={<Trash2 size={15} />} danger onClick={() => setKinds(kinds.filter((other) => other.key !== row.key))} />
                  )}
                </div>
              ))}
              <div>
                <button
                  type="button"
                  className={styles.buttonGhost}
                  disabled={!canEdit || kinds.length >= BUSINESS_PLAN_COST_KINDS_MAX}
                  onClick={() => {
                    rowSeq += 1;
                    setKinds([...kinds, { key: `new-${rowSeq}`, code: '', label: '', treatment: 'COST', active: true, saved: false, codeTouched: false }]);
                  }}
                >
                  <Plus size={14} /> Thêm loại chi phí
                </button>
              </div>
              <span className={styles.fieldHint}>Loại đã lưu không xoá được, chỉ tắt; mã và cách tính không đổi được.</span>
            </FormSection>
            <Callout tone="info">
              <p>
                Người duyệt phương án chọn ở <a href="#settings/approval-flows">Quy trình duyệt</a>, đối tượng Phương án kinh doanh. Chưa có luồng thì
                người có quyền duyệt báo giá duyệt trực tiếp.
              </p>
            </Callout>
          </>
        ) : null}
        {canEdit ? null : <p className={styles.muted}>Chỉ quản trị bán hàng sửa được cấu hình này.</p>}
      </SettingsFormCard>

      {pending ? (
        <ConfirmDecision
          title="Lưu cấu hình phương án kinh doanh?"
          subtitle="Áp dụng cho cả công ty."
          confirmLabel="Lưu cấu hình"
          onClose={() => setPending(undefined)}
          onConfirm={save}
        >
          <p>
            {pending.mode === savedMode
              ? `Giữ cách dùng “${BUSINESS_PLAN_MODE_LABELS[pending.mode]}”.`
              : `Đổi từ “${BUSINESS_PLAN_MODE_LABELS[savedMode]}” sang “${BUSINESS_PLAN_MODE_LABELS[pending.mode]}”.`}{' '}
            {BUSINESS_PLAN_MODE_HINTS[pending.mode]}
          </p>
          {pending.mode === 'REQUIRED' ? (
            <p>
              Bắt buộc với{' '}
              {pending.requiredQuoteTypeIds.length
                ? `loại: ${pending.requiredQuoteTypeIds.map((id) => types.find((type) => type.id === id)?.name ?? 'đã xoá').join(', ')}`
                : 'mọi loại báo giá'}
              , {pending.requiredMinAmount === null ? 'mọi giá trị' : `giá trị chưa VAT từ ${formatMoney(pending.requiredMinAmount)}`}. Báo giá
              đang soạn thuộc phạm vi này phải có phương án được duyệt rồi mới trình được.
            </p>
          ) : null}
          {pending.mode !== 'OFF' && pending.minMarginPercent !== null ? (
            <p>Lợi nhuận tối thiểu: {formatPercent(pending.minMarginPercent)}.</p>
          ) : null}
        </ConfirmDecision>
      ) : null}
    </>
  );
}
