'use client';

import type { SalesOrderDetail } from '@enterprise-platform/contracts-crm';
import { useState } from 'react';
import { CrmDialog, Field } from '../components/crm-ui';
import { linePageSize } from '../components/pagination.model';
import { errorMessage, orderAction } from '../crm-api';
import { formatQuantity, orderCancelPlan, type CancelReturnRow } from '../fulfillment.model';
import { formatMoney } from '../sales.model';
import styles from '../sales.module.scss';
import { DataTable, FormSection, NUMERIC_COLUMN, type DataColumn } from '../ui';
import local from './fulfillment.module.scss';

const RETURN_COLUMNS: DataColumn<CancelReturnRow>[] = [
  { title: 'Đợt', dataIndex: 'deliveryCode', width: 140, render: (value: string) => <span className={styles.mono}>{value}</span> },
  {
    title: 'Chứng từ xuất',
    dataIndex: 'issueDocumentCode',
    width: 150,
    render: (value: string | null) => (value ? <span className={styles.mono}>{value}</span> : <span className={local.sub}>—</span>),
  },
  {
    title: 'Mặt hàng',
    dataIndex: 'materialName',
    width: 220,
    render: (_: unknown, row) => (
      <span className={local.stack}>
        {row.materialName}
        <span className={local.sub}>{row.materialCode}</span>
      </span>
    ),
  },
  {
    title: 'Số lượng',
    dataIndex: 'quantity',
    width: 110,
    ...NUMERIC_COLUMN,
    render: (_: unknown, row) => `${formatQuantity(row.quantity)} ${row.unit}`,
  },
  {
    title: 'Serial',
    key: 'serials',
    width: 200,
    sortValue: (row) => row.serials[0],
    render: (_: unknown, row) => (row.serials.length ? <span className={local.serials}>{row.serials.join(', ')}</span> : <span className={local.sub}>—</span>),
  },
];

/**
 * Huỷ đơn bán. Đơn chưa xuất gì: ghi lý do như cũ. Đơn đã có hàng xuất kho ("Huỷ đơn và yêu cầu nhập trả"): liệt kê
 * trước những gì sẽ xảy ra, tính tại chỗ từ chi tiết đơn: đợt Kế hoạch bị bỏ, yêu cầu xuất đang chờ bị huỷ ở Kho, phiếu
 * nhập trả nháp Kho sẽ lập (đợt, chứng từ xuất, mặt hàng, số lượng, serial), dịch vụ đã giao giữ công nợ, công nợ
 * được ghi bút đảo khi Kho ghi sổ và cảnh báo số đã thu. Gửi `confirmReturn` để API biết người dùng đã xác nhận.
 */
export function CancelOrderDialog({
  order,
  onClose,
  onDone,
}: {
  order: SalesOrderDetail;
  onClose: () => void;
  onDone: (next: SalesOrderDetail, message: string) => void;
}) {
  const plan = orderCancelPlan(order);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  async function submit() {
    if (!reason.trim()) return setReasonError('Vui lòng ghi lý do.');
    setSaving(true);
    setError(undefined);
    try {
      const next = await orderAction(order.id, 'cancel', {
        revision: order.revision,
        reason: reason.trim(),
        ...(plan.needsReturn ? { confirmReturn: true } : {}),
      });
      onDone(
        next,
        plan.needsReturn
          ? `Đã huỷ đơn và yêu cầu Kho nhập trả ${plan.returnDeliveries.length} đợt; thủ kho ghi sổ phiếu nhập trả trên màn Kho.`
          : 'Đã huỷ đơn; phần giữ còn lại được nhả.',
      );
    } catch (cause) {
      setError(errorMessage(cause, 'Không huỷ được đơn.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <CrmDialog
      open
      danger
      wide={plan.needsReturn}
      title={plan.needsReturn ? 'Huỷ đơn và yêu cầu nhập trả' : 'Huỷ đơn bán'}
      subtitle={`${order.code} · ${order.customerName}`}
      submitLabel={plan.needsReturn ? 'Huỷ đơn và yêu cầu nhập trả' : 'Huỷ đơn'}
      submitting={saving}
      dirty={Boolean(reason.trim())}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <section aria-label="Việc sẽ làm khi huỷ đơn">
        <ul className={local.issueSummary}>
          <li>Phần hàng đang giữ ở Kho của đơn được nhả lại.</li>
          {plan.dropped.length ? <li>Bỏ các đợt chưa yêu cầu xuất: {plan.dropped.join(', ')}.</li> : null}
          {plan.cancelledRequests.length ? (
            <li>
              Huỷ yêu cầu xuất đang chờ Kho:{' '}
              {plan.cancelledRequests.map((entry) => `${entry.deliveryCode}${entry.documentCode ? ` (${entry.documentCode})` : ''}`).join(', ')}. Nếu Kho
              đã ghi sổ, hệ thống tự tạo phiếu nhập trả.
            </li>
          ) : null}
          {plan.keptServices.length ? (
            <li>
              Dịch vụ đã giao giữ nguyên công nợ:{' '}
              {plan.keptServices.map((entry) => `${entry.materialName} ${formatQuantity(entry.quantity)} ${entry.unit}`).join(', ')}.
            </li>
          ) : null}
        </ul>
      </section>
      {plan.needsReturn ? (
        <FormSection title="Phiếu nhập trả sẽ tạo ở Kho" columns={1}>
          <p className={local.sub}>
            Kho lập phiếu nhập trả nháp cho từng đợt đã xuất, nhập lại đúng kho xuất với chất lượng Đạt; thủ kho sửa số lượng hoặc kho nhận (kho cách
            ly) rồi ghi sổ. Số đã giao chỉ giảm khi Kho ghi sổ.
          </p>
          <DataTable<CancelReturnRow>
            tableId="crm.order.cancel-returns"
            aria-label="Phiếu nhập trả sẽ tạo"
            rowKey="key"
            columns={RETURN_COLUMNS}
            rows={plan.returns}
            clientSort
            clientPageSize={linePageSize(plan.returns.length)}
            noun="dòng"
          />
          <ul className={local.issueSummary} aria-label="Ảnh hưởng công nợ">
            <li>
              Công nợ ghi bút đảo khoảng {formatMoney(plan.receivableReversal)} khi Kho ghi sổ đủ các phiếu nhập trả (theo giá trị gồm VAT của hàng đã
              giao).
            </li>
            {plan.collected > 0 ? (
              <li className={local.danger}>
                Đơn đã thu {formatMoney(plan.collected)}: huỷ đơn không tự hoàn tiền; xử lý khoản đã thu trên Công nợ.
              </li>
            ) : null}
            {plan.underContract ? (
              <li>Đơn thuộc hợp đồng: nếu hợp đồng có đợt thanh toán, khoản nợ theo đợt không tự đảo; điều chỉnh trên Công nợ.</li>
            ) : null}
          </ul>
        </FormSection>
      ) : null}
      <Field label="Lý do huỷ" required wide error={reasonError}>
        <textarea
          className={styles.textarea}
          rows={3}
          maxLength={2000}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            if (reasonError) setReasonError(undefined);
          }}
        />
      </Field>
    </CrmDialog>
  );
}
