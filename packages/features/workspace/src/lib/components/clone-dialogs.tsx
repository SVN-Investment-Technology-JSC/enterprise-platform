'use client';

import type { CloneProjectRequest, CloneWorkItemRequest, ProjectSummary, WorkItem } from '@enterprise-platform/contracts-workspace';
import { useEffect, useState } from 'react';
import {
  buildCloneItemBody,
  buildCloneProjectBody,
  cloneItemFormError,
  cloneProjectFormError,
  initialCloneItemForm,
  initialCloneProjectForm,
  type CloneItemForm,
  type CloneProjectForm,
} from '../clone-model';
import styles from '../workspace.module.scss';
import { Checkbox } from '../ui/checkbox';
import { DatePickField } from './date-pick-field';
import { Dialog, Field } from './dialog';
import { Input } from './form-controls';

export interface CloneProjectDialogProps {
  /** Dự án cần nhân bản (kể cả đã lưu trữ); vắng thì hộp thoại đóng. */
  readonly project?: Pick<ProjectSummary, 'id' | 'code' | 'name' | 'startDate'>;
  readonly onClose: () => void;
  /** Gọi API và điều hướng do trang cha làm; ném lỗi để hộp thoại hiện ngay trong hộp. */
  readonly onConfirm: (project: Pick<ProjectSummary, 'id' | 'code' | 'name' | 'startDate'>, body: CloneProjectRequest) => Promise<void>;
}

/**
 * Nhân bản dự án: chép thông tin chung, cây công việc và thành viên thành một dự án mới do người bấm làm chủ nhiệm.
 * Không chép tài liệu, chat, lịch, chi phí, khách hàng và hợp đồng, trạng thái và tiến độ.
 */
export function CloneProjectDialog({ project, onClose, onConfirm }: CloneProjectDialogProps) {
  const [form, setForm] = useState<CloneProjectForm>(() => initialCloneProjectForm(''));
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!project) return;
    setForm(initialCloneProjectForm(project.name));
    setError(undefined);
    setSubmitting(false);
  }, [project]);

  const set = (patch: Partial<CloneProjectForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setError(undefined);
  };

  const submit = async () => {
    if (!project) return;
    const problem = cloneProjectFormError(form, project);
    if (problem) {
      setError(problem);
      return;
    }
    setSubmitting(true);
    setError(undefined);
    try {
      await onConfirm(project, buildCloneProjectBody(form));
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? 'Không nhân bản được dự án.');
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={Boolean(project)}
      title={project ? `Nhân bản dự án ${project.code}` : 'Nhân bản dự án'}
      subtitle="Tạo dự án mới từ dự án này; bạn là chủ nhiệm của dự án mới."
      submitLabel="Nhân bản"
      submittingLabel="Đang nhân bản…"
      submitting={submitting}
      submitDisabled={!form.name.trim()}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <Field label="Tên dự án mới" required>
        <Input
          aria-label="Tên dự án mới"
          value={form.name}
          maxLength={180}
          disabled={submitting}
          onChange={(event) => set({ name: event.target.value })}
        />
      </Field>
      <Field label="Ngày bắt đầu mới" hint="Để trống là giữ nguyên ngày. Có ngày mới thì mọi ngày của dự án và công việc dời theo đúng khoảng chênh.">
        <DatePickField aria-label="Ngày bắt đầu mới" value={form.startDate} onChange={(value) => set({ startDate: value })} />
      </Field>
      <label className={styles.checkbox}>
        <Checkbox
          checked={form.copyTasks}
          disabled={submitting}
          onCheckedChange={(checked) => set({ copyTasks: Boolean(checked) })}
        />
        Chép công việc (cả cây việc con, bỏ việc đã huỷ)
      </label>
      <label className={styles.checkbox}>
        <Checkbox
          checked={form.copyMembers}
          disabled={submitting}
          onCheckedChange={(checked) => set({ copyMembers: Boolean(checked) })}
        />
        Chép thành viên (chủ nhiệm cũ thành quản lý)
      </label>
      <label className={styles.checkbox}>
        <Checkbox
          checked={form.copyTasks && form.keepAssignees}
          disabled={submitting || !form.copyTasks}
          onCheckedChange={(checked) => set({ keepAssignees: Boolean(checked) })}
        />
        Giữ người phụ trách công việc (người được giao sẽ nhận thông báo)
      </label>
      <p className={styles.fieldHint}>
        Không chép: tài liệu, chat, lịch, chi phí, khách hàng và hợp đồng, trạng thái và tiến độ.
      </p>
    </Dialog>
  );
}

export interface CloneWorkItemDialogProps {
  /** Công việc cần nhân bản; vắng thì hộp thoại đóng. */
  readonly item?: Pick<WorkItem, 'id' | 'code' | 'title'>;
  readonly onClose: () => void;
  readonly onConfirm: (item: Pick<WorkItem, 'id' | 'code' | 'title'>, body: CloneWorkItemRequest) => Promise<void>;
}

/** Nhân bản một công việc (kèm việc con) ngay dưới cùng cha, cùng dự án. */
export function CloneWorkItemDialog({ item, onClose, onConfirm }: CloneWorkItemDialogProps) {
  const [form, setForm] = useState<CloneItemForm>(() => initialCloneItemForm(''));
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!item) return;
    setForm(initialCloneItemForm(item.title));
    setError(undefined);
    setSubmitting(false);
  }, [item]);

  const set = (patch: Partial<CloneItemForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setError(undefined);
  };

  const submit = async () => {
    if (!item) return;
    const problem = cloneItemFormError(form);
    if (problem) {
      setError(problem);
      return;
    }
    setSubmitting(true);
    setError(undefined);
    try {
      await onConfirm(item, buildCloneItemBody(form));
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? 'Không nhân bản được công việc.');
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={Boolean(item)}
      title={item ? `Nhân bản công việc ${item.code}` : 'Nhân bản công việc'}
      subtitle="Bản sao nằm ngay dưới cùng công việc cha, chưa bắt đầu và tiến độ về 0."
      submitLabel="Nhân bản"
      submittingLabel="Đang nhân bản…"
      submitting={submitting}
      submitDisabled={!form.title.trim()}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <Field label="Tên bản sao" required>
        <Input
          aria-label="Tên bản sao"
          value={form.title}
          maxLength={200}
          disabled={submitting}
          onChange={(event) => set({ title: event.target.value })}
        />
      </Field>
      <label className={styles.checkbox}>
        <Checkbox
          checked={form.includeChildren}
          disabled={submitting}
          onCheckedChange={(checked) => set({ includeChildren: Boolean(checked) })}
        />
        Kèm việc con (bỏ việc đã huỷ)
      </label>
      <label className={styles.checkbox}>
        <Checkbox
          checked={form.keepAssignees}
          disabled={submitting}
          onCheckedChange={(checked) => set({ keepAssignees: Boolean(checked) })}
        />
        Giữ người phụ trách (người được giao sẽ nhận thông báo)
      </label>
      <Field label="Dời ngày dự kiến (ngày)" hint="Để trống là giữ nguyên ngày. Số âm là lùi ngày.">
        <Input
          aria-label="Dời ngày dự kiến (ngày)"
          inputMode="numeric"
          placeholder="Ví dụ 7 hoặc -3"
          value={form.shiftDays}
          disabled={submitting}
          onChange={(event) => set({ shiftDays: event.target.value })}
        />
      </Field>
    </Dialog>
  );
}
