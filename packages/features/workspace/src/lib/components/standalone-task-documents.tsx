'use client';

import type { DocumentSummary } from '@enterprise-platform/contracts-workspace';
import { Download, Eye } from 'lucide-react';
import { useEffect, useState } from 'react';
import * as api from '../workspace-api';
import { formatDateTime } from '../workspace-labels';
import styles from '../workspace.module.scss';
import { Button } from '../ui/button';
import { DocumentPreview, isPreviewable, type PreviewTarget } from './document-preview';
import { FileTile, formatBytes } from './document-panel';
import { Tooltip } from './tooltip';
import type { DirectoryView } from './use-directory';

import { documentDragProps, downloadFromUrl } from '@enterprise-platform/shared-ui';
/**
 * Tài liệu đã gắn vào một Công việc khác: tên, dung lượng, người tải, thời điểm; xem trước và tải xuống như tài liệu
 * của công việc trong dự án. Chỉ đọc: việc ngoài dự án chưa có chỗ tải tệp lên. Việc chưa có tài liệu nào thì không vẽ.
 */
export function StandaloneTaskDocuments({
  taskId,
  directory,
}: {
  taskId: string;
  directory: DirectoryView;
}) {
  const [documents, setDocuments] = useState<readonly DocumentSummary[]>();
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string>();
  const [preview, setPreview] = useState<PreviewTarget>();

  useEffect(() => {
    let alive = true;
    setDocuments(undefined);
    setFailed(false);
    setError(undefined);
    setPreview(undefined);
    api
      .listStandaloneTaskDocuments(taskId)
      .then((result) => {
        if (alive) setDocuments(result.items);
      })
      .catch((cause) => {
        if (!alive) return;
        // Không có quyền xem tài liệu (`workspace.document.read`): không có khối này, không báo lỗi trên mọi việc.
        if ((cause as { code?: string })?.code === 'ACCESS_DENIED') setDocuments([]);
        else setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [taskId]);

  const download = async (documentId: string, versionId?: string) => {
    setError(undefined);
    try {
      const ticket = await api.getDownloadTicket(documentId, versionId);
      downloadFromUrl(ticket.downloadUrl, ticket.fileName);
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? 'Không tải xuống được.');
    }
  };

  if (!failed && (!documents || documents.length === 0)) return null;

  return (
    <section className={styles.panel} aria-label="Tài liệu của công việc">
      <h3>
        Tài liệu
        {documents ? <span className={styles.countPill}>{documents.length}</span> : null}
      </h3>
      {failed ? (
        <p className={styles.muted}>Không tải được tài liệu lúc này.</p>
      ) : (
        <ul className={styles.taskChildList}>
          {(documents ?? []).map((document) => {
            const version = document.currentVersion;
            // `sizeBytes` rỗng: lượt tải lên chưa xong, server từ chối ký URL.
            const pending = version?.sizeBytes == null;
            const fileName = version?.fileName ?? document.name;
            const canPreview = !pending && isPreviewable(version?.contentType, version?.fileName);
            const openPreview = () =>
              setPreview({
                documentId: document.id,
                title: document.name,
                subtitle: `Bản ${version?.versionNo ?? 1}`,
                fileName: version?.fileName,
                contentType: version?.contentType,
                sizeBytes: version?.sizeBytes,
              });
            return (
              <li
                key={document.id}
                {...documentDragProps(
                  pending
                    ? null
                    : {
                        projectId: document.projectId ?? '',
                        documentId: document.id,
                        name: fileName,
                        contentType: version?.contentType,
                        sizeBytes: version?.sizeBytes ?? undefined,
                      },
                )}
              >
                <div className="min-w-0 flex-1">
                  <Tooltip content={fileName}>
                    <button
                      type="button"
                      className={styles.docName}
                      disabled={pending}
                      onClick={() => (canPreview ? openPreview() : void download(document.id))}
                    >
                      <FileTile fileName={fileName} />
                      <span className={styles.docNameText}>{document.name}</span>
                      {pending ? <span className={styles.badgeWarn}>Chưa tải lên xong</span> : null}
                    </button>
                  </Tooltip>
                </div>
                <span className={styles.taskChildMeta}>
                  {version?.sizeBytes != null ? (
                    <span className={styles.muted}>{formatBytes(version.sizeBytes)}</span>
                  ) : null}
                  <span className={styles.muted}>
                    {directory.nameOf(version?.uploadedBy ?? document.createdBy)} ·{' '}
                    {formatDateTime(version?.createdAt ?? document.updatedAt)}
                  </span>
                  {canPreview ? (
                    <Tooltip content="Xem trước">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        type="button"
                        aria-label={`Xem trước ${document.name}`}
                        onClick={openPreview}
                      >
                        <Eye size={14} />
                      </Button>
                    </Tooltip>
                  ) : null}
                  <Tooltip content={pending ? 'Phiên bản này chưa tải lên xong' : 'Tải xuống'}>
                    <span className={styles.tooltipAnchor}>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        type="button"
                        aria-label={`Tải xuống ${document.name}`}
                        disabled={pending}
                        onClick={() => void download(document.id)}
                      >
                        <Download size={14} />
                      </Button>
                    </span>
                  </Tooltip>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {error ? <p className={styles.textDanger}>{error}</p> : null}
      <DocumentPreview
        target={preview}
        onClose={() => setPreview(undefined)}
        onDownload={(documentId, versionId) => void download(documentId, versionId)}
      />
    </section>
  );
}
