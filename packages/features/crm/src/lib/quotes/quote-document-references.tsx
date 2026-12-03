'use client';

import {
  QUOTE_DOCUMENT_SOURCE_TYPES,
  type QuoteDocumentCandidate,
  type QuoteDocumentReference,
  type QuoteDocumentSourceType,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, toast, downloadFromUrl } from '@enterprise-platform/shared-ui';
import { Check, Download, Eye, FileText, Paperclip, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CrmDialog, Field } from '../components/crm-ui';
import { useDebounced } from '../components/use-debounced';
import {
  addQuoteDocumentReference,
  errorMessage,
  getQuoteDocumentReferenceDownload,
  listQuoteDocumentCandidates,
  listQuoteDocumentReferences,
  removeQuoteDocumentReference,
} from '../crm-api';
import { formatBytes } from '../documents/documents.model';
import styles from '../sales.module.scss';
import { EmptyState, FilePreview, IconAction, LoadingState, SearchInput, type PreviewFile } from '../ui';
import local from './quote-workspace.module.scss';

export const SOURCE_TYPE_LABELS: Readonly<Record<QuoteDocumentSourceType, string>> = {
  customer: 'Khách hàng',
  opportunity: 'Dự án',
  quote: 'Báo giá khác',
};

const ALL_SOURCES = '';
const sourceOptions = [
  { value: ALL_SOURCES, label: 'Tất cả nguồn' },
  ...QUOTE_DOCUMENT_SOURCE_TYPES.map((type) => ({
    value: type,
    label: SOURCE_TYPE_LABELS[type],
  })),
];

/** "2 KB · Khách hàng: Công ty A" (bỏ phần trống). */
function documentMeta(document: QuoteDocumentReference['document'], source: QuoteDocumentReference['source']): string {
  return [formatBytes(document.sizeBytes), `${SOURCE_TYPE_LABELS[source.entityType]}: ${source.label}`].filter(Boolean).join(' · ');
}

/**
 * Tài liệu tham chiếu của báo giá: danh sách (xem trước ngay trên trang, tải, gỡ) và nút "Chọn từ tài liệu có sẵn".
 * Ẩn nút chọn, gỡ khi không có `crm.document.write`; server vẫn kiểm quyền.
 */
export function QuoteDocumentReferences({ quoteId, canWrite }: { quoteId: string; canWrite: boolean }) {
  const [references, setReferences] = useState<readonly QuoteDocumentReference[]>();
  const [error, setError] = useState<string>();
  const [picking, setPicking] = useState(false);
  const [previewIndex, setPreviewIndex] = useState<number>();

  const reload = useCallback(
    () =>
      listQuoteDocumentReferences(quoteId)
        .then((rows) => {
          setReferences(rows);
          setError(undefined);
        })
        .catch((cause) => {
          setReferences((current) => current ?? []);
          setError(errorMessage(cause, 'Không tải được tài liệu tham chiếu.'));
        }),
    [quoteId],
  );
  useEffect(() => {
    void reload();
  }, [reload]);

  // Đường dẫn tải có hạn nên lấy lại mỗi lần mở tệp.
  const previewFiles = useMemo<PreviewFile[]>(
    () =>
      (references ?? []).map((reference) => ({
        id: reference.id,
        name: reference.document.fileName || reference.document.name,
        contentType: reference.document.contentType,
        size: reference.document.sizeBytes,
        resolveUrl: () => getQuoteDocumentReferenceDownload(quoteId, reference.id).then((ticket) => ticket.downloadUrl),
      })),
    [references, quoteId],
  );

  async function download(reference: QuoteDocumentReference) {
    try {
      const ticket = await getQuoteDocumentReferenceDownload(quoteId, reference.id);
      downloadFromUrl(ticket.downloadUrl, ticket.fileName);
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không tải xuống được tài liệu.'));
    }
  }

  async function remove(reference: QuoteDocumentReference) {
    try {
      setReferences(await removeQuoteDocumentReference(quoteId, reference.id));
      toast.success('Đã gỡ tài liệu khỏi báo giá.');
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không gỡ được tài liệu.'));
    }
  }

  return (
    <section className={local.block} aria-label="Tài liệu tham chiếu">
      <div className={local.blockHead}>
        <div>
          <h3 className={local.blockTitle}>Tài liệu có sẵn đính kèm</h3>
          <p className={local.hint}>Tài liệu của khách hàng, dự án hoặc báo giá khác gửi kèm báo giá này; tài liệu gốc giữ nguyên.</p>
        </div>
        {canWrite ? (
          <button type="button" className={styles.buttonGhost} onClick={() => setPicking(true)}>
            <Paperclip size={14} aria-hidden="true" /> Chọn từ tài liệu có sẵn
          </button>
        ) : null}
      </div>
      {error ? <p className={styles.alert}>{error}</p> : null}
      {references === undefined ? (
        <LoadingState lines={2} label="Đang tải tài liệu" />
      ) : references.length ? (
        <ul className={local.fileList} aria-label="Tài liệu đã đính kèm">
          {references.map((reference, index) => (
            <li key={reference.id} className={local.fileItem}>
              <button type="button" className={local.fileMain} title="Xem trước" onClick={() => setPreviewIndex(index)}>
                <FileText size={18} aria-hidden="true" className={local.fileIcon} />
                <span className={local.fileText}>
                  <span className={local.fileName}>{reference.document.name}</span>
                  <span className={local.fileMeta}>{documentMeta(reference.document, reference.source)}</span>
                </span>
              </button>
              <span className={local.fileActions}>
                <IconAction label="Xem trước" icon={<Eye size={15} />} onClick={() => setPreviewIndex(index)} />
                <IconAction label="Tải xuống" icon={<Download size={15} />} onClick={() => void download(reference)} />
                {canWrite ? (
                  <IconAction
                    label="Gỡ"
                    icon={<Trash2 size={15} />}
                    danger
                    confirm={{ title: 'Gỡ tài liệu này khỏi báo giá?', description: 'Tài liệu gốc vẫn được giữ.', okText: 'Gỡ', onConfirm: () => remove(reference) }}
                  />
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState compact title="Chưa có tài liệu có sẵn nào được đính kèm." icon={<Paperclip size={20} />} />
      )}
      {previewIndex !== undefined && previewFiles[previewIndex] ? (
        <FilePreview files={previewFiles} index={previewIndex} onIndexChange={setPreviewIndex} onClose={() => setPreviewIndex(undefined)} />
      ) : null}
      {picking ? <DocumentPickerDialog quoteId={quoteId} onClose={() => setPicking(false)} onChanged={(rows) => setReferences(rows)} /> : null}
    </section>
  );
}

/** Hộp thoại chọn tài liệu có sẵn từ khách hàng, dự án hoặc báo giá khác cùng dự án. */
export function DocumentPickerDialog({
  quoteId,
  onClose,
  onChanged,
}: {
  quoteId: string;
  onClose: () => void;
  onChanged: (references: QuoteDocumentReference[]) => void;
}) {
  const [sourceType, setSourceType] = useState<string>(ALL_SOURCES);
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search, 300);
  const [candidates, setCandidates] = useState<QuoteDocumentCandidate[]>();
  const [error, setError] = useState<string>();
  const [attachingId, setAttachingId] = useState<string>();

  const load = useCallback(() => {
    listQuoteDocumentCandidates(quoteId, {
      sourceType: (sourceType || undefined) as QuoteDocumentSourceType | undefined,
      search: debounced.trim() || undefined,
    })
      .then((rows) => {
        setCandidates(rows);
        setError(undefined);
      })
      .catch((cause) => {
        setCandidates([]);
        setError(errorMessage(cause, 'Không tải được danh sách tài liệu.'));
      });
  }, [quoteId, sourceType, debounced]);
  useEffect(() => load(), [load]);

  async function attach(candidate: QuoteDocumentCandidate) {
    setAttachingId(candidate.document.id);
    try {
      onChanged(await addQuoteDocumentReference(quoteId, { documentId: candidate.document.id }));
      toast.success('Đã đính kèm tài liệu vào báo giá.');
      setCandidates((current) => current?.map((item) => (item.document.id === candidate.document.id ? { ...item, attached: true } : item)));
    } catch (cause) {
      setError(errorMessage(cause, 'Không đính kèm được tài liệu.'));
    } finally {
      setAttachingId(undefined);
    }
  }

  return (
    <CrmDialog
      open
      wide
      title="Chọn từ tài liệu có sẵn"
      subtitle="Bấm Đính kèm ở từng tài liệu; đính kèm xong là lưu ngay."
      submitLabel="Xong"
      cancelLabel="Đóng"
      error={error}
      onClose={onClose}
      onSubmit={onClose}
    >
      <div className={styles.fieldGrid}>
        <Field label="Nguồn tài liệu">
          <SearchableSelect options={sourceOptions} value={sourceType} onChange={setSourceType} />
        </Field>
        <Field label="Tìm tài liệu">
          <SearchInput value={search} onChange={setSearch} placeholder="Tên tài liệu hoặc tên file" aria-label="Tìm tài liệu" />
        </Field>
      </div>
      {candidates === undefined ? (
        <LoadingState lines={3} label="Đang tải tài liệu" />
      ) : candidates.length ? (
        <ul className={local.fileList} aria-label="Tài liệu ứng viên">
          {candidates.map((candidate) => (
            <li key={candidate.document.id} className={local.fileItem}>
              <span className={local.fileMain}>
                <FileText size={18} aria-hidden="true" className={local.fileIcon} />
                <span className={local.fileText}>
                  <span className={local.fileName}>{candidate.document.name}</span>
                  <span className={local.fileMeta}>{documentMeta(candidate.document, candidate.source)}</span>
                </span>
              </span>
              <span className={local.fileActions}>
                {candidate.attached ? (
                  <span className={local.attachedTag}>
                    <Check size={13} aria-hidden="true" /> Đã đính kèm
                  </span>
                ) : (
                  <button
                    type="button"
                    className={styles.buttonGhost}
                    disabled={attachingId === candidate.document.id}
                    onClick={() => void attach(candidate)}
                  >
                    Đính kèm
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState compact title="Không có tài liệu nào phù hợp" description="Thử chọn nguồn khác hoặc tìm bằng từ khác." />
      )}
    </CrmDialog>
  );
}
