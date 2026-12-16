'use client';

import {
  formatBytes,
  type GoogleDriveExportFormat,
  type GoogleDriveFile,
  type GoogleDriveListing,
  type GoogleDriveShortcut,
  type GoogleDriveStatus,
  type GoogleDriveTransfer,
  type SharedCapabilities,
  type SharedFolder,
} from '@enterprise-platform/contracts-shared';
import { DataGrid, GoogleDriveIcon, SearchableSelect, toast, type DataGridColumn } from '@enterprise-platform/shared-ui';
import { ExternalLink, Folder, Link2, RefreshCw, Trash2, Unplug, Upload } from 'lucide-react';
import { CircleHelp, Eye, FolderInput, Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as drive from '../google-drive-api';
import {
  needsExportFormat,
  parseDriveHash,
  shortcutPlace,
  shortcutStatusLabel,
  TAB_LABELS,
  transferStatusLabel,
  visibleTabs,
  writableFolders,
  type DriveTab,
} from '../google-drive-model';
import { pickFromGoogle } from '../google-picker';
import { formatDateTime, folderLabel } from '../library.model';
import * as api from '../shared-api';
import styles from '../shared.module.scss';
import local from '../google-drive.module.scss';
import { ConfirmDialog, type ConfirmRequest } from './confirm-dialog';
import { Dialog, SelectField } from './dialog';
import { connectGoogle, useShortcutViewer } from './google-drive-viewer';

const FORMAT_OPTIONS = [
  { value: 'office', label: 'Word, Excel, PowerPoint' },
  { value: 'pdf', label: 'PDF' },
];

/** Nhãn nhỏ nhận diện lối tắt Google Drive (khác tệp lưu ở ERP). */
export function DriveTag() {
  return (
    <span className={local.tag} title="Tệp ở Google Drive: chỉ người có quyền trên Drive mới mở được">
      <GoogleDriveIcon size={11} /> Google Drive
    </span>
  );
}

export function DriveFileIcon({ folder }: { readonly folder: boolean }) {
  return (
    <span className={local.driveIcon} data-folder={folder} aria-hidden>
      {folder ? <Folder size={15} /> : <GoogleDriveIcon size={15} />}
    </span>
  );
}

function Help({ text }: { readonly text: string }) {
  return (
    <span className={local.help} title={text} role="img" aria-label={text}>
      <CircleHelp size={14} />
    </span>
  );
}

interface Props {
  readonly status: GoogleDriveStatus;
  readonly capabilities: SharedCapabilities;
  /** Đoạn hash sau `google-drive/` (`add`, `connect`, tên tab). */
  readonly sub?: string;
  readonly onStatusChange: () => void;
  readonly onStorageChanged: () => void;
}

export function GoogleDriveView({ status, capabilities, sub, onStatusChange, onStorageChanged }: Props) {
  const initial = parseDriveHash(sub);
  const [tab, setTab] = useState<DriveTab>(initial.tab ?? 'shortcuts');
  const [shortcuts, setShortcuts] = useState<GoogleDriveShortcut[]>([]);
  const [listing, setListing] = useState<GoogleDriveListing>();
  const [crumbs, setCrumbs] = useState<{ id: string; name: string }[]>([]);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [transfers, setTransfers] = useState<GoogleDriveTransfer[]>([]);
  const [folders, setFolders] = useState<SharedFolder[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [confirm, setConfirm] = useState<ConfirmRequest>();
  const [dialog, setDialog] = useState<{ kind: 'shortcut' | 'import'; ids: string[]; files: GoogleDriveFile[] } | { kind: 'export' } | undefined>();
  const viewer = useShortcutViewer();
  const handledAction = useRef(false);

  const tabs = useMemo(() => visibleTabs(status, transfers.length), [status, transfers.length]);
  const browsing = tab === 'mine' || tab === 'shared' || tab === 'recent';

  const loadFolders = useCallback(() => {
    api.listFolders().then(setFolders).catch(() => undefined);
  }, []);
  useEffect(loadFolders, [loadFolders]);

  const loadShortcuts = useCallback(async () => {
    try {
      setShortcuts((await drive.loadShortcuts({ q: search || undefined })).items);
      setError(undefined);
    } catch (cause) {
      setError(api.errorMessage(cause, 'Không tải được lối tắt.'));
    }
  }, [search]);

  const loadTransfers = useCallback(async () => {
    try {
      setTransfers((await drive.loadTransfers()).items);
    } catch {
      // Danh sách việc là phụ; lỗi tải không chặn các phần khác.
    }
  }, []);

  const loadBrowse = useCallback(
    async (pageToken?: string) => {
      setLoading(true);
      try {
        const next = await drive.browseDrive({
          view: tab,
          parentId: crumbs.at(-1)?.id,
          q: search || undefined,
          pageToken,
        });
        setListing((current) => (pageToken && current ? { items: [...current.items, ...next.items], nextPageToken: next.nextPageToken } : next));
        setError(undefined);
      } catch (cause) {
        setError(api.errorMessage(cause, 'Không tải được Google Drive.'));
      } finally {
        setLoading(false);
      }
    },
    [tab, crumbs, search],
  );

  useEffect(() => {
    if (!status.connected) return;
    void loadTransfers();
  }, [status.connected, loadTransfers]);

  // Việc đang chạy: làm mới mỗi vài giây tới khi xong hết.
  const active = transfers.some((item) => item.status === 'queued' || item.status === 'running');
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => void loadTransfers(), 3000);
    return () => window.clearInterval(timer);
  }, [active, loadTransfers]);

  useEffect(() => {
    if (!status.connected) return;
    if (tab === 'shortcuts') void loadShortcuts();
    else if (browsing) void loadBrowse();
  }, [status.connected, tab, browsing, loadShortcuts, loadBrowse]);

  useEffect(() => setSelected(new Set()), [tab, crumbs]);

  // Từ tìm nhanh, liên kết: "Kết nối Google Drive", "Thêm lối tắt Drive".
  useEffect(() => {
    if (handledAction.current) return;
    if (initial.action === 'connect' && !status.connected) {
      handledAction.current = true;
      void connectGoogle().catch((cause) => setError(api.errorMessage(cause, 'Không bắt đầu được kết nối.')));
    } else if (initial.action === 'add' && status.connected) {
      handledAction.current = true;
      // Không có Picker (chưa cấu hình khoá trình duyệt) nhưng duyệt được Drive: chọn tệp ngay trong ERP ở mục "Của tôi".
      if (status.canBrowse && !status.pickerAvailable) setTab('mine');
      else void addByPicker();
    }
  });

  const writable = useMemo(() => writableFolders(folders, capabilities), [folders, capabilities]);
  const canImport = capabilities.canWriteDocuments || capabilities.canManage || capabilities.isTenantAdmin;
  const canExport = capabilities.isTenantAdmin || capabilities.canDownloadDocuments === true;

  async function addByPicker() {
    try {
      const session = await drive.loadPickerSession();
      const picked = await pickFromGoogle(session, 'files');
      if (picked.length === 0) return;
      setDialog({ kind: 'shortcut', ids: picked.map((file) => file.id), files: [] });
    } catch (cause) {
      toast.error(api.errorMessage(cause, 'Không mở được hộp chọn của Google.'));
    }
  }

  const disconnect = () =>
    setConfirm({
      title: 'Ngắt kết nối Google Drive',
      message: 'ERP sẽ thu hồi quyền ở Google và xoá kết nối. Các lối tắt đã tạo vẫn còn nhưng không mở được cho tới khi kết nối lại.',
      confirmLabel: 'Ngắt kết nối',
      danger: true,
      onConfirm: async () => {
        await drive.disconnectDrive();
        toast.success('Đã ngắt kết nối Google Drive.');
        onStatusChange();
      },
    });

  const removeShortcut = (shortcut: GoogleDriveShortcut) =>
    setConfirm({
      title: 'Gỡ lối tắt',
      message: `Gỡ lối tắt “${shortcut.name}”? Tệp trên Google Drive không bị xoá.`,
      confirmLabel: 'Gỡ',
      danger: true,
      onConfirm: async () => {
        await drive.removeShortcut(shortcut.id);
        setShortcuts((current) => current.filter((item) => item.id !== shortcut.id));
        toast.success('Đã gỡ lối tắt.');
      },
    });

  const refresh = async () => {
    try {
      setShortcuts((await drive.refreshShortcuts()).items);
      toast.success('Đã kiểm tra lại quyền và thông tin tệp.');
    } catch (cause) {
      toast.error(api.errorMessage(cause, 'Không kiểm tra lại được.'));
    }
  };

  if (!status.enabled) return null;

  if (!status.connected) {
    return (
      <div className={local.root}>
        <div className={local.connectCard}>
          <strong>Google Drive của tôi</strong>
          <button
            type="button"
            className={styles.buttonPrimary}
            onClick={() => void connectGoogle().catch((cause) => setError(api.errorMessage(cause, 'Không bắt đầu được kết nối.')))}
          >
            <GoogleDriveIcon size={15} /> Kết nối Google Drive
          </button>
          <Help text="Mỗi người tự kết nối Google Drive của mình. Tệp vẫn nằm ở Google, không chiếm dung lượng ERP; chỉ bạn dùng được kết nối này." />
          {status.state === 'revoked' || status.lastError ? (
            <p role="alert" className={styles.alert}>
              {status.lastError ?? 'Kết nối trước đã bị thu hồi.'}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className={styles.alert}>
              {error}
            </p>
          ) : null}
        </div>
      </div>
    );
  }

  const selectedFiles = (listing?.items ?? []).filter((file) => selected.has(file.id));

  const shortcutColumns: DataGridColumn<GoogleDriveShortcut>[] = [
    {
      key: 'name',
      title: 'Tên',
      width: 320,
      sortValue: (row) => row.name,
      render: (row) => (
        <span className={local.nameCell}>
          <DriveFileIcon folder={row.isFolder} />
          <button type="button" className={local.linkButton} onClick={() => viewer.open(row)}>
            <strong>{row.name}</strong>
          </button>
          <DriveTag />
        </span>
      ),
    },
    { key: 'owner', title: 'Chủ tệp', width: 150, sortValue: (row) => row.driveOwner ?? '', render: (row) => row.driveOwner ?? '—' },
    {
      key: 'modified',
      title: 'Sửa đổi',
      width: 130,
      sortValue: (row) => row.driveModifiedAt ?? '',
      render: (row) => (row.driveModifiedAt ? formatDateTime(row.driveModifiedAt) : '—'),
    },
    { key: 'place', title: 'Vị trí', width: 150, sortValue: (row) => shortcutPlace(row, folders), render: (row) => shortcutPlace(row, folders) },
    {
      key: 'status',
      title: 'Tình trạng',
      width: 150,
      sortValue: (row) => row.status,
      render: (row) => (
        <span className={`${styles.badge} ${row.status === 'ok' ? styles.badgeSuccess : row.status === 'unknown' ? '' : styles.badgeDanger}`} data-status={row.status}>
          {shortcutStatusLabel(row.status)}
        </span>
      ),
    },
    {
      key: 'actions',
      title: '',
      width: 190,
      render: (row) => (
        <span className={local.rowActions}>
          <button type="button" className={styles.buttonSmall} onClick={() => viewer.open(row)}>
            <Eye size={13} /> Xem
          </button>
          {row.webViewLink ? (
            <a className={styles.buttonSmall} href={row.webViewLink} target="_blank" rel="noopener noreferrer" title="Mở trên Google (tuỳ chọn)">
              <ExternalLink size={13} />
            </a>
          ) : null}
          {row.mine ? (
            <>
              {canImport && !row.isFolder ? (
                <button type="button" className={styles.iconButton} title="Nhập bản sao vào Tài liệu" aria-label="Nhập bản sao vào Tài liệu" onClick={() => setDialog({ kind: 'import', ids: [row.driveFileId], files: [{ id: row.driveFileId, name: row.name, mimeType: row.mimeType, isFolder: false, isGoogleApp: row.mimeType.startsWith('application/vnd.google-apps.') }] })}>
                  <FolderInput size={14} />
                </button>
              ) : null}
              <button type="button" className={styles.iconButton} title="Gỡ lối tắt" aria-label="Gỡ lối tắt" onClick={() => removeShortcut(row)}>
                <Trash2 size={14} />
              </button>
            </>
          ) : null}
        </span>
      ),
    },
  ];

  const browseColumns: DataGridColumn<GoogleDriveFile>[] = [
    {
      key: 'check',
      title: '',
      width: 40,
      render: (row) => (
        <span className={local.checkCell}>
          <input
            type="checkbox"
            aria-label={`Chọn ${row.name}`}
            checked={selected.has(row.id)}
            onChange={(event) =>
              setSelected((current) => {
                const next = new Set(current);
                if (event.target.checked) next.add(row.id);
                else next.delete(row.id);
                return next;
              })
            }
          />
        </span>
      ),
    },
    {
      key: 'name',
      title: 'Tên',
      width: 340,
      sortValue: (row) => `${row.isFolder ? '0' : '1'}${row.name}`,
      render: (row) => (
        <span className={local.nameCell}>
          <DriveFileIcon folder={row.isFolder} />
          {row.isFolder ? (
            <button type="button" className={local.linkButton} onClick={() => setCrumbs((current) => [...current, { id: row.id, name: row.name }])}>
              <strong>{row.name}</strong>
            </button>
          ) : (
            <strong>{row.name}</strong>
          )}
        </span>
      ),
    },
    { key: 'owner', title: 'Chủ tệp', width: 150, sortValue: (row) => row.owner ?? '', render: (row) => row.owner ?? '—' },
    { key: 'modified', title: 'Sửa đổi', width: 130, sortValue: (row) => row.modifiedAt ?? '', render: (row) => (row.modifiedAt ? formatDateTime(row.modifiedAt) : '—') },
    { key: 'size', title: 'Dung lượng', width: 110, align: 'right', sortValue: (row) => row.sizeBytes ?? -1, render: (row) => (row.sizeBytes === undefined ? '—' : formatBytes(row.sizeBytes)) },
    {
      key: 'actions',
      title: '',
      width: 130,
      render: (row) =>
        row.isFolder ? null : (
          <span className={local.rowActions}>
            <button
              type="button"
              className={styles.buttonSmall}
              title="Xem trong ERP; ERP thêm một lối tắt riêng của bạn tới tệp này"
              onClick={async () => {
                try {
                  const result = await drive.addShortcuts({ fileIds: [row.id] });
                  const added = result.added[0];
                  if (added) viewer.open(added);
                  else toast.error(result.failed[0]?.message ?? 'Không mở được tệp.');
                } catch (cause) {
                  toast.error(api.errorMessage(cause, 'Không mở được tệp.'));
                }
              }}
            >
              <Eye size={13} /> Xem
            </button>
            {row.webViewLink ? (
              <a className={styles.buttonSmall} href={row.webViewLink} target="_blank" rel="noopener noreferrer" title="Mở trên Google (tuỳ chọn)">
                <ExternalLink size={13} />
              </a>
            ) : null}
          </span>
        ),
    },
  ];

  const transferColumns: DataGridColumn<GoogleDriveTransfer>[] = [
    { key: 'name', title: 'Tệp', width: 280, sortValue: (row) => row.name, render: (row) => <strong>{row.name}</strong> },
    { key: 'dir', title: 'Loại', width: 110, sortValue: (row) => row.direction, render: (row) => (row.direction === 'import' ? 'Nhập về ERP' : 'Xuất lên Drive') },
    {
      key: 'status',
      title: 'Tình trạng',
      width: 260,
      sortValue: (row) => row.status,
      render: (row) => (
        <span className={local.transferState} data-status={row.status}>
          {transferStatusLabel(row)}
          {row.error ? ` — ${row.error}` : ''}
        </span>
      ),
    },
    { key: 'size', title: 'Dung lượng', width: 110, align: 'right', sortValue: (row) => row.sizeBytes ?? -1, render: (row) => (row.sizeBytes == null ? '—' : formatBytes(row.sizeBytes)) },
    {
      key: 'actions',
      title: '',
      width: 140,
      render: (row) => (
        <span className={local.rowActions}>
          {row.status === 'failed' ? (
            <button type="button" className={styles.buttonSmall} onClick={() => void drive.retryTransfer(row.id).then(loadTransfers).catch((cause) => toast.error(api.errorMessage(cause, 'Không chạy lại được.')))}>
              <RefreshCw size={13} /> Thử lại
            </button>
          ) : null}
          {row.status === 'done' || row.status === 'failed' ? (
            <button type="button" className={styles.iconButton} title="Xoá khỏi danh sách" aria-label="Xoá khỏi danh sách" onClick={() => void drive.removeTransfer(row.id).then(loadTransfers)}>
              <Trash2 size={14} />
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <div className={local.root}>
      <div className={local.account}>
        <GoogleDriveIcon size={18} />
        <span className={local.email} title="Tài khoản Google đang kết nối">
          {status.email}
        </span>
        <Help text="Chỉ bạn dùng được kết nối này; quản trị viên công ty cũng không xem được Drive hay mã kết nối của bạn. Tệp vẫn ở Google, không chiếm dung lượng ERP." />
        <span className={local.spacer} />
        {status.needsMorePermission ? (
          <button type="button" className={styles.buttonPrimary} onClick={() => void connectGoogle('readonly')}>
            Cấp thêm quyền
          </button>
        ) : null}
        <button type="button" className={styles.buttonGhost} onClick={() => void connectGoogle(status.canBrowse ? 'readonly' : undefined)}>
          Đổi tài khoản
        </button>
        <button type="button" className={styles.buttonGhost} onClick={disconnect}>
          <Unplug size={14} /> Ngắt kết nối
        </button>
      </div>

      {error ? (
        <p role="alert" className={styles.alert}>
          {error}
        </p>
      ) : null}

      <div className={local.tabs} role="tablist" aria-label="Google Drive của tôi">
        {tabs.map((item) => (
          <button key={item} type="button" role="tab" className={local.tab} aria-selected={tab === item} onClick={() => (setCrumbs([]), setSearch(''), setTab(item))}>
            {TAB_LABELS[item]}
            {item === 'transfers' ? <span className={styles.badge}>{transfers.length}</span> : null}
          </button>
        ))}
      </div>

      {tab !== 'transfers' ? (
        <div className={local.bar}>
          <label className={styles.search}>
            <input
              type="search"
              value={search}
              placeholder={tab === 'shortcuts' ? 'Tìm theo tên lối tắt' : 'Tìm theo tên tệp'}
              aria-label="Tìm theo tên"
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <Help text={tab === 'shortcuts' ? 'Chỉ tìm theo tên lối tắt, không tìm theo nội dung tệp Google.' : 'Chỉ tìm theo tên tệp trên Drive.'} />
          <span className={local.spacer} />
          {tab === 'shortcuts' ? (
            <>
              <button type="button" className={styles.buttonGhost} onClick={() => void refresh()} title="Kiểm tra lại quyền và thông tin tệp">
                <RefreshCw size={14} /> Làm mới
              </button>
              {canExport ? (
                <button type="button" className={styles.buttonGhost} onClick={() => setDialog({ kind: 'export' })}>
                  <Upload size={14} /> Xuất lên Drive
                </button>
              ) : null}
              {status.pickerAvailable ? (
                <button type="button" className={styles.buttonPrimary} onClick={() => void addByPicker()}>
                  <Plus size={14} /> Thêm lối tắt
                </button>
              ) : null}
            </>
          ) : (
            <>
              <button type="button" className={styles.buttonPrimary} disabled={selected.size === 0} onClick={() => setDialog({ kind: 'shortcut', ids: [...selected], files: selectedFiles })}>
                <Link2 size={14} /> Thêm lối tắt{selected.size ? ` (${selected.size})` : ''}
              </button>
              {canImport ? (
                <button type="button" className={styles.buttonGhost} disabled={selectedFiles.filter((file) => !file.isFolder).length === 0} onClick={() => setDialog({ kind: 'import', ids: selectedFiles.filter((file) => !file.isFolder).map((file) => file.id), files: selectedFiles.filter((file) => !file.isFolder) })}>
                  <FolderInput size={14} /> Nhập bản sao
                </button>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {browsing && crumbs.length > 0 ? (
        <nav className={local.crumbs} aria-label="Đường dẫn Google Drive">
          <button type="button" onClick={() => setCrumbs([])}>
            {TAB_LABELS[tab]}
          </button>
          {crumbs.map((crumb, index) => (
            <span key={crumb.id}>
              {' / '}
              <button type="button" onClick={() => setCrumbs((current) => current.slice(0, index + 1))}>
                {crumb.name}
              </button>
            </span>
          ))}
        </nav>
      ) : null}

      <section className={styles.panel}>
        {tab === 'shortcuts' ? (
          <DataGrid columns={shortcutColumns} rows={shortcuts} rowKey={(row) => row.id} empty="Chưa có lối tắt nào." />
        ) : tab === 'transfers' ? (
          <DataGrid columns={transferColumns} rows={transfers} rowKey={(row) => row.id} empty="Không có việc nào." />
        ) : (
          <>
            <DataGrid columns={browseColumns} rows={listing?.items ?? []} rowKey={(row) => row.id} empty={loading ? 'Đang tải…' : 'Không có tệp nào.'} />
            {listing?.nextPageToken ? (
              <div className={styles.tableFoot}>
                <button type="button" className={styles.buttonSmall} disabled={loading} onClick={() => void loadBrowse(listing.nextPageToken)}>
                  Tải thêm
                </button>
              </div>
            ) : null}
          </>
        )}
      </section>

      <TargetDialog
        request={dialog}
        folders={writable}
        allFolders={folders}
        status={status}
        onClose={() => setDialog(undefined)}
        onDone={(kind) => {
          setDialog(undefined);
          if (kind === 'shortcut') void loadShortcuts();
          else {
            void loadTransfers();
            onStorageChanged();
            setTab('transfers');
          }
        }}
      />
      {viewer.element}
      <ConfirmDialog request={confirm} onClose={() => setConfirm(undefined)} />
    </div>
  );
}

type DialogRequest = { kind: 'shortcut' | 'import'; ids: string[]; files: GoogleDriveFile[] } | { kind: 'export' } | undefined;

/** Hộp chọn nơi đến: thư mục Tài liệu (thêm lối tắt, nhập bản sao) hoặc thư mục Drive (xuất). */
function TargetDialog({
  request,
  folders,
  allFolders,
  status,
  onClose,
  onDone,
}: {
  readonly request: DialogRequest;
  readonly folders: readonly SharedFolder[];
  readonly allFolders: readonly SharedFolder[];
  readonly status: GoogleDriveStatus;
  readonly onClose: () => void;
  readonly onDone: (kind: 'shortcut' | 'import' | 'export') => void;
}) {
  const [folderId, setFolderId] = useState('');
  const [format, setFormat] = useState<GoogleDriveExportFormat>('office');
  const [documentIds, setDocumentIds] = useState<string[]>([]);
  const [driveFolder, setDriveFolder] = useState<{ id: string; name: string } | undefined>();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const [chooser, setChooser] = useState(false);

  useEffect(() => {
    setFolderId('');
    setFormat('office');
    setDocumentIds([]);
    setDriveFolder(undefined);
    setSubmitting(false);
    setError(undefined);
  }, [request]);

  const options = useMemo(() => folders.map((folder) => ({ value: folder.id, label: folderLabel(allFolders, folder.id) })), [folders, allFolders]);
  if (!request) return null;

  const exporting = request.kind === 'export';
  const importing = request.kind === 'import';

  const submit = async () => {
    setSubmitting(true);
    setError(undefined);
    try {
      if (request.kind === 'shortcut') {
        const result = await drive.addShortcuts({ fileIds: request.ids, folderId: folderId || null });
        if (result.failed.length > 0) {
          toast.error(`${result.failed.length} mục chưa thêm được: ${result.failed[0].message}`);
        }
        if (result.added.length > 0) toast.success(`Đã thêm ${result.added.length} lối tắt.`);
        onDone('shortcut');
      } else if (request.kind === 'import') {
        const batch = await drive.importFromDrive({ fileIds: request.ids, folderId, exportFormat: format });
        const failed = batch.items.filter((item) => item.status === 'failed').length;
        toast.success(failed ? `Đã xếp ${batch.items.length - failed} tệp, ${failed} tệp lỗi.` : `Đã xếp ${batch.items.length} tệp vào hàng nhập.`);
        onDone('import');
      } else {
        const batch = await drive.exportToDrive({ documentIds, destinationFolderId: driveFolder?.id ?? null });
        toast.success(`Đã xếp ${batch.items.length} tài liệu vào hàng xuất.`);
        onDone('export');
      }
    } catch (cause) {
      setError(api.errorMessage(cause, 'Không thực hiện được.'));
      setSubmitting(false);
    }
  };

  const pickDriveFolder = async () => {
    try {
      if (status.canBrowse) {
        setChooser(true);
        return;
      }
      const session = await drive.loadPickerSession();
      const [picked] = await pickFromGoogle(session, 'folder');
      if (picked) setDriveFolder({ id: picked.id, name: picked.name });
    } catch (cause) {
      setError(api.errorMessage(cause, 'Không chọn được thư mục.'));
    }
  };

  return (
    <Dialog
      open
      title={exporting ? 'Xuất lên Google Drive' : importing ? 'Nhập bản sao vào Tài liệu' : 'Thêm lối tắt'}
      submitLabel={exporting ? 'Xuất' : importing ? 'Nhập' : 'Thêm'}
      submitting={submitting}
      submitDisabled={exporting ? documentIds.length === 0 : importing ? !folderId : false}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <div className={local.formGrid}>
        {request.kind === 'shortcut' ? (
          <SelectField label="Đặt vào thư mục Tài liệu">
            <SearchableSelect options={options} value={folderId} clearable placeholder="Chỉ của tôi (không đặt vào thư mục)" onChange={setFolderId} />
          </SelectField>
        ) : null}
        {request.kind === 'shortcut' && folderId ? (
          <p className={styles.muted}>
            Tệp ở Google Drive: chỉ người có quyền trên Drive mở được. ERP không cấp hay đổi quyền Drive. <Help text="Người cùng thấy thư mục sẽ thấy lối tắt; mỗi người mở bằng tài khoản Google của mình, ai chưa có quyền sẽ được báo nhờ chủ tệp chia sẻ." />
          </p>
        ) : null}
        {importing ? (
          <>
            <SelectField label="Thư mục Tài liệu" required>
              <SearchableSelect options={options} value={folderId} clearable={false} placeholder="Chọn thư mục" onChange={setFolderId} />
            </SelectField>
            {needsExportFormat(request.files) ? (
              <SelectField label="Định dạng Google Docs, Sheets, Slides">
                <SearchableSelect options={FORMAT_OPTIONS} value={format} clearable={false} onChange={(value) => setFormat(value === 'pdf' ? 'pdf' : 'office')} />
              </SelectField>
            ) : null}
            <p className={styles.muted}>
              Bản sao được lưu trong ERP và tính vào dung lượng. <Help text="Chỉ nhập bản sao khi cần lưu tệp trong ERP; lối tắt thì không chiếm dung lượng." />
            </p>
          </>
        ) : null}
        {exporting ? (
          <ExportFields
            documentIds={documentIds}
            onDocumentIds={setDocumentIds}
            driveFolder={driveFolder}
            onPickFolder={() => void pickDriveFolder()}
            onClearFolder={() => setDriveFolder(undefined)}
            allFolders={allFolders}
          />
        ) : null}
      </div>
      {chooser ? (
        <DriveFolderChooser
          onClose={() => setChooser(false)}
          onPick={(folder) => {
            setDriveFolder(folder);
            setChooser(false);
          }}
        />
      ) : null}
    </Dialog>
  );
}

/** Chọn thư mục đích trên Drive bằng cách duyệt (chế độ duyệt đầy đủ). */
function DriveFolderChooser({ onClose, onPick }: { readonly onClose: () => void; readonly onPick: (folder: { id: string; name: string }) => void }) {
  const [trail, setTrail] = useState<{ id: string; name: string }[]>([]);
  const [items, setItems] = useState<GoogleDriveFile[]>([]);
  const [error, setError] = useState<string>();
  const current = trail.at(-1);
  useEffect(() => {
    drive
      .browseDriveFolders(current?.id)
      .then((result) => setItems(result.items))
      .catch((cause) => setError(api.errorMessage(cause, 'Không tải được thư mục.')));
  }, [current?.id]);
  return (
    <Dialog open title="Chọn thư mục trên Google Drive" submitLabel="Chọn thư mục này" submitDisabled={!current} error={error} onClose={onClose} onSubmit={() => current && onPick(current)}>
      <nav className={local.crumbs} aria-label="Đường dẫn">
        <button type="button" onClick={() => setTrail([])}>
          Drive của tôi
        </button>
        {trail.map((crumb, index) => (
          <span key={crumb.id}>
            {' / '}
            <button type="button" onClick={() => setTrail((list) => list.slice(0, index + 1))}>
              {crumb.name}
            </button>
          </span>
        ))}
      </nav>
      <div className={local.pickList}>
        {items.length === 0 ? <span className={styles.muted} style={{ padding: 10 }}>Không có thư mục con.</span> : null}
        {items.map((item) => (
          <button key={item.id} type="button" onClick={() => setTrail((list) => [...list, { id: item.id, name: item.name }])}>
            <Folder size={15} /> {item.name}
          </button>
        ))}
      </div>
    </Dialog>
  );
}

function ExportFields({
  documentIds,
  onDocumentIds,
  driveFolder,
  onPickFolder,
  onClearFolder,
  allFolders,
}: {
  readonly documentIds: string[];
  readonly onDocumentIds: (ids: string[]) => void;
  readonly driveFolder?: { id: string; name: string };
  readonly onPickFolder: () => void;
  readonly onClearFolder: () => void;
  readonly allFolders: readonly SharedFolder[];
}) {
  const [folderId, setFolderId] = useState('');
  const [docs, setDocs] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    if (!folderId) return setDocs([]);
    api
      .listDocuments({ folderId })
      .then((items) => setDocs(items.map((item) => ({ id: item.id, name: item.name }))))
      .catch(() => setDocs([]));
  }, [folderId]);
  return (
    <>
      <SelectField label="Thư mục Tài liệu" required>
        <SearchableSelect
          options={allFolders.map((folder) => ({ value: folder.id, label: folderLabel(allFolders, folder.id) }))}
          value={folderId}
          clearable={false}
          placeholder="Chọn thư mục"
          onChange={setFolderId}
        />
      </SelectField>
      <div className={local.pickList} role="group" aria-label="Tài liệu cần xuất">
        {docs.length === 0 ? <span className={styles.muted} style={{ padding: 10 }}>{folderId ? 'Thư mục này chưa có tài liệu.' : 'Chọn thư mục để xem tài liệu.'}</span> : null}
        {docs.map((doc) => (
          <button
            key={doc.id}
            type="button"
            onClick={() => onDocumentIds(documentIds.includes(doc.id) ? documentIds.filter((id) => id !== doc.id) : [...documentIds, doc.id])}
          >
            <input type="checkbox" readOnly checked={documentIds.includes(doc.id)} aria-label={doc.name} />
            {doc.name}
          </button>
        ))}
      </div>
      <p>
        Đích trên Drive: <strong>{driveFolder?.name ?? 'Thư mục “SVN ERP”'}</strong>{' '}
        <button type="button" className={local.linkButton} onClick={onPickFolder}>
          Chọn thư mục khác
        </button>
        {driveFolder ? (
          <>
            {' · '}
            <button type="button" className={local.linkButton} onClick={onClearFolder}>
              Dùng “SVN ERP”
            </button>
          </>
        ) : null}{' '}
        <Help text="Mặc định ERP tạo thư mục “SVN ERP” ở gốc Drive của bạn rồi đặt tệp vào đó." />
      </p>
    </>
  );
}
