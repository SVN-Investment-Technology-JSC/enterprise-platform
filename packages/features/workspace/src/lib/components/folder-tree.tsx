'use client';

import type {
  DocumentFolder,
  DocumentFolderHit,
  DocumentFolderNode,
  DocumentLocationStep,
} from '@enterprise-platform/contracts-workspace';
import { FOLDER_TREE_PAGE_SIZE } from '@enterprise-platform/contracts-workspace';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  HardDrive,
  Loader2,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as api from '../workspace-api';
import styles from '../workspace.module.scss';
import { Input } from '../ui/input';
import { Tooltip } from './tooltip';
import { useDebounced } from './use-debounced';

/** Nơi người dùng đang đứng trong kho tài liệu. */
export type FolderTarget =
  | { readonly kind: 'root' }
  | { readonly kind: 'folder'; readonly id: string }
  /** Một dự án: các thư mục cấp dự án của nó, dù nằm ở gốc hay trong kho đơn vị. */
  | { readonly kind: 'project'; readonly projectId: string };

export interface FolderTreeProps {
  readonly selected: FolderTarget;
  readonly onSelect: (target: FolderTarget) => void;
  /** Đổi giá trị thì nạp lại các cấp đã mở (sau khi tạo/đổi tên/chuyển/xoá thư mục hay tải tài liệu lên). */
  readonly refreshKey?: number;
  /** Đường dẫn tới vị trí đang mở: các cấp này tự mở ra để nút đang chọn luôn nhìn thấy. */
  readonly revealPath?: readonly DocumentLocationStep[];
  /** Có thì mỗi thư mục có nút "+" tạo thư mục con, hiện khi rê chuột. */
  readonly onAddChild?: (folder: DocumentFolder) => void;
  /** Có thì bấm chuột phải vào thư mục mở menu Đổi tên / Chuyển / Xoá. */
  readonly onFolderMenu?: (folder: DocumentFolder, x: number, y: number) => void;
  /** Báo mỗi lần nạp được các nút, để nơi dùng nhớ tên/đường dẫn thư mục (không phải tải cả cây). */
  readonly onNodes?: (nodes: readonly DocumentFolderNode[]) => void;
}

/** Khoá của một cấp đã nạp: gốc, con của thư mục, hoặc thư mục cấp dự án của một dự án. */
type LevelKey = 'root' | `folder:${string}` | `project:${string}`;

interface Level {
  readonly items: readonly DocumentFolderNode[];
  readonly total: number;
  readonly loading: boolean;
  readonly error?: string;
}

/**
 * Cây thư mục tài liệu, cột trái của màn Tài liệu — nạp LƯỜI theo cấp.
 *
 * Chỉ cấp gốc được tải khi vào màn (kho đơn vị rồi các nhóm theo dự án, mỗi nhóm mang đúng "MÃ · Tên dự án"); mở một nút
 * mới nạp con của nó, mỗi lần tối đa `FOLDER_TREE_PAGE_SIZE` nút và có nút "Xem thêm". Nhờ vậy số nút trong DOM chỉ bằng
 * những gì người dùng đã mở, dù kho có hàng nghìn thư mục. Ô lọc phía trên tìm theo tên thư mục/dự án ở máy chủ.
 *
 * Mọi thứ người xem không có quyền (thư mục dự án họ không tham gia, thư mục việc của người khác) đã bị máy chủ loại khỏi
 * kết quả; cây không tự lọc gì ở trình duyệt.
 */
export function FolderTree({
  selected,
  onSelect,
  refreshKey = 0,
  revealPath,
  onAddChild,
  onFolderMenu,
  onNodes,
}: FolderTreeProps) {
  const [levels, setLevels] = useState<ReadonlyMap<LevelKey, Level>>(new Map());
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [filter, setFilter] = useState('');
  const debouncedFilter = useDebounced(filter.trim(), 300);
  const [hits, setHits] = useState<readonly DocumentFolderHit[]>();
  const [hitError, setHitError] = useState<string>();

  const generation = useRef(0);
  const onNodesRef = useRef(onNodes);
  onNodesRef.current = onNodes;
  const levelsRef = useRef(levels);
  levelsRef.current = levels;

  /** Nạp một trang của một cấp (trang đầu thay thế, trang sau nối thêm). */
  const load = useCallback(async (key: LevelKey, more = false) => {
    const current = levelsRef.current.get(key);
    if (current?.loading) return;
    const ticket = generation.current;
    const offset = more ? (current?.items.length ?? 0) : 0;
    setLevels((map) =>
      new Map(map).set(key, { items: more ? (current?.items ?? []) : [], total: current?.total ?? 0, loading: true }),
    );
    try {
      const page = await api.listFolderTree({
        parentId: key.startsWith('folder:') ? key.slice(7) : undefined,
        projectId: key.startsWith('project:') ? key.slice(8) : undefined,
        offset,
        limit: FOLDER_TREE_PAGE_SIZE,
      });
      if (ticket !== generation.current) return;
      onNodesRef.current?.(page.items);
      setLevels((map) =>
        new Map(map).set(key, {
          items: more ? [...(current?.items ?? []), ...page.items] : page.items,
          total: page.total,
          loading: false,
        }),
      );
    } catch (cause) {
      if (ticket !== generation.current) return;
      setLevels((map) =>
        new Map(map).set(key, {
          items: more ? (current?.items ?? []) : [],
          total: current?.total ?? 0,
          loading: false,
          error: (cause as { message?: string })?.message ?? 'Không tải được thư mục.',
        }),
      );
    }
  }, []);

  // Đổi `refreshKey`: bỏ mọi cấp đã nạp; các cấp đang mở tự nạp lại ở hiệu ứng bên dưới.
  const firstRefresh = useRef(true);
  useEffect(() => {
    if (firstRefresh.current) {
      firstRefresh.current = false;
      return;
    }
    generation.current += 1;
    setLevels(new Map());
  }, [refreshKey]);

  // Cấp gốc và mọi cấp đang mở mà chưa có dữ liệu thì nạp.
  useEffect(() => {
    const wanted: LevelKey[] = ['root', ...[...open].map((key) => levelKeyOf(key))];
    // Nhóm dự án chỉ có một thư mục: con của nhóm là con của thư mục đó (xem `renderNode`), nên cấp cần nạp là
    // `folder:<onlyFolderId>`. Đường dẫn tới vị trí đang xem chỉ mở khoá `project:<id>` khi thư mục gốc lặp đúng tên dự án;
    // không nạp cấp này thì nhóm hiện vòng quay mãi.
    for (const level of levels.values()) {
      for (const node of level.items) {
        if (node.kind === 'project' && node.onlyFolderId && open.has(`project:${node.id}`)) {
          wanted.push(`folder:${node.onlyFolderId}`);
        }
      }
    }
    for (const key of wanted) {
      if (!levels.has(key)) void load(key);
    }
  }, [levels, open, load]);

  // Mở sẵn các cấp trên đường tới vị trí đang xem.
  const revealKey = useMemo(
    () => (revealPath ?? []).map((step) => `${step.kind}:${step.id}`).join('|'),
    [revealPath],
  );
  useEffect(() => {
    if (!revealKey) return;
    setOpen((current) => {
      const next = new Set(current);
      for (const part of revealKey.split('|')) next.add(part);
      return next.size === current.size ? current : next;
    });
  }, [revealKey]);

  // Lọc nhanh theo tên: tìm ở máy chủ, hiện danh sách phẳng thay cho cây.
  useEffect(() => {
    if (!debouncedFilter) {
      setHits(undefined);
      setHitError(undefined);
      return undefined;
    }
    let alive = true;
    api
      .searchFolders({ search: debouncedFilter, limit: 50 })
      .then((result) => {
        if (!alive) return;
        setHits(result.items);
        setHitError(undefined);
      })
      .catch((cause) => {
        if (!alive) return;
        setHits([]);
        setHitError((cause as { message?: string })?.message ?? 'Không tìm được thư mục.');
      });
    return () => {
      alive = false;
    };
  }, [debouncedFilter, refreshKey]);

  const toggle = (nodeKey: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(nodeKey)) next.add(nodeKey);
      return next;
    });

  const asFolder = (node: DocumentFolderNode): DocumentFolder => ({
    id: node.id,
    projectId: node.projectId,
    parentId: node.parentId,
    name: node.name,
    depth: node.depth,
    isActive: true,
    createdBy: '',
    createdAt: '',
    projectCode: node.projectCode,
    projectName: node.projectName,
  });

  const renderLevel = (key: LevelKey, depth: number, trail: string): ReactNode => {
    const level = levels.get(key);
    if (!level) return <li className={styles.treeEmpty}><Loader2 size={13} className="animate-spin" aria-label="Đang tải" /></li>;
    return (
      <>
        {level.items.map((node) => renderNode(node, depth, trail))}
        {level.items.length < level.total ? (
          <li className={styles.treeMore}>
            <button
              type="button"
              className={styles.linkButton}
              style={{ paddingLeft: `${depth * 0.9 + 1.4}rem` }}
              disabled={level.loading}
              onClick={() => void load(key, true)}
            >
              {level.loading ? 'Đang tải…' : `Xem thêm (còn ${level.total - level.items.length})`}
            </button>
          </li>
        ) : null}
        {level.error ? (
          <li className={styles.treeEmpty}>
            {level.error}{' '}
            <button type="button" className={styles.linkButton} onClick={() => void load(key, level.items.length > 0)}>
              Thử lại
            </button>
          </li>
        ) : null}
        {!level.loading && !level.error && level.items.length === 0 && key !== 'root' ? (
          <li className={styles.treeEmpty} style={{ paddingLeft: `${depth * 0.9 + 1.4}rem` }}>
            Không có thư mục nào.
          </li>
        ) : null}
      </>
    );
  };

  const renderNode = (node: DocumentFolderNode, depth: number, trail: string): ReactNode => {
    const isProject = node.kind === 'project';
    // Nhóm dự án chỉ có một thư mục: con của nhóm là con của thư mục đó (không lồng thêm một cấp).
    const key: LevelKey = isProject
      ? node.onlyFolderId
        ? `folder:${node.onlyFolderId}`
        : `project:${node.id}`
      : `folder:${node.id}`;
    const nodeKey = isProject ? `project:${node.id}` : `folder:${node.id}`;
    const expandKey = isProject && node.onlyFolderId ? `folder:${node.onlyFolderId}` : nodeKey;
    const isOpen = open.has(nodeKey) || open.has(expandKey);
    const active = isProject
      ? node.onlyFolderId
        ? selected.kind === 'folder' && selected.id === node.onlyFolderId
        : selected.kind === 'project' && selected.projectId === node.id
      : selected.kind === 'folder' && selected.id === node.id;
    const hasChildren = node.childCount > 0;
    const rowKey = `${trail}>${nodeKey}`;
    const folder = isProject ? undefined : asFolder(node);
    return (
      <li key={rowKey}>
        <div className={styles.treeRow} style={{ paddingLeft: `${depth * 0.9 + 0.4}rem` }}>
          {hasChildren ? (
            <button
              type="button"
              className={styles.treeToggle}
              aria-label={isOpen ? 'Thu gọn thư mục' : 'Mở thư mục'}
              aria-expanded={isOpen}
              onClick={() => toggle(isProject && node.onlyFolderId ? expandKey : nodeKey)}
            >
              {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </button>
          ) : (
            <span className={styles.treeToggleSpacer} aria-hidden />
          )}
          <Tooltip content={node.name}>
            <button
              type="button"
              className={active ? styles.treeNodeActive : styles.treeNode}
              data-folder={isProject ? `project:${node.id}` : node.id}
              onClick={() =>
                onSelect(
                  isProject
                    ? node.onlyFolderId
                      ? { kind: 'folder', id: node.onlyFolderId }
                      : { kind: 'project', projectId: node.id }
                    : { kind: 'folder', id: node.id },
                )
              }
              onContextMenu={
                folder && onFolderMenu
                  ? (event) => {
                      event.preventDefault();
                      onFolderMenu(folder, event.clientX, event.clientY);
                    }
                  : undefined
              }
            >
              {isProject ? (
                <span
                  className={styles.treeProjectBadge}
                  style={{ background: projectColor(node.id) }}
                  aria-hidden
                >
                  {initialsOf(node.projectName ?? node.name)}
                </span>
              ) : active ? (
                <FolderOpen size={14} className={styles.treeFolderIcon} aria-hidden />
              ) : (
                <Folder size={14} className={styles.treeFolderIcon} aria-hidden />
              )}
              <span className={styles.treeTitle}>{node.name}</span>
              {node.documentCount > 0 ? <span className={styles.treeCount}>{node.documentCount}</span> : null}
            </button>
          </Tooltip>
          {folder && onAddChild && folder.depth < 4 ? (
            <Tooltip content="Thư mục con mới">
              <button
                type="button"
                className={styles.treeAdd}
                aria-label={`Thư mục con mới trong ${node.name}`}
                onClick={() => onAddChild(folder)}
              >
                <Plus size={13} />
              </button>
            </Tooltip>
          ) : null}
        </div>
        {hasChildren && isOpen ? (
          <ul className={styles.treeList}>{renderLevel(key, depth + 1, rowKey)}</ul>
        ) : null}
      </li>
    );
  };

  const root = levels.get('root');
  const sharedNodes = root?.items.filter((node) => node.kind === 'folder') ?? [];
  const projectNodes = root?.items.filter((node) => node.kind === 'project') ?? [];

  return (
    <div className={styles.tree}>
      <div className={styles.treeFilter}>
        <Search size={13} aria-hidden />
        <Input
          type="search"
          value={filter}
          placeholder="Lọc thư mục, dự án…"
          aria-label="Lọc thư mục"
          onChange={(event) => setFilter(event.target.value)}
        />
        {filter ? (
          <button type="button" className={styles.treeFilterClear} aria-label="Xoá bộ lọc cây" onClick={() => setFilter('')}>
            <X size={13} />
          </button>
        ) : null}
      </div>
      {debouncedFilter || filter ? (
        <ul className={styles.treeList}>
          {hits === undefined ? (
            <li className={styles.treeEmpty}>Đang tìm…</li>
          ) : hits.length === 0 ? (
            <li className={styles.treeEmpty}>{hitError ?? 'Không có thư mục nào khớp.'}</li>
          ) : (
            hits.map((hit) => (
              <li key={hit.id}>
                <Tooltip content={hit.path}>
                  <button
                    type="button"
                    className={
                      selected.kind === 'folder' && selected.id === hit.id ? styles.treeNodeActive : styles.treeNode
                    }
                    style={{ paddingLeft: '0.9rem' }}
                    data-folder={hit.id}
                    onClick={() => onSelect({ kind: 'folder', id: hit.id })}
                  >
                    <Folder size={14} className={styles.treeFolderIcon} aria-hidden />
                    <span className={styles.treeTitle}>{hit.path}</span>
                  </button>
                </Tooltip>
              </li>
            ))
          )}
        </ul>
      ) : (
        <ul className={styles.treeList}>
          <li>
            <div className={styles.treeRow} style={{ paddingLeft: '0.4rem' }}>
              <span className={styles.treeToggleSpacer} aria-hidden />
              <button
                type="button"
                className={selected.kind === 'root' ? styles.treeNodeActive : styles.treeNode}
                onClick={() => onSelect({ kind: 'root' })}
              >
                <HardDrive size={14} aria-hidden />
                <span className={styles.treeTitle}>Tất cả tài liệu</span>
              </button>
            </div>
          </li>
          {sharedNodes.length > 0 ? (
            <li className={styles.treeHeading} aria-hidden>
              Kho đơn vị
            </li>
          ) : null}
          {sharedNodes.map((node) => renderNode(node, 0, 'root'))}
          {projectNodes.length > 0 ? (
            <li className={styles.treeHeading} aria-hidden>
              Theo dự án
            </li>
          ) : null}
          {projectNodes.map((node) => renderNode(node, 0, 'root'))}
          {root && root.items.length < root.total ? (
            <li className={styles.treeMore}>
              <button type="button" className={styles.linkButton} disabled={root.loading} onClick={() => void load('root', true)}>
                {root.loading ? 'Đang tải…' : `Xem thêm (còn ${root.total - root.items.length})`}
              </button>
            </li>
          ) : null}
          {root?.error ? (
            <li className={styles.treeEmpty}>
              {root.error}{' '}
              <button type="button" className={styles.linkButton} onClick={() => void load('root')}>
                Thử lại
              </button>
            </li>
          ) : null}
          {!root ? (
            <li className={styles.treeEmpty}>
              <Loader2 size={13} className="animate-spin" aria-label="Đang tải" />
            </li>
          ) : null}
          {root && !root.loading && !root.error && root.total === 0 ? (
            <li className={styles.treeEmpty}>Chưa có thư mục nào.</li>
          ) : null}
        </ul>
      )}
    </div>
  );
}

/** Khoá cấp từ khoá mở nút (`folder:<id>` / `project:<id>`). */
function levelKeyOf(openKey: string): LevelKey {
  return openKey as LevelKey;
}

/** "DA-024 · SCADA nhà máy Tân Ân" → "SCADA nhà máy Tân Ân". */
export function projectNameOf(title: string | undefined): string | undefined {
  if (!title) return undefined;
  const at = title.indexOf(' · ');
  return at >= 0 ? title.slice(at + 3) : title;
}

/** Màu ô viết tắt của dự án, cố định theo id để lần nào mở cũng cùng màu. */
const PROJECT_COLORS = ['#2563eb', '#db2777', '#b45309', '#047857', '#7c3aed', '#0e7490'];

export function projectColor(projectId: string): string {
  let hash = 0;
  for (const char of projectId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return PROJECT_COLORS[hash % PROJECT_COLORS.length];
}

/** Hai chữ đầu của tên dự án: "SCADA nhà máy Tân Ân" → "SÂ". */
export function initialsOf(title: string): string {
  const name = title.includes(' · ') ? title.slice(title.indexOf(' · ') + 3) : title;
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = words[0].charAt(0);
  const last = words.length > 1 ? words[words.length - 1].charAt(0) : words[0].charAt(1);
  return `${first}${last}`.toUpperCase();
}
