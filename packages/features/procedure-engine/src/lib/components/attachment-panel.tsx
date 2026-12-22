'use client';

import {
  isProcedureHistoryInstance,
  type ProcedureAttachment,
  type ProcedureInstance,
} from '@enterprise-platform/contracts-procedure-engine';
import { FileDropZone, SearchableSelect, formatDateTime, toast } from '@enterprise-platform/shared-ui';
import { Download, Eye, FilePlus, FileText, Trash2 } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { useFilePreview } from '../file-preview/file-preview-dialog';
import { DeleteAttachmentDialog } from './delete-attachment-dialog';
import styles from './workspace-board.module.scss';

function formatSize(bytes?: number): string {
  if (!bytes) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Định dạng nhận khi bổ sung tài liệu: dùng chung cho nút chọn tệp và kéo thả. */
const SUPPLEMENT_ACCEPT = '.jpg,.jpeg,.png,.pdf,.docx,.xlsx,.txt,.csv';

/** Thẻ nguồn của tệp: tải ở bước nào, bổ sung ngoài bước, hay do hệ thống sinh. */
export function attachmentOriginTag(
  file: ProcedureAttachment,
  steps: ProcedureInstance['steps'],
): { label: string; title: string; kind: 'step' | 'supplement' | 'system' } {
  if (file.stepInstanceId) {
    const step = steps.find((candidate) => candidate.id === file.stepInstanceId);
    return {
      kind: 'step',
      label: step ? `Bước ${step.order}` : 'Bước',
      title: step ? `Tải lên ở bước ${step.order}: ${step.name}` : 'Tải lên ở một bước đã đổi',
    };
  }
  if (file.origin === 'system') {
    return { kind: 'system', label: 'Hệ thống', title: 'Hệ thống tự sinh (bảng kê…)' };
  }
  return { kind: 'supplement', label: 'Bổ sung', title: 'Tài liệu bổ sung, không thuộc bước nào' };
}

export function AttachmentPanel({
  instance,
  attachments,
  uploaderName,
  busy,
  onSupplement,
  onDelete,
}: {
  instance: ProcedureInstance;
  attachments: readonly ProcedureAttachment[];
  /** Tên người tải tệp; không tra được thì không hiện (không in mã người dùng). */
  uploaderName?: (userId: string) => string | undefined;
  busy?: string;
  onUpload?: (file: File) => void;
  /** Bổ sung tài liệu ngoài bước; chỉ hiện khi người này được bổ sung (`canSupplement`). */
  onSupplement?: (file: File) => void;
  /**
   * Xoá một tệp (xoá mềm, kèm lý do tuỳ chọn); nút chỉ hiện ở tệp có `canDelete` do server tính. Trả Promise và từ chối
   * với thông báo lỗi của server để hộp xác nhận hiển thị.
   */
  onDelete?: (file: ProcedureAttachment, reason: string) => Promise<void>;
}) {
  const [stepFilter, setStepFilter] = useState('all');
  const [deleting, setDeleting] = useState<ProcedureAttachment>();
  const { preview, openPreview } = useFilePreview();
  const picker = useRef<HTMLInputElement>(null);
  const canSupplement = Boolean(onSupplement && instance.authorization?.canSupplement);
  const supplementing = busy === `supplement:${instance.id}`;
  // Hồ sơ lịch sử 1Office: tệp chuyển sang không gắn bước nào, nên không có thẻ nguồn ("Bổ sung") và bộ lọc giai đoạn.
  const history = isProcedureHistoryInstance(instance);

  const mine = useMemo(
    () => attachments.filter((item) => item.instanceId === instance.id),
    [attachments, instance.id],
  );

  const visible = useMemo(
    () =>
      mine.filter((file) => {
        // Hồ sơ lịch sử không có bộ lọc giai đoạn: bỏ qua lựa chọn còn sót từ hồ sơ mở trước đó.
        if (history || stepFilter === 'all') return true;
        if (stepFilter === 'unassigned') return !file.stepInstanceId;
        return file.stepInstanceId === stepFilter;
      }),
    [mine, stepFilter, history],
  );

  // Kéo tệp từ máy thả vào khung = bấm "Bổ sung tài liệu" rồi chọn các tệp đó (cùng định dạng nhận).
  return (
    <FileDropZone
      as="article"
      className={styles.panel}
      disabled={!canSupplement || supplementing}
      accept={SUPPLEMENT_ACCEPT}
      onFiles={(files) => {
        for (const file of files) onSupplement?.(file);
      }}
      onNotice={(message) => toast.warning(message)}
    >
      <header className={styles.panelHead}>
        <div>
          <h3 className={styles.panelTitle}>Tệp &amp; Tài liệu đính kèm</h3>
        </div>

        {canSupplement ? (
          <>
            <input
              ref={picker}
              type="file"
              hidden
              multiple
              accept={SUPPLEMENT_ACCEPT}
              onChange={(event) => {
                for (const file of Array.from(event.target.files ?? [])) onSupplement?.(file);
                event.target.value = '';
              }}
            />
            <button
              type="button"
              className={styles.fileActionBtn}
              disabled={supplementing}
              title="Chọn tệp, hoặc kéo thả tệp vào khung này"
              onClick={() => picker.current?.click()}
            >
              <FilePlus size={13} strokeWidth={2} />
              <span>{supplementing ? 'Đang tải…' : 'Bổ sung tài liệu'}</span>
            </button>
          </>
        ) : null}

        {history ? null : (
          <SearchableSelect
            className={styles.filterCombo}
            clearable={false}
            value={stepFilter}
            options={[
              { value: 'all', label: `Tất cả giai đoạn (${mine.length})` },
              { value: 'unassigned', label: 'Bổ sung / chung' },
              ...instance.steps.map((step) => ({
                value: step.id,
                label: `${step.order}. ${step.name}`,
              })),
            ]}
            onChange={(value) => setStepFilter(value || 'all')}
          />
        )}
      </header>

      {visible.length === 0 ? (
        <p className={styles.panelHint}>
          {mine.length === 0 ? 'Chưa có tệp nào.' : 'Không có tệp ở giai đoạn đang lọc.'}
        </p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '10px' }}>
          {visible.map((file) => {
            const origin = attachmentOriginTag(file, instance.steps);
            const uploader = uploaderName?.(file.uploadedBy);
            return (
            <div key={file.id} className={styles.fileCardItem}>
              <div className={styles.fileCardInfo}>
                <div className={styles.fileCardIconWrap}>
                  <FileText size={18} strokeWidth={2} />
                </div>
                <div className={styles.fileCardDetails}>
                  <span className={styles.fileCardName} title={file.fileName}>
                    {file.fileName}
                    {history ? null : (
                      <span
                        className={
                          origin.kind === 'supplement'
                            ? `${styles.fileOriginTag} ${styles.fileOriginTagSupplement}`
                            : styles.fileOriginTag
                        }
                        title={origin.title}
                      >
                        {origin.label}
                      </span>
                    )}
                  </span>
                  <span className={styles.fileCardMeta}>
                    <span>{formatSize(file.sizeBytes)}</span>
                    {uploader ? (
                      <>
                        <span>·</span>
                        <span>{uploader}</span>
                      </>
                    ) : null}
                    <span>·</span>
                    <span>{formatDateTime(file.createdAt)}</span>
                  </span>
                </div>
              </div>

              <div className={styles.fileCardActions}>
                {file.downloadUrl ? (
                  <>
                    <button
                      type="button"
                      className={`${styles.fileActionBtn} ${styles.fileActionBtnPrimary}`}
                      title="Xem trước tệp ngay trong trang"
                      onClick={() => openPreview(visible, file.id)}
                    >
                      <Eye size={13} strokeWidth={2} />
                      <span>Xem trực tiếp</span>
                    </button>
                    <a
                      href={file.downloadUrl}
                      download={file.fileName}
                      className={styles.fileActionBtn}
                      title="Tải tệp về máy"
                    >
                      <Download size={13} strokeWidth={2} />
                      <span>Tải về</span>
                    </a>
                  </>
                ) : (
                  <span style={{ fontSize: '12px', color: '#94a3b8' }}>Đang xử lý link...</span>
                )}
                {onDelete && file.canDelete && !history ? (
                  <button
                    type="button"
                    className={`${styles.fileActionBtn} ${styles.fileActionBtnDanger}`}
                    title="Xoá tệp tải lên nhầm"
                    aria-label={`Xoá ${file.fileName}`}
                    onClick={() => setDeleting(file)}
                  >
                    <Trash2 size={13} strokeWidth={2} />
                    <span>Xoá</span>
                  </button>
                ) : null}
              </div>
            </div>
            );
          })}
        </div>
      )}
      {preview}
      {deleting && onDelete ? (
        <DeleteAttachmentDialog file={deleting} onClose={() => setDeleting(undefined)} onDelete={onDelete} />
      ) : null}
    </FileDropZone>
  );
}
