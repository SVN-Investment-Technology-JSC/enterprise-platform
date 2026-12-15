'use client';

import { isQuoteFreeLine, type QuoteVersion } from '@enterprise-platform/contracts-crm';
import { formatPercent } from '../pricing/pricing.model';
import { formatMoney } from '../sales.model';
import { countMissingCostLines } from './quote.model';
import local from './quote-workspace.module.scss';

/**
 * Tổng tiền dưới bảng dòng hàng: tiền hàng, chiết khấu, vận chuyển, chiết khấu và thuế tổng đơn, phí, VAT, tổng cộng.
 * Giá vốn, lợi nhuận chỉ hiện với người được xem giá vốn (`costHidden` rỗng) và không bao giờ vào khung xem trước.
 */
export function QuoteTotals({ version }: { version: QuoteVersion }) {
  const { totals, form } = version;
  const missingCost = countMissingCostLines(version.lines);
  const freeLines = version.lines.filter(isQuoteFreeLine).length;
  const row = (label: string, value: number, key = label) => (
    <div key={key} className={local.totalsRow}>
      <dt>{label}</dt>
      <dd>{formatMoney(value)}</dd>
    </div>
  );
  return (
    <div className={local.totalsBox}>
      <dl className={local.totals} aria-label="Tổng tiền báo giá">
        {row('Tiền hàng theo giá gốc', totals.grossAmount)}
        {row(`Chiết khấu (${formatPercent(totals.discountPercent)})`, totals.discountAmount, 'discount')}
        {row('Tiền hàng sau chiết khấu', totals.netAmount)}
        {totals.shippingAmount ? row(`Phí vận chuyển (VAT ${formatPercent(version.shipping.vatRate)})`, totals.shippingAmount, 'shipping') : null}
        {form.discountMode === 'ORDER' && form.orderDiscount.inputKind
          ? row(`Chiết khấu tổng đơn (${formatPercent(form.orderDiscount.percent)})`, form.orderDiscount.amount, 'order-discount')
          : null}
        {form.taxMode === 'ORDER' && form.orderTax.inputKind ? row(`Thuế tổng đơn (${formatPercent(form.orderTax.percent)})`, form.orderTax.amount, 'order-tax') : null}
        {form.fees.map((fee, index) => row(`Phí: ${fee.feeType || 'Khoản phí'}`, fee.amount, `fee-${index}`))}
        {row('Tiền thuế VAT', totals.vatAmount)}
        <div className={`${local.totalsRow} ${local.totalsGrand}`}>
          <dt>Tổng cộng</dt>
          <dd>{formatMoney(totals.totalAmount)}</dd>
        </div>
      </dl>
      {version.costHidden ? null : (
        <dl className={`${local.totals} ${local.totalsCost}`} aria-label="Giá vốn và lợi nhuận ước tính">
          {row('Giá vốn ước tính (gồm vận chuyển bên bán chịu)', totals.estCost)}
          <div className={local.totalsRow}>
            <dt>Lợi nhuận ước tính</dt>
            {missingCost ? (
              <dd className={local.costWarning}>Chưa đủ giá vốn để tính biên</dd>
            ) : (
              <dd className={totals.profit < 0 ? local.danger : undefined}>
                {formatMoney(totals.profit)}
                {totals.marginPercent === null ? '' : ` (biên ${formatPercent(totals.marginPercent)})`}
              </dd>
            )}
          </div>
          {missingCost ? (
            <p role="status" className={local.costWarning}>
              {missingCost} dòng hàng chưa có giá vốn trong Kho nên chưa tính được biên. Vẫn gửi được báo giá.
            </p>
          ) : null}
          {freeLines ? (
            <p role="note" className={local.hint}>
              {freeLines} dòng tự do không có giá vốn nên không tính vào lợi nhuận và biên.
            </p>
          ) : null}
        </dl>
      )}
    </div>
  );
}
