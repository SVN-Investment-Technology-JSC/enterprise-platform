'use client';

import { ExternalLink } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { StatusPill } from '../components/crm-ui';
import { formatMoney } from '../sales.model';
import styles from '../sales.module.scss';
import local from '../orders/fulfillment.module.scss';
import {
  DataTable,
  EmptyState,
  ErrorState,
  FormDialog,
  FormSection,
  InfoItem,
  InfoList,
  LoadingState,
  MoneyCell,
  NUMERIC_COLUMN,
  NumberCell,
  TextCell,
  formatDisplayDate,
  type DataColumn,
} from '../ui';
import {
  FINANCE_VOUCHER_STATE_LABELS,
  FINANCE_VOUCHER_STATE_TONE,
  financeVoucherDecisions,
  financeVoucherDeepLink,
  financeVoucherRequester,
  financeVoucherState,
  loadFinanceVoucher,
  type FinanceVoucherLineLite,
  type FinanceVoucherLoad,
} from './finance-voucher';

type LineRow = FinanceVoucherLineLite & { readonly key: string };

const LINE_COLUMNS: DataColumn<LineRow>[] = [
  { title: 'STT', dataIndex: 'lineNo', width: 64, ...NUMERIC_COLUMN, render: (value: number | undefined) => <NumberCell value={value ?? null} /> },
  { title: 'Diễn giải', dataIndex: 'description', width: 280, render: (value: string) => <TextCell value={value} /> },
  { title: 'Số lượng', dataIndex: 'quantity', width: 100, ...NUMERIC_COLUMN, render: (value: number) => <NumberCell value={value} /> },
  { title: 'Đơn giá', dataIndex: 'unitAmount', width: 140, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
  { title: 'Thành tiền', dataIndex: 'total', width: 140, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
];

/**
 * Xem nhanh phiếu thu Tài chính của một lần thu, ngay trong Bán hàng (chỉ xem; bấm nền hoặc Esc là đóng). Dữ liệu lấy thẳng
 * từ API Tài chính bằng phiên của người dùng nên Tài chính tự kiểm quyền: 403, 404 hiện câu dễ hiểu. "Mở trong Tài chính"
 * mở trang phiếu đầy đủ ở tab mới.
 */
export function FinanceVoucherDialog({ voucherId, voucherCode, onClose }: { voucherId: string; voucherCode: string | null; onClose: () => void }) {
  const [result, setResult] = useState<FinanceVoucherLoad>();

  const load = useCallback(() => {
    setResult(undefined);
    let active = true;
    void loadFinanceVoucher(voucherId).then((next) => {
      if (active) setResult(next);
    });
    return () => {
      active = false;
    };
  }, [voucherId]);
  useEffect(() => load(), [load]);

  const voucher = result?.ok ? result.voucher : undefined;
  const state = voucher ? financeVoucherState(voucher) : undefined;
  const code = voucher?.code ?? voucherCode;
  const blocked = result && !result.ok && result.reason !== 'error';
  const decisions = voucher && state ? financeVoucherDecisions(voucher, state) : [];
  const returnReason = state === 'RETURNED' ? decisions.find((decision) => decision.note)?.note : undefined;

  return (
    <FormDialog
      readOnly
      size="lg"
      title={code ? `Phiếu thu ${code}` : 'Phiếu thu'}
      subtitle={state ? `Tài chính · ${FINANCE_VOUCHER_STATE_LABELS[state]}` : 'Tài chính'}
      footerStart={
        blocked ? undefined : (
          <a
            className={styles.buttonPrimary}
            href={financeVoucherDeepLink(voucherId, voucher?.kind)}
            target="_blank"
            rel="noreferrer"
          >
            <ExternalLink size={14} aria-hidden /> Mở trong Tài chính
          </a>
        )
      }
      onClose={onClose}
    >
      {!result ? (
        <LoadingState lines={5} label="Đang tải phiếu thu" />
      ) : !result.ok ? (
        result.reason === 'error' ? (
          <ErrorState message={result.message} onRetry={load} />
        ) : (
          <EmptyState
            title={result.message}
            description={
              result.reason === 'forbidden'
                ? 'Tài chính không cho tài khoản này xem phiếu. Tiến độ ghi sổ vẫn xem được ở lần thu.'
                : 'Phiếu thu không còn trong Tài chính. Xem lý do và tiến độ ở lần thu.'
            }
          />
        )
      ) : voucher && state ? (
        <>
          <InfoList columns={2}>
            <InfoItem label="Số phiếu">
              <span className={styles.mono}>{voucher.code}</span>
            </InfoItem>
            <InfoItem label="Trạng thái">
              <StatusPill tone={FINANCE_VOUCHER_STATE_TONE[state]}>{FINANCE_VOUCHER_STATE_LABELS[state]}</StatusPill>
            </InfoItem>
            <InfoItem label="Ngày phiếu">{formatDisplayDate(voucher.voucherDate)}</InfoItem>
            <InfoItem label="Ngày hạch toán">{formatDisplayDate(voucher.postingDate)}</InfoItem>
            <InfoItem label="Số tiền">{formatMoney(voucher.totalAmount)}</InfoItem>
            <InfoItem label="Quỹ / tài khoản">{voucher.accountName}</InfoItem>
            <InfoItem label="Đối tượng">
              {voucher.counterpartyName || voucher.counterpartyGroupName ? (
                <span className={local.stack}>
                  <span>{voucher.counterpartyName ?? voucher.counterpartyGroupName}</span>
                  {voucher.counterpartyName && voucher.counterpartyGroupName ? <span className={local.sub}>{voucher.counterpartyGroupName}</span> : null}
                </span>
              ) : undefined}
            </InfoItem>
            <InfoItem label="Người lập">{voucher.createdByName || 'Tự động từ CRM'}</InfoItem>
            <InfoItem label="Người đề nghị (CRM)">{financeVoucherRequester(voucher)}</InfoItem>
            {decisions.map((decision) => (
              <InfoItem key={decision.label} label={decision.label}>
                {decision.actorName || decision.at ? (
                  <span className={local.stack}>
                    <span>{decision.actorName || 'Tài chính'}</span>
                    {decision.at ? <span className={local.sub}>{formatDisplayDate(decision.at, true)}</span> : null}
                  </span>
                ) : undefined}
              </InfoItem>
            ))}
            <InfoItem label="Nội dung" wide>
              {voucher.content}
            </InfoItem>
            {returnReason ? (
              <InfoItem label="Lý do trả lại" wide>
                <span className={local.danger}>{returnReason}</span>
              </InfoItem>
            ) : null}
          </InfoList>
          <FormSection title="Chi tiết phiếu" columns={1}>
            <div className={local.formTable}>
              <DataTable<LineRow>
                tableId="crm.ledger.finance-voucher-lines"
                aria-label="Dòng chi tiết phiếu thu"
                rowKey="key"
                columns={LINE_COLUMNS}
                rows={voucher.lines.map((line, index) => ({ ...line, key: line.id ?? `line-${index}` }))}
                clientSort
                noun="dòng"
                empty={{ title: 'Phiếu chưa có dòng chi tiết' }}
              />
            </div>
          </FormSection>
        </>
      ) : null}
    </FormDialog>
  );
}
