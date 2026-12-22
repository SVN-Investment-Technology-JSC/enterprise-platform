/**
 * Ô tìm kiếm của trang danh sách "Dự án" (thay nút "Lọc sâu"): một ô gõ chữ, chọn "Tìm theo" những trường nào, giống ô tìm của
 * "Công việc của tôi". Tìm ngay trên danh sách đã tải (không gọi máy chủ). Luật khớp dùng chung với Công việc (`search-match` của
 * contracts-workspace): mỗi từ khớp ĐẦU một từ (gõ "hong" không ra "Phòng"), gõ có dấu thì so cả dấu, gõ không dấu thì như cũ ("dich vu"
 * khớp "Dịch vụ"); mã dự án khớp bất kỳ đoạn nào. Nhiều từ thì dự án phải chứa TẤT CẢ các từ. Kết quả xếp theo độ liên quan
 * (`projectSearchScore`): cụm từ liền nhau trong tên lên đầu.
 */
import { compileSearch, searchScore, type SearchField } from '@enterprise-platform/contracts-workspace';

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

function fieldsOf(project: SearchableProject, field: ProjectSearchField, context: ProjectSearchContext): SearchField[] {
  switch (field) {
    case 'code':
      return [{ text: project.code, substring: true }];
    case 'name':
      return [{ text: project.name, primary: true }];
    case 'description':
      return [{ text: project.description ?? '' }];
    case 'customer':
      return [{ text: context.customerName(project.customerId) }];
    case 'owner':
      return [{ text: context.personName(project.ownerUserId) }];
    case 'tag':
      return (project.tagIds ?? []).map((tagId) => ({ text: context.tagName(tagId) }));
  }
}

/** Điểm liên quan của dự án với ô tìm: 0 là không khớp; ô trống thì mọi dự án đều 1. */
export function projectSearchScore(project: SearchableProject, search: ProjectSearch, context: ProjectSearchContext): number {
  const compiled = compileSearch(search.q, PROJECT_SEARCH_MAX_LENGTH);
  if (!compiled) return 1;
  return searchScore(compiled, search.fields.flatMap((field) => fieldsOf(project, field, context)));
}

/** Dự án có khớp ô tìm không. Ô trống khớp mọi dự án. */
export function matchProjectSearch(project: SearchableProject, search: ProjectSearch, context: ProjectSearchContext): boolean {
  return projectSearchScore(project, search, context) > 0;
}
