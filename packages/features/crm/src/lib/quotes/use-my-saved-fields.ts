'use client';

import { type QuoteSavedField } from '@enterprise-platform/contracts-crm';
import { toast } from '@enterprise-platform/shared-ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage, getMyQuoteSavedFields, saveMyQuoteSavedFields } from '../crm-api';
import { buildExtraFields, foldExtraLabel, newExtraRow, type ExtraRow } from './quote-form-edit.model';

export interface MySavedFields {
  /** Trường đã lưu của người đăng nhập; `undefined` khi chưa tải xong hoặc tải lỗi (không có quyền, mạng...). */
  readonly fields: readonly QuoteSavedField[] | undefined;
  /** Tick "Lưu dùng lại" (`on`) hoặc bỏ tick: lưu tên, kiểu, giá trị hiện tại của hàng, hoặc gỡ khỏi danh sách đã lưu. */
  readonly toggle: (row: ExtraRow, on: boolean) => Promise<void>;
}

/** Hàng trường thêm nhanh dựng sẵn từ danh sách đã lưu (đúng thứ tự), dùng khi lập báo giá mới. */
export const rowsFromSaved = (fields: readonly QuoteSavedField[]): ExtraRow[] =>
  fields.map((field) => ({ ...newExtraRow(field.label, field.type), value: String(field.value) }));

/**
 * Trường đã lưu của chính người dùng (`GET/PUT /v1/quote-saved-fields/me`). Chỉ những hàng người dùng tick mới được lưu;
 * giá trị đã lưu là giá trị mặc định điền sẵn cho báo giá mới, sửa ở báo giá không đổi bản đã lưu (trừ khi tick lại).
 */
export function useMySavedFields(enabled = true): MySavedFields {
  const [fields, setFields] = useState<readonly QuoteSavedField[] | undefined>(undefined);
  // Giá trị mới nhất, để hai lần tick liên tiếp không ghi đè nhau bằng bản cũ.
  const latest = useRef<readonly QuoteSavedField[] | undefined>(undefined);
  latest.current = fields;

  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    getMyQuoteSavedFields().then(
      (mine) => active && setFields(mine.fields),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [enabled]);

  const toggle = useCallback(async (row: ExtraRow, on: boolean) => {
    const current = latest.current;
    if (current === undefined) return;
    const key = foldExtraLabel(row.label);
    let next: QuoteSavedField[];
    if (on) {
      const built = buildExtraFields([{ ...row, id: '' }]);
      if (!built.ok) {
        toast.error(built.error);
        return;
      }
      const field = built.fields[0];
      if (!field) {
        toast.error('Nhập tên trường trước khi lưu dùng lại.');
        return;
      }
      const entry: QuoteSavedField = { label: field.label, type: field.type ?? 'TEXT', value: field.value ?? '' };
      next = current.some((item) => foldExtraLabel(item.label) === key)
        ? current.map((item) => (foldExtraLabel(item.label) === key ? entry : item))
        : [...current, entry];
    } else {
      next = current.filter((item) => foldExtraLabel(item.label) !== key);
    }
    try {
      const saved = await saveMyQuoteSavedFields({ fields: next });
      setFields(saved.fields);
      toast.success(on ? 'Đã lưu cho các báo giá sau của bạn.' : 'Đã gỡ khỏi danh sách lưu dùng lại.');
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không lưu được trường dùng lại.'));
    }
  }, []);

  return { fields, toggle };
}

/**
 * Lập báo giá mới: khi tải xong trường đã lưu của người lập thì tự thêm sẵn vào danh sách (đúng thứ tự, đã tick), nếu người
 * dùng chưa nhập hàng nào. `skip`: không tự thêm (dữ liệu chuyển từ hộp thoại sang màn đầy đủ đã có sẵn). Trả `explicit`:
 * đã biết danh sách thì khi lập luôn gửi `extraFields` (kể cả rỗng) để server không tự thêm lại hàng người dùng đã xoá;
 * tải lỗi thì không gửi, server tự thêm theo trường đã lưu.
 */
export function useNewQuoteSavedFields(skip: boolean, setExtra: (update: (current: readonly ExtraRow[]) => readonly ExtraRow[]) => void) {
  const saved = useMySavedFields();
  const [explicit, setExplicit] = useState(skip);
  const applied = useRef(skip);
  useEffect(() => {
    if (applied.current || saved.fields === undefined) return;
    applied.current = true;
    setExplicit(true);
    const fields = saved.fields;
    setExtra((current) => (current.length ? current : rowsFromSaved(fields)));
  }, [saved.fields, setExtra]);
  return { saved, explicit };
}
