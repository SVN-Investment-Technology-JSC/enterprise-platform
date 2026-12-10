/**
 * Ô tìm kiếm của trang danh sách "Dự án" (thay nút "Lọc sâu"): một ô gõ chữ, chọn "Tìm theo" những trường nào, giống ô tìm của
 * "Công việc của tôi". Tìm ngay trên danh sách đã tải (không gọi máy chủ), không phân biệt hoa thường và dấu: gõ "dich vu" vẫn
 * khớp "Dịch vụ". Nhiều từ thì dự án phải chứa TẤT CẢ các từ (mỗi từ ở trường nào cũng được trong các trường đã chọn).
 */
import { fold } from './project-filter.model';

/** Dự án trong danh sách chỉ có người chủ nhiệm (thành viên khác không nằm trong bản tóm tắt), nên "người" là chủ nhiệm. */
export const PROJECT_SEARCH_FIELDS = ['code', 'name', 'description', 'customer', 'owner', 'tag'] as const;
export type ProjectSearchField = (typeof PROJECT_SEARCH_FIELDS)[number];

export const PROJECT_SEARCH_LABELS: Record<ProjectSearchField, string> = {
  code: 'Mã dự án',
  name: 'Tên dự án',
  description: 'Mô tả',
  customer: 'Khách hàng',
  owner: 'Chủ nhiệm',
  tag: 'Nhãn',
};

export const PROJECT_SEARCH_MAX_LENGTH = 120;

export interface ProjectSearch {
  readonly q: string;
  readonly fields: readonly ProjectSearchField[];
}

export const EMPTY_PROJECT_SEARCH: ProjectSearch = { q: '', fields: PROJECT_SEARCH_FIELDS };

/** Phần của dự án mà ô tìm đọc (đủ cho `ProjectSummary`). */
export interface SearchableProject {
  readonly code: string;
  readonly name: string;
  readonly description?: string;
  readonly customerId?: string;
  readonly ownerUserId: string;
  readonly tagIds?: readonly string[];
}

export interface ProjectSearchContext {
  readonly customerName: (customerId: string | undefined) => string;
  readonly personName: (userId: string) => string;
  readonly tagName: (tagId: string) => string;
}

/** Đọc lại giá trị lưu (trí nhớ trang, dữ liệu hỏng): trường lạ bị bỏ, không còn trường nào thì dùng đủ cả. */
export function parseProjectSearch(value: unknown): ProjectSearch {
  if (!value || typeof value !== 'object') return EMPTY_PROJECT_SEARCH;
  const raw = value as { q?: unknown; fields?: unknown };
  const q = typeof raw.q === 'string' ? raw.q.slice(0, PROJECT_SEARCH_MAX_LENGTH) : '';
  const picked = Array.isArray(raw.fields)
    ? PROJECT_SEARCH_FIELDS.filter((field) => (raw.fields as unknown[]).includes(field))
    : [];
  return { q, fields: picked.length > 0 ? picked : PROJECT_SEARCH_FIELDS };
}

function valuesOf(project: SearchableProject, field: ProjectSearchField, context: ProjectSearchContext): string[] {
  switch (field) {
    case 'code':
      return [project.code];
    case 'name':
      return [project.name];
    case 'description':
      return [project.description ?? ''];
    case 'customer':
      return [context.customerName(project.customerId)];
    case 'owner':
      return [context.personName(project.ownerUserId)];
    case 'tag':
      return (project.tagIds ?? []).map((tagId) => context.tagName(tagId));
  }
}

/** Dự án có khớp ô tìm không. Ô trống khớp mọi dự án. */
export function matchProjectSearch(project: SearchableProject, search: ProjectSearch, context: ProjectSearchContext): boolean {
  const words = fold(search.q.trim()).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = fold(search.fields.flatMap((field) => valuesOf(project, field, context)).join(' \n '));
  return words.every((word) => haystack.includes(word));
}
