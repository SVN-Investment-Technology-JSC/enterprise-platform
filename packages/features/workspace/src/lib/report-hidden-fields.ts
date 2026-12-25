import type { ReportSection } from '@enterprise-platform/contracts-workspace';

/** Nội dung đã bỏ của từng báo cáo, nhớ trong localStorage của trình duyệt (như thứ tự và độ rộng cột). */
const storageKey = (reportKey: string) => `workspace:report-center:${reportKey}:hidden-fields`;

export function readHiddenFields(reportKey: string): ReadonlySet<string> {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(storageKey(reportKey)) ?? '[]');
    return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

export function writeHiddenFields(reportKey: string, hidden: ReadonlySet<string>): void {
  try {
    if (hidden.size === 0) window.localStorage.removeItem(storageKey(reportKey));
    else window.localStorage.setItem(storageKey(reportKey), JSON.stringify([...hidden]));
  } catch {
    // Trình duyệt chặn lưu trữ: lựa chọn chỉ có hiệu lực trong phiên này.
  }
}

/** Phần còn được chọn: không bị bỏ cả phần, và còn ít nhất một trường (phần không có trường thì chỉ xét cả phần). */
export function isSectionShown(section: ReportSection, hidden: ReadonlySet<string>): boolean {
  return !hidden.has(section.id) && (section.fields.length === 0 || section.fields.some((field) => !hidden.has(field.id)));
}

/** Số mục đang bị bỏ trong báo cáo đang xem: phần bị bỏ hết tính một, phần còn lại tính theo trường. */
export function hiddenFieldCount(sections: readonly ReportSection[], hidden: ReadonlySet<string>): number {
  return sections.reduce((sum, section) => sum + (isSectionShown(section, hidden) ? section.fields.filter((field) => hidden.has(field.id)).length : 1), 0);
}

/** Bật, tắt cả phần: chỉ giữ mã của phần, bỏ mã từng trường cho gọn. */
export function toggleSection(section: ReportSection, hidden: ReadonlySet<string>, shown: boolean): Set<string> {
  const next = new Set(hidden);
  for (const field of section.fields) next.delete(field.id);
  if (shown) next.delete(section.id);
  else next.add(section.id);
  return next;
}

/** Bật, tắt một trường; bật trường của phần đang tắt thì chỉ trường đó hiện, tắt trường cuối cùng thì tắt cả phần. */
export function toggleField(section: ReportSection, fieldId: string, hidden: ReadonlySet<string>, shown: boolean): Set<string> {
  const next = new Set(hidden);
  if (next.delete(section.id)) for (const field of section.fields) next.add(field.id);
  if (shown) next.delete(fieldId);
  else next.add(fieldId);
  return section.fields.every((field) => next.has(field.id)) ? toggleSection(section, next, false) : next;
}
