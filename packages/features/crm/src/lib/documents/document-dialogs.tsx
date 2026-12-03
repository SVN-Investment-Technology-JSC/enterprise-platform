'use client';

import {
  CRM_DOCUMENT_AUDIENCES,
  type CrmDocument,
  type CrmDocumentAudience,
  type CrmDocumentDetail,
  type CrmDocumentEntityType,
  type CrmDocumentFolder,
  type CrmDocumentType,
  type CrmDocumentVersion,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, toast, downloadFromUrl } from '@enterprise-platform/shared-ui';
import { Download, Eye, FileText, UploadCloud } from 'lucide-react';
import { useMemo, useReducer, useRef, useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import {
  completeDocumentUpload,
  createDocument,
  createDocumentFolder,
  createDocumentVersion,
  errorMessage,
  getDocumentDownload,
} from '../crm-api';
import { personName } from '../sales.model';
import { useCrm } from '../crm-context';
import styles from '../sales.module.scss';
import { DataTable, DateCell, FormSection, IconAction, PersonChip, TextCell, actionsColumn, type DataColumn, type PreviewFile } from '../ui';
import local from './documents.module.scss';
import {
  DOCUMENT_AUDIENCE_LABELS,
  UPLOAD_IDLE,
  formatBytes,
  isUploadBusy,
  uploadPhaseLabel,
  uploadReducer,
  validateUploadFile,
  type FolderOption,
} from './documents.model';
import { runUpload } from './run-upload';
import { putFileToSignedUrl } from './upload-file';

export const audienceOptions = CRM_DOCUMENT_AUDIENCES.map((value) => ({ value, label: DOCUMENT_AUDIENCE_LABELS[value] }));

/** Đuôi tệp cho hộp chọn tệp của trình duyệt (máy chủ vẫn kiểm loại nội dung). */
const ACCEPT = '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip,.jpg,.jpeg,.png,.webp,.csv,.txt';

/** Mở file bằng URL ký ngắn hạn (mỗi lần bấm xin URL mới, không lưu lại). */
export async function openDownload(documentId: string, version?: number): Promise<void> {
  try {
    const ticket = await getDocumentDownload(documentId, version);
    downloadFromUrl(ticket.downloadUrl, ticket.fileName);
  } catch (cause) {
    toast.error(errorMessage(cause, 'Không tải xuống được tài liệu.'));
  }
}

/**
 * Tệp cho `FilePreview`: đường dẫn xin mới mỗi lần mở (vé tải xuống hết hạn sau vài phút). Không truyền `version`
 * là bản hiện hành.
 */
export function documentPreviewFile(
  doc: Pick<CrmDocument, 'id' | 'name' | 'fileName' | 'contentType' | 'sizeBytes'>,
  version?: Pick<CrmDocumentVersion, 'versionNo' | 'fileName' | 'contentType' | 'sizeBytes'>,
): PreviewFile {
  return {
    id: version ? `${doc.id}:${version.versionNo}` : doc.id,
    name: version ? `${doc.name} · Bản ${version.versionNo}` : doc.name,
    contentType: version?.contentType ?? doc.contentType,
    size: version ? version.sizeBytes : doc.sizeBytes,
    resolveUrl: () => getDocumentDownload(doc.id, version?.versionNo).then((ticket) => ticket.downloadUrl),
  };
}

function UploadProgress({ state }: { state: ReturnType<typeof uploadReducer> }) {
  if (state.phase === 'idle' || state.phase === 'error') return null;
  return (
    <div className={local.progress} aria-live="polite">
      {state.phase === 'uploading' || state.phase === 'confirming' ? (
        <div className={local.progressTrack} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={state.percent}>
          <div className={local.progressBar} style={{ width: `${state.percent}%` }} />
        </div>
      ) : null}
      <span className={styles.muted}>{uploadPhaseLabel(state)}</span>
    </div>
  );
}

/**
 * Ô chọn tệp: kéo thả hoặc bấm để chọn; chọn xong hiện tên, dung lượng và nút "Đổi tệp". Tệp sai loại, quá lớn báo
 * ngay dưới ô, không đợi bấm Tải lên.
 */
export function FileDrop({
  file,
  onPick,
  disabled,
  label = 'Chọn file',
  error,
}: {
  file?: File;
  onPick: (file: File) => void;
  disabled?: boolean;
  label?: string;
  error?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const choose = () => inputRef.current?.click();
  return (
    <div
      className={[local.dropZone, over ? local.dropZoneOver : '', error ? local.dropZoneError : ''].filter(Boolean).join(' ')}
      onDragOver={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!disabled) setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setOver(false);
        const dropped = event.dataTransfer.files?.[0];
        if (!disabled && dropped) onPick(dropped);
      }}
    >
      <input
        ref={inputRef}
        className={local.fileInput}
        type="file"
        accept={ACCEPT}
        aria-label={label}
        disabled={disabled}
        onChange={(event) => {
          const picked = event.target.files?.[0];
          if (picked) onPick(picked);
          event.target.value = '';
        }}
      />
      {file ? (
        <div className={local.picked}>
          <span className={local.pickedIcon} aria-hidden>
            <FileText size={18} />
          </span>
          <span className={local.pickedText}>
            <strong className={local.fileName}>{file.name}</strong>
            <span className={styles.muted}>{formatBytes(file.size)}</span>
          </span>
          <button type="button" className={styles.buttonGhost} disabled={disabled} onClick={choose}>
            Đổi tệp
          </button>
        </div>
      ) : (
        <button type="button" className={local.dropButton} disabled={disabled} onClick={choose}>
          <UploadCloud size={22} aria-hidden />
          <strong>Kéo thả tệp vào đây hoặc bấm để chọn</strong>
          <span className={styles.muted}>Tối đa 50 MB. PDF, Word, Excel, PowerPoint, ZIP, ảnh, CSV, văn bản.</span>
        </button>
      )}
      {error ? (
        <span className={styles.fieldError} role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}

/** Tải lên tài liệu mới vào một đối tượng. `initialFile`: tệp vừa kéo thả vào danh sách. */
export function UploadDocumentDialog({
  entityType,
  entityId,
  folderId,
  types,
  folderChoices,
  initialFile,
  onClose,
  onUploaded,
}: {
  entityType: CrmDocumentEntityType;
  entityId: string;
  folderId: string | null;
  types: readonly CrmDocumentType[];
  folderChoices: readonly FolderOption[];
  initialFile?: File;
  onClose: () => void;
  onUploaded: () => void;
}) {
  const [file, setFile] = useState<File | undefined>(initialFile);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [documentTypeId, setDocumentTypeId] = useState('');
  const [folder, setFolder] = useState(folderId ?? '');
  const [audience, setAudience] = useState<CrmDocumentAudience>('internal');
  const [fileError, setFileError] = useState<string | undefined>(() => (initialFile ? validateUploadFile(initialFile) : undefined));
  const [state, dispatch] = useReducer(uploadReducer, UPLOAD_IDLE);
  const busy = isUploadBusy(state);
  const dirty =
    Boolean(file) || Boolean(name.trim()) || Boolean(description.trim()) || Boolean(documentTypeId) || folder !== (folderId ?? '') || audience !== 'internal';
  const typeOptions = useMemo(() => types.filter((type) => type.active).map((type) => ({ value: type.id, label: type.name, badge: type.code })), [types]);

  async function submit() {
    if (!file) {
      setFileError('Chọn file cần tải lên.');
      return;
    }
    const result = await runUpload(file, {
      dispatch,
      requestTicket: async (meta) => {
        const created = await createDocument({
          entityType,
          entityId,
          folderId: folder || null,
          documentTypeId: documentTypeId || null,
          name: name.trim() || undefined,
          description: description.trim() || null,
          audience,
          ...meta,
        });
        return { uploadUrl: created.uploadUrl, versionId: created.version.id, documentId: created.document.id };
      },
      put: putFileToSignedUrl,
      complete: (documentId, versionId, sizeBytes) => completeDocumentUpload(documentId, versionId, { sizeBytes }),
    });
    if (result) {
      toast.success('Đã tải tài liệu lên.');
      onUploaded();
    }
  }

  return (
    <CrmDialog
      open
      wide
      title="Tải tài liệu lên"
      submitLabel="Tải lên"
      submitting={busy}
      submitDisabled={Boolean(fileError)}
      dirty={dirty}
      error={state.phase === 'error' ? state.error : undefined}
      notice={<UploadProgress state={state} />}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FileDrop
        file={file}
        disabled={busy}
        error={fileError}
        onPick={(picked) => {
          setFile(picked);
          setFileError(validateUploadFile(picked));
          dispatch({ type: 'reset' });
        }}
      />
      <FormSection>
        <Field label="Tên tài liệu" hint="Để trống thì lấy tên file.">
          <input className={styles.input} value={name} maxLength={200} disabled={busy} placeholder={file?.name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="Loại tài liệu">
          <SearchableSelect
            options={typeOptions}
            value={documentTypeId}
            placeholder="Chọn loại tài liệu"
            emptyText="Không có loại tài liệu phù hợp"
            clearable
            disabled={busy}
            onChange={setDocumentTypeId}
          />
        </Field>
        <Field label="Thư mục">
          <SearchableSelect
            options={[...folderChoices]}
            value={folder}
            placeholder="Thư mục gốc"
            emptyText="Không có thư mục phù hợp"
            clearable
            disabled={busy}
            onChange={setFolder}
          />
        </Field>
        <Field label="Đối tượng xem" hint={audience === 'customer' ? 'Tài liệu được phép gửi cho khách.' : 'Chỉ người trong công ty xem.'}>
          <SearchableSelect options={audienceOptions} value={audience} disabled={busy} onChange={(value) => setAudience((value || 'internal') as CrmDocumentAudience)} />
        </Field>
        <Field label="Mô tả" wide>
          <textarea className={styles.textarea} rows={2} maxLength={500} value={description} disabled={busy} onChange={(event) => setDescription(event.target.value)} />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}

/** Tải lên phiên bản mới của một tài liệu; lý do thay đổi là bắt buộc. */
export function NewVersionDialog({
  document,
  onClose,
  onUploaded,
}: {
  document: CrmDocument;
  onClose: () => void;
  onUploaded: () => void;
}) {
  const [file, setFile] = useState<File>();
  const [changeNote, setChangeNote] = useState('');
  const [fileError, setFileError] = useState<string>();
  const [noteError, setNoteError] = useState<string>();
  const [state, dispatch] = useReducer(uploadReducer, UPLOAD_IDLE);
  const busy = isUploadBusy(state);

  async function submit() {
    const missingNote = changeNote.trim() ? undefined : 'Nhập lý do có phiên bản mới.';
    if (!file) setFileError('Chọn file của phiên bản mới.');
    setNoteError(missingNote);
    if (!file || missingNote) return;
    const result = await runUpload(file, {
      dispatch,
      requestTicket: async (meta) => {
        const ticket = await createDocumentVersion(document.id, { ...meta, changeNote: changeNote.trim() });
        return { uploadUrl: ticket.uploadUrl, versionId: ticket.version.id, documentId: document.id };
      },
      put: putFileToSignedUrl,
      complete: (documentId, versionId, sizeBytes) => completeDocumentUpload(documentId, versionId, { sizeBytes }),
    });
    if (result) {
      toast.success('Đã tải phiên bản mới lên.');
      onUploaded();
    }
  }

  return (
    <CrmDialog
      open
      title="Tải phiên bản mới"
      subtitle={document.currentVersionNo ? `${document.name} · đang ở bản ${document.currentVersionNo}` : document.name}
      submitLabel="Tải lên"
      submitting={busy}
      submitDisabled={Boolean(file && fileError)}
      dirty={Boolean(file) || Boolean(changeNote.trim())}
      error={state.phase === 'error' ? state.error : undefined}
      notice={<UploadProgress state={state} />}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FileDrop
        file={file}
        disabled={busy}
        label="Chọn file phiên bản mới"
        error={fileError}
        onPick={(picked) => {
          setFile(picked);
          setFileError(validateUploadFile(picked));
          dispatch({ type: 'reset' });
        }}
      />
      <Field label="Lý do thay đổi" required error={noteError} hint="Ví dụ: cập nhật đơn giá theo báo giá mới.">
        <textarea
          className={styles.textarea}
          rows={3}
          maxLength={500}
          value={changeNote}
          disabled={busy}
          onChange={(event) => {
            setChangeNote(event.target.value);
            if (noteError && event.target.value.trim()) setNoteError(undefined);
          }}
        />
      </Field>
    </CrmDialog>
  );
}

/** Tạo thư mục (tối đa 5 cấp, máy chủ kiểm). */
export function FolderDialog({
  entityType,
  entityId,
  parentId,
  folderChoices,
  onClose,
  onCreated,
}: {
  entityType: CrmDocumentEntityType;
  entityId: string;
  parentId: string | null;
  folderChoices: readonly FolderOption[];
  onClose: () => void;
  onCreated: (folder: CrmDocumentFolder) => void;
}) {
  const [name, setName] = useState('');
  const [parent, setParent] = useState(parentId ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [nameError, setNameError] = useState<string>();
  const [error, setError] = useState<string>();

  async function submit() {
    if (!name.trim()) {
      setNameError('Nhập tên thư mục.');
      return;
    }
    setNameError(undefined);
    setSubmitting(true);
    try {
      onCreated(await createDocumentFolder({ entityType, entityId, parentId: parent || null, name: name.trim() }));
    } catch (cause) {
      setError(errorMessage(cause, 'Không tạo được thư mục.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      title="Thư mục mới"
      subtitle="Thư mục lồng nhau tối đa 5 cấp."
      submitLabel="Tạo thư mục"
      submitting={submitting}
      dirty={Boolean(name.trim()) || parent !== (parentId ?? '')}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection columns={1}>
        <Field label="Tên thư mục" required error={nameError}>
          <input className={styles.input} value={name} maxLength={100} placeholder="Ví dụ: Hồ sơ pháp lý" onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="Nằm trong">
          <SearchableSelect options={[...folderChoices]} value={parent} placeholder="Thư mục gốc" clearable emptyText="Không có thư mục phù hợp" onChange={setParent} />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}

/** Bảng phiên bản của một tài liệu, mới nhất trước; xem trước và tải xuống từng bản. */
export function VersionList({ detail, onPreview }: { detail: CrmDocumentDetail; onPreview?: (version: CrmDocumentVersion) => void }) {
  const { people } = useCrm();
  const done = useMemo(() => detail.versions.filter((version) => version.uploadedAt), [detail.versions]);
  const columns = useMemo<DataColumn<CrmDocumentVersion>[]>(
    () => [
      {
        title: 'Bản',
        dataIndex: 'versionNo',
        width: 130,
        render: (value: number) => (
          <span className={local.versionNo}>
            Bản {value}
            {value === detail.currentVersionNo ? <StatusPill tone="success">Hiện hành</StatusPill> : null}
          </span>
        ),
      },
      { title: 'Tệp', dataIndex: 'fileName', width: 220, render: (value: string) => <span className={local.fileName}>{value}</span> },
      { title: 'Dung lượng', dataIndex: 'sizeBytes', width: 110, align: 'right', render: (value: number | null) => <TextCell value={formatBytes(value)} /> },
      { title: 'Lý do thay đổi', dataIndex: 'changeNote', width: 220, render: (value: string | null) => <TextCell value={value} /> },
      {
        title: 'Người tải lên',
        dataIndex: 'createdBy',
        width: 170,
        sortValue: (row) => personName(people, row.createdBy),
        render: (value: string) => <PersonChip name={personName(people, value) || undefined} userId={value} size={22} />,
      },
      { title: 'Thời điểm', dataIndex: 'uploadedAt', width: 140, render: (value: string | null) => <DateCell value={value} withTime /> },
      actionsColumn<CrmDocumentVersion>(
        (row) => (
          <>
            {onPreview ? <IconAction label={`Xem trước bản ${row.versionNo}`} icon={<Eye size={15} />} onClick={() => onPreview(row)} /> : null}
            <IconAction label={`Tải xuống bản ${row.versionNo}`} icon={<Download size={15} />} onClick={() => void openDownload(detail.id, row.versionNo)} />
          </>
        ),
        80,
      ),
    ],
    [people, detail.id, detail.currentVersionNo, onPreview],
  );
  return (
    <DataTable<CrmDocumentVersion>
      tableId="crm.documents.versions"
      aria-label="Các phiên bản"
      rowKey="id"
      columns={columns}
      rows={done}
      clientSort
      noun="phiên bản"
      empty={{ title: 'Chưa có phiên bản nào được xác nhận', description: 'Phiên bản chỉ hiện sau khi tải file lên xong.' }}
    />
  );
}
