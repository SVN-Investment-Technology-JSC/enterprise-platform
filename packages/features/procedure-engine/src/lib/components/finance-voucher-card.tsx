'use client';

import type { ProcedureInstanceStep, ProcedureStepFinanceVoucherItem } from '@enterprise-platform/contracts-procedure-engine';
import { DataGrid, formatCurrencyVn, type DataGridColumn } from '@enterprise-platform/shared-ui';
import { PROCEDURE_FINANCE_VOUCHER_KIND_LABELS } from '@enterprise-platform/contracts-procedure-engine';
import { ExternalLink, Landmark, PanelTopOpen } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNarrow } from './project-allocation-table';
import { financeVoucherCard, financeVoucherEmbedHref, financeVoucherHref } from './rcsi/finance-step';
import { FinanceVoucherPopup } from './finance-voucher-popup';
import { useFinanceAccess } from './use-finance-access';
import styles from './finance-voucher-card.module.scss';

/**
 * Tài chính báo về qua sự kiện nên bước của hồ sơ đổi chậm hơn thao tác một nhịp: khi đóng popup tải lại ngay, rồi thêm
 * hai lần ngắn để thấy trạng thái "Đã ghi sổ" mà người dùng không phải bấm làm mới.
 *
 * Không tải lại khi popup còn mở: hồ sơ vừa xong sẽ rời tab "Đang xử lý", bảng chuyển sang hồ sơ khác và gỡ luôn thẻ đang
 * giữ popup, người dùng chưa kịp xem kết quả thì popup đã biến mất.
 */
const REFRESH_FOLLOW_UPS_MS = [2_000, 5_000] as const;

const stopBubbling = (event: { stopPropagation: () => void }) => event.stopPropagation();

/**
 * Thẻ phiếu trên bước Tài chính của hồ sơ. Phiếu sống ở module Tài chính; ở đây hiện tiến trình mà Tài chính đã báo về,
 * lối mở phiếu bên đó, và "Mở nhanh" để thao tác ngay trong popup (trang phiếu nhúng của Tài chính, quyền do Tài chính quyết).
 */
export function FinanceVoucherCard({
  step,
  onRefresh,
}: {
  step: ProcedureInstanceStep;
  /** Tải lại hồ sơ sau khi thao tác trong popup; vắng thì thẻ vẫn mở được popup nhưng không tự làm mới. */
  onRefresh?: () => void | Promise<void>;
}) {
  const [popupOpen, setPopupOpen] = useState(false);
  /** Hồ sơ nhiều dự án: phiếu đang mở nhanh trong popup (mỗi dự án một phiếu). */
  const [popupVoucher, setPopupVoucher] = useState<ProcedureStepFinanceVoucherItem>();
  // Chỉ hỏi quyền khi thẻ có phiếu để mở; người không dùng được Tài chính chỉ thấy dòng tiến trình, không có nút.
  const access = useFinanceAccess(step.integration?.module === 'finance' && Boolean(step.financeVoucher?.voucherId));
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(listRef);
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;
  // Phiếu đã đổi trong lúc popup mở: chỉ tải lại hồ sơ khi đóng popup (xem `closePopup`).
  const changedWhileOpen = useRef(false);

  const refresh = useCallback(() => {
    for (const timer of timers.current) clearTimeout(timer);
    void refreshRef.current?.();
    timers.current = REFRESH_FOLLOW_UPS_MS.map((delay) => setTimeout(() => void refreshRef.current?.(), delay));
  }, []);

  const closePopup = useCallback(() => {
    setPopupOpen(false);
    setPopupVoucher(undefined);
    if (changedWhileOpen.current) {
      changedWhileOpen.current = false;
      refresh();
    }
  }, [refresh]);

  useEffect(
    () => () => {
      for (const timer of timers.current) clearTimeout(timer);
    },
    [],
  );

  const integration = step.integration;
  if (integration?.module !== 'finance') return null;
  const voucher = step.financeVoucher;
  const kindLabel = PROCEDURE_FINANCE_VOUCHER_KIND_LABELS[integration.voucherKind];
  const card = voucher ? financeVoucherCard(voucher) : { title: 'Chưa tới bước này', tone: 'waiting' as const };
  const voucherId = access === 'allowed' ? voucher?.voucherId : undefined;
  const href = voucherId ? financeVoucherHref(integration.voucherKind, voucherId) : undefined;
  const items = voucher?.vouchers;

  if (items?.length) {
    const live = items.filter((item) => item.state !== 'cancelled');
    const posted = live.filter((item) => item.state === 'posted').length;
    const canOpen = access === 'allowed';
    type ItemRow = ProcedureStepFinanceVoucherItem & { index: number };
    const amountText = (item: ItemRow) => {
      const amount = item.amount ?? item.requestedAmount;
      return amount === undefined ? '—' : `${formatCurrencyVn(amount)} đ`;
    };
    const stateText = (item: ItemRow) => (
      <span className={`${styles.itemState} ${styles[`item_${item.state}`]}`}>
        {ITEM_STATE_LABEL[item.state]}
        {item.state === 'posted' && item.postedByName ? ` · ${item.postedByName}` : ''}
        {item.state === 'cancelled' && item.cancelledReason ? ` · ${item.cancelledReason}` : ''}
      </span>
    );
    const openButtons = (item: ItemRow) =>
      canOpen && item.voucherId && item.state !== 'cancelled' ? (
        <span className={styles.itemActions}>
          <button type="button" className={styles.open} onClick={() => setPopupVoucher(item)} aria-label={`Mở nhanh ${item.code ?? ''}`}>
            <PanelTopOpen size={14} aria-hidden="true" />
            {narrow ? null : 'Mở nhanh'}
          </button>
          <a className={styles.open} href={financeVoucherHref(integration.voucherKind, item.voucherId)} aria-label={`Mở phiếu ${item.code ?? ''}`}>
            <ExternalLink size={14} aria-hidden="true" />
          </a>
        </span>
      ) : null;
    const narrowColumns: DataGridColumn<ItemRow>[] = [
      {
        key: 'project',
        title: 'Dự án',
        sortValue: (item) => item.projectCode,
        render: (item) => (
          <div className={styles.body}>
            <strong>
              {item.index}. {item.projectCode}
              {item.projectName ? ` - ${item.projectName}` : ''}
            </strong>
            <span>
              {amountText(item)} · {item.code ?? '—'}
            </span>
            {stateText(item)}
          </div>
        ),
      },
      { key: 'open', title: '', width: 88, render: openButtons },
    ];
    const columns: DataGridColumn<ProcedureStepFinanceVoucherItem & { index: number }>[] = [
      { key: 'index', title: '#', width: 40, sortValue: (item) => item.index, render: (item) => item.index },
      {
        key: 'project',
        title: 'Dự án',
        width: 200,
        sortValue: (item) => item.projectCode,
        render: (item) => `${item.projectCode}${item.projectName ? ` - ${item.projectName}` : ''}`,
      },
      {
        key: 'amount',
        title: 'Số tiền',
        width: 130,
        align: 'right',
        sortValue: (item) => item.amount ?? item.requestedAmount ?? null,
        render: amountText,
      },
      { key: 'code', title: 'Phiếu', width: 150, sortValue: (item) => item.code ?? '', render: (item) => item.code ?? '—' },
      {
        key: 'state',
        title: 'Trạng thái',
        width: 160,
        sortValue: (item) => ITEM_STATE_ORDER[item.state],
        render: stateText,
      },
      {
        key: 'open',
        title: '',
        width: 150,
        render: openButtons,
      },
    ];
    return (
      <div className={`${styles.card} ${styles.cardList} ${styles[card.tone]}`} ref={listRef}>
        <div className={styles.listHead}>
          <Landmark size={16} aria-hidden="true" className={styles.icon} />
          <div className={styles.body}>
            <span className={styles.kind}>Bước Tài chính · {kindLabel}</span>
            <strong className={styles.title}>
              Đã ghi sổ {posted}/{live.length} phiếu
              {voucher?.amount !== undefined ? ` · ${formatCurrencyVn(voucher.amount)} đ` : ''}
            </strong>
            {card.detail ? <span className={styles.detail}>{card.detail}</span> : null}
          </div>
        </div>
        <DataGrid
          columns={narrow ? narrowColumns : columns}
          rows={items.map((item, index) => ({ ...item, index: index + 1 }))}
          rowKey={(item) => item.allocationKey}
          maxHeight={320}
        />
        {popupVoucher?.voucherId ? (
          <div style={{ display: 'contents' }} onClick={stopBubbling} onKeyDown={stopBubbling}>
            <FinanceVoucherPopup
              src={financeVoucherEmbedHref(integration.voucherKind, popupVoucher.voucherId)}
              title={`Bước ${step.order} · ${step.name} · ${popupVoucher.projectCode}`}
              kindLabel={kindLabel}
              code={popupVoucher.code}
              onChanged={() => {
                changedWhileOpen.current = true;
              }}
              onClose={closePopup}
            />
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className={`${styles.card} ${styles[card.tone]}`}>
      <Landmark size={16} aria-hidden="true" className={styles.icon} />
      <div className={styles.body}>
        <span className={styles.kind}>Bước Tài chính · {kindLabel}</span>
        <strong className={styles.title}>{card.title}</strong>
        {card.detail ? <span className={styles.detail}>{card.detail}</span> : null}
      </div>
      {voucherId ? (
        <button
          type="button"
          className={styles.open}
          onClick={() => setPopupOpen(true)}
        >
          <PanelTopOpen size={14} aria-hidden="true" />
          Mở nhanh
        </button>
      ) : null}
      {href ? (
        <a className={styles.open} href={href}>
          <ExternalLink size={14} aria-hidden="true" />
          Mở phiếu
        </a>
      ) : null}
      {popupOpen && voucherId ? (
        // Popup vẽ bằng portal nhưng sự kiện React vẫn nổi bọt lên các thẻ cha: bấm nền để đóng popup sẽ bị dòng bước
        // (bấm để xem lại bước) hiểu là bấm vào nó và mở thêm hộp "Bước N". Chặn ở đây; thẻ này không có phần tử nào ở
        // ngoài portal nên `display: contents` không đổi bố cục.
        <div style={{ display: 'contents' }} onClick={stopBubbling} onKeyDown={stopBubbling}>
          <FinanceVoucherPopup
            src={financeVoucherEmbedHref(integration.voucherKind, voucherId)}
            title={`Bước ${step.order} · ${step.name}`}
            kindLabel={kindLabel}
            code={voucher?.code}
            onChanged={() => {
              changedWhileOpen.current = true;
            }}
            onClose={closePopup}
          />
        </div>
      ) : null}
    </div>
  );
}

const ITEM_STATE_LABEL: Readonly<Record<ProcedureStepFinanceVoucherItem['state'], string>> = {
  requested: 'Chờ tạo phiếu',
  linked: 'Chờ ghi sổ',
  posted: 'Đã ghi sổ',
  cancelled: 'Đã huỷ',
};
const ITEM_STATE_ORDER: Readonly<Record<ProcedureStepFinanceVoucherItem['state'], number>> = { requested: 0, linked: 1, posted: 2, cancelled: 3 };

/**
 * Ghi chú dưới thẻ phiếu ở khung thao tác của bước Tài chính đang chạy: bước này không có nút hoàn tất ở đây, việc xử lý
 * nằm trên phiếu.
 */
export function FinanceWaitingNote() {
  return (
    <p className={styles.waitingNote}>
      Bước này đóng khi kế toán ghi sổ phiếu ở phân hệ Tài chính.
    </p>
  );
}
