'use client';
import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  HRM_PAY_ITEM_CATEGORIES,
  HRM_PAY_ITEM_CATEGORY_LABELS,
  HRM_PAY_POLICY_METHOD_LABELS,
  type HrmPayItem,
  type HrmPayItemCategory,
  type HrmPayPolicyMethod,
} from '@enterprise-platform/contracts-hrm';
import { SearchableSelect, VnNumberInput } from '@enterprise-platform/shared-ui';
import {
  PARAM_FIELDS,
  defaultParams,
  explainDraft,
  fieldVisible,
  methodOptionsFor,
  newLineKey,
  suggestedMethod,
  type BracketDraft,
  type LineDraft,
  type ParamField,
  type ParamValue,
  type TierDraft,
} from '../../pay-policy-form';
import { Button } from '../button';
import { Input } from '../input';
import { PayFormulaEditor } from './pay-formula-editor';
import { SettingsSwitch } from '../settings-kit';

const NEW_ITEM = '__new__';
const moneyClass =
  'h-9 w-full rounded-md border border-slate-300 px-2.5 font-mono text-[14px] outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15';

function ParamInput({
  field,
  line,
  items,
  disabled,
  onChange,
}: {
  field: ParamField;
  line: LineDraft;
  items: readonly HrmPayItem[];
  disabled: boolean;
  onChange: (value: ParamValue) => void;
}) {
  const value = line.params[field.key];
  if (field.kind === 'steps')
    return <StepsInput label={field.label} values={Array.isArray(value) ? (value as string[]) : []} disabled={disabled} onChange={onChange} />;
  if (field.kind === 'tiers')
    return <TiersInput label={field.label} tiers={Array.isArray(value) ? (value as TierDraft[]) : []} disabled={disabled} onChange={onChange} />;
  const label = `${field.label}${field.optional ? ' (không bắt buộc)' : ''}`;
  if (field.kind === 'money')
    return (
      <VnNumberInput
        aria-label={field.label}
        value={typeof value === 'string' ? value : ''}
        onChange={onChange}
        maxDecimals={0}
        disabled={disabled}
        placeholder={field.optional ? 'Bỏ trống nếu không có' : 'Ví dụ 500.000'}
        className={moneyClass}
      />
    );
  if (field.kind === 'percent' || field.kind === 'count' || field.kind === 'decimal')
    return (
      <Input
        aria-label={label}
        inputMode={field.kind === 'count' ? 'numeric' : 'decimal'}
        value={typeof value === 'string' ? value : ''}
        disabled={disabled}
        placeholder={field.optional ? 'Bỏ trống nếu không xét' : undefined}
        onChange={(e) => onChange(e.target.value.replace(',', '.').replace(/[^0-9.]/g, ''))}
        className="h-9 text-[14px]"
      />
    );
  if (field.kind === 'bool')
    return (
      <span className="flex h-9 items-center">
        <SettingsSwitch label={field.label} checked={value === true} disabled={disabled} onChange={onChange} />
      </span>
    );
  if (field.kind === 'choice' || field.kind === 'payItem') {
    const options =
      field.kind === 'payItem'
        ? [
            { value: 'BASE_SALARY', label: 'Mức lương hồ sơ' },
            ...items
              .filter((i) => i.id !== line.payItemId && ['EARNING', 'ALLOWANCE', 'OVERTIME'].includes(i.category))
              .map((i) => ({ value: i.id, label: i.name })),
          ]
        : (field.options ?? []);
    return (
      <SearchableSelect
        height={36}
        value={typeof value === 'string' ? value : ''}
        clearable={false}
        disabled={disabled}
        options={options}
        onChange={(v) => onChange(v)}
      />
    );
  }
  const brackets = Array.isArray(value) ? (value as BracketDraft[]) : [];
  const setBracket = (index: number, patch: Partial<BracketDraft>) =>
    onChange(brackets.map((b, i) => (i === index ? { ...b, ...patch } : b)));
  return (
    <div className="space-y-1.5" role="group" aria-label="Biểu thuế">
      {brackets.map((bracket, index) => {
        const last = index === brackets.length - 1;
        return (
          <div key={index} className="flex items-center gap-1.5 text-[12px] text-slate-600">
            <span className="w-12 shrink-0">Bậc {index + 1}</span>
            {last ? (
              <span className="flex h-9 flex-1 items-center rounded-md bg-slate-50 px-2.5">phần còn lại</span>
            ) : (
              <VnNumberInput
                aria-label={`Đến (bậc ${index + 1})`}
                value={bracket.upTo}
                maxDecimals={0}
                disabled={disabled}
                placeholder="Đến (đ)"
                onChange={(v) => setBracket(index, { upTo: v })}
                className={`${moneyClass} flex-1`}
              />
            )}
            <Input
              aria-label={`Thuế suất bậc ${index + 1} (%)`}
              inputMode="decimal"
              value={bracket.percent}
              disabled={disabled}
              placeholder="%"
              onChange={(e) => setBracket(index, { percent: e.target.value.replace(',', '.').replace(/[^0-9.]/g, '') })}
              className="h-9 w-16 text-[14px]"
            />
            {!disabled && brackets.length > 1 ? (
              <button
                type="button"
                aria-label={`Bỏ bậc ${index + 1}`}
                onClick={() => onChange(brackets.filter((_, i) => i !== index))}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-red-600"
              >
                <Trash2 className="size-3.5" />
              </button>
            ) : null}
          </div>
        );
      })}
      {!disabled && brackets.length < 10 ? (
        <button
          type="button"
          onClick={() => onChange([...brackets.slice(0, -1), { upTo: '', percent: '' }, ...brackets.slice(-1)])}
          className="text-[12px] font-semibold text-blue-700 hover:underline"
        >
          + Thêm bậc
        </button>
      ) : null}
    </div>
  );
}

/** Khung phút đi muộn: (từ, đến] phút, mỗi khung có mức tiền theo lần. */
export function TiersInput({
  label,
  tiers,
  disabled,
  onChange,
}: {
  label: string;
  tiers: readonly TierDraft[];
  disabled: boolean;
  onChange: (tiers: TierDraft[]) => void;
}) {
  const setTier = (index: number, patch: Partial<TierDraft>) => onChange(tiers.map((t, i) => (i === index ? { ...t, ...patch } : t)));
  const minutes = (text: string) => text.replace(/[^0-9]/g, '');
  return (
    <div className="space-y-2" role="group" aria-label={label}>
      {tiers.map((tier, index) => (
        <div key={index} className="space-y-1 rounded-md border border-slate-200 bg-slate-50/60 p-2">
          <div className="flex items-center gap-1.5 text-[12px] font-normal text-slate-600">
            <span className="shrink-0">Muộn trên</span>
            <Input
              aria-label={`Khung ${index + 1}: muộn trên (phút)`}
              inputMode="numeric"
              value={tier.from}
              disabled={disabled}
              onChange={(e) => setTier(index, { from: minutes(e.target.value) })}
              className="h-8 w-14 text-[13px]"
            />
            <span className="shrink-0">đến</span>
            <Input
              aria-label={`Khung ${index + 1}: đến (phút)`}
              inputMode="numeric"
              value={tier.to}
              disabled={disabled}
              placeholder="∞"
              onChange={(e) => setTier(index, { to: minutes(e.target.value) })}
              className="h-8 w-14 text-[13px]"
            />
            <span className="shrink-0">phút</span>
            {!disabled && tiers.length > 1 ? (
              <button
                type="button"
                aria-label={`Bỏ khung ${index + 1}`}
                onClick={() => onChange(tiers.filter((_, i) => i !== index))}
                className="ml-auto rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-red-600"
              >
                <Trash2 className="size-3.5" />
              </button>
            ) : null}
          </div>
          <StepsInput
            label={`Khung ${index + 1}`}
            values={[...tier.amounts]}
            disabled={disabled}
            onChange={(amounts) => setTier(index, { amounts })}
          />
        </div>
      ))}
      {!disabled && tiers.length < 6 ? (
        <button
          type="button"
          onClick={() => {
            const last = tiers[tiers.length - 1];
            onChange([...tiers, { from: last?.to || '', to: '', amounts: [''] }]);
          }}
          className="text-[12px] font-semibold text-blue-700 hover:underline"
        >
          + Thêm khung phút
        </button>
      ) : null}
    </div>
  );
}

/** Mức tiền theo lần: lần 1, lần 2, …; từ lần cuối trở đi lấy mức cuối. */
export function StepsInput({
  label,
  values,
  disabled,
  onChange,
}: {
  label: string;
  values: string[];
  disabled: boolean;
  onChange: (values: string[]) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[12px] font-normal text-slate-500" role="group" aria-label={`${label}: mức theo lần`}>
      {values.map((amount, index) => (
        <span key={index} className="flex items-center gap-1">
          <span className="shrink-0">{index === values.length - 1 && values.length > 1 ? `Lần ${index + 1}+` : `Lần ${index + 1}`}</span>
          <VnNumberInput
            aria-label={`${label}: lần ${index + 1}`}
            value={amount}
            maxDecimals={0}
            disabled={disabled}
            placeholder="đ"
            onChange={(v) => onChange(values.map((x, i) => (i === index ? v : x)))}
            className={`${moneyClass} h-8 w-24 text-[13px]`}
          />
        </span>
      ))}
      {!disabled && values.length < 10 ? (
        <button
          type="button"
          aria-label={`${label}: thêm lần`}
          onClick={() => onChange([...values, ''])}
          className="rounded px-1.5 py-1 font-semibold text-blue-700 hover:bg-blue-50"
        >
          + lần
        </button>
      ) : null}
      {!disabled && values.length > 1 ? (
        <button
          type="button"
          aria-label={`${label}: bỏ lần cuối`}
          onClick={() => onChange(values.slice(0, -1))}
          className="rounded px-1.5 py-1 text-slate-400 hover:bg-slate-100 hover:text-red-600"
        >
          − lần
        </button>
      ) : null}
    </div>
  );
}

/** Form tạo khoản ngay tại chỗ: tên và loại. */
function InlineNewItem({
  onCreate,
  onCancel,
}: {
  onCreate: (name: string, category: HrmPayItemCategory) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [category, setCategory] = useState<HrmPayItemCategory>('ALLOWANCE');
  const [busy, setBusy] = useState(false);
  return (
    <div className="space-y-1.5 rounded-md border border-blue-200 bg-blue-50/50 p-2" role="group" aria-label="Tạo khoản mới">
      <Input
        aria-label="Tên khoản mới"
        autoFocus
        value={name}
        placeholder="Tên khoản, ví dụ Phụ cấp xăng xe"
        onChange={(e) => setName(e.target.value)}
        className="h-9 text-[14px]"
      />
      <SearchableSelect
        height={36}
        value={category}
        clearable={false}
        options={HRM_PAY_ITEM_CATEGORIES.map((c) => ({ value: c, label: HRM_PAY_ITEM_CATEGORY_LABELS[c] }))}
        onChange={(v) => setCategory((v || 'ALLOWANCE') as HrmPayItemCategory)}
      />
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="outline" className="h-8" onClick={onCancel} disabled={busy}>
          Huỷ
        </Button>
        <Button
          size="sm"
          className="h-8 bg-blue-600 text-white hover:bg-blue-700"
          disabled={busy || !name.trim()}
          onClick={() => {
            setBusy(true);
            void onCreate(name.trim(), category).finally(() => setBusy(false));
          }}
        >
          Tạo khoản
        </Button>
      </div>
    </div>
  );
}

/**
 * Bảng dòng của chính sách: Khoản, Cách tính, Thông số (đổi theo cách tính), Diễn giải.
 * Mỗi dòng là một thẻ để vừa màn hẹp; trên màn rộng các cột nằm ngang.
 */
export function PayLinesEditor({
  lines,
  items,
  readOnly = false,
  onChange,
  onCreateItem,
}: {
  lines: readonly LineDraft[];
  items: readonly HrmPayItem[];
  readOnly?: boolean;
  onChange: (lines: LineDraft[]) => void;
  /** Tạo khoản mới ngay tại chỗ; trả khoản đã tạo. */
  onCreateItem?: (name: string, category: HrmPayItemCategory) => Promise<HrmPayItem>;
}) {
  const [creatingFor, setCreatingFor] = useState('');
  const update = (key: string, patch: Partial<LineDraft>) =>
    onChange(lines.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  const itemOptions = (line: LineDraft) => [
    ...items
      .filter((i) => i.status === 'ACTIVE' || i.id === line.payItemId)
      .filter((i) => i.id === line.payItemId || !lines.some((l) => l.payItemId === i.id))
      .map((i) => ({ value: i.id, label: i.name, description: HRM_PAY_ITEM_CATEGORY_LABELS[i.category] })),
    ...(onCreateItem && !readOnly ? [{ value: NEW_ITEM, label: '+ Tạo khoản mới…' }] : []),
  ];
  const chooseItem = (line: LineDraft, id: string) => {
    if (id === NEW_ITEM) return setCreatingFor(line.key);
    const category = items.find((i) => i.id === id)?.category;
    const method = line.method && methodOptionsFor(category).some((o) => o.value === line.method) ? line.method : suggestedMethod(category);
    update(line.key, { payItemId: id, method, params: method === line.method ? line.params : defaultParams(method) });
  };

  return (
    <div className="space-y-2 @container" data-testid="pay-lines-editor">
      <div className="hidden grid-cols-[1.1fr_1.1fr_1.6fr_1.4fr_32px] gap-3 px-3 text-[12px] font-bold text-slate-500 @3xl:grid">
        <span>Khoản</span>
        <span>Cách tính</span>
        <span>Thông số</span>
        <span>Diễn giải</span>
        <span />
      </div>
      {lines.length === 0 ? (
        <p className="rounded-lg border border-dashed border-slate-300 p-4 text-center text-[13px] text-slate-500">
          Chưa có khoản nào. Bấm "Thêm khoản" để bắt đầu.
        </p>
      ) : null}
      {lines.map((line, index) => {
        const item = items.find((i) => i.id === line.payItemId);
        const fields = line.method ? PARAM_FIELDS[line.method] : [];
        return (
          <div
            key={line.key}
            data-testid="pay-line"
            className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-white p-3 @3xl:grid-cols-[1.1fr_1.1fr_1.6fr_1.4fr_32px]"
          >
            <div className="space-y-1">
              <span className="text-[12px] font-semibold text-slate-500 @3xl:hidden">Khoản</span>
              {creatingFor === line.key && onCreateItem ? (
                <InlineNewItem
                  onCancel={() => setCreatingFor('')}
                  onCreate={async (name, category) => {
                    const created = await onCreateItem(name, category);
                    setCreatingFor('');
                    const method = suggestedMethod(created.category);
                    update(line.key, { payItemId: created.id, method, params: defaultParams(method) });
                  }}
                />
              ) : (
                <SearchableSelect
                  height={36}
                  value={line.payItemId}
                  placeholder={`Chọn khoản (dòng ${index + 1})`}
                  clearable={false}
                  disabled={readOnly}
                  options={itemOptions(line)}
                  onChange={(v) => chooseItem(line, v)}
                />
              )}
            </div>
            <div className="space-y-1">
              <span className="text-[12px] font-semibold text-slate-500 @3xl:hidden">Cách tính</span>
              <SearchableSelect
                height={36}
                value={line.method}
                placeholder="Chọn cách tính"
                clearable={false}
                disabled={readOnly || !line.payItemId}
                options={methodOptionsFor(item?.category)}
                onChange={(v) => {
                  const method = v as HrmPayPolicyMethod;
                  update(line.key, { method, params: defaultParams(method) });
                }}
              />
            </div>
            <div className="space-y-2">
              {fields.length === 0 || fields.every((field) => field.kind === 'formula') ? (
                <span className="flex h-9 items-center text-[13px] text-slate-400">
                  {line.method === 'NONE' ? 'Bỏ khoản này cho đối tượng được áp dụng' : line.method === 'FORMULA' ? 'Nhập công thức bên dưới' : 'Không cần thông số'}
                </span>
              ) : null}
              {fields
                .filter((field) => field.kind !== 'formula')
                .filter((field) => fieldVisible(field, line.params))
                .map((field) => (
                  <label key={field.key} className="block space-y-1 text-[12px] font-semibold text-slate-600">
                    <span>
                      {field.label}
                      {field.optional ? <span className="font-normal text-slate-400"> (không bắt buộc)</span> : null}
                    </span>
                    <ParamInput
                      field={field}
                      line={line}
                      items={items}
                      disabled={readOnly}
                      onChange={(value) => update(line.key, { params: { ...line.params, [field.key]: value } })}
                    />
                    {field.hint ? <span className="block font-normal text-slate-400">{field.hint}</span> : null}
                  </label>
                ))}
            </div>
            <p className="text-[13px] leading-relaxed text-slate-700" data-testid="pay-line-explanation">
              <span className="block text-[12px] font-semibold text-slate-500 @3xl:hidden">Diễn giải</span>
              {explainDraft(line, items)}
            </p>
            <div className="flex justify-end @3xl:block">
              {!readOnly ? (
                <button
                  type="button"
                  aria-label={`Bỏ dòng ${item?.name ?? index + 1}`}
                  onClick={() => onChange(lines.filter((l) => l.key !== line.key))}
                  className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                >
                  <Trash2 className="size-4" />
                </button>
              ) : null}
            </div>
            {line.method === 'FORMULA' ? (
              <div className="@3xl:col-span-full">
                <PayFormulaEditor
                  value={typeof line.params['expression'] === 'string' ? line.params['expression'] : ''}
                  items={items}
                  selfItemId={line.payItemId}
                  disabled={readOnly}
                  onChange={(expression) => update(line.key, { params: { ...line.params, expression } })}
                />
              </div>
            ) : null}
          </div>
        );
      })}
      {!readOnly ? (
        <Button
          size="sm"
          variant="outline"
          className="h-9"
          onClick={() => onChange([...lines, { key: newLineKey(), payItemId: '', method: '', params: {} }])}
        >
          <Plus className="mr-1 size-4" /> Thêm khoản
        </Button>
      ) : null}
    </div>
  );
}

export const methodLabel = (method: HrmPayPolicyMethod) => HRM_PAY_POLICY_METHOD_LABELS[method];
