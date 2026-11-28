'use client';

import {
  DISCOUNT_CRITERION_LABELS,
  DISCOUNT_STACKING_LABELS,
  PRICING_STATUS_LABELS,
  PRICING_STATUSES,
  type DiscountCriterion,
  type DiscountPolicy,
  type DiscountPolicyRule,
  type DiscountStacking,
  type PricingStatus,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, toast, VnNumberInput, type SearchableSelectOption } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { BadgePercent, Layers, Pencil, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import { todayLocalIso } from '../components/dates';
import {
  createDiscountPolicy,
  deleteDiscountPolicy,
  errorMessage,
  listDiscountPolicies,
  loadPricingSettings,
  savePricingSettings,
  updateDiscountPolicy,
} from '../crm-api';
import { groupOptions, labelOptions, useCrm } from '../crm-context';
import styles from '../sales.module.scss';
import { SettingsFormCard, SettingsHeader, SwitchField } from '../settings/settings-kit';
import { filterBySearch } from '../settings/settings.model';
import {
  actionsColumn,
  Card,
  ChipGroup,
  CodeCell,
  DataTable,
  ErrorState,
  FieldGroup,
  FilterBar,
  FormSection,
  IconAction,
  LoadingState,
  NUMERIC_COLUMN,
  NumberCell,
  PrimaryCell,
  SearchInput,
  TextCell,
  type DataColumn,
} from '../ui';
import local from './pricing.module.scss';
import { useCustomerOptions, useMaterialOptions } from './pricing-options';
import { formatPercent, parseInputNumber, policyConditionLabel, policyPercentLabel, validityLabel } from './pricing.model';

type StatusFilter = 'all' | PricingStatus;

/**
 * Chính sách chiết khấu (PRC-02, PRC-03) và trần tổng chiết khấu. Chỉ quản trị
 * bán hàng thấy trang này; server kiểm `crm.manage` cho mọi thao tác ghi.
 */
export function DiscountPoliciesPage() {
  const [policies, setPolicies] = useState<DiscountPolicy[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<DiscountPolicy | 'new' | null>(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');

  const reload = useCallback(() => {
    setLoading(true);
    listDiscountPolicies()
      .then((next) => {
        setPolicies(next);
        setError(undefined);
      })
      .catch((cause) => setError(errorMessage(cause, 'Không tải được chính sách chiết khấu.')))
      .finally(() => setLoading(false));
  }, []);

  useEffect(reload, [reload]);

  const columns = useMemo<DataColumn<DiscountPolicy>[]>(
    () => [
      { title: 'Mã', dataIndex: 'code', width: 130, render: (value: string) => <CodeCell value={value} /> },
      { title: 'Tên chính sách', dataIndex: 'name', width: 240, render: (value: string, row) => <PrimaryCell title={value} sub={row.note ?? undefined} /> },
      { title: 'Ưu tiên', dataIndex: 'priority', width: 90, ...NUMERIC_COLUMN, render: (value: number) => <NumberCell value={value} /> },
      {
        title: 'Kết hợp',
        key: 'stacking',
        width: 160,
        sortValue: (row) => (row.exclusive ? 'Độc quyền' : DISCOUNT_STACKING_LABELS[row.stacking]),
        render: (_: unknown, row) =>
          row.exclusive ? <StatusPill tone="warning">Độc quyền</StatusPill> : DISCOUNT_STACKING_LABELS[row.stacking],
      },
      {
        title: 'Chiết khấu',
        key: 'percent',
        width: 200,
        sortValue: (row) => row.percent ?? row.rules.find((rule) => rule.criterion === 'QUANTITY')?.percent ?? null,
        render: (_: unknown, row) => policyPercentLabel(row),
      },
      { title: 'Điều kiện', key: 'conditions', width: 280, sortValue: (row) => policyConditionLabel(row), render: (_: unknown, row) => <TextCell value={policyConditionLabel(row)} /> },
      { title: 'Hiệu lực', key: 'validity', width: 200, sortValue: (row) => row.validFrom, render: (_: unknown, row) => validityLabel(row.validFrom, row.validTo) },
      {
        title: 'Trạng thái',
        dataIndex: 'status',
        width: 150,
        sortValue: (row) => PRICING_STATUS_LABELS[row.status],
        render: (value: PricingStatus) => <StatusPill tone={value === 'ACTIVE' ? 'success' : 'neutral'}>{PRICING_STATUS_LABELS[value]}</StatusPill>,
      },
      actionsColumn<DiscountPolicy>(
        (row) => (
          <>
            <IconAction label={`Sửa chính sách ${row.code}`} icon={<Pencil size={15} />} onClick={() => setEditing(row)} />
            <IconAction
              label={`Xoá chính sách ${row.code}`}
              icon={<Trash2 size={15} />}
              danger
              confirm={{
                title: 'Xoá chính sách?',
                description: 'Báo giá mới sẽ không áp chính sách này nữa.',
                okText: 'Xoá',
                onConfirm: async () => {
                  try {
                    await deleteDiscountPolicy(row.id);
                    toast.success('Đã xoá chính sách.');
                    reload();
                  } catch (cause) {
                    toast.error(errorMessage(cause, 'Không xoá được chính sách.'));
                  }
                },
              }}
            />
          </>
        ),
        84,
      ),
    ],
    [reload],
  );

  const rows = useMemo(
    () => filterBySearch(policies, search, (row) => [row.code, row.name, row.note]).filter((row) => status === 'all' || row.status === status),
    [policies, search, status],
  );
  const activeCount = policies.filter((row) => row.status === 'ACTIVE').length;
  const filtered = Boolean(search) || status !== 'all';
  const add = (
    <button type="button" className={styles.buttonPrimary} onClick={() => setEditing('new')}>
      <Plus size={15} /> Thêm chính sách
    </button>
  );

  return (
    <>
      <SettingsHeader tab="discount-policies" count={loading && !policies.length ? undefined : policies.length} actions={add} />
      <DiscountCap />
      <Card flush aria-label="Chính sách chiết khấu">
        <FilterBar
          active={filtered}
          onReset={() => {
            setSearch('');
            setStatus('all');
          }}
        >
          <SearchInput value={search} onChange={setSearch} placeholder="Tìm theo mã, tên chính sách…" aria-label="Tìm chính sách" />
          <ChipGroup<StatusFilter>
            aria-label="Lọc theo trạng thái"
            value={status}
            onChange={setStatus}
            options={[
              { value: 'all', label: 'Tất cả', count: policies.length },
              { value: 'ACTIVE', label: PRICING_STATUS_LABELS.ACTIVE, count: activeCount },
              { value: 'INACTIVE', label: PRICING_STATUS_LABELS.INACTIVE, count: policies.length - activeCount },
            ]}
          />
        </FilterBar>
        <DataTable<DiscountPolicy>
          tableId="crm.settings.discount-policies"
          aria-label="Bảng chính sách chiết khấu"
          rowKey="id"
          columns={columns}
          rows={rows}
          loading={loading}
          error={error}
          onRetry={reload}
          clientSort
          noun="chính sách"
          onRowClick={(row) => setEditing(row)}
          empty={
            filtered
              ? { title: 'Không có chính sách phù hợp bộ lọc', description: 'Thử bỏ bớt điều kiện lọc.' }
              : { title: 'Chưa có chính sách nào', description: 'Thêm chính sách để báo giá tự áp chiết khấu.', icon: <BadgePercent size={22} />, action: add }
          }
        />
      </Card>
      {editing ? (
        <PolicyDialog
          policy={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      ) : null}
    </>
  );
}

function DiscountCap() {
  const [saved, setSaved] = useState<string>();
  const [value, setValue] = useState('');
  const [loadError, setLoadError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    setLoadError(undefined);
    loadPricingSettings()
      .then((settings) => {
        setSaved(String(settings.discountCapPercent));
        setValue(String(settings.discountCapPercent));
      })
      .catch((cause) => setLoadError(errorMessage(cause, 'Không tải được trần chiết khấu.')));
  }, [attempt]);

  async function save() {
    const percent = parseInputNumber(value);
    if (percent === undefined) return setError('Trần chiết khấu phải là số.');
    setSaving(true);
    setError(undefined);
    try {
      const next = await savePricingSettings({ discountCapPercent: percent });
      setSaved(String(next.discountCapPercent));
      setValue(String(next.discountCapPercent));
      toast.success('Đã lưu trần chiết khấu.');
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được trần chiết khấu.'));
    } finally {
      setSaving(false);
    }
  }

  const title = 'Trần tổng chiết khấu';
  if (saved === undefined) {
    return (
      <Card title={title} icon={<ShieldAlert size={16} aria-hidden />}>
        {loadError ? <ErrorState compact message={loadError} onRetry={() => setAttempt((current) => current + 1)} /> : <LoadingState lines={2} />}
      </Card>
    );
  }
  return (
    <SettingsFormCard
      title={title}
      subtitle="Tổng các chính sách áp trên một dòng không vượt mức này; dòng chạm trần được đánh dấu khi tính giá."
      icon={<ShieldAlert size={16} aria-hidden />}
      dirty={value !== saved}
      saving={saving}
      error={error}
      submitLabel="Lưu trần"
      onSubmit={() => void save()}
      onReset={() => {
        setValue(saved);
        setError(undefined);
      }}
    >
      <FormSection columns={3}>
        <Field label="Phần trăm tối đa trên giá gốc (%)" hint={value ? `Đang đặt: ${formatPercent(parseInputNumber(value))}` : undefined}>
          <VnNumberInput className={styles.input} maxDecimals={2} value={value} onChange={setValue} />
        </Field>
      </FormSection>
    </SettingsFormCard>
  );
}

/** Tiêu chí đang sửa: giữ chuỗi dạng chuẩn của ô số, đổi sang số khi lưu. */
interface RuleDraft {
  readonly key: number;
  criterion: DiscountCriterion | '';
  minQty: string;
  maxQty: string;
  percent: string;
  refId: string;
  refText: string;
  fromDate: string;
  toDate: string;
}

let draftKey = 0;

function toDraft(rule?: DiscountPolicyRule): RuleDraft {
  draftKey += 1;
  const text = (value: number | null | undefined) => (value === null || value === undefined ? '' : String(value));
  return {
    key: draftKey,
    criterion: rule?.criterion ?? '',
    minQty: text(rule?.minQty),
    maxQty: text(rule?.maxQty),
    percent: text(rule?.percent),
    refId: rule?.refId ?? '',
    refText: rule?.refText ?? '',
    fromDate: rule?.fromDate ?? '',
    toDate: rule?.toDate ?? '',
  };
}

/** Tiêu chí gửi lên: số đọc theo dạng chuẩn của ô số (`1.25` là một phẩy hai lăm). */
export function ruleFromDraft(draft: Omit<RuleDraft, 'key'>): DiscountPolicyRule {
  const number = (value: string) => (value.trim() ? (parseInputNumber(value) ?? Number.NaN) : null);
  return {
    criterion: draft.criterion as DiscountCriterion,
    minQty: number(draft.minQty),
    maxQty: number(draft.maxQty),
    percent: number(draft.percent),
    refId: draft.refId || null,
    refText: draft.refText.trim() || null,
    fromDate: draft.fromDate || null,
    toDate: draft.toDate || null,
  };
}

/** Tiêu chí không kèm khoá dòng (để so đã sửa hay chưa). */
const withoutKey = (rules: readonly RuleDraft[]) =>
  rules.map((rule) => [rule.criterion, rule.minQty, rule.maxQty, rule.percent, rule.refId, rule.refText, rule.fromDate, rule.toDate]);

function PolicyDialog({ policy, onClose, onSaved }: { policy?: DiscountPolicy; onClose: () => void; onSaved: () => void }) {
  const { groups } = useCrm();
  const initial = useRef({
    code: policy?.code ?? '',
    name: policy?.name ?? '',
    priority: String(policy?.priority ?? 100),
    stacking: (policy?.stacking ?? 'STACK') as DiscountStacking,
    exclusive: policy?.exclusive ?? false,
    percent: policy?.percent === null || policy?.percent === undefined ? '' : String(policy.percent),
    // Lập mới: hiệu lực từ hôm nay (sửa lại nếu cần); sửa chính sách thì giữ ngày đã lưu.
    validFrom: policy?.validFrom ?? todayLocalIso(),
    validTo: policy?.validTo ?? '',
    status: (policy?.status ?? 'ACTIVE') as PricingStatus,
    appliesToAll: policy?.appliesToAllCustomers ?? true,
    note: policy?.note ?? '',
  }).current;
  const [code, setCode] = useState(initial.code);
  const [name, setName] = useState(initial.name);
  const [priority, setPriority] = useState(initial.priority);
  const [stacking, setStacking] = useState<DiscountStacking>(initial.stacking);
  const [exclusive, setExclusive] = useState(initial.exclusive);
  const [percent, setPercent] = useState(initial.percent);
  const [validFrom, setValidFrom] = useState(initial.validFrom);
  const [validTo, setValidTo] = useState(initial.validTo);
  const [status, setStatus] = useState<PricingStatus>(initial.status);
  const [appliesToAll, setAppliesToAll] = useState(initial.appliesToAll);
  const [note, setNote] = useState(initial.note);
  const [rules, setRules] = useState<RuleDraft[]>(() => (policy?.rules ?? []).map(toDraft));
  const initialRules = useRef(JSON.stringify(withoutKey(rules))).current;
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();

  const hasTiers = rules.some((rule) => rule.criterion === 'QUANTITY');
  const current = { code, name, priority, stacking, exclusive, percent, validFrom, validTo, status, appliesToAll, note };
  const dirty = JSON.stringify(current) !== JSON.stringify(initial) || JSON.stringify(withoutKey(rules)) !== initialRules;

  const chosenCustomers = useMemo<SearchableSelectOption[]>(
    () => rules.filter((rule) => rule.criterion === 'CUSTOMER' && rule.refId).map((rule) => ({ value: rule.refId, label: rule.refText || rule.refId })),
    [rules],
  );
  const chosenMaterials = useMemo<SearchableSelectOption[]>(
    () => rules.filter((rule) => rule.criterion === 'MATERIAL' && rule.refId).map((rule) => ({ value: rule.refId, label: rule.refText || rule.refId })),
    [rules],
  );
  const customers = useCustomerOptions(chosenCustomers);
  const materials = useMaterialOptions(chosenMaterials);

  const criterionOptions = useMemo(
    () =>
      labelOptions(DISCOUNT_CRITERION_LABELS).map((option) => ({
        ...option,
        disabled: appliesToAll && (option.value === 'CUSTOMER' || option.value === 'CUSTOMER_GROUP'),
      })),
    [appliesToAll],
  );

  const update = (key: number, patch: Partial<RuleDraft>) => setRules((list) => list.map((rule) => (rule.key === key ? { ...rule, ...patch } : rule)));

  async function submit() {
    if (!code.trim() || !name.trim() || !validFrom) return setError('Vui lòng nhập mã, tên và ngày bắt đầu hiệu lực.');
    if (rules.some((rule) => !rule.criterion)) return setError('Vui lòng chọn loại cho mọi tiêu chí.');
    const parsedPriority = Number(priority);
    setSubmitting(true);
    setError(undefined);
    const body = {
      code: code.trim(),
      name: name.trim(),
      priority: Number.isInteger(parsedPriority) ? parsedPriority : Number.NaN,
      stacking,
      exclusive,
      percent: hasTiers || !percent.trim() ? null : (parseInputNumber(percent) ?? Number.NaN),
      validFrom,
      validTo: validTo || null,
      status,
      appliesToAllCustomers: appliesToAll,
      note: note.trim() || null,
      rules: rules.map(ruleFromDraft),
    };
    try {
      if (policy) await updateDiscountPolicy(policy.id, body);
      else await createDiscountPolicy(body);
      toast.success('Đã lưu chính sách.');
      onSaved();
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được chính sách.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      drawer
      wide
      title={policy ? 'Sửa chính sách chiết khấu' : 'Thêm chính sách chiết khấu'}
      subtitle={policy ? `${policy.code} · ${policy.name}` : 'Các ô có dấu * là bắt buộc.'}
      dirty={dirty}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection title="Thông tin">
        <Field label="Mã chính sách" required>
          <input className={styles.input} value={code} maxLength={50} onChange={(event) => setCode(event.target.value)} />
        </Field>
        <Field label="Tên chính sách" required>
          <input className={styles.input} value={name} maxLength={200} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="Độ ưu tiên" required hint="Số nhỏ là ưu tiên cao (1 đến 1000)">
          <VnNumberInput className={styles.input} maxDecimals={0} maxLength={5} value={priority} onChange={setPriority} />
        </Field>
        <FieldGroup label="Trạng thái" required>
          <ChipGroup<PricingStatus>
            aria-label="Trạng thái chính sách"
            options={PRICING_STATUSES.map((value) => ({ value, label: PRICING_STATUS_LABELS[value] }))}
            value={status}
            onChange={setStatus}
          />
        </FieldGroup>
      </FormSection>

      <FormSection title="Hiệu lực">
        <Field label="Hiệu lực từ ngày" required>
          <DatePickerInput value={validFrom || undefined} onChange={setValidFrom} height={38} aria-label="Hiệu lực từ ngày" />
        </Field>
        <Field label="Đến ngày" hint="Bỏ trống là không hết hạn">
          <DatePickerInput value={validTo || undefined} onChange={setValidTo} min={validFrom || undefined} height={38} aria-label="Hiệu lực đến ngày" />
        </Field>
      </FormSection>

      <FormSection title="Cách áp">
        <SwitchField
          checked={exclusive}
          label="Độc quyền"
          hint="Khi chính sách này áp thì loại các chính sách khác."
          onChange={setExclusive}
        />
        {exclusive ? null : (
          <FieldGroup label="Kiểu kết hợp" required hint={stacking === 'STACK' ? 'Cộng phần trăm với các chính sách khác (không quá trần).' : 'Chỉ lấy chính sách có mức cao nhất.'}>
            <ChipGroup<DiscountStacking>
              aria-label="Kiểu kết hợp"
              options={(Object.keys(DISCOUNT_STACKING_LABELS) as DiscountStacking[]).map((value) => ({ value, label: DISCOUNT_STACKING_LABELS[value] }))}
              value={stacking}
              onChange={setStacking}
            />
          </FieldGroup>
        )}
        <SwitchField
          checked={appliesToAll}
          label="Áp cho mọi khách hàng"
          hint="Tắt để giới hạn theo khách hàng hoặc nhóm khách ở phần Tiêu chí."
          onChange={(next) => {
            setAppliesToAll(next);
            if (next) setRules((list) => list.filter((rule) => rule.criterion !== 'CUSTOMER' && rule.criterion !== 'CUSTOMER_GROUP'));
          }}
        />
        <Field label="Phần trăm chiết khấu (%)" hint={hasTiers ? 'Lấy theo bậc số lượng bên dưới' : 'Bỏ trống nếu dùng bậc số lượng'}>
          <VnNumberInput className={styles.input} maxDecimals={2} value={hasTiers ? '' : percent} disabled={hasTiers} onChange={setPercent} />
        </Field>
      </FormSection>

      <FormSection
        title="Tiêu chí"
        hint="Khác loại: và; cùng loại: hoặc. Các bậc số lượng không được chồng nhau."
        columns={1}
        extra={
          <span className={local.sectionActions}>
            <button type="button" className={styles.buttonGhost} onClick={() => setRules((list) => [...list, toDraft()])}>
              <Plus size={14} /> Thêm tiêu chí
            </button>
            <button type="button" className={styles.buttonGhost} onClick={() => setRules((list) => [...list, { ...toDraft(), criterion: 'QUANTITY' }])}>
              <Layers size={14} /> Thêm bậc số lượng
            </button>
          </span>
        }
      >
        {rules.length === 0 ? <p className={styles.muted}>Chưa có tiêu chí: áp cho mọi mặt hàng trong thời gian hiệu lực.</p> : null}
        <div className={local.rules}>
          {rules.map((rule, index) => (
            <div key={rule.key} className={local.ruleRow}>
              <SearchableSelect
                options={criterionOptions}
                value={rule.criterion}
                placeholder="Loại tiêu chí"
                name={`Loại tiêu chí ${index + 1}`}
                onChange={(value) => update(rule.key, { ...toDraft(), key: rule.key, criterion: value as DiscountCriterion })}
              />
              <RuleFields
                rule={rule}
                groupOptions={groupOptions(groups)}
                customerOptions={customers.options}
                onCustomerSearch={customers.onSearchChange}
                materialOptions={materials.options}
                onMaterialSearch={materials.onSearchChange}
                onChange={(patch) => update(rule.key, patch)}
              />
              <IconAction label={`Bỏ tiêu chí ${index + 1}`} icon={<Trash2 size={15} />} danger onClick={() => setRules((list) => list.filter((entry) => entry.key !== rule.key))} />
            </div>
          ))}
        </div>
      </FormSection>

      <FormSection title="Ghi chú" columns={1}>
        <Field label="Ghi chú" wide>
          <textarea className={styles.textarea} rows={2} value={note} maxLength={1000} onChange={(event) => setNote(event.target.value)} />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}

function RuleFields({
  rule,
  groupOptions: groups,
  customerOptions,
  onCustomerSearch,
  materialOptions,
  onMaterialSearch,
  onChange,
}: {
  rule: RuleDraft;
  groupOptions: SearchableSelectOption[];
  customerOptions: SearchableSelectOption[];
  onCustomerSearch: (text: string) => void;
  materialOptions: SearchableSelectOption[];
  onMaterialSearch: (text: string) => void;
  onChange: (patch: Partial<RuleDraft>) => void;
}) {
  const numberField = (label: string, value: string, key: 'minQty' | 'maxQty' | 'percent', maxDecimals: number, placeholder?: string) => (
    <label className={local.inlineField}>
      {label}
      <VnNumberInput className={styles.input} maxDecimals={maxDecimals} value={value} placeholder={placeholder} onChange={(next) => onChange({ [key]: next })} />
    </label>
  );
  // Giữ tên đã chọn trong tuỳ chọn để hiện đúng khi danh sách tải chưa xong.
  const withCurrent = (options: SearchableSelectOption[]) =>
    rule.refId && !options.some((option) => option.value === rule.refId) ? [{ value: rule.refId, label: rule.refText || rule.refId }, ...options] : options;

  switch (rule.criterion) {
    case 'QUANTITY':
      return (
        <div className={local.ruleFields}>
          {numberField('Từ số lượng', rule.minQty, 'minQty', 3)}
          {numberField('Đến số lượng', rule.maxQty, 'maxQty', 3, 'Không giới hạn')}
          {numberField('Chiết khấu (%)', rule.percent, 'percent', 2)}
        </div>
      );
    case 'PERIOD':
      return (
        <div className={local.ruleFields}>
          <label className={local.inlineField}>
            Từ ngày
            <DatePickerInput value={rule.fromDate || undefined} onChange={(value) => onChange({ fromDate: value })} height={38} aria-label="Từ ngày" />
          </label>
          <label className={local.inlineField}>
            Đến ngày
            <DatePickerInput value={rule.toDate || undefined} min={rule.fromDate || undefined} onChange={(value) => onChange({ toDate: value })} height={38} aria-label="Đến ngày" />
          </label>
        </div>
      );
    case 'CUSTOMER_GROUP': {
      const options = withCurrent(groups);
      return (
        <SearchableSelect
          options={options}
          value={rule.refId}
          placeholder="Chọn nhóm khách"
          onChange={(value) => onChange({ refId: value, refText: options.find((option) => option.value === value)?.label ?? '' })}
        />
      );
    }
    case 'CUSTOMER': {
      const options = withCurrent(customerOptions);
      return (
        <SearchableSelect
          options={options}
          value={rule.refId}
          placeholder="Tìm khách hàng theo tên, mã"
          emptyText="Không tìm thấy khách hàng"
          onSearchChange={onCustomerSearch}
          onChange={(value) => onChange({ refId: value, refText: options.find((option) => option.value === value)?.label ?? '' })}
        />
      );
    }
    case 'MATERIAL': {
      const options = withCurrent(materialOptions);
      return (
        <SearchableSelect
          options={options}
          value={rule.refId}
          placeholder="Tìm mặt hàng trong danh mục Kho"
          emptyText="Không tìm thấy mặt hàng"
          onSearchChange={onMaterialSearch}
          onChange={(value) => {
            const option = options.find((item) => item.value === value);
            onChange({ refId: value, refText: option ? [option.badge, option.label].filter(Boolean).join(' - ') : '' });
          }}
        />
      );
    }
    case 'MATERIAL_CATEGORY':
      return (
        <label className={local.inlineField}>
          Nhóm hàng (loại hàng ở Kho)
          <input className={styles.input} value={rule.refText} maxLength={200} onChange={(event) => onChange({ refText: event.target.value })} />
        </label>
      );
    default:
      return <span className={styles.muted}>Chọn loại tiêu chí.</span>;
  }
}
