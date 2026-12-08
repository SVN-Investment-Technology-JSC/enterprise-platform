'use client';

import { formatBytes, type SharedFolder } from '@enterprise-platform/contracts-shared';
import { ChevronRight, ChevronsDownUp, Folder, Library, Trash2 } from 'lucide-react';
import { useMemo } from 'react';
import { useFolderDrop, type FolderDrop } from '../file-drop';
import { flattenTree, isTopLevel } from '../library.model';
import styles from '../shared.module.scss';
import { AssistantFlag } from './assistant-flag';
import { anchorFromElement, anchorFromMouse, isMenuKey, type MenuAnchor } from './context-menu';

export interface FolderTreeProps {
  readonly folders: readonly SharedFolder[];
  readonly currentId?: string;
  readonly expanded: ReadonlySet<string>;
  readonly onToggle: (folderId: string) => void;
  readonly onCollapseAll: () => void;
  readonly onOpen: (folderId: string | undefined) => void;
  /** Chuột phải (hay phím Menu) trên một thư mục, hoặc trên gốc kho khi `folder` rỗng. */
  readonly onMenu: (folder: SharedFolder | undefined, anchor: MenuAnchor) => void;
  /** Dòng Thùng rác ở chân cây; rỗng thì không hiện (người dùng không có quyền xoá). */
  readonly trash?: { readonly active: boolean; readonly onOpen: () => void };
  /** Kéo tệp, thư mục từ máy thả vào một dòng thư mục (hay gốc kho) để tải lên. */
  readonly drop?: FolderDrop;
}

/** Khoá vùng thả của dòng gốc kho; các dòng thư mục dùng id thư mục. */
const ROOT_DROP = '@root';

export function FolderTree({
  folders,
  currentId,
  expanded,
  onToggle,
  onCollapseAll,
  onOpen,
  onMenu,
  trash,
  drop,
}: FolderTreeProps) {
  const drops = useFolderDrop(drop);
  const rows = useMemo(() => flattenTree(folders, expanded), [folders, expanded]);
  const totalBytes = useMemo(() => {
    const ids = new Set(folders.map((folder) => folder.id));
    return folders.filter((folder) => isTopLevel(folder, ids)).reduce((sum, folder) => sum + folder.totalBytes, 0);
  }, [folders]);

  return (
    <aside className={`${styles.panel} ${styles.tree}`} aria-label="Cây thư mục">
      <div className={styles.panelHead}>
        <h2>Cây thư mục</h2>
        <button type="button" className={styles.iconButton} aria-label="Thu gọn tất cả" onClick={onCollapseAll}>
          <ChevronsDownUp size={13} />
        </button>
      </div>
      <div className={styles.treeBody} role="tree">
        <button
          type="button"
          role="treeitem"
          aria-current={currentId || trash?.active ? 'false' : 'true'}
          className={`${styles.treeRow} ${styles.treeRoot}`}
          data-drop={drops.over === ROOT_DROP || undefined}
          {...drops.on<HTMLButtonElement>(ROOT_DROP, undefined)}
          onClick={() => onOpen(undefined)}
          onContextMenu={(event) => {
            event.preventDefault();
            onMenu(undefined, anchorFromMouse(event));
          }}
          onKeyDown={(event) => {
            if (!isMenuKey(event)) return;
            event.preventDefault();
            onMenu(undefined, anchorFromElement(event.currentTarget));
          }}
        >
          <Library size={14} className={styles.treeIcon} aria-hidden />
          <span className={styles.treeName}>Tài liệu công ty</span>
          <span className={styles.treeMeta}>{formatBytes(totalBytes)}</span>
        </button>
        {rows.map(({ folder, level, hasChildren, expanded: open }) => (
          <div
            key={folder.id}
            role="treeitem"
            aria-expanded={hasChildren ? open : undefined}
            aria-current={folder.id === currentId ? 'true' : 'false'}
            className={styles.treeRow}
            style={{ paddingLeft: 10 + (level + 1) * 14 }}
            tabIndex={0}
            data-drop={drops.over === folder.id || undefined}
            {...drops.on<HTMLDivElement>(folder.id, folder)}
            onClick={() => onOpen(folder.id)}
            onContextMenu={(event) => {
              event.preventDefault();
              onMenu(folder, anchorFromMouse(event));
            }}
            onKeyDown={(event) => {
              if (isMenuKey(event)) {
                event.preventDefault();
                onMenu(folder, anchorFromElement(event.currentTarget));
              }
              if (event.key === 'Enter') onOpen(folder.id);
              if (event.key === 'ArrowRight' && hasChildren && !open) onToggle(folder.id);
              if (event.key === 'ArrowLeft' && open) onToggle(folder.id);
            }}
          >
            <button
              type="button"
              className={styles.treeChevron}
              data-open={open}
              data-leaf={!hasChildren}
              aria-label={open ? 'Thu gọn' : 'Mở rộng'}
              tabIndex={-1}
              onClick={(event) => {
                event.stopPropagation();
                onToggle(folder.id);
              }}
            >
              <ChevronRight size={13} />
            </button>
            <Folder size={14} className={styles.treeIcon} aria-hidden />
            <span className={styles.treeName} title={folder.name}>
              {folder.name}
            </span>
            {folder.assistantReadable ? <AssistantFlag /> : null}
            {folder.totalDocumentCount ? (
              <span className={styles.treeMeta}>{folder.totalDocumentCount.toLocaleString('vi-VN')}</span>
            ) : null}
          </div>
        ))}
      </div>
      {trash ? (
        <div className={styles.treeFoot}>
          <button
            type="button"
            role="treeitem"
            aria-current={trash.active ? 'true' : 'false'}
            className={styles.treeRow}
            onClick={trash.onOpen}
          >
            <Trash2 size={14} className={styles.treeIcon} aria-hidden />
            <span className={styles.treeName}>Thùng rác</span>
          </button>
        </div>
      ) : null}
    </aside>
  );
}
