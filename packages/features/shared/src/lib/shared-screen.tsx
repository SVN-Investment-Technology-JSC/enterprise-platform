'use client';

import {
  ModuleShell,
  useHashView,
  type ModuleNavItem,
} from '@enterprise-platform/feature-module-shell';
import {
  SHARED_NAS_LINK_PATH,
  formatBytes,
  parseNasLink,
  type SharedCapabilities,
  type SharedNasLinkTarget,
  type GoogleDriveStatus,
  type SharedStatus,
  type StorageUsage,
} from '@enterprise-platform/contracts-shared';
import { AppIcon, GoogleDriveIcon, toast } from '@enterprise-platform/shared-ui';
import { FolderOpen, FolderPlus, HardDrive, Server, Upload } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { GoogleDriveView } from './components/google-drive-view';
import { loadDriveStatus } from './google-drive-api';
import { LibraryView, type LibraryAbilities, type LibraryRequest } from './components/library-view';
import { NasView } from './components/nas-view';
import { StorageSettings } from './components/storage-settings';
import { meterTone } from './components/storage-view';
import {
  errorMessage,
  loadCurrentUserId,
  loadSharedStatus,
  loadStorageUsage,
  loadTenantHomePath,
} from './shared-api';
import styles from './shared.module.scss';

type Tab = 'library' | 'nas' | 'google-drive' | 'storage';

const VIEWS: readonly Tab[] = ['library', 'nas', 'google-drive', 'storage'];

const NO_RIGHTS: SharedCapabilities = {
  isTenantAdmin: false,
  canManage: false,
  canShareFolders: false,
  canWriteDocuments: false,
  canDeleteDocuments: false,
};

/**
 * Liên kết Kho NAS trên thanh địa chỉ (`/modules/shared/nas?share=…&path=…`): đọc một lần khi vào trang. Trang thường (không phải đường dẫn
 * liên kết) thì không có liên kết và không cần chờ.
 */
function readNasLink(): { readonly ready: boolean; readonly target?: SharedNasLinkTarget; readonly invalid?: boolean } {
  const { pathname, search, origin } = window.location;
  if (pathname.replace(/\/+$/, '') !== SHARED_NAS_LINK_PATH) return { ready: true };
  if (search.length <= 1) return { ready: true };
  const target = parseNasLink(`${pathname}${search}`, origin);
  return target ? { ready: true, target } : { ready: true, invalid: true };
}

/**
 * Hệ dùng chung. Phần đầu tiên là Tài liệu công ty — kho tài liệu cấp công ty,
 * tách khỏi tài liệu dự án của Workspace — và trang dung lượng tệp của cả tenant.
 */
export function SharedScreen({ initialView = 'library' }: { readonly initialView?: Tab } = {}) {
  const { view, sub, navigate } = useHashView<Tab>({ views: VIEWS, fallback: initialView });
  // Liên kết Kho NAS: chỉ đọc sau khi trang chạy ở trình duyệt (không đọc `window` lúc dựng lần đầu để không lệch hydration).
  const [nasLink, setNasLink] = useState<ReturnType<typeof readNasLink>>({ ready: false });
  useEffect(() => setNasLink(readNasLink()), []);
  /** Xử lý xong liên kết: gỡ tham số khỏi thanh địa chỉ (tải lại trang không đưa người dùng về chỗ cũ), giữ nguyên trang Kho NAS. */
  const nasLinkHandled = useCallback(() => {
    try {
      window.history.replaceState(window.history.state, '', window.location.pathname);
    } catch {
      // Trình duyệt chặn sửa lịch sử: bỏ qua, liên kết vẫn dùng được.
    }
  }, []);
  const [homePath, setHomePath] = useState('/');
  const [me, setMe] = useState('');
  const [status, setStatus] = useState<SharedStatus>();
  const [usage, setUsage] = useState<StorageUsage>();
  const [drive, setDrive] = useState<GoogleDriveStatus>();
  const [error, setError] = useState<string>();
  const [crumbs, setCrumbs] = useState<readonly string[]>([]);
  const [request, setRequest] = useState<LibraryRequest>();
  const [abilities, setAbilities] = useState<LibraryAbilities>({ createFolder: false, upload: false });
  const [railCollapsed, setRailCollapsed] = useState(false);

  useEffect(() => {
    void loadTenantHomePath().then(setHomePath);
    void loadCurrentUserId().then(setMe);
    loadSharedStatus()
      .then((next) => {
        setStatus(next);
        setError(undefined);
      })
      .catch((cause) => setError(errorMessage(cause, 'Không tải được trạng thái Hệ dùng chung.')));
  }, []);

  const reloadDrive = useCallback(() => {
    // Tính năng tắt (hoặc chưa cấu hình) thì máy chủ trả `enabled: false`; lỗi mạng cũng coi như ẩn.
    loadDriveStatus()
      .then(setDrive)
      .catch(() => setDrive(undefined));
  }, []);

  useEffect(() => {
    reloadDrive();
    // Google chuyển trình duyệt về `?gdrive=ok|error`: báo kết quả rồi gỡ tham số khỏi thanh địa chỉ.
    try {
      const params = new URLSearchParams(window.location.search);
      const result = params.get('gdrive');
      if (result) {
        if (result === 'ok') toast.success('Đã kết nối Google Drive.');
        else toast.error(params.get('message') ?? 'Chưa kết nối được Google Drive.');
        params.delete('gdrive');
        params.delete('message');
        const rest = params.toString();
        window.history.replaceState(window.history.state, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`);
      }
    } catch {
      // Bỏ qua: chỉ là tiện ích báo kết quả.
    }
  }, [reloadDrive]);

  const reloadUsage = useCallback(() => {
    loadStorageUsage()
      .then(setUsage)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (status?.tablesReady) reloadUsage();
  }, [status, reloadUsage]);

  const capabilities = status?.capabilities ?? NO_RIGHTS;
  const provisioning = Boolean(status && !status.tablesReady);
  const tone = usage ? meterTone(usage) : 'normal';
  // Thùng rác là đoạn `trash` sau `library/`; người không có quyền xoá thì coi như không có.
  const inTrash =
    view === 'library' && sub === 'trash' && (capabilities.canDeleteDocuments || capabilities.isTenantAdmin);

  const nav: readonly ModuleNavItem<Tab>[] = [
    { id: 'library', label: 'Tài liệu công ty', group: 'Tài liệu', icon: <AppIcon slot="sidebar.shared.library" fallback={FolderOpen} size={16} /> },
    {
      id: 'nas',
      label: 'Kho NAS',
      group: 'Tài liệu',
      icon: <AppIcon slot="sidebar.shared.nas" fallback={Server} size={16} />,
      hidden: !status?.nasEnabled,
    },
    {
      id: 'google-drive',
      label: 'Google Drive của tôi',
      group: 'Tài liệu',
      icon: <AppIcon slot="sidebar.shared.google-drive" fallback={GoogleDriveIcon} size={16} />,
      hidden: !drive?.enabled,
    },
    {
      id: 'storage',
      label: 'Dung lượng',
      group: 'Quản trị',
      icon: <AppIcon slot="sidebar.shared.storage" fallback={HardDrive} size={16} />,
      badge: usage ? `${Math.round(usage.usedPercent)}%` : undefined,
      hidden: !capabilities.canManage,
    },
  ];

  const openFolder = useCallback(
    (folderId: string | undefined) => navigate('library', folderId),
    [navigate],
  );
  const openTrash = useCallback(() => navigate('library', 'trash'), [navigate]);

  return (
    <ModuleShell<Tab>
      moduleKey="shared"
      appearance="light"
      title="Hồ sơ & Tài liệu"
      nav={nav}
      view={view}
      onViewChange={navigate}
      homeHref={homePath}
      collapsible
      collapsed={railCollapsed}
      onCollapsedChange={setRailCollapsed}
      // Khung tự thêm nhãn trang (trừ trang đầu); ở kho chỉ cần đường dẫn thư mục.
      crumbs={view === 'library' ? crumbs : undefined}
      actions={
        view === 'library' && !provisioning && !inTrash && (abilities.createFolder || abilities.upload) ? (
          <div className={styles.headActions}>
            {abilities.createFolder ? (
              <button
                type="button"
                className={styles.buttonGhost}
                onClick={() => setRequest({ kind: 'folder', nonce: Date.now() })}
              >
                <FolderPlus size={15} /> Thư mục mới
              </button>
            ) : null}
            {abilities.upload ? (
              <button
                type="button"
                className={styles.buttonPrimary}
                disabled={usage?.enforcement === 'hard' && tone === 'over'}
                onClick={() => setRequest({ kind: 'upload', nonce: Date.now() })}
              >
                <Upload size={15} /> Tải lên
              </button>
            ) : null}
          </div>
        ) : undefined
      }
      banner={
        <>
          {error ? (
            <p role="alert" className={styles.alert}>
              {error}
            </p>
          ) : null}
          {provisioning ? (
            <p className={styles.notice}>Dữ liệu Hệ dùng chung của tenant đang được khởi tạo.</p>
          ) : null}
          {usage && tone !== 'normal' ? (
            <p className={tone === 'over' ? styles.alert : styles.warning}>
              {usage.mode === 'blocked' ? (
                'Gói hiện tại không bao gồm lưu trữ tệp · đã chặn tải lên.'
              ) : (
                <>
                  Dung lượng tệp đã dùng {formatBytes(usage.usedBytes)} / {formatBytes(usage.quotaBytes)} (
                  {usage.usedPercent.toLocaleString('vi-VN')}%)
                  {tone === 'over' && usage.enforcement === 'hard' ? ' · đã chặn tải lên.' : '.'}
                </>
              )}
            </p>
          ) : null}
        </>
      }
    >
      {provisioning || !status || !nasLink.ready ? null : view === 'nas' && !status.nasEnabled && (nasLink.target || nasLink.invalid) ? (
        <p className={styles.notice}>Kho NAS chưa được bật cho công ty của bạn.</p>
      ) : view === 'nas' && status.nasEnabled && nasLink.invalid ? (
        <p className={styles.notice}>Liên kết Kho NAS không hợp lệ.</p>
      ) : view === 'storage' && capabilities.canManage ? (
        <StorageSettings usage={usage} onChanged={reloadUsage} />
      ) : view === 'google-drive' && drive?.enabled ? (
        <GoogleDriveView
          status={drive}
          capabilities={capabilities}
          sub={sub}
          onStatusChange={reloadDrive}
          onStorageChanged={reloadUsage}
        />
      ) : view === 'nas' && status.nasEnabled ? (
        <NasView
          canDownload={capabilities.isTenantAdmin || capabilities.canDownloadDocuments === true}
          link={nasLink.target}
          onLinkHandled={nasLinkHandled}
        />
      ) : (
        <LibraryView
          capabilities={capabilities}
          currentUserId={me}
          folderId={view === 'library' && !inTrash ? sub : undefined}
          onOpenFolder={openFolder}
          onPathChange={setCrumbs}
          request={request}
          onStorageChanged={reloadUsage}
          trash={inTrash}
          onOpenTrash={openTrash}
          onAbilitiesChange={setAbilities}
          driveEnabled={drive?.enabled === true}
        />
      )}
    </ModuleShell>
  );
}
