'use client';

/**
 * Dòng tự do ngay trong báo giá (kiểu Excel): gõ tên hàng hoá, dịch vụ, ĐVT, số lượng, đơn giá, VAT rồi Enter là thêm, không
 * cần có sẵn trong danh mục Kho. Dòng tự do không có tồn kho, giá vốn. Tick "Nhớ" để gợi ý lại (theo từng người, không tạo
 * mặt hàng Kho): gõ tên đã nhớ thì tự điền ĐVT, đơn giá, VAT.
 */
import type { QuoteSavedItem } from '@enterprise-platform/contracts-crm';
import { QUOTE_FREE_LINE_NAME_MAX } from '@enterprise-platform/contracts-crm';
import { VnNumberInput, toast } from '@enterprise-platform/shared-ui';
import { Plus, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import styles from '../sales.module.scss';
import { EMPTY_FREE_LINE, buildFreeLine, type FreeLineText } from './quote-line-extras.model';
import { foldName, useMySavedItems } from './use-my-saved-lines';
import local from './quote-workspace.module.scss';

/** Dòng tự do gửi lên (một phần của `SaveQuoteLineRequest`). */
export interface FreeLineInput {
  readonly freeName: string;
  readonly unit: string;
  readonly quantity: number;
  readonly overrideUnitPrice: number;
  readonly overrideVatRate?: number | null;
}

export function QuoteFreeLineRow({
  busy,
  taxByOrder,
  onAdd,
  onClose,
}: {
  busy: boolean;
  /** Mẫu tính thuế theo tổng đơn: không nhập thuế suất dòng. */
  taxByOrder: boolean;
  /** Thêm dòng; trả câu lỗi (rỗng là đã thêm). */
  onAdd: (line: FreeLineInput) => Promise<string | undefined>;
  onClose: () => void;
}) {
  const [text, setText] = useState<FreeLineText>(EMPTY_FREE_LINE);
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState<string>();
  const saved = useMySavedItems(true);
  const listId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  // Mở khung là gõ được ngay.
  useEffect(() => nameInput.current?.focus(), []);
  const set = (next: Partial<FreeLineText>) => setText((current) => ({ ...current, ...next }));

  const match = (name: string): QuoteSavedItem | undefined => (saved.items ?? []).find((item) => foldName(item.name) === foldName(name));
  const known = match(text.name);

  function changeName(name: string) {
    const found = match(name);
    // Gõ đúng tên đã nhớ: tự điền ĐVT, đơn giá, VAT nếu các ô đó còn trống.
    set({
      name,
      ...(found
        ? {
            unit: text.unit || found.unit,
            price: text.price || String(found.unitPrice),
            vat: taxByOrder || text.vat ? text.vat : found.vatRate === null ? '' : String(found.vatRate),
          }
        : {}),
    });
    if (found) setRemember(true);
  }

  async function submit() {
    const built = buildFreeLine(text, taxByOrder);
    if (!built.ok) {
      setError(built.error);
      root.current?.querySelector<HTMLElement>(`[data-free="${built.field}"]`)?.focus();
      return;
    }
    setError(undefined);
    const failure = await onAdd(built.line);
    if (failure) {
      setError(failure);
      return;
    }
    if (remember) {
      const problem = await saved.remember({
        name: built.line.freeName,
        unit: built.line.unit,
        unitPrice: built.line.overrideUnitPrice,
        vatRate: built.line.overrideVatRate ?? null,
      });
      if (problem) toast.error(problem);
    }
    // Giữ khung mở để nhập tiếp dòng kế (kiểu Excel); giữ ĐVT, thuế vừa dùng.
    setText({ ...EMPTY_FREE_LINE, unit: text.unit });
    nameInput.current?.focus();
  }

  const enter = (event: React.KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!busy) void submit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };

  return (
    <div className={local.freeLine} ref={root} role="group" aria-label="Thêm dòng tự do" onKeyDown={enter}>
      <label className={`${local.freeField} ${local.freeName}`}>
        <span>Tên hàng hoá, dịch vụ</span>
        <input
          ref={nameInput}
          className={styles.input}
          data-free="name"
          list={listId}
          value={text.name}
          maxLength={QUOTE_FREE_LINE_NAME_MAX}
          placeholder="Ví dụ: Công lắp đặt"
          autoComplete="off"
          onChange={(event) => changeName(event.target.value)}
        />
        <datalist id={listId}>
          {(saved.items ?? []).map((item) => (
            <option key={`${item.name}|${item.unit}`} value={item.name} label={`${item.unit} · ${item.unitPrice.toLocaleString('vi-VN')}`} />
          ))}
        </datalist>
      </label>
      <label className={`${local.freeField} ${local.freeShort}`}>
        <span>ĐVT</span>
        <input className={styles.input} data-free="unit" value={text.unit} maxLength={50} placeholder="Gói" onChange={(event) => set({ unit: event.target.value })} />
      </label>
      <label className={`${local.freeField} ${local.freeShort}`}>
        <span>Số lượng</span>
        <VnNumberInput className={styles.input} data-free="quantity" maxDecimals={3} value={text.quantity} onChange={(value) => set({ quantity: value })} />
      </label>
      <label className={`${local.freeField} ${local.freeMoney}`}>
        <span>Đơn giá</span>
        <VnNumberInput className={styles.input} data-free="price" maxDecimals={0} value={text.price} placeholder="0" onChange={(value) => set({ price: value })} />
      </label>
      <label className={`${local.freeField} ${local.freeShort}`}>
        <span>VAT (%)</span>
        <VnNumberInput
          className={styles.input}
          data-free="vat"
          maxDecimals={2}
          value={taxByOrder ? '' : text.vat}
          disabled={taxByOrder}
          placeholder={taxByOrder ? 'Theo tổng đơn' : 'Mặc định'}
          onChange={(value) => set({ vat: value })}
        />
      </label>
      <span className={local.freeActions}>
        <label className={local.freeRemember} title="Nhớ dòng này để gõ nhanh lần sau (chỉ của bạn, không tạo mặt hàng Kho)">
          <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} /> Nhớ
        </label>
        {known ? (
          <button
            type="button"
            className={styles.linkButton}
            title="Bỏ tên này khỏi gợi ý của tôi"
            onClick={() => void saved.forget(known).then((problem) => (problem ? toast.error(problem) : setRemember(false)))}
          >
            Bỏ gợi ý
          </button>
        ) : null}
        <button type="button" className={styles.buttonPrimary} disabled={busy} onClick={() => void submit()}>
          <Plus size={14} aria-hidden="true" /> Thêm
        </button>
        <button type="button" className={styles.buttonGhost} aria-label="Đóng khung dòng tự do" title="Đóng (Esc)" onClick={onClose}>
          <X size={14} aria-hidden="true" />
        </button>
      </span>
      {error ? (
        <p className={`${styles.fieldError} ${local.freeError}`} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
