'use client';

import {
  QUOTE_ADJUSTMENT_MODE_LABELS,
  QUOTE_LINK_TARGET_LABELS,
  QUOTE_LINK_TARGET_TYPES,
  type CustomFieldDefinition,
  type QuoteFollower,
  type QuoteLink,
  type QuoteLinkTargetType,
  type QuoteTemplate,
  type QuoteType,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, VnNumberInput, toast, type SearchableSelectOption } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Link2, Plus, Trash2, UserMinus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Field } from '../components/crm-ui';
import { ConfirmDecision } from '../ui/confirm-decision';
import {
  addQuoteFollower,
  addQuoteLink,
  errorMessage,
  generateQuoteCode,
  listContracts,
  listCustomers,
  listOpportunities,
  listOrders,
  listQuoteCustomFields,
  listQuoteFollowers,
  listQuoteLinks,
  listQuoteTemplates,
  listQuoteTypes,
  listQuotes,
  removeQuoteFollower,
  removeQuoteLink,
} from '../crm-api';
import { useCrm } from '../crm-context';
import styles from '../sales.module.scss';
import { EmptyState, IconAction, PersonById, PersonSelect } from '../ui';
import local from './quote-workspace.module.scss';
import {
  activeFields,
  hasLink,
  lockedOrderField,
  newFeeRow,
  quoteFormErrorMessage,
  setOrderAmountField,
  type CustomFieldTexts,
  type FeeRow,
  type OrderAmountText,
} from './quote-form-edit.model';

/** Mẫu, loại và định nghĩa trường tuỳ biến đang dùng. Tải lỗi thì để rỗng: báo giá cũ vẫn lập, sửa được. */
export function useQuoteFormLookups() {
  const [templates, setTemplates] = useState<readonly QuoteTemplate[]>([]);
  const [types, setTypes] = useState<readonly QuoteType[]>([]);
  const [fields, setFields] = useState<readonly CustomFieldDefinition[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let active = true;
    void Promise.all([
      listQuoteTemplates().catch(() => []),
      listQuoteTypes().catch(() => []),
      listQuoteCustomFields().catch(() => []),
    ]).then(([nextTemplates, nextTypes, nextFields]) => {
      if (!active) return;
      setTemplates(nextTemplates);
      setTypes(nextTypes);
      setFields(nextFields);
      setLoaded(true);
    });
    return () => {
      active = false;
    };
  }, []);
  return { templates, types, fields, loaded };
}

/** Tên báo giá, mã, ngày, hiệu lực, mẫu, loại. */
export interface GeneralState {
  readonly code: string;
  readonly name: string;
  readonly quoteDate: string;
  readonly validUntil: string;
  readonly templateId: string;
  readonly typeId: string;
}

export function GeneralFields({
  value,
  onChange,
  templates,
  types,
  codeEditable,
  generateCode,
  nameError,
  showTemplate = true,
  before,
}: {
  value: GeneralState;
  onChange: (next: GeneralState) => void;
  templates: readonly QuoteTemplate[];
  types: readonly QuoteType[];
  /** Chỉ khi báo giá còn Nháp (hoặc đang lập mới). */
  codeEditable: boolean;
  /** Đang lập mới: mã để trống thì hệ thống sinh, nút "Sinh lại" điền mã kế tiếp để xem. */
  generateCode: boolean;
  nameError?: string;
  /** `false` ở màn báo giá 2 cột: ô chọn mẫu nằm ở đầu khung xem trước (`TemplatePicker`), cạnh nút Xuất. */
  showTemplate?: boolean;
  /** Ô đặt đầu lưới (ví dụ Bảng giá ở màn báo giá). */
  before?: ReactNode;
}) {
  const [generating, setGenerating] = useState(false);
  // Giá trị mới nhất: "Sinh lại" chờ API, trong lúc đó người dùng có thể gõ ô khác; ghép mã vào giá trị cũ lúc bấm sẽ làm
  // mất phần vừa gõ.
  const latest = useRef(value);
  latest.current = value;
  const set = (patch: Partial<GeneralState>) => onChange({ ...latest.current, ...patch });

  async function regenerate() {
    setGenerating(true);
    try {
      const { code } = await generateQuoteCode();
      set({ code });
    } catch (cause) {
      toast.error(quoteFormErrorMessage(cause, 'Không sinh được mã báo giá.'));
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className={styles.fieldGrid}>
      {before}
      <Field
        label="Mã báo giá"
        help={generateCode ? 'Bỏ trống: tự sinh khi lập' : 'Chỉ sửa được khi báo giá còn Nháp.'}
      >
        <span className={local.inputWithButton}>
          <input
            className={styles.input}
            value={value.code}
            maxLength={64}
            disabled={!codeEditable}
            aria-label="Mã báo giá"
            onChange={(event) => set({ code: event.target.value })}
          />
          {codeEditable ? (
            <button type="button" className={styles.buttonGhost} disabled={generating} onClick={() => void regenerate()}>
              Sinh lại
            </button>
          ) : null}
        </span>
      </Field>
      <Field label="Tên báo giá" required error={nameError}>
        <input
          className={styles.input}
          value={value.name}
          maxLength={200}
          aria-invalid={nameError ? true : undefined}
          onChange={(event) => set({ name: event.target.value })}
        />
      </Field>
      <Field label="Ngày báo giá">
        <DatePickerInput value={value.quoteDate || undefined} onChange={(next) => set({ quoteDate: next })} height={38} aria-label="Ngày báo giá" />
      </Field>
      <Field label="Hiệu lực đến" help="Bỏ trống: 30 ngày kể từ hôm nay">
        <DatePickerInput value={value.validUntil || undefined} onChange={(next) => set({ validUntil: next })} height={38} aria-label="Hiệu lực đến" />
      </Field>
      {showTemplate ? (
        <Field label="Mẫu báo giá">
          <SearchableSelect
            options={templateOptions(templates)}
            height={38}
            value={value.templateId}
            placeholder="Mẫu mặc định"
            clearable={false}
            onChange={(next) => set({ templateId: next })}
          />
        </Field>
      ) : null}
      <Field label="Loại báo giá">
        <SearchableSelect
          options={types.map((item) => ({ value: item.id, label: item.name }))}
          height={38}
          value={value.typeId}
          placeholder="Loại mặc định"
          clearable={false}
          onChange={(next) => set({ typeId: next })}
        />
      </Field>
    </div>
  );
}

const modeText = (template: QuoteTemplate) =>
  `Chiết khấu ${QUOTE_ADJUSTMENT_MODE_LABELS[template.discountMode].toLowerCase()}, thuế ${QUOTE_ADJUSTMENT_MODE_LABELS[template.taxMode].toLowerCase()}`;

const templateOptions = (templates: readonly QuoteTemplate[]): SearchableSelectOption[] =>
  templates.map((item) => ({ value: item.id, label: item.name, description: modeText(item) }));

/**
 * Ô chọn mẫu ở đầu khung xem trước màn báo giá 2 cột (cạnh nút Xuất): đổi mẫu là khung xem trước đổi ngay, chưa cần Lưu.
 */
export function TemplatePicker({
  templates,
  value,
  onChange,
  className,
}: {
  templates: readonly QuoteTemplate[];
  value: string;
  onChange: (templateId: string) => void;
  className?: string;
}) {
  return (
    <label className={className}>
      <span>Mẫu</span>
      <SearchableSelect
        name="templateId"
        options={templateOptions(templates)}
        value={value}
        placeholder="Mẫu mặc định"
        clearable={false}
        height={34}
        onChange={onChange}
      />
    </label>
  );
}

/** Chiết khấu hoặc thuế tổng đơn: % HOẶC số tiền; mẫu theo dòng thì khoá và giải thích. */
export function OrderAmountField({
  label,
  value,
  allowed,
  lineHint,
  onChange,
}: {
  label: string;
  value: OrderAmountText;
  allowed: boolean;
  lineHint: string;
  onChange: (next: OrderAmountText) => void;
}) {
  if (!allowed) {
    return (
      <div className={local.lockedField} data-testid={`order-${label}-locked`}>
        <strong>{label} tổng đơn:</strong> {lineHint}
      </div>
    );
  }
  const locked = lockedOrderField(value);
  return (
    <div className={styles.fieldGrid}>
      <Field label={`${label} tổng đơn (%)`} hint={locked === 'percent' ? 'Đang nhập theo số tiền' : undefined}>
        <VnNumberInput
          className={styles.input}
          maxDecimals={2}
          value={value.percent}
          disabled={locked === 'percent'}
          aria-label={`${label} tổng đơn theo phần trăm`}
          onChange={(text) => onChange(setOrderAmountField(value, 'percent', text))}
        />
      </Field>
      <Field label={`${label} tổng đơn (VND)`} hint={locked === 'amount' ? 'Đang nhập theo phần trăm' : undefined}>
        <VnNumberInput
          className={styles.input}
          maxDecimals={0}
          value={value.amount}
          disabled={locked === 'amount'}
          aria-label={`${label} tổng đơn theo số tiền`}
          onChange={(text) => onChange(setOrderAmountField(value, 'amount', text))}
        />
      </Field>
    </div>
  );
}

/** Phí trên cả hợp đồng: nhiều khoản, thêm, sửa, xoá. */
export function FeesEditor({ rows, onChange }: { rows: readonly FeeRow[]; onChange: (next: FeeRow[]) => void }) {
  const patch = (key: string, change: Partial<FeeRow>) => onChange(rows.map((row) => (row.key === key ? { ...row, ...change } : row)));
  return (
    <div className={local.fees}>
      {rows.length ? (
        <div className={local.feeHead} aria-hidden="true">
          <span>Loại phí</span>
          <span>Số tiền (VND)</span>
          <span />
        </div>
      ) : (
        <p className={local.hint}>Chưa có khoản phí nào.</p>
      )}
      {rows.map((row, index) => (
        <div key={row.key} className={local.feeRow}>
          <input
            className={styles.input}
            value={row.feeType}
            maxLength={200}
            placeholder="Loại phí"
            aria-label={`Loại phí ${index + 1}`}
            onChange={(event) => patch(row.key, { feeType: event.target.value })}
          />
          <VnNumberInput
            className={styles.input}
            maxDecimals={0}
            value={row.amount}
            aria-label={`Số tiền phí ${index + 1}`}
            onChange={(amount) => patch(row.key, { amount })}
          />
          <IconAction
            label={`Xoá khoản phí ${index + 1}`}
            icon={<Trash2 size={15} />}
            danger
            onClick={() => onChange(rows.filter((item) => item.key !== row.key))}
          />
        </div>
      ))}
      <div>
        <button type="button" className={styles.buttonGhost} onClick={() => onChange([...rows, newFeeRow()])}>
          <Plus size={14} /> Thêm khoản phí
        </button>
      </div>
    </div>
  );
}

/** Trường đã định nghĩa sẵn từ trước (dữ liệu cũ) vẽ theo định nghĩa; trường bắt buộc đánh dấu *. */
export function CustomFieldsEditor({
  definitions,
  texts,
  missing,
  onChange,
}: {
  definitions: readonly CustomFieldDefinition[];
  texts: CustomFieldTexts;
  /** Tên trường bắt buộc còn thiếu (sau khi bấm lưu). */
  missing: readonly string[];
  onChange: (next: CustomFieldTexts) => void;
}) {
  const fields = activeFields(definitions);
  // Công ty không còn tạo định nghĩa trường sẵn (thêm trường ngay trong báo giá); định nghĩa đã có thì vẫn hiện ở đây.
  if (!fields.length) return null;
  const set = (id: string, text: string) => onChange({ ...texts, [id]: text });
  return (
    <div className={styles.fieldGrid}>
      {fields.map((field) => {
        const text = texts[field.id] ?? '';
        const error = missing.includes(field.name) ? 'Trường bắt buộc.' : undefined;
        return (
          <Field key={field.id} label={field.name} required={field.required} error={error} wide={field.fieldType === 'TEXT'}>
            {field.fieldType === 'TEXT' ? (
              <textarea
                className={styles.textarea}
                rows={3}
                value={text}
                maxLength={1000}
                aria-label={field.name}
                aria-invalid={error ? true : undefined}
                onChange={(event) => set(field.id, event.target.value)}
              />
            ) : field.fieldType === 'SELECT' ? (
              <SearchableSelect
                height={38}
                options={field.options.map((option) => ({ value: option, label: option }))}
                value={text}
                placeholder="Chọn giá trị"
                clearable={!field.required}
                onChange={(next) => set(field.id, next)}
              />
            ) : field.fieldType === 'DATE' ? (
              <DatePickerInput value={text || undefined} onChange={(next) => set(field.id, next)} height={38} aria-label={field.name} />
            ) : field.fieldType === 'NUMBER' ? (
              <VnNumberInput
                className={styles.input}
                maxDecimals={4}
                allowNegative
                value={text}
                maxLength={30}
                aria-label={field.name}
                aria-invalid={error ? true : undefined}
                onChange={(next) => set(field.id, next)}
              />
            ) : (
              <input
                className={styles.input}
                value={text}
                maxLength={30}
                aria-label={field.name}
                aria-invalid={error ? true : undefined}
                onChange={(event) => set(field.id, event.target.value)}
              />
            )}
          </Field>
        );
      })}
    </div>
  );
}

/** Người theo dõi: thêm, bỏ ngay (mỗi thao tác là một lần gọi API). */
export function FollowersPanel({ quoteId, editable }: { quoteId: string; editable: boolean }) {
  const { people, currentUserId } = useCrm();
  const [followers, setFollowers] = useState<readonly QuoteFollower[]>([]);
  const [picked, setPicked] = useState('');
  const [error, setError] = useState<string>();

  const reload = useCallback(
    () =>
      listQuoteFollowers(quoteId)
        .then((rows) => {
          setFollowers(rows);
          setError(undefined);
        })
        .catch((cause) => setError(errorMessage(cause, 'Không tải được người theo dõi.'))),
    [quoteId],
  );
  useEffect(() => {
    void reload();
  }, [reload]);

  const taken = new Set(followers.map((item) => item.userId));
  /** Người vừa chọn, chờ người dùng đồng ý mới thêm. */
  const [adding, setAdding] = useState<string>();
  async function add(userId: string) {
    if (!userId) return;
    try {
      await addQuoteFollower(quoteId, userId);
      setPicked('');
      await reload();
    } catch (cause) {
      toast.error(quoteFormErrorMessage(cause, 'Không thêm được người theo dõi.'));
    }
  }
  async function remove(userId: string) {
    try {
      await removeQuoteFollower(quoteId, userId);
      await reload();
    } catch (cause) {
      toast.error(quoteFormErrorMessage(cause, 'Không bỏ được người theo dõi.'));
    }
  }

  return (
    <div className={local.stack}>
      {error ? <p className={styles.alert}>{error}</p> : null}
      {followers.length ? (
        <ul className={local.itemList}>
          {followers.map((item) => (
            <li key={item.userId} className={local.item}>
              <PersonById people={people} userId={item.userId} />
              {editable ? (
                <IconAction
                  label="Bỏ theo dõi"
                  icon={<UserMinus size={15} />}
                  danger
                  confirm={{ title: 'Bỏ người theo dõi này?', okText: 'Đồng ý bỏ', onConfirm: () => remove(item.userId) }}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState compact title="Chưa có người theo dõi" />
      )}
      {editable ? (
        <PersonSelect
          height={38}
          people={people.filter((person) => !taken.has(person.userId))}
          currentUserId={currentUserId}
          value={picked}
          placeholder="Thêm người theo dõi"
          aria-label="Thêm người theo dõi"
          onChange={(next) => {
            setPicked(next);
            if (next) setAdding(next);
          }}
        />
      ) : null}
      {adding ? (
        <ConfirmDecision
          title="Thêm người theo dõi?"
          confirmLabel="Đồng ý thêm"
          onClose={() => {
            setAdding(undefined);
            setPicked('');
          }}
          onConfirm={() => add(adding)}
        >
          <p className={styles.muted}>{people.find((person) => person.userId === adding)?.displayName ?? 'Người được chọn'} sẽ theo dõi báo giá này.</p>
        </ConfirmDecision>
      ) : null}
    </div>
  );
}

const targetOptions = QUOTE_LINK_TARGET_TYPES.map((type) => ({ value: type, label: QUOTE_LINK_TARGET_LABELS[type] }));

async function loadTargets(type: QuoteLinkTargetType): Promise<SearchableSelectOption[]> {
  switch (type) {
    case 'CUSTOMER':
      return (await listCustomers({ limit: 100 })).items.map((item) => ({ value: item.id, label: item.name, badge: item.code }));
    case 'OPPORTUNITY':
      return (await listOpportunities({ limit: 100 })).items.map((item) => ({ value: item.id, label: item.name, description: item.customerName }));
    case 'CONTRACT':
      return (await listContracts({ limit: 100 })).items.map((item) => ({ value: item.id, label: item.title, badge: item.code, description: item.customerName }));
    case 'SALES_ORDER':
      return (await listOrders({ limit: 100 })).items.map((item) => ({ value: item.id, label: item.code, description: item.customerName }));
    case 'QUOTE':
      return (await listQuotes({ limit: 100 })).items.map((item) => ({ value: item.id, label: item.quoteName || item.code, badge: item.code, description: item.customerName }));
  }
}

/** Đối tượng liên quan: chọn loại rồi chọn đối tượng; thêm, xoá ngay. */
export function LinksPanel({ quoteId, editable }: { quoteId: string; editable: boolean }) {
  const [links, setLinks] = useState<readonly QuoteLink[]>([]);
  const [type, setType] = useState<QuoteLinkTargetType>();
  const [options, setOptions] = useState<readonly SearchableSelectOption[]>([]);
  const [target, setTarget] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  const reload = useCallback(
    () =>
      listQuoteLinks(quoteId)
        .then((rows) => {
          setLinks(rows);
          setError(undefined);
        })
        .catch((cause) => setError(errorMessage(cause, 'Không tải được đối tượng liên quan.'))),
    [quoteId],
  );
  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (!type) return;
    let active = true;
    setLoading(true);
    setTarget('');
    loadTargets(type)
      .then((rows) => active && setOptions(rows))
      .catch(() => active && setOptions([]))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [type]);

  async function add() {
    if (!type || !target) return;
    if (hasLink(links, type, target)) {
      toast.error('Đối tượng này đã được liên kết.');
      return;
    }
    try {
      await addQuoteLink(quoteId, { targetType: type, targetId: target });
      setTarget('');
      await reload();
    } catch (cause) {
      toast.error(quoteFormErrorMessage(cause, 'Không thêm được đối tượng liên quan.'));
    }
  }

  return (
    <div className={local.stack}>
      {error ? <p className={styles.alert}>{error}</p> : null}
      {links.length ? (
        <ul className={local.itemList}>
          {links.map((link) => (
            <li key={link.id} className={local.item}>
              <span className={local.itemMain}>
                <Link2 size={15} aria-hidden="true" className={local.itemIcon} />
                <span>
                  <span className={local.itemTitle}>{link.targetLabel}</span>
                  <span className={local.itemSub}>{QUOTE_LINK_TARGET_LABELS[link.targetType]}</span>
                </span>
              </span>
              {editable ? (
                <IconAction
                  label="Bỏ liên kết"
                  icon={<Trash2 size={15} />}
                  danger
                  confirm={{
                    title: 'Bỏ liên kết này?',
                    okText: 'Bỏ',
                    onConfirm: () =>
                      removeQuoteLink(quoteId, link.id)
                        .then(() => reload())
                        .then(() => undefined)
                        .catch((cause) => {
                          toast.error(quoteFormErrorMessage(cause, 'Không bỏ được liên kết.'));
                        }),
                  }}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState compact title="Chưa liên kết với đối tượng nào" />
      )}
      {editable ? (
        <div className={local.linkForm}>
          <Field label="Loại đối tượng">
            <SearchableSelect height={38} options={targetOptions} value={type ?? ''} placeholder="Chọn loại" onChange={(next) => setType((next || undefined) as QuoteLinkTargetType | undefined)} />
          </Field>
          <Field label="Đối tượng">
            <SearchableSelect
              options={[...options]}
              height={38}
              value={target}
              placeholder={loading ? 'Đang tải…' : 'Tìm và chọn đối tượng'}
              disabled={!type}
              onChange={setTarget}
            />
          </Field>
          <button type="button" className={styles.buttonGhost} disabled={!type || !target} onClick={() => void add()}>
            <Plus size={14} /> Thêm liên kết
          </button>
        </div>
      ) : null}
    </div>
  );
}
