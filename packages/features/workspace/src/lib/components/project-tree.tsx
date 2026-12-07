'use client';

import type { WorkItem } from '@enterprise-platform/contracts-workspace';
import {
  ChevronDown,
  ChevronRight,
  CircleDot,
  Diamond,
  Folder,
  Workflow,
} from 'lucide-react';
import {
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { ContextMenuPopup } from '@enterprise-platform/shared-ui/context-menu';
import { buildWorkItemTree, matchWorkItems } from '../project-tree.model';
import { isOverdue, workItemStatusLabel } from '../workspace-labels';
import styles from '../workspace.module.scss';
import { Tooltip } from './tooltip';
import type { PendingProcedure } from '../procedure-pending';

/** Node đang chọn: hoặc chính dự án, hoặc một công việc trong dự án. */
export type SelectedNode = { kind: 'project' } | { kind: 'work-item'; id: string };

/** Một mục trong menu chuột phải. */
export interface ContextAction {
  readonly id: string;
  readonly label: string;
  readonly danger?: boolean;
  /** Chuỗi là lý do mục bị khoá, hiện khi rê chuột. */
  readonly disabled?: boolean | string;
  readonly separatorBefore?: boolean;
}

export interface ProjectTreeProps {
  readonly items: readonly WorkItem[];
  readonly selected: SelectedNode;
  readonly onSelect: (node: SelectedNode) => void;
  /** Trả về các mục menu hợp lệ cho node được bấm chuột phải. */
  readonly actionsFor: (node: SelectedNode) => readonly ContextAction[];
  readonly onAction: (actionId: string, node: SelectedNode) => void;
  /**
   * Số tin chưa đọc theo id node, đã cộng dồn cả nhánh con.
   *
   * Cộng dồn chứ không phải số của riêng node: tin nhắn ở một node sâu vẫn
   * phải nhìn thấy được khi nhánh đang thu gọn.
   */
  readonly unread?: Readonly<Record<string, number>>;
  /**
   * Công việc chạy theo quy trình nhưng chưa mở được hồ sơ bên Quy trình.
   * Hiện badge cảnh báo để người dùng biết phải bấm Thử lại.
   */
  readonly pendingProcedure?: ReadonlyMap<string, PendingProcedure>;
  /**
   * Từ khoá tìm của danh mục dự án. Cây luôn nằm trong danh mục: dòng dự án và
   * ô tìm kiếm do danh mục lo, cây chỉ vẽ phần công việc.
   */
  readonly searchTerm?: string;
}

const INDENT_REM = 0.95;

export function ProjectTree({
  items,
  selected,
  onSelect,
  actionsFor,
  onAction,
  unread = {},
  pendingProcedure,
  searchTerm: search = '',
}: ProjectTreeProps) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [menu, setMenu] = useState<{ x: number; y: number; node: SelectedNode }>();

  const visible = useMemo(() => matchWorkItems(items, search), [items, search]);
  // Đang tìm kiếm thì bỏ qua trạng thái thu gọn: người dùng muốn thấy kết quả,
  // không muốn phải bung tay từng nhánh một.
  const rows = useMemo(
    () => buildWorkItemTree(items, visible, search.trim() ? new Set() : collapsed),
    [items, visible, collapsed, search],
  );

  const toggle = (id: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const openMenu = (event: ReactMouseEvent, node: SelectedNode) => {
    event.preventDefault();
    onSelect(node);
    setMenu({ x: event.clientX, y: event.clientY, node });
  };

  return (
    <div className={styles.tree}>
      <ul className={styles.treeList}>
        {rows.map((row) => {
          const node: SelectedNode = { kind: 'work-item', id: row.item.id };
          const active = selected.kind === 'work-item' && selected.id === row.item.id;
          return (
            <li key={row.item.id}>
              <div
                className={styles.treeRow}
                // Cấp 0 của công việc vẫn thụt vào một bậc so với dự án, để
                // quan hệ "việc thuộc dự án" nhìn thấy được ngay.
                style={{ paddingLeft: `${(row.depth + 1) * INDENT_REM + 0.5}rem` }}
              >
                {row.hasChildren ? (
                  <button
                    type="button"
                    className={styles.treeToggle}
                    aria-label={row.expanded ? 'Thu gọn nhánh' : 'Mở nhánh'}
                    aria-expanded={row.expanded}
                    onClick={() => toggle(row.item.id)}
                  >
                    {row.expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </button>
                ) : (
                  <span className={styles.treeToggleSpacer} aria-hidden />
                )}

                <button
                  type="button"
                  className={active ? styles.treeNodeActive : styles.treeNode}
                  onClick={() => onSelect(node)}
                  onContextMenu={(event) => openMenu(event, node)}
                >
                  {row.item.itemType === 'milestone' ? (
                    <Diamond size={13} aria-hidden />
                  ) : row.item.itemType === 'phase' ? (
                    <Folder size={13} aria-hidden />
                  ) : (
                    <CircleDot size={13} aria-hidden />
                  )}
                  <span className={styles.treeCode}>{row.item.code}</span>
                  <span className={styles.treeTitle}>{row.item.title}</span>
                  {unread[row.item.id] ? (
                    <Tooltip content={`${unread[row.item.id]} tin chưa đọc`}>
                      <span className={styles.treeUnread}>{unread[row.item.id]}</span>
                    </Tooltip>
                  ) : null}
                  {row.item.executionType === 'procedure' ? (
                    <Workflow size={12} aria-label="Chạy theo quy trình" />
                  ) : null}
                  {pendingProcedure?.get(row.item.id) ? (
                    <Tooltip content={pendingProcedure.get(row.item.id)?.hint}>
                      <span className={styles.treePending}>{pendingProcedure.get(row.item.id)?.label}</span>
                    </Tooltip>
                  ) : null}
                  {isOverdue(row.item) ? (
                    <Tooltip content="Quá hạn">
                      <span className={styles.treeOverdue}>Quá hạn</span>
                    </Tooltip>
                  ) : null}
                  {/*
                    Cây hiện phần trăm thay cho nhãn trạng thái: nhãn chữ chiếm
                    gần nửa dòng nên tên công việc bị cắt cụt. Trạng thái đầy đủ
                    nằm ở thẻ chi tiết bên phải và ở tab Công việc.
                  */}
                  <Tooltip content={workItemStatusLabel(row.item)}>
                    <span className={styles.treePercent}>{row.item.progressPercent}%</span>
                  </Tooltip>
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {rows.length === 0 ? (
        <p className={styles.treeEmpty}>
          {search.trim()
            ? 'Không có công việc nào khớp từ khoá.'
            : 'Dự án chưa có công việc nào. Bấm chuột phải vào tên dự án để thêm.'}
        </p>
      ) : null}

      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          actions={actionsFor(menu.node)}
          onClose={() => setMenu(undefined)}
          onPick={(actionId) => {
            setMenu(undefined);
            onAction(actionId, menu.node);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Menu chuột phải của Dự án & Công việc: vẽ bằng hộp menu chung của ERP (`ContextMenuPopup`) nên cùng kiểu, cùng phím
 * (↑↓ Home End, Enter chạy, Esc đóng) và tự kẹp trong khung nhìn như mọi menu khác của hệ thống.
 */
export function ContextMenu({
  x,
  y,
  actions,
  onClose,
  onPick,
}: {
  x: number;
  y: number;
  actions: readonly ContextAction[];
  onClose: () => void;
  onPick: (actionId: string) => void;
}) {
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  const anchor = useMemo(() => ({ x, y }), [x, y]);
  const sections = useMemo(
    () => [
      {
        id: 'workspace',
        items: actions.map((action) => ({
          id: action.id,
          label: action.label,
          danger: action.danger,
          disabled: action.disabled,
          separatorBefore: action.separatorBefore,
          onSelect: () => onPickRef.current(action.id),
        })),
      },
    ],
    [actions],
  );
  return <ContextMenuPopup anchor={anchor} sections={sections} label="Thao tác" onClose={onClose} />;
}
