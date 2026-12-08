import type {
  CloneProjectRequest,
  CloneProjectResult,
  CloneWorkItemRequest,
  CloneWorkItemResult,
} from '@enterprise-platform/contracts-workspace';

/**
 * Logic thuần của hộp thoại nhân bản dự án / công việc: tên mặc định, dựng body gửi server, kiểm đầu vào và câu báo kết quả.
 * Tách riêng khỏi giao diện để kiểm bằng test đơn vị.
 */

const COPY_SUFFIX = ' (bản sao)';
/** Giới hạn độ dài tên khớp server (`ProjectService.create` 180, `WorkItemService.create` 200). */
export const CLONE_PROJECT_NAME_MAX = 180;
export const CLONE_ITEM_TITLE_MAX = 200;
/** Khớp server: dời tối đa 3650 ngày (10 năm). */
export const CLONE_MAX_SHIFT_DAYS = 3650;

/** Tên mặc định của bản sao: "<tên gốc> (bản sao)", cắt bớt tên gốc nếu quá dài. */
export function defaultCloneName(original: string, max: number): string {
  const full = `${original}${COPY_SUFFIX}`;
  return full.length <= max ? full : `${original.slice(0, max - COPY_SUFFIX.length)}${COPY_SUFFIX}`;
}

export interface CloneProjectForm {
  readonly name: string;
  /** Ngày bắt đầu mới `YYYY-MM-DD`; rỗng là giữ nguyên ngày. */
  readonly startDate: string;
  readonly copyTasks: boolean;
  readonly copyMembers: boolean;
  readonly keepAssignees: boolean;
}

export function initialCloneProjectForm(projectName: string): CloneProjectForm {
  return {
    name: defaultCloneName(projectName, CLONE_PROJECT_NAME_MAX),
    startDate: '',
    copyTasks: true,
    copyMembers: true,
    keepAssignees: false,
  };
}

/** Lỗi nhập của form (tiếng Việt) hoặc `undefined` khi hợp lệ. */
export function cloneProjectFormError(
  form: CloneProjectForm,
  source: { readonly startDate?: string },
): string | undefined {
  if (!form.name.trim()) return 'Tên dự án mới không được để trống.';
  if (form.name.trim().length > CLONE_PROJECT_NAME_MAX) {
    return `Tên dự án dài tối đa ${CLONE_PROJECT_NAME_MAX} ký tự.`;
  }
  if (form.startDate && !source.startDate) {
    return 'Dự án gốc chưa có ngày bắt đầu nên không dời ngày được. Bỏ trống ô ngày bắt đầu.';
  }
  return undefined;
}

export function buildCloneProjectBody(form: CloneProjectForm): CloneProjectRequest {
  return {
    name: form.name.trim(),
    ...(form.startDate ? { startDate: form.startDate } : {}),
    copyTasks: form.copyTasks,
    copyMembers: form.copyMembers,
    // Giữ người phụ trách chỉ có nghĩa khi chép công việc.
    keepAssignees: form.copyTasks && form.keepAssignees,
  };
}

/** Câu báo sau khi nhân bản dự án: số việc đã chép, việc đã huỷ bị bỏ qua, việc lỗi, và thành viên. */
export function cloneProjectSummary(result: CloneProjectResult): { readonly text: string; readonly warning: boolean } {
  const parts: string[] = [`Đã tạo dự án ${result.project.code}`];
  const { created, skipped, failed } = result.tasks;
  if (created > 0 || skipped > 0 || failed > 0) {
    const detail = [`chép ${created} công việc`];
    if (skipped > 0) detail.push(`bỏ qua ${skipped} việc đã huỷ`);
    if (failed > 0) detail.push(`${failed} việc không chép được`);
    parts.push(detail.join(', '));
  }
  let warning = failed > 0;
  if (result.members) {
    if (result.members.failed) {
      parts.push('chưa chép được thành viên, thêm lại ở mục Thành viên');
      warning = true;
    } else {
      parts.push(`chép ${result.members.copied} thành viên`);
    }
  }
  return { text: `${parts.join('; ')}.`, warning };
}

/** Công việc nhân bản được: không phải việc đã huỷ (kể cả huỷ hiệu lực). Server cũng từ chối các việc này. */
export function canCloneWorkItem(item: { readonly status: string; readonly reversal?: unknown }): boolean {
  return item.status !== 'cancelled' && !item.reversal;
}

export interface CloneItemForm {
  readonly title: string;
  readonly includeChildren: boolean;
  readonly keepAssignees: boolean;
  /** Số ngày dời, gõ tay; rỗng là không dời. */
  readonly shiftDays: string;
}

export function initialCloneItemForm(itemTitle: string): CloneItemForm {
  return {
    title: defaultCloneName(itemTitle, CLONE_ITEM_TITLE_MAX),
    includeChildren: true,
    keepAssignees: false,
    shiftDays: '',
  };
}

/** Số ngày dời đã đọc từ ô nhập: `undefined` là không dời, `null` là nhập sai. */
export function parseShiftDays(raw: string): number | undefined | null {
  const text = raw.trim();
  if (!text) return undefined;
  if (!/^[-+]?\d+$/.test(text)) return null;
  const value = Number(text);
  return Math.abs(value) > CLONE_MAX_SHIFT_DAYS ? null : value;
}

export function cloneItemFormError(form: CloneItemForm): string | undefined {
  if (!form.title.trim()) return 'Tên bản sao không được để trống.';
  if (form.title.trim().length > CLONE_ITEM_TITLE_MAX) return `Tên công việc dài tối đa ${CLONE_ITEM_TITLE_MAX} ký tự.`;
  if (parseShiftDays(form.shiftDays) === null) {
    return `Số ngày dời phải là số nguyên, từ -${CLONE_MAX_SHIFT_DAYS} đến ${CLONE_MAX_SHIFT_DAYS}.`;
  }
  return undefined;
}

export function buildCloneItemBody(form: CloneItemForm): CloneWorkItemRequest {
  const shift = parseShiftDays(form.shiftDays);
  return {
    title: form.title.trim(),
    includeChildren: form.includeChildren,
    keepAssignees: form.keepAssignees,
    ...(typeof shift === 'number' && shift !== 0 ? { shiftDays: shift } : {}),
  };
}

export function cloneItemSummary(result: CloneWorkItemResult): { readonly text: string; readonly warning: boolean } {
  const parts = [`Đã nhân bản ${result.item.code}, chép ${result.created} công việc`];
  if (result.skipped > 0) parts.push(`bỏ qua ${result.skipped} việc đã huỷ`);
  if (result.failed > 0) parts.push(`${result.failed} việc không chép được`);
  return { text: `${parts.join(', ')}.`, warning: result.failed > 0 };
}
