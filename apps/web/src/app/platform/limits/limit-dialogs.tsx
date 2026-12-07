'use client';

import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import type { TenantFeatureRow, TenantLimitRow } from '@enterprise-platform/contracts-tenancy';
import { useMemo, useState } from 'react';
import { Textarea } from '@/components/ui/textarea';
import { deleteTenantFeature, deleteTenantLimit, createTenantAddon, putTenantFeature, putTenantLimit } from './limits-api';
import {
  Field,
  FormDialog,
  MoneyInput,
  SegmentedControl,
  type SegmentOption,
} from './limits-controls';
import {
  addonDraftToRequest,
  blockingWarning,
  describeLimit,
  emptyAddonDraft,
  ENFORCEMENT_LABELS,
  featureDisableWarning,
  featureDraftFromRow,
  featureDraftToRequest,
  limitDraftFromRow,
  limitDraftToRequest,
  PRICE_PERIOD_LABELS,
  sameFeatureDraft,
  sameLimitDraft,
  SOURCE_LABELS,
  todayDay,
  validateAddonDraft,
  validateFeatureDraft,
  validateLimitDraft,
  type AddonDraft,
  type FeatureDraft,
  type FeatureDraftMode,
  type LimitDraft,
  type LimitDraftMode,
} from './limits-model';

const LIMIT_MODE_OPTIONS: readonly SegmentOption<LimitDraftMode>[] = [
  { value: 'inherit', label: 'Theo gói / mặc định' },
  { value: 'limited', label: 'Giới hạn' },
  { value: 'unlimited', label: 'Không giới hạn' },
  { value: 'blocked', label: 'Chặn' },
];

const FEATURE_MODE_OPTIONS: readonly SegmentOption<FeatureDraftMode>[] = [
  { value: 'inherit', label: 'Theo gói' },
  { value: 'on', label: 'Bật' },
  { value: 'off', label: 'Tắt' },
];

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback;
}

/** Ngày hết hiệu lực dùng chung cho ghi đè hạn mức và tính năng. */
function ExpiryField({ value, onChange }: { value: string; onChange: (day: string) => void }) {
  return (
    <Field hint="Để trống nếu ghi đè không hết hạn. Hết ngày này tenant quay về gói hoặc mặc định." label="Ngày hết hiệu lực">
      <DatePickerInput aria-label="Ngày hết hiệu lực" height={36} min={todayDay()} onChange={onChange} value={value} />
    </Field>
  );
}

function NoteField({ value, onChange }: { value: string; onChange: (note: string) => void }) {
  return (
    <Field label="Ghi chú">
      <Textarea
        className="min-h-16 border-slate-300 text-sm"
        maxLength={500}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Lý do đặt, người đề nghị, số hợp đồng..."
        rows={2}
        value={value}
      />
    </Field>
  );
}

/* ---------------------------------------------------------------- hạn mức */

export function LimitOverrideDialog({
  tenantId,
  row,
  onClose,
  onSaved,
}: {
  tenantId: string;
  row: TenantLimitRow;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const initial = useMemo(() => limitDraftFromRow(row), [row]);
  const [draft, setDraft] = useState<LimitDraft>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const { definition } = row;
  const patch = (next: Partial<LimitDraft>) => setDraft((current) => ({ ...current, ...next }));
  const dirty = !sameLimitDraft(draft, initial);
  const validation = validateLimitDraft(draft);
  const warning = dirty && !validation ? blockingWarning(row, draft) : null;

  async function submit() {
    if (validation) {
      setError(validation);
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      const body = limitDraftToRequest(draft);
      if (body) await putTenantLimit(tenantId, definition.key, body);
      else if (row.override) await deleteTenantLimit(tenantId, definition.key);
      onSaved(
        body
          ? `Đã lưu hạn mức "${definition.label}".`
          : `"${definition.label}" đã quay về hạn mức theo gói hoặc mặc định.`,
      );
    } catch (cause) {
      setError(errorText(cause, 'Không lưu được hạn mức.'));
    } finally {
      setSaving(false);
    }
  }

  const inheritText = row.planValue
    ? `Gói đặt ${describeLimit(row.planValue, definition.unit)}.`
    : 'Gói không khai báo mục này, dùng mặc định của hệ thống.';

  return (
    <FormDialog
      busy={saving}
      description={definition.description}
      dirty={dirty}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
      open
      submitDisabled={!dirty}
      submitLabel={warning ? 'Lưu và chặn ngay' : 'Lưu hạn mức'}
      title={`Sửa hạn mức: ${definition.label}`}
      warning={warning}
    >
      <div className="grid gap-1.5 text-sm text-slate-600">
        <span>
          Đang dùng {row.usage.used.toLocaleString('vi-VN')} {definition.unit}. Hạn mức hiệu lực hiện tại:{' '}
          <strong className="text-slate-900">{describeLimit(row.effective, definition.unit)}</strong> (
          {SOURCE_LABELS[row.effective.source]}).
        </span>
      </div>

      <Field label="Chế độ">
        <SegmentedControl
          aria-label="Chế độ hạn mức"
          onChange={(mode) => patch({ mode })}
          options={LIMIT_MODE_OPTIONS}
          value={draft.mode}
        />
        {draft.mode === 'inherit' ? (
          <span className="text-xs text-slate-500">
            Bỏ ghi đè riêng của tenant. {inheritText}
          </span>
        ) : null}
        {draft.mode === 'blocked' ? (
          <span className="text-xs text-slate-500">Tenant không được tạo thêm mục nào thuộc tài nguyên này.</span>
        ) : null}
        {draft.mode === 'unlimited' ? (
          <span className="text-xs text-slate-500">Không kiểm tra hạn mức, gói mua thêm không có tác dụng.</span>
        ) : null}
      </Field>

      {draft.mode === 'limited' ? (
        <>
          <Field
            hint={
              row.effective.addOnValue > 0
                ? `Chưa gồm ${row.effective.addOnValue.toLocaleString('vi-VN')} ${definition.unit} đang mua thêm.`
                : undefined
            }
            label={`Số lượng tối đa (${definition.unit})`}
          >
            <MoneyInput
              aria-label="Số lượng tối đa"
              invalid={draft.limitValue.trim() === ''}
              onChange={(limitValue) => patch({ limitValue })}
              placeholder="Ví dụ 10"
              value={draft.limitValue}
            />
          </Field>

          <Field label="Khi vượt hạn mức">
            <SegmentedControl
              aria-label="Khi vượt hạn mức"
              onChange={(enforcement) => patch({ enforcement })}
              options={[
                { value: 'hard', label: ENFORCEMENT_LABELS.hard },
                { value: 'soft', label: ENFORCEMENT_LABELS.soft },
              ]}
              value={draft.enforcement}
            />
          </Field>

          {draft.enforcement === 'soft' ? (
            <Field
              hint="Số tiền tính cho mỗi đơn vị vượt, dùng để ước tính phí tháng. Để trống nếu cho vượt miễn phí."
              label="Đơn giá mỗi đơn vị vượt (VND)"
            >
              <MoneyInput
                aria-label="Đơn giá mỗi đơn vị vượt"
                onChange={(overageUnitPrice) => patch({ overageUnitPrice })}
                placeholder="Ví dụ 50.000"
                value={draft.overageUnitPrice}
              />
            </Field>
          ) : null}
        </>
      ) : null}

      {draft.mode !== 'inherit' ? (
        <>
          <ExpiryField onChange={(expiresOn) => patch({ expiresOn })} value={draft.expiresOn} />
          <NoteField onChange={(note) => patch({ note })} value={draft.note} />
        </>
      ) : null}
    </FormDialog>
  );
}

/* -------------------------------------------------------------- tính năng */

export function FeatureOverrideDialog({
  tenantId,
  row,
  onClose,
  onSaved,
}: {
  tenantId: string;
  row: TenantFeatureRow;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const initial = useMemo(() => featureDraftFromRow(row), [row]);
  const [draft, setDraft] = useState<FeatureDraft>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const { definition } = row;
  const patch = (next: Partial<FeatureDraft>) => setDraft((current) => ({ ...current, ...next }));
  const dirty = !sameFeatureDraft(draft, initial);
  const validation = validateFeatureDraft(draft);
  const warning = dirty && !validation ? featureDisableWarning(row, draft) : null;

  async function submit() {
    if (validation) {
      setError(validation);
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      const body = featureDraftToRequest(draft);
      if (body) await putTenantFeature(tenantId, definition.key, body);
      else if (row.override) await deleteTenantFeature(tenantId, definition.key);
      onSaved(
        body
          ? `Đã lưu tính năng "${definition.label}".`
          : `"${definition.label}" đã quay về cấu hình theo gói.`,
      );
    } catch (cause) {
      setError(errorText(cause, 'Không lưu được tính năng.'));
    } finally {
      setSaving(false);
    }
  }

  const planText =
    row.planEnabled === null
      ? 'Gói không khai báo tính năng này, mặc định là bật.'
      : `Gói đang ${row.planEnabled ? 'bật' : 'tắt'} tính năng này.`;

  return (
    <FormDialog
      busy={saving}
      description={definition.description}
      dirty={dirty}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
      open
      submitDisabled={!dirty}
      submitLabel={warning ? 'Lưu và tắt ngay' : 'Lưu tính năng'}
      title={`Sửa tính năng: ${definition.label}`}
      warning={warning}
    >
      <p className="text-sm text-slate-600">
        Hiện đang <strong className="text-slate-900">{row.enabled ? 'bật' : 'tắt'}</strong> ({SOURCE_LABELS[row.source]}).{' '}
        {planText}
      </p>
      <Field label="Trạng thái">
        <SegmentedControl
          aria-label="Trạng thái tính năng"
          onChange={(mode) => patch({ mode })}
          options={FEATURE_MODE_OPTIONS}
          value={draft.mode}
        />
      </Field>
      {draft.mode !== 'inherit' ? (
        <>
          <ExpiryField onChange={(expiresOn) => patch({ expiresOn })} value={draft.expiresOn} />
          <NoteField onChange={(note) => patch({ note })} value={draft.note} />
        </>
      ) : null}
    </FormDialog>
  );
}

/* ---------------------------------------------------------- gói mua thêm */

export function AddonDialog({
  tenantId,
  resources,
  onClose,
  onSaved,
}: {
  tenantId: string;
  resources: readonly TenantLimitRow[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  // Chỉ tài nguyên có hạn mức con số mới mua thêm được; mặc định chọn dòng đầu tiên cho nhanh.
  const options = useMemo(
    () =>
      resources
        .filter((row) => row.effective.mode === 'limited')
        .map((row) => ({
          value: row.definition.key,
          label: row.definition.label,
          description: row.definition.unit,
        })),
    [resources],
  );
  const initial = useMemo(() => emptyAddonDraft(options[0]?.value ?? ''), [options]);
  const [draft, setDraft] = useState<AddonDraft>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const patch = (next: Partial<AddonDraft>) => setDraft((current) => ({ ...current, ...next }));
  const unit = resources.find((row) => row.definition.key === draft.resourceKey)?.definition.unit ?? '';
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

  async function submit() {
    const validation = validateAddonDraft(draft);
    if (validation) {
      setError(validation);
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      await createTenantAddon(tenantId, addonDraftToRequest(draft));
      onSaved('Đã thêm gói mua thêm.');
    } catch (cause) {
      setError(errorText(cause, 'Không thêm được gói mua thêm.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <FormDialog
      busy={saving}
      description="Cộng thêm vào hạn mức của tenant trong khoảng ngày đã chọn. Không có tác dụng với tài nguyên không giới hạn hoặc bị chặn."
      dirty={dirty}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
      open
      submitLabel="Thêm gói mua thêm"
      title="Thêm gói mua thêm"
    >
      <Field label="Tài nguyên">
        <SearchableSelect
          emptyText="Chưa có tài nguyên nào đang đặt giới hạn bằng con số"
          hideDropdownSearch
          onChange={(resourceKey) => patch({ resourceKey })}
          options={options}
          placeholder="Chọn tài nguyên"
          searchInDropdown
          value={draft.resourceKey}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={unit ? `Số lượng mua thêm (${unit})` : 'Số lượng mua thêm'}>
          <MoneyInput
            aria-label="Số lượng mua thêm"
            onChange={(amount) => patch({ amount })}
            placeholder="Ví dụ 5"
            value={draft.amount}
          />
        </Field>
        <Field label="Đơn giá mỗi đơn vị (VND)" hint="Để trống nếu tặng.">
          <MoneyInput
            aria-label="Đơn giá mỗi đơn vị"
            onChange={(unitPrice) => patch({ unitPrice })}
            placeholder="Ví dụ 50.000"
            value={draft.unitPrice}
          />
        </Field>
        <Field label="Từ ngày">
          <DatePickerInput allowClear={false} aria-label="Từ ngày" height={36} onChange={(startsOn) => patch({ startsOn })} value={draft.startsOn} />
        </Field>
        <Field label="Đến ngày" hint="Để trống nếu không giới hạn thời gian.">
          <DatePickerInput aria-label="Đến ngày" height={36} min={draft.startsOn || undefined} onChange={(endsOn) => patch({ endsOn })} value={draft.endsOn} />
        </Field>
      </div>
      <Field label="Cách tính tiền">
        <SegmentedControl
          aria-label="Cách tính tiền"
          onChange={(pricePeriod) => patch({ pricePeriod })}
          options={[
            { value: 'monthly', label: PRICE_PERIOD_LABELS.monthly },
            { value: 'once', label: PRICE_PERIOD_LABELS.once },
          ]}
          value={draft.pricePeriod}
        />
      </Field>
      <NoteField onChange={(note) => patch({ note })} value={draft.note} />
    </FormDialog>
  );
}
