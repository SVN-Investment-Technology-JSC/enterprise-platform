'use client';

import type { PriceListSummary } from '@enterprise-platform/contracts-crm';
import { Field } from '../components/crm-ui';
import { NO_PRICE_LISTS_TEXT, PICK_PRICE_LIST_FIRST, PriceListSelect, priceListOptions, type ChosenPriceList } from '../pricing/price-list-select';

/**
 * Ô "Bảng giá" (bắt buộc) của màn lập và sửa báo giá. Câu dưới ô: chưa có bảng giá nào chọn được thì nhờ quản trị CRM,
 * chưa chọn thì nhắc chọn trước khi thêm dòng; lỗi lưu (ví dụ mặt hàng chưa có giá) hiện ngay dưới ô.
 */
export function QuotePriceListField({
  lists,
  loaded,
  date,
  value,
  current,
  disabled,
  error,
  onChange,
}: {
  lists: readonly PriceListSummary[];
  loaded: boolean;
  /** Ngày tính giá `YYYY-MM-DD` để lọc bảng còn hiệu lực. */
  date: string;
  value: string;
  current?: ChosenPriceList | null;
  disabled?: boolean;
  error?: string;
  onChange: (priceListId: string) => void;
}) {
  const hint = loaded && !priceListOptions(lists, date, current).length ? NO_PRICE_LISTS_TEXT : value ? undefined : PICK_PRICE_LIST_FIRST;
  return (
    <Field label="Bảng giá" required error={error} hint={hint}>
      <PriceListSelect lists={lists} date={date} value={value} current={current} disabled={disabled} height={38} onChange={onChange} />
    </Field>
  );
}
