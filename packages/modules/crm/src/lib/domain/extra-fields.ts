import { randomBytes } from 'node:crypto';
import {
  QUOTE_LINE_COLUMN_KEY_PREFIX,
  QUOTE_LINE_VALUE_KEY_PREFIX,
  QUOTE_EXTRA_FIELDS_MAX,
  QUOTE_EXTRA_FIELD_KEY_PREFIX,
  QUOTE_EXTRA_FIELD_LABEL_MAX,
  QUOTE_EXTRA_FIELD_TYPES,
  QUOTE_EXTRA_FIELD_VALUE_MAX,
  type CustomFieldDefinition,
  type CustomFieldValue,
  type QuoteCustomFields,
  type QuoteExtraField,
  type QuoteExtraFieldType,
} from '@enterprise-platform/contracts-crm';
import { CrmValidationError } from './crm.error.js';

/**
 * Trường thêm nhanh của báo giá: hàm thuần, không DB.
 *
 * Lưu trong `quote_versions.custom_fields` cùng trường theo định nghĩa (không cần migration): khoá `x:<id>`, giá trị
 * `{ label, value, type, order }`. JSONB không giữ thứ tự khoá nên thứ tự nằm ở `order`. Đọc lên thì tách hai phần để
 * mọi nơi đọc `customFields` (kiểm trường bắt buộc, biến mẫu in `custom.<id>`...) chỉ thấy trường theo định nghĩa.
 */

const LEGACY_KEY_PREFIX = 's:';
const NUMBER_MAX = 1e15;
const ID_PATTERN = /^[a-z0-9]{4,16}$/;
// Ký tự điều khiển (trừ xuống dòng và tab): Postgres JSONB không nhận \u0000, và chúng làm hỏng bản in.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function fail(code: string, message: string): never {
  throw new CrmValidationError(code, message);
}

export const cleanText = (value: string): string =>
  value.normalize('NFC').replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, '');
export const foldLabel = (label: string): string =>
  label.normalize('NFC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('vi');

/** Khoá lưu của một trường thêm nhanh. */
export const extraFieldKey = (id: string): string =>
  `${QUOTE_EXTRA_FIELD_KEY_PREFIX}${id}`;

interface StoredExtra {
  readonly label: string;
  readonly value: string | number;
  readonly type: QuoteExtraFieldType;
  readonly order: number;
}

function parseStoredExtra(raw: unknown): StoredExtra | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  if (typeof entry['label'] !== 'string' || !entry['label'].trim()) return null;
  const value = entry['value'];
  if (
    typeof value !== 'string' &&
    !(typeof value === 'number' && Number.isFinite(value))
  )
    return null;
  const type =
    QUOTE_EXTRA_FIELD_TYPES.find((candidate) => candidate === entry['type']) ??
    'TEXT';
  const order =
    typeof entry['order'] === 'number' && Number.isFinite(entry['order'])
      ? entry['order']
      : Number.MAX_SAFE_INTEGER;
  return { label: entry['label'], value, type, order };
}

/** Tách cột JSONB đã lưu thành trường theo định nghĩa và trường thêm nhanh (đã xếp theo `order`, bỏ mục hỏng). */
export function decodeStoredCustomFields(raw: unknown): {
  customFields: QuoteCustomFields;
  extraFields: QuoteExtraField[];
} {
  const customFields: Record<string, CustomFieldValue> = {};
  const extras: { id: string; stored: StoredExtra }[] = [];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      // Khoá `s:...` (chữ ký người lập, tính năng đã bỏ) còn trong dữ liệu cũ: bỏ qua khi đọc, không xoá, không coi là trường.
      if (key.startsWith(LEGACY_KEY_PREFIX)) {
        continue;
      } else if (key.startsWith(QUOTE_LINE_COLUMN_KEY_PREFIX) || key.startsWith(QUOTE_LINE_VALUE_KEY_PREFIX)) {
        // Cột thêm nhanh của bảng dòng hàng và giá trị ô: do `line-extras.ts` đọc.
        continue;
      } else if (key.startsWith(QUOTE_EXTRA_FIELD_KEY_PREFIX)) {
        const stored = parseStoredExtra(value);
        if (stored)
          extras.push({
            id: key.slice(QUOTE_EXTRA_FIELD_KEY_PREFIX.length),
            stored,
          });
      } else if (typeof value === 'string' || typeof value === 'number') {
        customFields[key] = value;
      }
    }
  }
  extras.sort(
    (a, b) => a.stored.order - b.stored.order || a.id.localeCompare(b.id),
  );
  return {
    customFields,
    extraFields: extras.map(({ id, stored }) => ({
      id,
      label: stored.label,
      type: stored.type,
      value: stored.value,
    })),
  };
}

/** Gộp lại thành đối tượng ghi vào cột JSONB. */
export function encodeStoredCustomFields(
  customFields: QuoteCustomFields,
  extraFields: readonly QuoteExtraField[] | undefined,
  lineExtras?: Record<string, unknown>,
): Record<string, unknown> {
  const stored: Record<string, unknown> = { ...customFields, ...lineExtras };
  (extraFields ?? []).forEach((field, order) => {
    stored[extraFieldKey(field.id)] = {
      label: field.label,
      value: field.value,
      type: field.type,
      order,
    };
  });
  return stored;
}

function valueOf(
  type: QuoteExtraFieldType,
  raw: unknown,
  label: string,
): string | number {
  const name = `"${label}"`;
  if (raw === null || raw === undefined) return '';
  switch (type) {
    case 'TEXT': {
      if (typeof raw !== 'string' && typeof raw !== 'number')
        fail(
          'EXTRA_FIELD_INVALID',
          `Giá trị của trường ${name} phải là văn bản.`,
        );
      const text = cleanText(String(raw)).trim();
      if (text.length > QUOTE_EXTRA_FIELD_VALUE_MAX) {
        fail(
          'EXTRA_FIELD_INVALID',
          `Giá trị của trường ${name} tối đa ${QUOTE_EXTRA_FIELD_VALUE_MAX} ký tự.`,
        );
      }
      return text;
    }
    case 'NUMBER': {
      if (typeof raw === 'string' && raw.trim() === '') return '';
      const value = typeof raw === 'string' ? Number(raw.trim()) : raw;
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        Math.abs(value) > NUMBER_MAX
      ) {
        fail(
          'EXTRA_FIELD_INVALID',
          `Giá trị của trường ${name} phải là một số hợp lệ.`,
        );
      }
      return value;
    }
    case 'DATE': {
      const text = typeof raw === 'string' ? raw.trim() : '';
      if (text === '' && typeof raw === 'string') return '';
      const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
      const valid =
        !!match &&
        new Date(
          Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
        )
          .toISOString()
          .slice(0, 10) === text;
      if (!valid)
        fail(
          'EXTRA_FIELD_INVALID',
          `Giá trị của trường ${name} phải là ngày dạng năm-tháng-ngày (ví dụ 2026-11-02).`,
        );
      return text;
    }
  }
}

const newId = (): string => randomBytes(5).toString('hex');

/**
 * Danh sách trường thêm nhanh sau khi áp phần gửi lên (`patch`):
 * - `undefined`: giữ `previous`; `null` hoặc `[]`: xoá hết; mảng: thay toàn bộ, thứ tự mảng là thứ tự hiển thị.
 * - Tối đa `QUOTE_EXTRA_FIELDS_MAX` dòng; nhãn bắt buộc, tối đa `QUOTE_EXTRA_FIELD_LABEL_MAX` ký tự; giá trị theo kiểu.
 * - Nhãn không được trùng nhau (không phân biệt hoa thường) và không trùng tên trường cấu hình sẵn đang bật (nhập vào
 *   trường đó). Dòng đã có từ trước (cùng mã, cùng nhãn) không bị kiểm lại tên trùng cấu hình mới thêm sau.
 */
export function applyExtraFields(
  definitions: readonly CustomFieldDefinition[],
  previous: readonly QuoteExtraField[],
  patch: unknown,
): QuoteExtraField[] {
  if (patch === undefined) return [...previous];
  if (patch === null) return [];
  if (!Array.isArray(patch))
    fail('EXTRA_FIELD_INVALID', 'Danh sách trường thêm nhanh không hợp lệ.');
  if (patch.length > QUOTE_EXTRA_FIELDS_MAX) {
    fail(
      'EXTRA_FIELD_LIMIT',
      `Mỗi báo giá chỉ thêm nhanh tối đa ${QUOTE_EXTRA_FIELDS_MAX} trường.`,
    );
  }
  const defined = new Set(
    definitions
      .filter((definition) => definition.active)
      .map((definition) => foldLabel(definition.name)),
  );
  const before = new Map(
    previous.map((field) => [field.id, foldLabel(field.label)]),
  );
  const usedIds = new Set<string>();
  const usedLabels = new Set<string>();
  const result: QuoteExtraField[] = [];
  for (const item of patch as unknown[]) {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      fail('EXTRA_FIELD_INVALID', 'Trường thêm nhanh không hợp lệ.');
    const entry = item as Record<string, unknown>;
    if (typeof entry['label'] !== 'string')
      fail('EXTRA_FIELD_INVALID', 'Vui lòng nhập tên cho trường thêm nhanh.');
    const label = cleanText(entry['label']).replace(/\s+/g, ' ').trim();
    if (!label)
      fail('EXTRA_FIELD_INVALID', 'Vui lòng nhập tên cho trường thêm nhanh.');
    if (label.length > QUOTE_EXTRA_FIELD_LABEL_MAX) {
      fail(
        'EXTRA_FIELD_INVALID',
        `Tên trường thêm nhanh tối đa ${QUOTE_EXTRA_FIELD_LABEL_MAX} ký tự.`,
      );
    }
    let type: QuoteExtraFieldType = 'TEXT';
    if (entry['type'] !== undefined && entry['type'] !== null) {
      const found = QUOTE_EXTRA_FIELD_TYPES.find(
        (candidate) => candidate === entry['type'],
      );
      if (!found)
        fail('EXTRA_FIELD_INVALID', `Kiểu của trường "${label}" không hợp lệ.`);
      type = found;
    }
    let id =
      typeof entry['id'] === 'string' ? entry['id'].trim().toLowerCase() : '';
    if (id && !ID_PATTERN.test(id))
      fail('EXTRA_FIELD_INVALID', 'Mã trường thêm nhanh không hợp lệ.');
    if (id && usedIds.has(id))
      fail('EXTRA_FIELD_INVALID', 'Mã trường thêm nhanh bị trùng.');
    while (!id || usedIds.has(id)) id = newId();
    const folded = foldLabel(label);
    if (usedLabels.has(folded))
      fail(
        'EXTRA_FIELD_DUPLICATE',
        `Tên trường "${label}" bị trùng, vui lòng đặt tên khác.`,
      );
    if (defined.has(folded) && before.get(id) !== folded) {
      fail(
        'EXTRA_FIELD_DEFINED',
        `"${label}" là trường cấu hình sẵn của báo giá, vui lòng nhập vào trường đó.`,
      );
    }
    usedIds.add(id);
    usedLabels.add(folded);
    result.push({
      id,
      label,
      type,
      value: valueOf(type, entry['value'], label),
    });
  }
  return result;
}

/** Nhãn đã dùng, nhiều nhất trước (gợi ý tên khi gõ). `rows` là cột `custom_fields` của các phiên bản. */
export function extraLabelCounts(
  rows: readonly unknown[],
): { label: string; count: number }[] {
  const counts = new Map<string, { label: string; count: number }>();
  for (const row of rows) {
    for (const field of decodeStoredCustomFields(row).extraFields) {
      const key = foldLabel(field.label);
      const found = counts.get(key);
      if (found) found.count += 1;
      else counts.set(key, { label: field.label, count: 1 });
    }
  }
  return [...counts.values()].sort(
    (a, b) => b.count - a.count || a.label.localeCompare(b.label, 'vi'),
  );
}
