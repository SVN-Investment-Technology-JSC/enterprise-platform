'use client';

/**
 * Khối "Cập nhật thông tin báo giá" ngay trên màn báo giá (thay hộp thoại cũ): ngày tính giá, vận chuyển, chiết khấu và
 * thuế tổng đơn, khoản phí, Ghi chú (in ở mục Ghi chú của báo giá), trường tuỳ biến. Thu gọn hoặc mở rộng bằng nút ở
 * tiêu đề; nhập trực tiếp, lưu chung với các thay đổi khác bằng nút Lưu. Báo giá không còn sửa được thì chỉ xem.
 */
import type { CustomFieldDefinition, QuoteAdjustmentMode, QuoteVersion } from '@enterprise-platform/contracts-crm';
import { VnNumberInput } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { Field } from '../components/crm-ui';
import { formatPercent } from '../pricing/pricing.model';
import { formatMoney } from '../sales.model';
import styles from '../sales.module.scss';
import { FormSection, InfoItem, InfoList } from '../ui';
import { SavedExtraFieldsEditor } from './quote-extra-fields';
import { CustomFieldsEditor, FeesEditor, OrderAmountField } from './quote-form-parts';
import { legacyCustomFields, type QuoteDetailsState } from './quote-form-edit.model';
import local from './quote-workspace.module.scss';

export const QUOTE_DETAILS_TITLE = 'Cập nhật thông tin báo giá';
/** Neo của ô chiết khấu tổng đơn (nút "Sửa % chiết khấu" cuộn tới đây). */
export const ORDER_DISCOUNT_ANCHOR = 'quote-order-discount';

export function QuoteDetailsBlock({
  open,
  onToggle,
  editable,
  value,
  onChange,
  fields,
  missing,
  modes,
  version,
}: {
  open: boolean;
  onToggle: () => void;
  editable: boolean;
  value: QuoteDetailsState;
  onChange: (next: QuoteDetailsState) => void;
  fields: readonly CustomFieldDefinition[];
  /** Tên trường tuỳ biến bắt buộc còn trống (sau khi bấm Lưu). */
  missing: readonly string[];
  /** Chế độ của mẫu đang chọn trên màn: chiết khấu, thuế tổng đơn chỉ nhập khi mẫu tính theo tổng đơn. */
  modes: { readonly discount: QuoteAdjustmentMode; readonly tax: QuoteAdjustmentMode };
  /** Bản đã lưu, để hiện khi chỉ xem. */
  version: QuoteVersion;
}) {
  const set = (patch: Partial<QuoteDetailsState>) => onChange({ ...value, ...patch });
  const filledFees = version.form.fees.length;
  const legacyNote = Boolean(version.note?.trim());
  const legacyFields = legacyCustomFields(fields, version.form.customFields);
  return (
    <section className={local.detailsBlock} aria-label={QUOTE_DETAILS_TITLE}>
      <button type="button" className={local.detailsToggle} aria-expanded={open} onClick={onToggle}>
        {open ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
        <span>{QUOTE_DETAILS_TITLE}</span>
        <span className={local.detailsSummary}>
          {open ? null : `Vận chuyển, chiết khấu và thuế tổng đơn, ${filledFees ? `${filledFees} khoản phí` : 'phí'}, nội dung in kèm`}
        </span>
      </button>
      {!open ? null : editable ? (
        <div className={local.detailsBody}>
          <FormSection title="Giá và vận chuyển">
            <Field label="Ngày tính giá" hint="Bỏ trống: tính theo hôm nay">
              <DatePickerInput value={value.priceDate || undefined} onChange={(next) => set({ priceDate: next })} height={38} placeholder="Hôm nay" aria-label="Ngày tính giá" />
            </Field>
            <Field label="Phí vận chuyển thu khách (VND)">
              <VnNumberInput className={styles.input} maxDecimals={0} value={value.shipping} onChange={(shipping) => set({ shipping })} />
            </Field>
            <Field label="Thuế suất vận chuyển (%)">
              <VnNumberInput className={styles.input} maxDecimals={2} value={value.shippingVat} onChange={(shippingVat) => set({ shippingVat })} />
            </Field>
            <Field label="Chi phí vận chuyển bên bán chịu (VND)" hint="Bỏ trống: bằng phí thu khách">
              <VnNumberInput className={styles.input} maxDecimals={0} value={value.shippingCost} onChange={(shippingCost) => set({ shippingCost })} />
            </Field>
          </FormSection>
          <FormSection title="Chiết khấu và thuế tổng đơn" hint="Nhập theo phần trăm hoặc số tiền; nhập một ô thì ô kia khoá." columns={1}>
            <div id={ORDER_DISCOUNT_ANCHOR}>
              <OrderAmountField
                label="Chiết khấu"
                value={value.discount}
                allowed={modes.discount === 'ORDER'}
                lineHint="mẫu báo giá này tính chiết khấu theo dòng."
                onChange={(discount) => set({ discount })}
              />
            </div>
            <OrderAmountField
              label="Thuế"
              value={value.tax}
              allowed={modes.tax === 'ORDER'}
              lineHint="mẫu báo giá này tính thuế theo dòng."
              onChange={(tax) => set({ tax })}
            />
          </FormSection>
          <FormSection title="Phí trên cả hợp đồng" columns={1}>
            <FeesEditor rows={value.fees} onChange={(fees) => set({ fees })} />
          </FormSection>
          <FormSection title="Nội dung in kèm" columns={1}>
            {/* Ghi chú và trường cấu hình sẵn không còn là ô mặc định: chỉ hiện (để xem, sửa, xoá) khi báo giá này đã có giá trị cũ. */}
            {legacyNote ? (
              <Field label="Ghi chú" wide hint="Giá trị cũ của báo giá này; xoá hết chữ để bỏ khỏi bản in">
                <textarea className={styles.textarea} rows={2} maxLength={4000} value={value.note} onChange={(event) => set({ note: event.target.value })} />
              </Field>
            ) : null}
            {legacyFields.length ? <CustomFieldsEditor definitions={legacyFields} texts={value.custom} missing={[...missing]} onChange={(custom) => set({ custom })} /> : null}
            <SavedExtraFieldsEditor rows={value.extra} onChange={(extra) => set({ extra })} />
          </FormSection>
        </div>
      ) : (
        <div className={local.detailsBody}>
          <InfoList columns={2}>
            <InfoItem label="Ngày tính giá">{version.priceDate ? version.priceDate.split('-').reverse().join('/') : 'Theo ngày lập'}</InfoItem>
            <InfoItem label="Phí vận chuyển">
              {version.shipping.amount ? `${formatMoney(version.shipping.amount)} (VAT ${formatPercent(version.shipping.vatRate)})` : 'Không có'}
            </InfoItem>
            {version.form.fees.map((fee, index) => (
              <InfoItem key={`${fee.feeType}-${index}`} label={fee.feeType || `Khoản phí ${index + 1}`}>
                {formatMoney(fee.amount)}
              </InfoItem>
            ))}
            {legacyNote ? (
              <InfoItem label="Ghi chú" wide>
                <span className={local.preWrap}>{version.note}</span>
              </InfoItem>
            ) : null}
            {legacyFields.map((field) => (
              <InfoItem key={field.id} label={field.name}>
                {version.form.customFields[field.id] === undefined ? null : <span className={local.preWrap}>{String(version.form.customFields[field.id])}</span>}
              </InfoItem>
            ))}
            {version.form.extraFields.map((field) => (
              <InfoItem key={field.id} label={field.label}>
                {field.value === '' ? null : <span className={local.preWrap}>{String(field.value)}</span>}
              </InfoItem>
            ))}
          </InfoList>
        </div>
      )}
    </section>
  );
}
