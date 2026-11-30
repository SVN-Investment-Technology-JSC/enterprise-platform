import { diffSelection } from './action-picker-model';

export type AuthorizationKind = 'roles' | 'permissions';

/** Bản nháp trong form tạo/sửa; `permissionIds` dùng cho vai trò, `actionKeys` cho permission. */
export interface EditorDraft {
  id?: string;
  name: string;
  key?: string;
  description: string;
  actionKeys: string[];
  permissionIds: string[];
}

export const emptyDraft: EditorDraft = {
  name: '',
  key: '',
  description: '',
  actionKeys: [],
  permissionIds: [],
};

export interface DraftChanges {
  readonly added: number;
  readonly removed: number;
  /** Tên hoặc mô tả khác với bản gốc (so sau khi cắt khoảng trắng đầu cuối). */
  readonly infoChanged: boolean;
  readonly dirty: boolean;
}

function selectionOf(kind: AuthorizationKind, draft: EditorDraft): readonly string[] {
  return kind === 'roles' ? draft.permissionIds : draft.actionKeys;
}

export function draftChanges(
  kind: AuthorizationKind,
  baseline: EditorDraft,
  draft: EditorDraft,
): DraftChanges {
  const { added, removed } = diffSelection(
    selectionOf(kind, baseline),
    selectionOf(kind, draft),
  );
  const infoChanged =
    baseline.name.trim() !== draft.name.trim() ||
    baseline.description.trim() !== draft.description.trim();
  return {
    added: added.length,
    removed: removed.length,
    infoChanged,
    dirty: infoChanged || added.length > 0 || removed.length > 0,
  };
}

/** Dòng tóm tắt ở thanh lưu: "Chưa có thay đổi" hoặc "Thay đổi: +N / -M". */
export function changeSummary(changes: DraftChanges): string {
  if (!changes.dirty) return 'Chưa có thay đổi';
  const base = `Thay đổi: +${changes.added} / -${changes.removed}`;
  return changes.infoChanged ? `${base}, có sửa thông tin định danh` : base;
}

/** Permission cần ít nhất một hành động; vai trò được phép chưa gắn Permission nào. */
export function isDraftValid(kind: AuthorizationKind, draft: EditorDraft): boolean {
  if (!draft.name.trim()) return false;
  return kind === 'permissions' ? draft.actionKeys.length > 0 : true;
}

export function canSaveDraft(
  kind: AuthorizationKind,
  creating: boolean,
  changes: DraftChanges,
  draft: EditorDraft,
): boolean {
  return isDraftValid(kind, draft) && (creating || changes.dirty);
}

/** Id của mục liền kề (ưu tiên mục sau, không có thì mục trước) để chọn sau khi xóa. */
export function adjacentId(ids: readonly string[], id: string): string | undefined {
  const index = ids.indexOf(id);
  if (index < 0) return undefined;
  return ids[index + 1] ?? ids[index - 1];
}
