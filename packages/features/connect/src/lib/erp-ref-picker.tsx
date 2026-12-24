'use client';

import type { ConnectErpCardSource, ConnectErpRefSuggestion } from '@enterprise-platform/contracts-connect';
import { BarChart3, FileText, Gift, Headphones, Package, Paperclip, Receipt, Wrench, type LucideIcon } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { erpCardApi } from './crm-api';
import styles from './erp-card.module.css';

const ICONS: Partial<Record<ConnectErpCardSource, LucideIcon>> = {
  'crm.order': Package,
  'crm.payment_term': Receipt,
  'crm.contract': FileText,
  'crm.warranty': Headphones,
  'crm.receivable_statement': BarChart3,
  'crm.promotion': Gift,
  'maintenance.incident': Wrench,
};

/** `#tu-khoa` ngay trước con trỏ (đầu dòng hoặc sau khoảng trắng). */
export function hashQueryBeforeCaret(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = /(^|\s)#([^\s#]{0,40})$/u.exec(before);
  if (!match) return null;
  return { start: before.length - match[2].length - 1, query: match[2] };
}

interface PickerState {
  readonly open: boolean;
  readonly toggle: () => void;
}

const PickerContext = createContext<PickerState | null>(null);

/** Ghi giá trị vào ô soạn có điều khiển của React (đổi giá trị thật + phát sự kiện input để state của ô soạn cập nhật theo). */
function setNativeValue(element: HTMLTextAreaElement | HTMLInputElement, value: string): void {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * "Nhắn tin, gõ # để gắn đơn…" (mẫu màn 4) và "# để gắn chứng từ" (màn 7) ở CẢ HAI ô soạn: bọc ô soạn của chat; gõ `#` (đầu dòng hoặc sau khoảng trắng) hoặc bấm
 * nút `#` mở bảng gợi ý (đơn, hợp đồng, đợt thanh toán, bảo hành, công nợ theo quyền của phía đang soạn); chọn một dòng là gửi THẺ ERP vào hội thoại và
 * xoá `#tu-khoa` khỏi ô soạn.
 */
export function ErpRefZone({ kind, conversationId, enabled = true, onSent, children }: {
  readonly kind: 'customer' | 'staff';
  readonly conversationId: string;
  readonly enabled?: boolean;
  readonly onSent?: () => void;
  readonly children: ReactNode;
}) {
  const api = useMemo(() => erpCardApi(kind), [kind]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<readonly ConnectErpRefSuggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const typed = useRef<{ element: HTMLTextAreaElement | HTMLInputElement; start: number; length: number } | null>(null);
  const zone = useRef<HTMLDivElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
    setError(undefined);
    typed.current = null;
  }, []);

  useEffect(() => close(), [conversationId, close]);

  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    setLoading(true);
    const timer = setTimeout(() => {
      api.refs(conversationId, query)
        .then((list) => {
          if (!alive) return;
          setItems(list);
          setActive(0);
          setError(undefined);
        })
        .catch((cause: unknown) => alive && setError(cause instanceof Error ? cause.message : 'Không tải được danh sách.'))
        .finally(() => alive && setLoading(false));
    }, 220);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [api, conversationId, open, query]);

  // Bấm ra ngoài bảng gợi ý thì đóng.
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event: MouseEvent) => {
      if (!zone.current?.contains(event.target as Node)) close();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, close]);

  const onInput = (event: FormEvent<HTMLDivElement>) => {
    if (!enabled) return;
    const target = event.target as HTMLElement;
    if (!(target instanceof HTMLTextAreaElement) && !(target instanceof HTMLInputElement)) return;
    if (target.dataset['erpRefSearch'] === '1') return;
    const hit = hashQueryBeforeCaret(target.value, target.selectionStart ?? target.value.length);
    if (hit) {
      typed.current = { element: target, start: hit.start, length: hit.query.length + 1 };
      setQuery(hit.query);
      setOpen(true);
    } else if (typed.current?.element === target) close();
  };

  const pick = async (item: ConnectErpRefSuggestion) => {
    setBusy(true);
    try {
      await api.send(conversationId, { source: item.source, recordId: item.recordId });
      const hit = typed.current;
      if (hit) {
        const value = hit.element.value;
        setNativeValue(hit.element, `${value.slice(0, hit.start)}${value.slice(hit.start + hit.length)}`.replace(/^\s+$/, ''));
      }
      close();
      onSent?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không gửi được thẻ.');
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!open) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      setActive((current) => (items.length === 0 ? 0 : (current + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length));
    } else if (event.key === 'Enter' && items[active] && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      void pick(items[active]);
    }
  };

  const state = useMemo<PickerState>(
    () => ({
      open,
      toggle: () => {
        if (open) return close();
        typed.current = null;
        setQuery('');
        setOpen(true);
      },
    }),
    [open, close],
  );

  return (
    <PickerContext.Provider value={enabled ? state : null}>
      <div ref={zone} className={styles.zone} onInputCapture={onInput} onKeyDownCapture={onKeyDown}>
        {open ? (
          <div className={styles.picker} role="dialog" aria-label={kind === 'customer' ? 'Gắn đơn hàng' : 'Gắn đơn hàng, chứng từ'}>
            <div className={styles.pickerHead}>
              <span>#</span>
              <input
                className={styles.pickerSearch}
                data-erp-ref-search="1"
                aria-label="Tìm mã đơn, hợp đồng, chứng từ"
                placeholder={kind === 'customer' ? 'Tìm mã đơn, hợp đồng…' : 'Tìm mã đơn, hợp đồng, hoá đơn, công nợ…'}
                value={query}
                autoFocus={!typed.current}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <div role="listbox" aria-label="Gợi ý">
              {items.map((item, index) => {
                const Icon = ICONS[item.source] ?? Paperclip;
                return (
                  <button key={`${item.source}:${item.recordId}`} type="button" role="option" aria-selected={index === active} className={styles.pickerItem} disabled={busy} onMouseEnter={() => setActive(index)} onClick={() => void pick(item)}>
                    <span className={styles.pickerIcon} aria-hidden="true"><Icon size={16} /></span>
                    <span className={styles.pickerText}>
                      <b>{item.code}</b>
                      <span className={styles.muted}>{item.title}{item.statusLabel ? ` · ${item.statusLabel}` : ''}</span>
                    </span>
                  </button>
                );
              })}
              {!loading && items.length === 0 && !error ? <div className={styles.pickerEmpty}>Không có đơn hàng / chứng từ nào để gắn.</div> : null}
              {loading && items.length === 0 ? <div className={styles.pickerEmpty}>Đang tìm…</div> : null}
              {error ? <div className={styles.pickerEmpty} role="alert">{error}</div> : null}
            </div>
          </div>
        ) : null}
        {children}
      </div>
    </PickerContext.Provider>
  );
}

/** Nút `#` trong thanh công cụ của ô soạn (đặt vào `extraTools`); chỉ hiện khi nằm trong `ErpRefZone` đang bật. */
export function ErpRefButton() {
  const picker = useContext(PickerContext);
  if (!picker) return null;
  return (
    <button type="button" className={styles.hashButton} aria-label="Gắn đơn hàng, chứng từ (#)" title="Gắn đơn hàng, chứng từ (#)" aria-expanded={picker.open} onClick={picker.toggle}>
      #
    </button>
  );
}
