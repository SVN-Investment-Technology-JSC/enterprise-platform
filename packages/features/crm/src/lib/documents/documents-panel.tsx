'use client';

import type { CrmDocument, CrmDocumentDetail, CrmDocumentEntityType, CrmDocumentFolder, CrmDocumentType } from '@enterprise-platform/contracts-crm';
import { Popconfirm, SearchableSelect, formatDateTime, toast } from '@enterprise-platform/shared-ui';
import { Download, Eye, FileArchive, FileImage, FileText, FileVideo, FolderPlus, Lock, LockOpen, Plus, Trash2, Upload } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import { ConfirmDecision } from '../ui/confirm-decision';
import {
  deleteDocument,
  errorMessage,
  getDocument,
  listDocumentFolders,
  listDocumentTypes,
  listDocuments,
  lockDocument,
  setDocumentAudience,
  unlockDocument,
  updateDocument,
} from '../crm-api';
import { personName } from '../sales.model';
import { useCrm } from '../crm-context';
import styles from '../sales.module.scss';
import {
  Callout,
  Card,
  DataTable,
  DateCell,
  FilePreview,
  FilterBar,
  FilterItem,
  FormSection,
  IconAction,
  InfoItem,
  InfoList,
  LoadingState,
  PersonChip,
  SearchInput,
  TextCell,
  actionsColumn,
  previewKind,
  type DataColumn,
  type PreviewFile,
  type PreviewKind,
} from '../ui';
import { FolderDialog, NewVersionDialog, UploadDocumentDialog, VersionList, audienceOptions, documentPreviewFile, openDownload } from './document-dialogs';
import local from './documents.module.scss';
import {
  DOCUMENT_AUDIENCE_LABELS,
  FOLDER_ALL,
  FOLDER_ROOT,
  documentActions,
  folderLabel,
  folderOptions,
  formatBytes,
  isLocked,
  matchesDocumentSearch,
} from './documents.model';

const KIND_ICON: Record<PreviewKind, ReactNode> = {
  image: <FileImage size={16} />,
  pdf: <FileText size={16} />,
  text: <FileText size={16} />,
  video: <FileVideo size={16} />,
  audio: <FileVideo size={16} />,
  other: <FileArchive size={16} />,
};

function DocIcon({ name, contentType }: { name: string; contentType: string | null }) {
  const kind = previewKind(name, contentType);
  return (
    <span className={`${local.docIcon} ${local[`docIcon_${kind}`] ?? ''}`} aria-hidden>
      {KIND_ICON[kind]}
    </span>
  );
}

interface PreviewState {
  readonly files: readonly PreviewFile[];
  readonly index: number;
}

/**
 * Thành phần "Tài liệu" dùng chung cho mọi đối tượng CRM: tìm, lọc thư mục, loại, đối tượng xem; xem trước ảnh, PDF
 * ngay trên trang; kéo thả tệp vào danh sách để tải lên (URL ký); phiên bản, khoá. Nút ẩn theo quyền tài liệu;
 * máy chủ vẫn kiểm lại.
 */
export function DocumentsPanel({
  entityType,
  entityId,
  showTitle = false,
  onCountChange,
  onLayerChange,
}: {
  entityType: CrmDocumentEntityType;
  entityId: string;
  /** Hiện tiêu đề "Tài liệu" (khối nằm giữa các khối khác, không phải tab riêng). */
  showTitle?: boolean;
  /** Báo số tài liệu (khi không lọc theo thư mục, loại, đối tượng xem) để hiện trên tab. */
  onCountChange?: (count: number) => void;
  /**
   * Báo đang mở hộp con (tải lên, chi tiết, xem trước). Khung cha (ngăn kéo, hộp thoại) dùng để không đóng theo
   * phím Esc của hộp con.
   */
  onLayerChange?: (open: boolean) => void;
}) {
  const { capabilities, currentUserId, people } = useCrm();
  const [documents, setDocuments] = useState<CrmDocument[]>();
  const [folders, setFolders] = useState<CrmDocumentFolder[]>([]);
  const [types, setTypes] = useState<CrmDocumentType[]>([]);
  const [error, setError] = useState<string>();
  const [search, setSearch] = useState('');
  const [folderFilter, setFolderFilter] = useState(FOLDER_ALL);
  const [typeFilter, setTypeFilter] = useState('');
  const [audienceFilter, setAudienceFilter] = useState('');
  const [uploading, setUploading] = useState<{ file?: File } | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [openId, setOpenId] = useState<string>();
  const [preview, setPreview] = useState<PreviewState>();
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const canUpload = capabilities.canWriteDocument;

  const foldersChoices = useMemo(() => folderOptions(folders), [folders]);
  const folderFilterOptions = useMemo(() => [{ value: FOLDER_ROOT, label: 'Thư mục gốc' }, ...foldersChoices], [foldersChoices]);
  const typeFilterOptions = useMemo(() => types.map((type) => ({ value: type.id, label: type.name, badge: type.code })), [types]);
  const serverFiltered = Boolean(folderFilter || typeFilter || audienceFilter);

  const load = useCallback(() => {
    listDocuments({
      entityType,
      entityId,
      folderId: folderFilter || undefined,
      documentTypeId: typeFilter || undefined,
      audience: (audienceFilter || undefined) as CrmDocument['audience'] | undefined,
    })
      .then((next) => {
        setDocuments(next);
        setError(undefined);
      })
      .catch((cause) => {
        setDocuments([]);
        setError(errorMessage(cause, 'Không tải được danh sách tài liệu.'));
      });
  }, [entityType, entityId, folderFilter, typeFilter, audienceFilter]);

  useEffect(() => load(), [load]);
  useEffect(() => {
    listDocumentFolders(entityType, entityId).then(setFolders).catch(() => undefined);
  }, [entityType, entityId]);
  useEffect(() => {
    // Người không có quyền cấu hình vẫn cần danh sách loại để lọc; lỗi thì chỉ mất ô chọn loại.
    listDocumentTypes().then(setTypes).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (documents && !error && !serverFiltered) onCountChange?.(documents.length);
  }, [documents, error, serverFiltered, onCountChange]);

  const layerOpen = Boolean(uploading || creatingFolder || openId || preview);
  useEffect(() => {
    onLayerChange?.(layerOpen);
  }, [layerOpen, onLayerChange]);

  const visible = useMemo(() => (documents ?? []).filter((doc) => matchesDocumentSearch(doc, search)), [documents, search]);

  const openPreview = useCallback(
    (doc: CrmDocument) => {
      const files = visible.filter((item) => item.currentVersionNo);
      const index = files.findIndex((item) => item.id === doc.id);
      if (index >= 0) setPreview({ files: files.map((item) => documentPreviewFile(item)), index });
    },
    [visible],
  );

  const act = useCallback(
    async (task: () => Promise<unknown>, success: string) => {
      try {
        await task();
        toast.success(success);
        load();
      } catch (cause) {
        toast.error(errorMessage(cause, 'Không thực hiện được thao tác.'));
      }
    },
    [load],
  );

  const columns = useMemo<DataColumn<CrmDocument>[]>(
    () => [
      {
        title: 'Tài liệu',
        dataIndex: 'name',
        width: 320,
        render: (_: string, row) => (
          <span className={local.docName}>
            <DocIcon name={row.fileName ?? row.name} contentType={row.contentType} />
            <span className={local.docNameText}>
              <button
                type="button"
                className={local.docLink}
                title={row.currentVersionNo ? 'Xem trước' : 'Mở chi tiết'}
                onClick={() => (row.currentVersionNo ? openPreview(row) : setOpenId(row.id))}
              >
                {row.name}
              </button>
              {row.fileName ? <span className={local.docFile}>{row.fileName}</span> : null}
            </span>
          </span>
        ),
      },
      { title: 'Loại', dataIndex: ['documentType', 'name'], width: 150, render: (value: string | undefined) => <TextCell value={value} /> },
      {
        title: 'Thư mục',
        key: 'folder',
        width: 170,
        sortValue: (row) => folderLabel(row.folderId, foldersChoices),
        render: (_: unknown, row) => folderLabel(row.folderId, foldersChoices),
      },
      {
        title: 'Phiên bản',
        dataIndex: 'currentVersionNo',
        width: 110,
        render: (value: number | null) => (value ? `Bản ${value}` : <span className={styles.muted}>Chưa có file</span>),
      },
      { title: 'Dung lượng', dataIndex: 'sizeBytes', width: 110, align: 'right', render: (value: number | null) => <TextCell value={formatBytes(value)} /> },
      {
        title: 'Đối tượng xem',
        dataIndex: 'audience',
        width: 150,
        render: (value: CrmDocument['audience']) => <StatusPill tone={value === 'customer' ? 'info' : 'neutral'}>{DOCUMENT_AUDIENCE_LABELS[value]}</StatusPill>,
      },
      {
        title: 'Khoá',
        dataIndex: 'lockedByUserId',
        width: 190,
        sortValue: (row) => (isLocked(row) ? personName(people, row.lockedByUserId) : ''),
        render: (_: string | null, row) =>
          isLocked(row) ? <StatusPill tone="warning">{`Đang khoá · ${personName(people, row.lockedByUserId)}`}</StatusPill> : <TextCell value={null} />,
      },
      { title: 'Cập nhật', dataIndex: 'updatedAt', width: 140, render: (value: string) => <DateCell value={value} withTime /> },
      actionsColumn<CrmDocument>((row) => {
        const actions = documentActions(row, capabilities, currentUserId);
        return (
          <>
            {row.currentVersionNo ? <IconAction label="Xem trước" icon={<Eye size={15} />} onClick={() => openPreview(row)} /> : null}
            {row.currentVersionNo ? <IconAction label="Tải xuống" icon={<Download size={15} />} onClick={() => void openDownload(row.id)} /> : null}
            {actions.lock ? (
              <IconAction
                label="Khoá"
                icon={<Lock size={15} />}
                confirm={{ title: 'Khoá tài liệu này?', description: 'Khoá rồi thì người khác không sửa được tài liệu.', okText: 'Đồng ý khoá', onConfirm: () => act(() => lockDocument(row.id), 'Đã khoá tài liệu.') }}
              />
            ) : null}
            {actions.unlock ? (
              <IconAction
                label="Mở khoá"
                icon={<LockOpen size={15} />}
                confirm={{ title: 'Mở khoá tài liệu này?', description: 'Mở khoá thì người có quyền sửa được tài liệu.', okText: 'Đồng ý mở khoá', onConfirm: () => act(() => unlockDocument(row.id), 'Đã mở khoá tài liệu.') }}
              />
            ) : null}
            {actions.remove ? (
              <IconAction
                danger
                label="Xoá"
                icon={<Trash2 size={15} />}
                confirm={{
                  title: 'Xoá tài liệu?',
                  description: 'Tài liệu và mọi phiên bản sẽ không còn hiện trong danh sách.',
                  onConfirm: () => act(() => deleteDocument(row.id), 'Đã xoá tài liệu.'),
                }}
              />
            ) : null}
          </>
        );
      }, 150),
    ],
    [capabilities, currentUserId, people, foldersChoices, openPreview, act],
  );

  const filtered = Boolean(search.trim()) || serverFiltered;
  const resetFilters = () => {
    setSearch('');
    setFolderFilter(FOLDER_ALL);
    setTypeFilter('');
    setAudienceFilter('');
  };
  const targetFolder = folderFilter && folderFilter !== FOLDER_ROOT ? folderFilter : null;

  // Kéo tệp từ máy vào bảng: hiện lớp "Thả tệp vào đây", thả thì mở hộp tải lên với tệp đó.
  const dropHandlers = canUpload
    ? {
        onDragEnter: (event: DragEvent) => {
          if (layerOpen || !event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          dragDepth.current += 1;
          setDragging(true);
        },
        onDragOver: (event: DragEvent) => {
          if (layerOpen || !event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
        },
        onDragLeave: () => {
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) setDragging(false);
        },
        onDrop: (event: DragEvent) => {
          dragDepth.current = 0;
          setDragging(false);
          if (layerOpen) return;
          event.preventDefault();
          const file = event.dataTransfer.files?.[0];
          if (file) setUploading({ file });
        },
      }
    : {};

  return (
    <Card
      flush
      title={showTitle ? 'Tài liệu' : undefined}
      subtitle={showTitle && documents && !serverFiltered ? `${documents.length} tài liệu` : undefined}
      aria-label="Tài liệu"
    >
      <div className={local.panelDrop} {...dropHandlers}>
        <FilterBar
          active={filtered}
          onReset={resetFilters}
          end={
            canUpload ? (
              <>
                <button type="button" className={styles.buttonGhost} onClick={() => setCreatingFolder(true)}>
                  <FolderPlus size={15} /> Thư mục mới
                </button>
                <button type="button" className={styles.buttonPrimary} onClick={() => setUploading({})}>
                  <Upload size={15} /> Tải tài liệu lên
                </button>
              </>
            ) : null
          }
        >
          <SearchInput value={search} onChange={setSearch} placeholder="Tìm theo tên, tên file…" aria-label="Tìm tài liệu" />
          <FilterItem>
            <SearchableSelect options={folderFilterOptions} value={folderFilter} placeholder="Mọi thư mục" clearable emptyText="Không có thư mục phù hợp" onChange={setFolderFilter} />
          </FilterItem>
          <FilterItem>
            <SearchableSelect
              options={typeFilterOptions}
              value={typeFilter}
              placeholder="Mọi loại tài liệu"
              clearable
              emptyText="Không có loại tài liệu phù hợp"
              onChange={setTypeFilter}
            />
          </FilterItem>
          <FilterItem>
            <SearchableSelect options={audienceOptions} value={audienceFilter} placeholder="Mọi đối tượng xem" clearable onChange={setAudienceFilter} />
          </FilterItem>
        </FilterBar>
        <DataTable<CrmDocument>
          tableId={`crm.documents.${entityType}`}
          aria-label="Bảng tài liệu"
          rowKey="id"
          columns={columns}
          rows={visible}
          loading={documents === undefined}
          error={error}
          onRetry={load}
          clientSort
          onRowClick={(row) => setOpenId(row.id)}
          noun="tài liệu"
          empty={
            filtered
              ? {
                  title: 'Không có tài liệu phù hợp bộ lọc',
                  description: 'Thử bỏ bớt điều kiện lọc hoặc tìm bằng từ khác.',
                  action: (
                    <button type="button" className={styles.buttonGhost} onClick={resetFilters}>
                      Xoá bộ lọc
                    </button>
                  ),
                }
              : {
                  title: 'Chưa có tài liệu nào',
                  description: canUpload ? 'Bấm "Tải tài liệu lên" hoặc kéo thả tệp vào đây. Ảnh và PDF xem được ngay trên trang.' : undefined,
                  icon: <FileText size={22} />,
                  action: canUpload ? (
                    <button type="button" className={styles.buttonPrimary} onClick={() => setUploading({})}>
                      <Plus size={15} /> Tải tài liệu lên
                    </button>
                  ) : undefined,
                }
          }
        />
        {dragging ? <div className={local.dropOverlay}>Thả tệp vào đây để tải lên</div> : null}
      </div>
      {uploading ? (
        <UploadDocumentDialog
          entityType={entityType}
          entityId={entityId}
          folderId={targetFolder}
          types={types}
          folderChoices={foldersChoices}
          initialFile={uploading.file}
          onClose={() => setUploading(null)}
          onUploaded={() => {
            setUploading(null);
            load();
          }}
        />
      ) : null}
      {creatingFolder ? (
        <FolderDialog
          entityType={entityType}
          entityId={entityId}
          parentId={targetFolder}
          folderChoices={foldersChoices}
          onClose={() => setCreatingFolder(false)}
          onCreated={(folder) => {
            setFolders((current) => [...current, folder]);
            setCreatingFolder(false);
            toast.success('Đã tạo thư mục.');
          }}
        />
      ) : null}
      {openId ? <DocumentDetailDrawer id={openId} types={types} folderChoices={foldersChoices} onClose={() => setOpenId(undefined)} onChanged={load} /> : null}
      {preview ? (
        <FilePreview
          files={preview.files}
          index={preview.index}
          onIndexChange={(index) => setPreview((current) => (current ? { ...current, index } : current))}
          onClose={() => setPreview(undefined)}
        />
      ) : null}
    </Card>
  );
}

/** Chi tiết tài liệu (ngăn kéo): xem trước, sửa thông tin, đối tượng xem, khoá, phiên bản. */
function DocumentDetailDrawer({
  id,
  types,
  folderChoices,
  onClose,
  onChanged,
}: {
  id: string;
  types: readonly CrmDocumentType[];
  folderChoices: readonly { value: string; label: string }[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const { capabilities, currentUserId, people } = useCrm();
  const [detail, setDetail] = useState<CrmDocumentDetail>();
  const [loadError, setLoadError] = useState<string>();
  const [error, setError] = useState<string>();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [typeId, setTypeId] = useState('');
  const [nameError, setNameError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [versioning, setVersioning] = useState(false);
  const [preview, setPreview] = useState<PreviewState>();
  const [pendingAudience, setPendingAudience] = useState<CrmDocument['audience']>();

  const load = useCallback(
    () =>
      getDocument(id)
        .then((next) => {
          setDetail(next);
          setName(next.name);
          setDescription(next.description ?? '');
          setTypeId(next.documentType?.id ?? '');
          setLoadError(undefined);
        })
        .catch((cause) => setLoadError(errorMessage(cause, 'Không tải được tài liệu.'))),
    [id],
  );
  useEffect(() => void load(), [load]);

  const actions = detail ? documentActions(detail, capabilities, currentUserId) : undefined;
  const dirty = Boolean(detail) && (name !== detail?.name || description !== (detail?.description ?? '') || typeId !== (detail?.documentType?.id ?? ''));
  const typeOptions = useMemo(
    () => types.filter((type) => type.active || type.id === typeId).map((type) => ({ value: type.id, label: type.name, badge: type.code })),
    [types, typeId],
  );

  async function save() {
    if (!name.trim()) {
      setNameError('Nhập tên tài liệu.');
      return;
    }
    setNameError(undefined);
    setSaving(true);
    setError(undefined);
    try {
      await updateDocument(id, { name: name.trim(), description: description.trim() || null, documentTypeId: typeId || null });
      toast.success('Đã lưu tài liệu.');
      onChanged();
      await load();
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được tài liệu.'));
    } finally {
      setSaving(false);
    }
  }

  async function run(task: () => Promise<unknown>, success: string) {
    try {
      await task();
      toast.success(success);
      onChanged();
      await load();
    } catch (cause) {
      setError(errorMessage(cause, 'Không thực hiện được thao tác.'));
    }
  }

  const previewVersion = useCallback(
    (versionNo?: number) => {
      if (!detail) return;
      const done = detail.versions.filter((version) => version.uploadedAt);
      const files = done.map((version) => documentPreviewFile(detail, version));
      const index = versionNo ? done.findIndex((version) => version.versionNo === versionNo) : done.findIndex((version) => version.versionNo === detail.currentVersionNo);
      if (files.length) setPreview({ files, index: Math.max(0, index) });
    },
    [detail],
  );

  // Hộp con (phiên bản mới, xem trước) đang mở thì Esc / nền không đóng ngăn kéo này.
  const nestedOpen = versioning || Boolean(preview);
  const close = nestedOpen ? () => undefined : onClose;
  const editable = Boolean(actions?.edit);

  // Hộp con đặt ngoài khung (anh em, không phải con) để sự kiện gửi form của hộp con không lan lên form của ngăn kéo.
  return (
    <>
      <CrmDialog
        open
        drawer
        wide
        title={detail?.name ?? 'Chi tiết tài liệu'}
        subtitle={detail ? folderLabel(detail.folderId, folderChoices) : undefined}
        submitLabel={editable ? 'Lưu' : 'Đóng'}
        hideCancel={!editable}
        submitting={saving}
        dirty={editable && dirty}
        error={error}
        onClose={close}
        onSubmit={() => (editable ? void save() : close())}
      >
        {loadError ? (
          <Callout tone="danger" role="alert" title="Không mở được tài liệu">
            {loadError}
          </Callout>
        ) : !detail ? (
          <LoadingState lines={6} />
        ) : (
          <>
            {isLocked(detail) ? (
              <Callout tone="warning" title={`Đang khoá bởi ${personName(people, detail.lockedByUserId)}`}>
                {detail.lockedAt ? `Từ ${formatDateTime(detail.lockedAt)}. ` : ''}
                {detail.lockedByUserId === currentUserId
                  ? 'Bạn đang giữ khoá; người khác chưa sửa hay tải bản mới được cho tới khi bạn mở khoá.'
                  : 'Người khác chưa sửa hay tải bản mới được cho tới khi mở khoá.'}
              </Callout>
            ) : null}
            <div className={local.fileCard}>
              <div className={local.picked}>
                <DocIcon name={detail.fileName ?? detail.name} contentType={detail.contentType} />
                <span className={local.pickedText}>
                  <strong className={local.fileName}>{detail.fileName ?? 'Chưa có file'}</strong>
                  <span className={styles.muted}>
                    {detail.currentVersionNo ? `Bản ${detail.currentVersionNo} · ${formatBytes(detail.sizeBytes)}` : 'Tài liệu chưa có phiên bản nào tải lên xong.'}
                  </span>
                </span>
              </div>
              <div className={local.detailActions}>
                {detail.currentVersionNo ? (
                  <>
                    <button type="button" className={styles.buttonPrimary} onClick={() => previewVersion()}>
                      <Eye size={15} /> Xem trước
                    </button>
                    <button type="button" className={styles.buttonGhost} onClick={() => void openDownload(detail.id)}>
                      <Download size={15} /> Tải xuống
                    </button>
                  </>
                ) : null}
                {actions?.newVersion ? (
                  <button type="button" className={styles.buttonGhost} onClick={() => setVersioning(true)}>
                    <Upload size={15} /> Tải phiên bản mới
                  </button>
                ) : null}
                {actions?.lock ? (
                  <Popconfirm
                    title="Khoá tài liệu này?"
                    description="Khoá rồi thì người khác không sửa được tài liệu."
                    okText="Đồng ý khoá"
                    cancelText="Huỷ"
                    okType="primary"
                    onConfirm={() => run(() => lockDocument(id), 'Đã khoá tài liệu.')}
                  >
                    <button type="button" className={styles.buttonGhost}>
                      <Lock size={15} /> Khoá tài liệu
                    </button>
                  </Popconfirm>
                ) : null}
                {actions?.unlock ? (
                  <Popconfirm
                    title="Mở khoá tài liệu này?"
                    description="Mở khoá thì người có quyền sửa được tài liệu."
                    okText="Đồng ý mở khoá"
                    cancelText="Huỷ"
                    okType="primary"
                    onConfirm={() => run(() => unlockDocument(id), 'Đã mở khoá tài liệu.')}
                  >
                    <button type="button" className={styles.buttonGhost}>
                      <LockOpen size={15} /> Mở khoá
                    </button>
                  </Popconfirm>
                ) : null}
              </div>
            </div>
            <FormSection title="Thông tin">
              <Field label="Tên tài liệu" required error={nameError}>
                <input className={styles.input} value={name} maxLength={200} disabled={!editable} onChange={(event) => setName(event.target.value)} />
              </Field>
              <Field label="Loại tài liệu">
                <SearchableSelect options={typeOptions} value={typeId} placeholder="Chọn loại tài liệu" clearable disabled={!editable} onChange={setTypeId} />
              </Field>
              <Field label="Đối tượng xem" help="Đổi xong xác nhận là lưu.">
                <SearchableSelect
                  options={audienceOptions}
                  value={detail.audience}
                  disabled={!actions?.audience}
                  onChange={(value) => value && value !== detail.audience && setPendingAudience(value as CrmDocument['audience'])}
                />
              </Field>
              <Field label="Mô tả" wide>
                <textarea className={styles.textarea} rows={2} maxLength={500} value={description} disabled={!editable} onChange={(event) => setDescription(event.target.value)} />
              </Field>
            </FormSection>
            <InfoList columns={2}>
              <InfoItem label="Người tạo">
                <PersonChip name={personName(people, detail.createdBy) || undefined} userId={detail.createdBy} />
              </InfoItem>
              <InfoItem label="Ngày tạo">{formatDateTime(detail.createdAt)}</InfoItem>
            </InfoList>
            <FormSection title="Phiên bản" columns={1}>
              <VersionList detail={detail} onPreview={(version) => previewVersion(version.versionNo)} />
            </FormSection>
          </>
        )}
      </CrmDialog>
      {pendingAudience ? (
        <ConfirmDecision
          title="Đổi đối tượng xem?"
          subtitle={detail?.name}
          confirmLabel="Đồng ý đổi"
          onClose={() => setPendingAudience(undefined)}
          onConfirm={() => run(() => setDocumentAudience(id, pendingAudience), 'Đã đổi đối tượng xem.')}
        >
          <p className={styles.muted}>Đối tượng xem mới: {audienceOptions.find((option) => option.value === pendingAudience)?.label}.</p>
        </ConfirmDecision>
      ) : null}
      {versioning && detail ? (
        <NewVersionDialog
          document={detail}
          onClose={() => setVersioning(false)}
          onUploaded={() => {
            setVersioning(false);
            onChanged();
            void load();
          }}
        />
      ) : null}
      {preview ? (
        <FilePreview
          files={preview.files}
          index={preview.index}
          onIndexChange={(index) => setPreview((current) => (current ? { ...current, index } : current))}
          onClose={() => setPreview(undefined)}
        />
      ) : null}
    </>
  );
}
