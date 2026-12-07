'use client';

import type {
  DeleteProjectRequest,
  Project,
  ProjectDeletionCheck,
} from '@enterprise-platform/contracts-workspace';
import { useEffect, useState } from 'react';
import { ConfirmBox } from './confirm-box';
import { Field } from './dialog';

export interface DeleteProjectDialogProps {
  /** Dự án đã huỷ muốn xoá; vắng thì đóng hộp. */
  readonly project?: Pick<Project, 'id' | 'code' | 'name'>;
  readonly onClose: () => void;
  /** Hỏi server điều kiện xoá (lý do chặn, cảnh báo, hậu quả). */
  readonly loadCheck: (projectId: string) => Promise<ProjectDeletionCheck>;
  /** Ném lỗi ra để hộp hiện ngay (server vẫn kiểm lại điều kiện). */
  readonly onConfirm: (project: Pick<Project, 'id' | 'code' | 'name'>, body: DeleteProjectRequest) => Promise<void>;
}

const MAX_REASON = 1000;

/**
 * Xoá dự án đã huỷ. Xoá là ẩn dự án khỏi mọi màn hình (công việc, tài liệu, lịch, trao đổi, báo cáo của dự án ẩn theo), dữ
 * liệu vẫn nằm trong hệ thống và quản trị khôi phục được từ Thùng rác dự án; mã dự án không được dùng lại. Bắt buộc ghi lý
 * do và gõ đúng mã dự án; nếu còn dữ liệu liên kết đang hiệu lực thì hiện lý do bị chặn và khoá nút xoá.
 */
export function DeleteProjectDialog({ project, onClose, loadCheck, onConfirm }: DeleteProjectDialogProps) {
  const [reason, setReason] = useState('');
  const [code, setCode] = useState('');
  const [check, setCheck] = useState<ProjectDeletionCheck>();
  const [checking, setChecking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();

  const projectId = project?.id;
  useEffect(() => {
    setReason('');
    setCode('');
    setCheck(undefined);
    setError(undefined);
    if (!projectId) return undefined;
    let alive = true;
    setChecking(true);
    loadCheck(projectId)
      .then((result) => alive && setCheck(result))
      .catch((cause) => alive && setError((cause as { message?: string })?.message ?? 'Không kiểm tra được điều kiện xoá dự án.'))
      .finally(() => alive && setChecking(false));
    return () => {
      alive = false;
    };
  }, [projectId, loadCheck]);

  const blocked = Boolean(check && !check.canDelete);
  const ready =
    Boolean(project) &&
    !checking &&
    Boolean(check?.canDelete) &&
    reason.trim().length >= 3 &&
    code.trim() === project?.code;

  const submit = async () => {
    if (!project || !ready) return;
    setSubmitting(true);
    setError(undefined);
    try {
      await onConfirm(project, { reason: reason.trim(), confirmCode: code.trim() });
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? 'Không xoá được dự án.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ConfirmBox
      open={Boolean(project)}
      title={project ? `Bạn có chắc chắn muốn xoá dự án ${project.code} · ${project.name}?` : ''}
      message={
        check
          ? `Dự án sẽ bị ẩn khỏi mọi màn hình cùng ${check.workItemCount} công việc, ${check.documentCount} tài liệu và lịch của dự án; ${check.memberCount} thành viên không còn thấy dự án. Dữ liệu vẫn được giữ, quản trị khôi phục được từ Thùng rác dự án; mã dự án không được dùng lại.`
          : 'Dự án sẽ bị ẩn khỏi mọi màn hình cùng công việc, tài liệu và lịch của dự án. Dữ liệu vẫn được giữ, quản trị khôi phục được từ Thùng rác dự án; mã dự án không được dùng lại.'
      }
      confirmLabel="Xoá dự án"
      busy={submitting}
      confirmDisabled={!ready}
      error={error}
      onConfirm={() => void submit()}
      onCancel={onClose}
    >
      {checking ? <p style={{ margin: '0 0 10px', fontSize: 13 }}>Đang kiểm tra điều kiện xoá…</p> : null}
      {blocked ? (
        <div
          role="alert"
          style={{
            margin: '0 0 10px',
            padding: '8px 10px',
            borderRadius: 8,
            border: '1px solid #fecaca',
            background: '#fef2f2',
            color: '#7f1d1d',
            fontSize: 13,
          }}
        >
          <strong>Chưa xoá được dự án:</strong>
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {check?.blockers.map((blocker) => (
              <li key={`${blocker.key}:${blocker.message}`}>{blocker.message}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {check && check.warnings.length > 0 ? (
        <div
          style={{
            margin: '0 0 10px',
            padding: '8px 10px',
            borderRadius: 8,
            border: '1px solid #fed7aa',
            background: '#fff7ed',
            color: '#7c2d12',
            fontSize: 13,
          }}
        >
          <strong>Lưu ý (chưa kiểm tra được):</strong>
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {check.warnings.map((warning) => (
              <li key={`${warning.key}:${warning.message}`}>{warning.message}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <Field label="Lý do xoá" required hint="Được ghi vào nhật ký và gửi kèm thông báo cho chủ nhiệm và thành viên.">
        <textarea
          rows={3}
          value={reason}
          autoFocus
          maxLength={MAX_REASON}
          disabled={blocked}
          placeholder="VD: Tạo nhầm dự án, đã gộp sang dự án khác"
          onChange={(event) => setReason(event.target.value)}
        />
      </Field>
      <Field label={`Gõ mã dự án ${project?.code ?? ''} để xác nhận`} required>
        <input
          type="text"
          value={code}
          disabled={blocked}
          autoComplete="off"
          placeholder={project?.code}
          onChange={(event) => setCode(event.target.value)}
        />
      </Field>
    </ConfirmBox>
  );
}
