'use client';

import {
  QUOTE_SAVED_ITEMS_MAX,
  type QuoteSavedColumn,
  type QuoteSavedItem,
  type QuoteSavedLayoutItem,
} from '@enterprise-platform/contracts-crm';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  errorMessage,
  getMyQuoteSavedColumns,
  getMyQuoteSavedItems,
  getMyQuoteSavedLayout,
  saveMyQuoteSavedColumns,
  saveMyQuoteSavedItems,
  saveMyQuoteSavedLayout,
} from '../crm-api';

/** So tên không phân biệt hoa thường, gộp khoảng trắng (khớp luật trùng tên của server). */
export const foldName = (value: string): string => value.normalize('NFC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('vi');

const itemKey = (item: Pick<QuoteSavedItem, 'name' | 'unit'>): string => `${foldName(item.name)}|${foldName(item.unit)}`;

/**
 * Cột "Lưu dùng lại" của chính người dùng (`GET/PUT /v1/quote-saved-columns/me`). Chỉ tải khi `enabled`; `columns` rỗng
 * (`undefined`) khi chưa tải xong hoặc tải lỗi (không có quyền, mạng...). `save` thay toàn bộ danh sách.
 */
export function useMySavedColumns(enabled = true) {
  const [columns, setColumns] = useState<readonly QuoteSavedColumn[] | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    getMyQuoteSavedColumns().then(
      (mine) => active && setColumns(mine.columns),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [enabled]);
  const save = useCallback(async (next: readonly QuoteSavedColumn[]): Promise<string | undefined> => {
    try {
      setColumns((await saveMyQuoteSavedColumns({ columns: next })).columns);
      return undefined;
    } catch (cause) {
      return errorMessage(cause, 'Không lưu được cột dùng lại.');
    }
  }, []);
  return { columns, save };
}

/**
 * Dòng tự do người dùng đã nhớ để gõ nhanh (`GET/PUT /v1/quote-saved-items/me`): gợi ý tên, tự điền ĐVT, đơn giá, VAT. Tải khi
 * `enabled` (mở khung dòng tự do). Không phải mặt hàng Kho.
 */
export function useMySavedItems(enabled: boolean) {
  const [items, setItems] = useState<readonly QuoteSavedItem[] | undefined>(undefined);
  const latest = useRef<readonly QuoteSavedItem[] | undefined>(undefined);
  latest.current = items;
  useEffect(() => {
    if (!enabled || latest.current !== undefined) return undefined;
    let active = true;
    getMyQuoteSavedItems().then(
      (mine) => active && setItems(mine.items),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [enabled]);

  /** Nhớ (thêm hoặc cập nhật theo tên và ĐVT) một dòng; trả câu lỗi nếu không lưu được. */
  const remember = useCallback(async (item: QuoteSavedItem): Promise<string | undefined> => {
    const current = latest.current ?? (await getMyQuoteSavedItems().then((mine) => mine.items, () => undefined));
    if (current === undefined) return 'Không tải được danh sách dòng đã nhớ.';
    const next = [...current.filter((entry) => itemKey(entry) !== itemKey(item)), item].slice(-QUOTE_SAVED_ITEMS_MAX);
    try {
      setItems((await saveMyQuoteSavedItems({ items: next })).items);
      return undefined;
    } catch (cause) {
      return errorMessage(cause, 'Không lưu được dòng đã nhớ.');
    }
  }, []);

  /** Bỏ một dòng khỏi gợi ý. */
  const forget = useCallback(async (item: Pick<QuoteSavedItem, 'name' | 'unit'>): Promise<string | undefined> => {
    const current = latest.current;
    if (current === undefined) return undefined;
    try {
      setItems((await saveMyQuoteSavedItems({ items: current.filter((entry) => itemKey(entry) !== itemKey(item)) })).items);
      return undefined;
    } catch (cause) {
      return errorMessage(cause, 'Không bỏ được dòng đã nhớ.');
    }
  }, []);

  return { items, remember, forget };
}

/**
 * Bố cục cột mặc định của chính người dùng (`GET/PUT /v1/quote-saved-layout/me`): `items` rỗng khi chưa lưu, `undefined` khi chưa
 * tải xong hoặc tải lỗi. `save([])` là bỏ bố cục đã lưu.
 */
export function useMySavedLayout(enabled = true) {
  const [items, setItems] = useState<readonly QuoteSavedLayoutItem[] | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    getMyQuoteSavedLayout().then(
      (mine) => active && setItems(mine.items),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [enabled]);
  const save = useCallback(async (next: readonly QuoteSavedLayoutItem[]): Promise<string | undefined> => {
    try {
      setItems((await saveMyQuoteSavedLayout({ items: next })).items);
      return undefined;
    } catch (cause) {
      return errorMessage(cause, 'Không lưu được bố cục cột.');
    }
  }, []);
  return { items, save };
}
