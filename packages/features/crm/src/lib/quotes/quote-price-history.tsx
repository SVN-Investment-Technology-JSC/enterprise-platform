'use client';

/**
 * Gợi ý giá bán khi nhập giá một dòng báo giá: giá gần đây với khách này và giá đã chốt gần nhất trên hệ thống. Chỉ để
 * xem: không tự điền giá; tra lỗi thì báo trong khung, không chặn việc lưu. Người được xem gì do server quyết định.
 */
import type { QuotePriceHistory, QuotePriceHistoryItem } from '@enterprise-platform/contracts-crm';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { StatusPill } from '../components/crm-ui';
import { errorMessage, loadQuotePriceHistory } from '../crm-api';
import { useCrm } from '../crm-context';
import { formatMoney, personName } from '../sales.model';
import local from './quote-price-history.module.scss';

export interface PricedFor {
  readonly quoteId: string;
  readonly versionNo: number;
}

export interface PriceHistoryState {
  readonly data?: QuotePriceHistory;
  readonly error?: string;
}

/**
 * Tra giá của `materialId` (rỗng thì không gọi). Kết quả giữ theo từng mặt hàng tới khi đóng hộp thoại, nên trả lời đến
 * muộn của mặt hàng khác không hiện nhầm; lần tra lỗi thì mở lại khung sẽ tra lại.
 */
export function usePriceHistory({ quoteId, versionNo }: PricedFor, materialId: string | undefined): PriceHistoryState {
  const [found, setFound] = useState<ReadonlyMap<string, PriceHistoryState>>(new Map());
  const requested = useRef(new Set<string>());
  useEffect(() => {
    if (!materialId || requested.current.has(materialId)) return;
    const asked = requested.current;
    const keep = (state: PriceHistoryState) => setFound((current) => new Map(current).set(materialId, state));
    asked.add(materialId);
    keep({});
    loadQuotePriceHistory(quoteId, versionNo, materialId)
      .then((data) => keep({ data }))
      .catch((cause) => {
        asked.delete(materialId);
        keep({ error: errorMessage(cause, 'Không tải được gợi ý giá.') });
      });
  }, [quoteId, versionNo, materialId]);
  return (materialId && found.get(materialId)) || {};
}

const DAY = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' });
const QUANTITY = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 3 });

function PriceItem({ item, withCustomer }: { item: QuotePriceHistoryItem; withCustomer?: boolean }) {
  const { people } = useCrm();
  const origin = [item.code, withCustomer ? item.customerName : undefined, item.ownerUserId ? personName(people, item.ownerUserId) : undefined].filter(Boolean);
  return (
    <li className={local.item}>
      <span className={local.main}>
        <strong className={local.price}>{formatMoney(item.unitPrice)}</strong>
        <span>{`${QUANTITY.format(item.quantity)} ${item.unit}`}</span>
        <span>{DAY.format(new Date(item.at))}</span>
        <StatusPill tone={item.closed ? 'success' : 'neutral'}>{item.closed ? 'Đã chốt' : 'Đã chào'}</StatusPill>
      </span>
      {origin.length ? <span className={local.sub}>{origin.join(' · ')}</span> : null}
      {item.orderDiscounted ? <span className={local.sub}>Chưa trừ chiết khấu tổng đơn</span> : null}
    </li>
  );
}

function PriceGroup({ title, items, empty, withCustomer }: { title: string; items: readonly QuotePriceHistoryItem[]; empty: string; withCustomer?: boolean }) {
  return (
    <section className={local.group} aria-label={title}>
      <h4 className={local.title}>{title}</h4>
      {items.length ? (
        <ul className={local.list}>
          {items.map((item, index) => (
            <PriceItem key={index} item={item} withCustomer={withCustomer} />
          ))}
        </ul>
      ) : (
        <p className={local.sub}>{empty}</p>
      )}
    </section>
  );
}

export function PriceHistoryPanel({ state: { data, error } }: { state: PriceHistoryState }) {
  if (error) return <p className={local.error}>{error}</p>;
  if (!data) return <p className={local.sub}>Đang tải giá gần đây...</p>;
  return (
    <div className={local.panel}>
      <div className={local.groups}>
        <PriceGroup title="Giá gần đây với khách này" items={data.customer} empty="Chưa có giá nào với khách này." />
        {data.systemVisibility === 'OFF' ? null : (
          <PriceGroup title="Giá đã chốt gần nhất trên hệ thống" items={data.system} empty="Chưa có giá nào đã chốt." withCustomer />
        )}
      </div>
      <p className={local.sub}>Đơn giá sau chiết khấu dòng, chưa VAT.</p>
    </div>
  );
}

const WIDTH = 400;
/** Bề rộng khi xếp hai nhóm cạnh nhau. */
const WIDE_WIDTH = 760;
const GAP = 6;
/** Chiều cao khi đủ sáu giá: dưới ô không đủ chỗ thì mở lên phía còn rộng hơn, cả hai phía đều thiếu thì xếp hai cột. */
const FULL_HEIGHT = 520;

interface PopoverPlace {
  /** Màn hình thấp: hai nhóm cạnh nhau, vẫn không đủ thì cuộn trong khung. */
  readonly short: boolean;
  readonly style: CSSProperties;
}

function placeBeside(anchor: HTMLElement, twoGroups: boolean): PopoverPlace {
  const box = anchor.getBoundingClientRect();
  const below = window.innerHeight - box.bottom - GAP;
  const down = below >= FULL_HEIGHT || below >= box.top;
  const maxHeight = down ? below - GAP : box.top - 2 * GAP;
  const short = maxHeight < FULL_HEIGHT;
  const width = Math.min(short && twoGroups ? WIDE_WIDTH : WIDTH, window.innerWidth - 2 * GAP);
  const left = Math.max(GAP, Math.min(box.left, window.innerWidth - width - GAP));
  return { short, style: { left, width, maxHeight, ...(down ? { top: box.bottom + GAP } : { bottom: window.innerHeight - box.top + GAP }) } };
}

/**
 * Khung nổi cạnh ô giá trong bảng. Dựng ở `body` để vùng cuộn của bảng không cắt, bám theo ô khi cuộn. Không nhận chuột
 * để không chặn các dòng nằm dưới; chỉ nhận khi nội dung phải cuộn, và bấm vào khung không làm ô giá mất focus.
 */
export function PriceHistoryPopover({ id, anchor, state }: { id: string; anchor: HTMLElement; state: PriceHistoryState }) {
  const twoGroups = Boolean(state.data && state.data.systemVisibility !== 'OFF');
  const [place, setPlace] = useState(() => placeBeside(anchor, twoGroups));
  useLayoutEffect(() => {
    const follow = () => setPlace(placeBeside(anchor, twoGroups));
    follow();
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);
    return () => {
      window.removeEventListener('scroll', follow, true);
      window.removeEventListener('resize', follow);
    };
  }, [anchor, twoGroups]);
  const frame = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useLayoutEffect(() => {
    const element = frame.current;
    if (element) setScrolls(element.scrollHeight > element.clientHeight);
  }, [place, state]);
  return createPortal(
    <div
      ref={frame}
      id={id}
      role="tooltip"
      className={[local.popover, place.short && local.popoverShort, scrolls && local.popoverScrolls].filter(Boolean).join(' ')}
      style={place.style}
      onMouseDown={(event) => event.preventDefault()}
    >
      <PriceHistoryPanel state={state} />
    </div>,
    document.body,
  );
}
