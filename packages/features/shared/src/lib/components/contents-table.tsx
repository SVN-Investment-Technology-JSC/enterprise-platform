'use client';

import {
  formatBytes,
  type GoogleDriveShortcut,
  type SharedDocumentSummary,
  type SharedFolder,
} from '@enterprise-platform/contracts-shared';
import type { KeyboardEvent, MouseEvent } from 'react';
import { useFolderDrop, type FolderDrop } from '../file-drop';
import { expiryTone, fileBadge, formatDate, formatDateTime } from '../library.model';
import styles from '../shared.module.scss';
import { AssistantFlag } from './assistant-flag';
import { DriveFileIcon, DriveTag } from './google-drive-view';
import { anchorFromElement, anchorFromMouse, isMenuKey, type MenuAnchor } from './context-menu';

export type ContentRow =
  | { readonly type: 'folder'; readonly folder: SharedFolder }
  | { readonly type: 'document'; readonly document: SharedDocumentSummary }
  /** Lối tắt tới tệp Google Drive đặt trong thư mục: không phải tệp của ERP, mở bằng tài khoản Google của người xem. */
  | { readonly type: 'shortcut'; readonly shortcut: GoogleDriveShortcut };

export type Selection = { readonly type: 'folder' | 'document'; readonly id: string };

export interface ContentsTableProps {
  readonly rows: readonly ContentRow[];
  readonly selection?: Selection;
  readonly loading: boolean;
  /** Đang tìm hay lọc toàn kho: dòng tài liệu hiện đường dẫn thư mục. */
  readonly showPath: boolean;
  readonly label: string;
  readonly onSelect: (selection: Selection) => void;
  readonly onOpenFolder: (folderId: string) => void;
  readonly onOpenDocument: (document: SharedDocumentSummary) => void;
  /** Mở lối tắt Google Drive (xem ngay trong ERP). */
  readonly onOpenShortcut?: (shortcut: GoogleDriveShortcut) => void;
  /** Chuột phải (hay phím Menu) trên một dòng. */
  readonly onRowMenu: (row: ContentRow, anchor: MenuAnchor) => void;
  /** Chuột phải ở chỗ trống; trả `false` khi không có menu nào để hiện, trình duyệt tự xử lý. */
  readonly onBlankMenu: (anchor: MenuAnchor) => boolean;
  /**
   * Kéo tệp, thư mục từ máy thả vào để tải lên: thả lên dòng thư mục là vào thư
   * mục đó, thả chỗ khác trong bảng là `undefined` (thư mục đang mở).
   */
  readonly drop?: FolderDrop;
}

/** Khoá vùng thả của cả bảng; các dòng thư mục dùng id thư mục. */
const PANEL_DROP = '@panel';

function Expiry({ value }: { readonly value?: string }) {
  if (!value) return <span className={`${styles.cellDate} ${styles.cellEmpty}`}>—</span>;
  const tone = expiryTone(value);
  const className =
    tone === 'expired' ? styles.expired : tone === 'soon' ? styles.soon : undefined;
  return <span className={`${styles.cellNumber} ${className ?? ''}`}>{formatDate(value)}</span>;
}

export function ContentsTable({
  rows,
  selection,
  loading,
  showPath,
  label,
  onSelect,
  onOpenFolder,
  onOpenDocument,
  onOpenShortcut,
  onRowMenu,
  onBlankMenu,
  drop,
}: ContentsTableProps) {
  const drops = useFolderDrop(drop);
  const folderCount = rows.filter((row) => row.type === 'folder').length;
  const shortcutCount = rows.filter((row) => row.type === 'shortcut').length;
  const documentCount = rows.length - folderCount - shortcutCount;

  /** Chuột phải và phím Menu dùng chung cho dòng thư mục và dòng tài liệu. */
  const menuHandlers = (row: ContentRow) => ({
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      event.preventDefault();
      // Dòng đã lo menu của nó; không để chuột phải nổi lên thành menu chỗ trống.
      event.stopPropagation();
      onRowMenu(row, anchorFromMouse(event));
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (!isMenuKey(event)) return;
      event.preventDefault();
      onRowMenu(row, anchorFromElement(event.currentTarget));
    },
  });

  return (
    <section
      className={`${styles.panel} ${styles.contents}`}
      aria-label={label}
      data-drop={drops.over === PANEL_DROP || undefined}
      {...drops.on<HTMLElement>(PANEL_DROP, undefined)}
      onContextMenu={(event) => {
        if (onBlankMenu(anchorFromMouse(event))) event.preventDefault();
      }}
    >
      <div className={styles.tableScroll}>
        <div className={styles.table} role="table">
          <div className={styles.tableHead} role="row" data-ep-grid-head="">
            <span aria-hidden />
            <span>Tên · Đối tác</span>
            <span>Số hiệu</span>
            <span>Hiệu lực đến</span>
            <span>Cập nhật</span>
            <span>Tệp</span>
          </div>
          {rows.length === 0 ? (
            <div className={styles.empty}>{loading ? 'Đang tải…' : 'Không có tài liệu.'}</div>
          ) : (
            rows.map((row) => {
              if (row.type === 'folder') {
                const { folder } = row;
                const current = selection?.type === 'folder' && selection.id === folder.id;
                return (
                  <button
                    key={`f-${folder.id}`}
                    type="button"
                    role="row"
                    aria-current={current ? 'true' : 'false'}
                    className={styles.tableRow}
                    data-ep-grid-row=""
                    data-drop={drops.over === folder.id || undefined}
                    {...drops.on<HTMLButtonElement>(folder.id, folder)}
                    onClick={() => onSelect({ type: 'folder', id: folder.id })}
                    onDoubleClick={() => onOpenFolder(folder.id)}
                    {...menuHandlers(row)}
                  >
                    <span className={styles.fileIcon} data-kind="TM" aria-hidden>
                      TM
                    </span>
                    <span className={styles.cellName}>
                      {folder.assistantReadable ? (
                        <span className={styles.cellNameFlagged}>
                          <strong title={folder.name}>{folder.name}</strong>
                          <AssistantFlag />
                        </span>
                      ) : (
                        <strong title={folder.name}>{folder.name}</strong>
                      )}
                      {folder.partner ? <small>{folder.partner}</small> : null}
                    </span>
                    <span className={`${styles.cellNumber} ${folder.docNumber ? '' : styles.cellEmpty}`}>
                      {folder.docNumber ?? '—'}
                    </span>
                    <Expiry value={folder.effectiveTo} />
                    <span className={styles.cellDate}>{formatDateTime(folder.updatedAt).slice(0, 5)}</span>
                    <span className={styles.cellCount}>
                      {folder.totalDocumentCount.toLocaleString('vi-VN')}
                    </span>
                  </button>
                );
              }
              if (row.type === 'shortcut') {
                const { shortcut } = row;
                return (
                  <button
                    key={`g-${shortcut.id}`}
                    type="button"
                    role="row"
                    className={styles.tableRow}
                    data-ep-grid-row=""
                    onClick={() => onOpenShortcut?.(shortcut)}
                  >
                    <DriveFileIcon folder={shortcut.isFolder} />
                    <span className={styles.cellName}>
                      <strong title={shortcut.name}>
                        {shortcut.name} <DriveTag />
                      </strong>
                      <small>{shortcut.ownerName}</small>
                    </span>
                    <span className={`${styles.cellNumber} ${styles.cellEmpty}`}>—</span>
                    <span className={`${styles.cellNumber} ${styles.cellEmpty}`}>—</span>
                    <span className={styles.cellDate}>{formatDateTime(shortcut.driveModifiedAt ?? shortcut.createdAt).slice(0, 5)}</span>
                    <span className={`${styles.cellCount} ${styles.cellEmpty}`}>—</span>
                  </button>
                );
              }
              const { document } = row;
              const version = document.currentVersion;
              const current = selection?.type === 'document' && selection.id === document.id;
              const badge = fileBadge(version?.contentType, version?.fileName);
              const sub = showPath ? document.folderPath : document.partner ?? version?.fileName;
              return (
                <button
                  key={`d-${document.id}`}
                  type="button"
                  role="row"
                  aria-current={current ? 'true' : 'false'}
                  className={styles.tableRow}
                  data-ep-grid-row=""
                  onClick={() => onSelect({ type: 'document', id: document.id })}
                  onDoubleClick={() => onOpenDocument(document)}
                  {...menuHandlers(row)}
                >
                  <span className={styles.fileIcon} data-kind={badge} aria-hidden>
                    {badge}
                  </span>
                  <span className={styles.cellName}>
                    <strong title={document.name}>{document.name}</strong>
                    {sub ? <small title={sub}>{sub}</small> : null}
                  </span>
                  <span className={`${styles.cellNumber} ${document.docNumber ? '' : styles.cellEmpty}`}>
                    {document.docNumber ?? '—'}
                  </span>
                  <Expiry value={document.effectiveTo} />
                  <span className={styles.cellDate}>{formatDateTime(document.updatedAt).slice(0, 5)}</span>
                  <span className={styles.cellCount}>
                    {version?.sizeBytes === undefined ? '—' : formatBytes(version.sizeBytes)}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
      <div className={styles.tableFoot}>
        <span>
          {[
            folderCount ? `${folderCount.toLocaleString('vi-VN')} thư mục` : '',
            `${documentCount.toLocaleString('vi-VN')} tài liệu`,
            shortcutCount ? `${shortcutCount.toLocaleString('vi-VN')} lối tắt Google Drive` : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>
    </section>
  );
}
