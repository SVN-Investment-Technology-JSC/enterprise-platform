'use client';

import type { OpportunityDetail, StageRef, StageRequirementCheck } from '@enterprise-platform/contracts-crm';
import { SearchableSelect, VnNumberInput, toast } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { useEffect, useMemo, useState } from 'react';
import { CrmDialog, Field } from '../components/crm-ui';
import { QuickAddCustomer, customerChoice, type CustomerRef } from '../components/quick-add-customer';
import { useDebounced } from '../components/use-debounced';
import { changeOpportunityStage, createOpportunity, errorMessage, getStageRequirements, listCustomers, updateOpportunity } from '../crm-api';
import { useCrm } from '../crm-context';
import { buildSkipStages, defaultPipeline, describeStageError, skippableStartStages } from '../sales.model';
import styles from '../sales.module.scss';
import { Callout, FormSection, PersonSelect, useFormState } from '../ui';
import view from './opportunities.module.scss';
import { amountOrNull, splitRequirementChecks } from './opportunity-view.model';
import { usePipelines } from './use-pipelines';

interface OpportunityFormValues extends Record<string, unknown> {
  readonly customerId: string;
  readonly pipelineId: string;
  readonly name: string;
  readonly probability: string;
  readonly expectedValue: string;
  readonly expectedCloseDate: string;
  readonly budget: string;
  readonly need: string;
  readonly ownerUserId: string;
  /** Mã giai đoạn bỏ qua lúc tạo → lý do. */
  readonly skipped: Readonly<Record<string, string>>;
}

type FieldErrors = Partial<Record<'customerId' | 'name' | 'probability', string>>;

const amountText = (value: number | null | undefined) => (value === null || value === undefined ? '' : String(value));

/**
 * Thêm hoặc sửa dự án bán hàng (ngăn kéo bên phải, chia nhóm). Thêm từ trang khách thì khách đã chọn sẵn. Lúc tạo
 * chọn được luồng và bỏ qua các giai đoạn cho phép bỏ qua (mỗi giai đoạn cần lý do).
 */
export function OpportunityFormDialog({
  opportunity,
  customer,
  onClose,
  onSaved,
}: {
  opportunity?: OpportunityDetail;
  customer?: { id: string; code: string; name: string };
  onClose: () => void;
  onSaved: (opportunity: OpportunityDetail) => void;
}) {
  const { people, currentUserId } = useCrm();
  const { pipelines } = usePipelines();
  const form = useFormState<OpportunityFormValues>({
    customerId: opportunity?.customerId ?? customer?.id ?? '',
    pipelineId: '',
    name: opportunity?.name ?? '',
    probability: String(opportunity?.probability ?? 10),
    expectedValue: amountText(opportunity?.expectedValue),
    expectedCloseDate: opportunity?.expectedCloseDate ?? '',
    budget: amountText(opportunity?.budget),
    need: opportunity?.need ?? '',
    ownerUserId: opportunity?.ownerUserId ?? '',
    skipped: {},
  });
  const { values, set } = form;
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerOptions, setCustomerOptions] = useState(customer ? [{ value: customer.id, label: customer.name }] : []);
  /** Khách vừa thêm nhanh: giữ trong danh sách dù kết quả tìm sau đó không có khách này. */
  const [addedCustomers, setAddedCustomers] = useState<readonly CustomerRef[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const query = useDebounced(customerSearch, 300);
  const fixedCustomer = Boolean(opportunity || customer);

  // Tìm khách trong phạm vi khi chưa cố định khách.
  useEffect(() => {
    if (fixedCustomer) return;
    listCustomers({ q: query || undefined, limit: 20 })
      .then((page) => setCustomerOptions(page.items.map((item) => ({ value: item.id, label: item.name, description: item.taxCode ? `MST ${item.taxCode}` : undefined }))))
      .catch(() => undefined);
  }, [query, fixedCustomer]);

  const activePipelines = pipelines.filter((item) => item.active);
  const selectedPipeline = pipelines.find((item) => item.id === (values.pipelineId || defaultPipeline(pipelines)?.id));
  const skippable = opportunity ? [] : skippableStartStages(selectedPipeline);

  const clearError = (key: keyof FieldErrors) => setFieldErrors((current) => (current[key] ? { ...current, [key]: undefined } : current));

  async function submit() {
    const errors: FieldErrors = {};
    if (!values.customerId) errors.customerId = 'Vui lòng chọn khách hàng.';
    if (!values.name.trim()) errors.name = 'Vui lòng nhập tên dự án bán hàng.';
    const percent = Number(values.probability || 0);
    if (!Number.isInteger(percent) || percent < 0 || percent > 100) errors.probability = 'Xác suất phải là số nguyên từ 0 đến 100.';
    setFieldErrors(errors);
    // Lỗi từng ô hiện ngay dưới ô; khung chỉ báo chung để người dùng biết vì sao chưa lưu.
    if (errors.customerId || errors.name || errors.probability) return setError('Vui lòng kiểm tra lại các ô được đánh dấu.');
    const skip = opportunity ? { skipStages: [] } : buildSkipStages(selectedPipeline, values.skipped);
    // Kiểm xong mới bật "Đang lưu", nếu không nút kẹt khi thiếu lý do bỏ qua.
    if (skip.error) return setError(skip.error);
    setSubmitting(true);
    setError(undefined);
    const fields = {
      name: values.name.trim(),
      probability: percent,
      expectedValue: amountOrNull(values.expectedValue),
      expectedCloseDate: values.expectedCloseDate || null,
      budget: amountOrNull(values.budget),
      need: values.need.trim() || null,
      ownerUserId: values.ownerUserId || null,
    };
    try {
      const saved = opportunity
        ? await updateOpportunity(opportunity.id, { ...fields, version: opportunity.version })
        : await createOpportunity({
            ...fields,
            customerId: values.customerId,
            pipelineId: values.pipelineId || null,
            ...(skip.skipStages.length ? { skipStages: skip.skipStages } : {}),
          });
      toast.success('Đã lưu dự án bán hàng.');
      onSaved(saved);
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được dự án bán hàng.'));
    } finally {
      setSubmitting(false);
    }
  }

  const toggleSkip = (code: string, checked: boolean) => {
    const next = { ...values.skipped };
    if (checked) next[code] = '';
    else delete next[code];
    set('skipped', next);
  };

  return (
    <CrmDialog
      open
      drawer
      wide
      title={opportunity ? 'Sửa dự án bán hàng' : 'Thêm dự án bán hàng'}
      subtitle={opportunity ? opportunity.customerName : 'Dự án vào giai đoạn đầu của luồng bán hàng đã chọn.'}
      submitLabel={opportunity ? 'Lưu thay đổi' : 'Tạo dự án'}
      submitting={submitting}
      dirty={form.dirty}
      error={error}
      footerStart={<span className={view.muted}>Các trường có * là bắt buộc</span>}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection title="Khách hàng và luồng">
        <Field label="Khách hàng" required wide error={fieldErrors.customerId}>
          {fixedCustomer ? (
            <input
              className={styles.input}
              value={opportunity ? opportunity.customerName : (customer?.name ?? '')}
              disabled
            />
          ) : (
            <QuickAddCustomer
              onChosen={(created) => {
                setAddedCustomers((current) => [created, ...current.filter((item) => item.id !== created.id)]);
                set('customerId', created.id);
                clearError('customerId');
              }}
            >
              <SearchableSelect
                options={[...addedCustomers.map(customerChoice), ...customerOptions.filter((option) => !addedCustomers.some((item) => item.id === option.value))]}
                value={values.customerId}
                placeholder="Tìm khách theo mã, tên, mã số thuế"
                emptyText="Không tìm thấy khách hàng"
                onSearchChange={setCustomerSearch}
                onChange={(value) => {
                  set('customerId', value);
                  clearError('customerId');
                }}
              />
            </QuickAddCustomer>
          )}
        </Field>
        {!opportunity && activePipelines.length > 1 ? (
          <Field label="Luồng bán hàng" wide hint="Luồng quyết định các giai đoạn và điều kiện chuyển giai đoạn của dự án.">
            <SearchableSelect
              options={activePipelines.map((item) => ({
                value: item.id,
                label: item.name,
                description: `${item.stages.filter((stage) => stage.active).length} giai đoạn`,
              }))}
              value={values.pipelineId || defaultPipeline(pipelines)?.id || ''}
              placeholder="Chọn luồng bán hàng"
              onChange={(value) => form.patch({ pipelineId: value, skipped: {} })}
            />
          </Field>
        ) : null}
      </FormSection>

      <FormSection title="Thông tin dự án">
        <Field label="Tên dự án bán hàng" required wide error={fieldErrors.name}>
          <input
            className={styles.input}
            value={values.name}
            maxLength={300}
            placeholder="Ví dụ: Cung cấp máy phát điện nhà máy A"
            onChange={(event) => {
              set('name', event.target.value);
              clearError('name');
            }}
          />
        </Field>
        <Field label="Giá trị dự kiến (đồng)">
          <VnNumberInput className={styles.input} maxDecimals={0} value={values.expectedValue} placeholder="0" onChange={(value) => set('expectedValue', value)} />
        </Field>
        <Field label="Xác suất thắng (%)" error={fieldErrors.probability} hint="Số nguyên từ 0 đến 100.">
          <VnNumberInput
            className={styles.input}
            maxDecimals={0}
            maxLength={3}
            value={values.probability}
            onChange={(value) => {
              set('probability', value);
              clearError('probability');
            }}
          />
        </Field>
        <Field label="Ngày chốt dự kiến">
          <DatePickerInput value={values.expectedCloseDate || undefined} onChange={(value) => set('expectedCloseDate', value)} height={38} aria-label="Ngày chốt dự kiến" />
        </Field>
        <Field label="Ngân sách khách (đồng)">
          <VnNumberInput className={styles.input} maxDecimals={0} value={values.budget} placeholder="0" onChange={(value) => set('budget', value)} />
        </Field>
        <Field label="Người phụ trách" hint={opportunity ? undefined : 'Để trống thì bạn là người phụ trách.'} wide>
          <PersonSelect
            people={people}
            currentUserId={currentUserId}
            value={values.ownerUserId}
            placeholder="Chọn người phụ trách"
            aria-label="Người phụ trách"
            onChange={(value) => set('ownerUserId', value)}
          />
        </Field>
      </FormSection>

      {skippable.length ? (
        <FormSection title="Bỏ qua giai đoạn" hint="Chọn giai đoạn không cần làm với dự án này. Mỗi giai đoạn bỏ qua phải ghi lý do." columns={1}>
          <div className={view.skipList}>
            {skippable.map((stage) => {
              const checked = stage.code in values.skipped;
              return (
                <div key={stage.id} className={view.skipItem}>
                  <label className={view.checkbox}>
                    <input type="checkbox" checked={checked} onChange={(event) => toggleSkip(stage.code, event.target.checked)} />
                    Bỏ qua {stage.name}
                  </label>
                  {checked ? (
                    <input
                      className={styles.input}
                      value={values.skipped[stage.code]}
                      maxLength={2000}
                      placeholder={`Lý do bỏ qua ${stage.name}`}
                      aria-label={`Lý do bỏ qua ${stage.name}`}
                      onChange={(event) => set('skipped', { ...values.skipped, [stage.code]: event.target.value })}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        </FormSection>
      ) : null}

      <FormSection title="Nhu cầu của khách" columns={1}>
        <Field label="Nhu cầu" wide>
          <textarea
            className={styles.textarea}
            rows={4}
            value={values.need}
            maxLength={4000}
            placeholder="Khách cần gì, quy mô, yêu cầu kỹ thuật, thời gian…"
            onChange={(event) => set('need', event.target.value)}
          />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}

/**
 * Hộp nhập lý do khi chuyển dự án bán hàng sang giai đoạn bắt buộc lý do (Thua, hoặc giai đoạn có điều kiện lý do),
 * dùng khi kéo thả trên kanban. `stage` để hiện tên giai đoạn đích.
 */
export function LostReasonDialog({
  name,
  stage,
  onClose,
  onConfirm,
}: {
  name: string;
  stage?: { name: string; semantic: 'OPEN' | 'WON' | 'LOST' };
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const lost = !stage || stage.semantic === 'LOST';
  async function submit() {
    if (!reason.trim()) return setError(lost ? 'Phải ghi lý do thua.' : 'Phải ghi lý do chuyển giai đoạn.');
    setSubmitting(true);
    try {
      await onConfirm(reason.trim());
    } catch (cause) {
      setError(describeStageError(cause, 'Không chuyển được giai đoạn.'));
      setSubmitting(false);
    }
  }
  return (
    <CrmDialog
      open
      danger={lost}
      title={lost ? 'Chuyển dự án bán hàng sang Thua' : `Chuyển dự án bán hàng sang ${stage?.name}`}
      subtitle={name}
      submitLabel={lost ? 'Xác nhận thua' : 'Xác nhận chuyển'}
      submitting={submitting}
      dirty={reason.trim() !== ''}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <Field label={lost ? 'Lý do thua' : 'Lý do chuyển giai đoạn'} required>
        <textarea className={styles.textarea} rows={4} value={reason} maxLength={2000} onChange={(event) => setReason(event.target.value)} />
      </Field>
    </CrmDialog>
  );
}

const SEMANTIC_HINT: Readonly<Record<StageRef['semantic'], string>> = {
  OPEN: 'Giai đoạn tiếp theo',
  WON: 'Kết thúc: thắng',
  LOST: 'Kết thúc: thua',
};

/**
 * Chuyển giai đoạn từ trang chi tiết: chọn giai đoạn đích (chỉ các bước chuyển hợp lệ của luồng), xem ngay điều kiện
 * còn thiếu, ghi lý do khi giai đoạn bắt buộc. Thiếu điều kiện bắt buộc thì khoá nút chuyển (server vẫn kiểm lại).
 */
export function StageMoveDialog({
  opportunity,
  onClose,
  onMoved,
}: {
  opportunity: Pick<OpportunityDetail, 'id' | 'name' | 'version' | 'nextStages' | 'stageInfo'>;
  onClose: () => void;
  onMoved: (next: OpportunityDetail) => void;
}) {
  const targets = opportunity.nextStages;
  const [target, setTarget] = useState(targets.length === 1 ? targets[0].code : '');
  const [checks, setChecks] = useState<readonly StageRequirementCheck[]>([]);
  const [checking, setChecking] = useState(false);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const targetStage = targets.find((stage) => stage.code === target);
  const split = useMemo(() => splitRequirementChecks(targetStage?.semantic, checks), [targetStage?.semantic, checks]);

  // Điều kiện của giai đoạn đích đang chọn: hiện trước khi bấm chuyển.
  useEffect(() => {
    setChecks([]);
    setError(undefined);
    if (!target) return undefined;
    let alive = true;
    setChecking(true);
    getStageRequirements(opportunity.id, target)
      .then((next) => alive && setChecks(next))
      .catch(() => alive && setChecks([]))
      .finally(() => alive && setChecking(false));
    return () => {
      alive = false;
    };
  }, [opportunity.id, opportunity.version, target]);

  async function submit() {
    if (!targetStage) return setError('Vui lòng chọn giai đoạn cần chuyển tới.');
    if (split.needsReason && !reason.trim()) {
      return setError(targetStage.semantic === 'LOST' ? 'Phải ghi lý do thua.' : 'Phải ghi lý do chuyển giai đoạn.');
    }
    setSubmitting(true);
    setError(undefined);
    try {
      const next = await changeOpportunityStage(opportunity.id, {
        stage: targetStage.code,
        reason: split.needsReason ? reason.trim() : undefined,
        version: opportunity.version,
      });
      onMoved(next);
    } catch (cause) {
      setError(describeStageError(cause, 'Không chuyển được giai đoạn.'));
      setSubmitting(false);
    }
  }

  const lost = targetStage?.semantic === 'LOST';
  return (
    <CrmDialog
      open
      wide
      danger={lost}
      title="Chuyển giai đoạn"
      subtitle={`${opportunity.name} · đang ở ${opportunity.stageInfo.name}`}
      submitLabel={targetStage ? (lost ? 'Xác nhận thua' : `Chuyển sang ${targetStage.name}`) : 'Chuyển giai đoạn'}
      submitting={submitting}
      submitDisabled={!targetStage || checking || split.blocking.length > 0}
      dirty={reason.trim() !== ''}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection title="Giai đoạn đích" columns={1}>
        {targets.length ? (
          <div className={view.targetList} role="radiogroup" aria-label="Giai đoạn đích">
            {targets.map((stage) => {
              const active = stage.code === target;
              return (
                <button
                  key={stage.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={active ? `${view.targetActive} ${stage.semantic === 'LOST' ? view.targetActive_LOST : ''}` : view.target}
                  onClick={() => setTarget(stage.code)}
                >
                  {stage.name}
                  <span className={view.targetSub}>{SEMANTIC_HINT[stage.semantic]}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className={view.muted}>Giai đoạn hiện tại không có bước chuyển tiếp theo.</p>
        )}
      </FormSection>
      {targetStage ? (
        <>
          {checking ? <p className={view.muted}>Đang kiểm điều kiện chuyển giai đoạn…</p> : null}
          {split.blocking.length ? (
            <Callout tone="danger" title={`Chưa đủ điều kiện chuyển sang ${targetStage.name}`} role="alert">
              <ul className={view.checkList}>
                {split.blocking.map((check) => (
                  <li key={`${check.kind}:${check.ref}`}>{check.message}</li>
                ))}
              </ul>
            </Callout>
          ) : null}
          {split.hints.length ? (
            <Callout tone="info" title="Nên có trước khi chuyển">
              <ul className={view.checkList}>
                {split.hints.map((check) => (
                  <li key={`${check.kind}:${check.ref}`}>{check.message}</li>
                ))}
              </ul>
            </Callout>
          ) : null}
          {!checking && !split.blocking.length && !split.hints.length ? (
            <Callout tone="success">Đã đủ điều kiện chuyển sang {targetStage.name}.</Callout>
          ) : null}
          {split.needsReason ? (
            <Field label={lost ? 'Lý do thua' : 'Lý do chuyển giai đoạn'} required>
              <textarea className={styles.textarea} rows={4} value={reason} maxLength={2000} onChange={(event) => setReason(event.target.value)} />
            </Field>
          ) : null}
        </>
      ) : null}
    </CrmDialog>
  );
}
