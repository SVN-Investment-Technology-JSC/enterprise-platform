'use client';

import {
  type CreateWorkItemRequest,
  type DocumentFolder,
  type DocumentSummary,
  type UnreadSummary,
  type ProjectMember,
  type ProjectStatus,
  type ProjectSummary,
  type UpdateProjectRequest,
  type UpdateWorkItemRequest,
  type WorkItem,
  type WorkItemStatusHistoryEntry,
} from '@enterprise-platform/contracts-workspace';
import { toast } from '@enterprise-platform/shared-ui';
import { ArrowLeft, CalendarRange, ChevronDown, ChevronRight, Maximize2, Pencil, Plus, UserCog, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { explicitTableStyle, useColumnOrder, useColumnWidths } from '../column-order';
import { invalidateChatFeed } from '../chat-feed-store';
import { formatVnd } from '../money';
import { projectAccess } from '../project-access';
import { parentCandidateOptions } from '../project-tree.model';
import { createProjectWorkItem, saveProjectEdit, updateProjectWorkItem } from '../project-writes';
import { presetRange } from '../report-period';
import * as api from '../workspace-api';
import {
  ITEM_TYPE_LABELS,
  PROJECT_STATUS_LABELS,
  PROJECT_STATUS_TONE,
  formatDate,
  isOverdue,
  workItemStatusKeys,
} from '../workspace-labels';
import styles from '../workspace.module.scss';
import { DocumentPanel } from './document-panel';
import { MembersDialog } from './members-dialog';
import { ProjectAssistantSummary } from './project-assistant-summary';
import { ProjectAvatar } from './project-avatar';
import { initials, StatusPicker } from './project-header';
import { ProjectForm } from './project-form';
import { ProjectProgressBar } from './project-progress-bar';
import quick from './project-quick-panel.module.scss';
import {
  QuickDoneCheckbox,
  QuickDueCell,
  QuickStatusCell,
  QuickWorkItemDialog,
  fromItemControl,
  type PatchItem,
  type QuickItemAccess,
} from './project-quick-work-item';
import { ReorderableTh } from './reorderable-th';
import { TabActivity } from './tab-activity';
import { ChatDrawer } from './chat-drawer';
import { TabChats } from './tab-chats';
import { TabFinance } from './tab-finance';
import { Tooltip } from './tooltip';
import { useDirectory } from './use-directory';
import { useFillViewportHeight } from './use-fill-viewport';
import { useProjectRoles } from './use-project-roles';
import { useProgressReport } from './use-progress-report';
import { useHideChatLauncher, useProjectChatWrite, useProjectUnread } from './use-project-chat';
import { useWorkItemStatusActions, type WorkItemStatusActions } from './use-work-item-status-actions';
import { WorkItemForm } from './work-item-form';

/* ------------------------------------------------------------------ Dữ liệu */

/** Phần chi tiết khung xem nhanh cần: một lần tải đủ cho các tab Tổng quan, Công việc, Thành viên. */
export interface QuickProjectDetail {
  readonly project: ProjectSummary;
  readonly items: readonly WorkItem[];
  readonly members: readonly ProjectMember[];
}

const messageOf = (cause: unknown, fallback: string) =>
  (cause as { message?: string })?.message ?? fallback;

/**
 * Chi tiết của dự án đang xem nhanh. Giữ bản đã tải của từng dự án trong phiên (cache nhẹ): chuyển qua lại giữa các dự
 * án thì hiện ngay bản cũ rồi tải lại ngầm, không nháy trống. Chỉ nhận kết quả của lần tải mới nhất.
 */
export function useQuickProjectDetail(projectId: string): {
  readonly detail?: QuickProjectDetail;
  readonly error?: string;
  readonly reload: () => Promise<QuickProjectDetail | undefined>;
} {
  const cache = useRef(new Map<string, QuickProjectDetail>());
  const [detail, setDetail] = useState<QuickProjectDetail | undefined>(() => cache.current.get(projectId));
  const [error, setError] = useState<string>();
  const seq = useRef(0);
  const current = useRef(projectId);
  current.current = projectId;

  const load = useCallback(async (id: string): Promise<QuickProjectDetail | undefined> => {
    const mine = ++seq.current;
    try {
      const [project, tree, members] = await Promise.all([
        api.getProject(id),
        api.listWorkItems(id),
        api.listMembers(id),
      ]);
      const next: QuickProjectDetail = { project, items: tree.items, members: members.items };
      cache.current.set(id, next);
      if (mine === seq.current && current.current === id) {
        setDetail(next);
        setError(undefined);
      }
      return next;
    } catch (cause) {
      if (mine === seq.current && current.current === id) {
        setError(messageOf(cause, 'Không tải được dữ liệu dự án.'));
      }
      return undefined;
    }
  }, []);

  useEffect(() => {
    setDetail(cache.current.get(projectId));
    setError(undefined);
    void load(projectId);
  }, [projectId, load]);

  const reload = useCallback(() => load(current.current), [load]);
  return { detail: detail?.project.id === projectId ? detail : undefined, error, reload };
}

/* ------------------------------------------------------------------- Khung */

type QuickTab = 'overview' | 'work' | 'documents' | 'finance' | 'activity' | 'members' | 'chats';

const QUICK_TABS: readonly { id: QuickTab; label: string }[] = [
  { id: 'overview', label: 'Tổng quan' },
  { id: 'work', label: 'Công việc' },
  // Trao đổi đứng thứ ba, ngay sau Công việc, để vào trao đổi của dự án và của từng công việc nhanh.
  { id: 'chats', label: 'Trao đổi' },
  { id: 'documents', label: 'Tài liệu' },
  { id: 'finance', label: 'Chi phí' },
  { id: 'activity', label: 'Nhật ký' },
  { id: 'members', label: 'Thành viên' },
];

/** Khối "Công việc" ở Tổng quan hiện từng đợt chừng này dòng, để dự án nhiều việc không làm khung nặng. */
const OVERVIEW_PAGE = 60;

/**
 * Dạng "trang" của khung (cửa sổ chi tiết công việc của trợ lý máy tính): khung chiếm trọn chỗ chứa, không tay nắm kéo, không lớp mờ,
 * không nút Đóng; bấm một công việc thì báo `onOpenWorkItem` để nơi gọi chuyển trang (không bật hộp chi tiết nổi chồng lên).
 */
export interface ProjectQuickPanelPage {
  readonly onOpenWorkItem: (itemId: string) => void;
  /** Quay lại màn trước (chi tiết công việc vừa xem); cũng là việc của phím Esc. */
  readonly onBack?: () => void;
  readonly backLabel?: string;
}

export interface ProjectQuickPanelProps {
  readonly projectId: string;
  /** Dòng của dự án trong danh sách: dựng ngay đầu khung khi chi tiết chưa tải xong. */
  readonly summary?: ProjectSummary;
  /** Khách hàng chủ quản (mã, tên) đã tra sẵn ở danh sách. */
  readonly customer?: { readonly code: string; readonly name: string };
  /** Bề rộng khung (px) và màn hẹp (khung phủ như ngăn kéo). */
  readonly width: number;
  readonly narrow: boolean;
  readonly onResize: (width: number, commit?: boolean) => void;
  readonly onClose: () => void;
  /** Vào trang chi tiết đầy đủ của dự án (giữ nguyên hành vi mở dự án hiện có). */
  readonly onOpenFull: (projectId: string) => void;
  /** Mở trang chi tiết dự án ngay tại một công việc; vắng thì mở trang dự án. */
  readonly onOpenWorkItem?: (projectId: string, workItemId: string) => void;
  /** Đổi trạng thái dự án theo cùng luồng sửa trên bảng danh sách; lỗi đã được báo ở đó. */
  readonly onChangeStatus: (projectId: string, status: ProjectStatus) => Promise<void>;
  /** Chi tiết vừa tải lại sau một thao tác trong khung: danh sách cập nhật dòng của dự án. */
  readonly onProjectUpdated?: (project: ProjectSummary) => void;
  /** Được ghi tài liệu (quyền tenant `workspace.document.write`). */
  readonly canWriteDocuments?: boolean;
  /** Được xoá tài liệu và thư mục (quản trị tenant). */
  readonly canDeleteDocuments?: boolean;
  /** Có thì khung chạy dạng trang (xem `ProjectQuickPanelPage`); vắng thì như khung xem nhanh bên cạnh danh sách. */
  readonly page?: ProjectQuickPanelPage;
}

/**
 * Khung xem nhanh một dự án bên cạnh danh sách ("Split Workspace"): thao tác nhanh ngay trong khung, danh sách bên
 * ngoài vẫn dùng bình thường. Muốn đầy đủ thì bấm "Mở toàn trang" (cùng đường vào trang dự án như trước).
 *
 * Các thao tác dùng lại đúng luồng của trang chi tiết dự án: đổi trạng thái công việc qua `useWorkItemStatusActions`
 * (kèm hộp hoàn thành / vướng mắc / huỷ), thêm công việc bằng `WorkItemForm`, sửa dự án bằng `ProjectForm`, thành viên
 * bằng `MembersDialog`, tài liệu bằng `DocumentPanel`, chi phí bằng `TabFinance`, nhật ký bằng `TabActivity`.
 */
export function ProjectQuickPanel({
  projectId,
  summary,
  customer,
  width,
  narrow,
  onResize,
  onClose,
  onOpenFull,
  onOpenWorkItem,
  onChangeStatus,
  onProjectUpdated,
  canWriteDocuments = true,
  canDeleteDocuments = false,
  page,
}: ProjectQuickPanelProps) {
  const { detail, error, reload: reloadDetail } = useQuickProjectDetail(projectId);
  const project = detail?.project ?? summary;
  const [tab, setTab] = useState<QuickTab>('overview');
  const [me, setMe] = useState('');
  const [documentCount, setDocumentCount] = useState<number>();
  /** Form công việc: thêm mới (kèm việc cha nếu thêm việc con) hoặc sửa đầy đủ. */
  const [itemForm, setItemForm] = useState<{ open: boolean; edit?: WorkItem; parent?: WorkItem }>({ open: false });
  /** Công việc đang mở trong hộp chi tiết ngay trong khung. */
  const [openItemId, setOpenItemId] = useState<string>();
  const [editOpen, setEditOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const panel = useRef<HTMLElement>(null);
  // Dạng trang tự lấp đầy chỗ chứa bằng flex: không đo chiều cao theo màn hình.
  const noHeightFit = useRef<HTMLElement>(null);
  useFillViewportHeight(page ? noHeightFit : panel, undefined, narrow);

  useEffect(() => {
    void api.loadCurrentUserId().then(setMe).catch(() => undefined);
  }, []);

  // Dự án khác: số tài liệu và hộp công việc của dự án trước không còn đúng.
  useEffect(() => {
    setDocumentCount(undefined);
    setOpenItemId(undefined);
    setItemForm({ open: false });
  }, [projectId]);

  const updatedRef = useRef(onProjectUpdated);
  updatedRef.current = onProjectUpdated;
  /** Tải lại chi tiết rồi báo danh sách, để dòng của dự án (tiến độ, trạng thái) khớp ngay. */
  const reload = useCallback(async () => {
    const next = await reloadDetail();
    if (next) updatedRef.current?.(next.project);
  }, [reloadDetail]);

  const access = useMemo(() => projectAccess(detail?.project), [detail?.project]);
  // Chưa tải xong chi tiết thì chưa biết quyền: khoá mọi nút ghi cho tới khi có.
  const loaded = Boolean(detail);
  const canWrite = loaded && access.canWrite;
  const canManage = loaded && access.canManage;

  const statusActions = useWorkItemStatusActions({
    items: detail?.items ?? [],
    canCancel: access.canCancelItem,
    reload,
    onError: (text) => toast.error(text),
  });
  /** Báo tiến độ (dưới 100% lưu ngay, 100% mở hộp báo cáo) — cùng luồng với trang dự án. */
  const { setProgress, reportQuantity, dialog: progressDialog } = useProgressReport(reload);
  const itemAccess = useMemo<QuickItemAccess>(
    () => ({ me, canWrite, canManage, canCancel: access.canCancelItem, archived: access.archived }),
    [me, canWrite, canManage, access.canCancelItem, access.archived],
  );

  const openItem = openItemId ? detail?.items.find((item) => item.id === openItemId) : undefined;
  /** Công việc vừa mở từ phần trao đổi của dự án: hộp mở thẳng tab Trao đổi của việc đó. */
  const [chatRequestFor, setChatRequestFor] = useState<string>();
  /** Mở một công việc: hộp chi tiết trong khung, hoặc (dạng trang) báo nơi gọi chuyển trang. */
  const openItemById = (itemId: string) => {
    if (page) page.onOpenWorkItem(itemId);
    else setOpenItemId(itemId);
  };
  const openItemChat = (item: WorkItem) => {
    setChatRequestFor(item.id);
    openItemById(item.id);
  };

  /* -------------------------------------------------------------- Trao đổi */
  // Cùng nguồn với trang dự án: số tin chưa đọc (realtime), quyền nhắn tin (dự án lưu trữ theo Cấu hình chung).
  const { unread, refresh: refreshUnread } = useProjectUnread(projectId);
  const chatAccess = useProjectChatWrite({ archived: access.archived, canWrite, granted: access.granted });
  const chatInUse = tab === 'chats' || Boolean(openItem);
  /** Tài liệu và thư mục của dự án để đính kèm vào tin; chỉ tải khi mở Trao đổi (tab hay hộp công việc). */
  const [chatFiles, setChatFiles] = useState<{
    projectId: string;
    documents: readonly DocumentSummary[];
    folders: readonly DocumentFolder[];
  }>();
  const [chatFilesToken, setChatFilesToken] = useState(0);
  const needFiles = chatInUse && (chatFiles?.projectId !== projectId || chatFilesToken > 0);
  useEffect(() => {
    if (!needFiles) return undefined;
    let alive = true;
    void Promise.all([
      api.listDocuments({ projectId }).then(
        (response) => response.items,
        () => [] as DocumentSummary[],
      ),
      api.listFolders(projectId).then(
        (response) => response.items.filter((folder) => folder.isActive),
        () => [] as DocumentFolder[],
      ),
    ]).then(([documents, folders]) => {
      if (!alive) return;
      setChatFiles({ projectId, documents, folders });
      setChatFilesToken(0);
    });
    return () => {
      alive = false;
    };
  }, [needFiles, projectId]);
  const files = chatFiles?.projectId === projectId ? chatFiles : undefined;
  /** Vừa tải tệp lên từ khung trao đổi: nạp lại danh sách tài liệu để lần đính kèm sau thấy tệp đó. */
  const onChatUpload = useCallback(() => setChatFilesToken((value) => value + 1), []);
  // Nút trao đổi nổi của khung ứng dụng nằm đúng góc ô soạn tin / nút Gửi: ẩn đi khi đang mở Trao đổi trong khung.
  useHideChatLauncher(chatInUse);
  // Việc đang mở bị xoá (hoặc chuyển dự án) sau khi tải lại: đóng hộp thay vì trỏ vào việc không còn.
  useEffect(() => {
    if (openItemId && detail && !openItem) setOpenItemId(undefined);
  }, [openItemId, detail, openItem]);

  /** Sửa nhanh một trường của công việc (vd. hạn) rồi tải lại dữ liệu; lỗi báo bằng thông báo, không ném ra. */
  const patchItem = useCallback<PatchItem>(
    async (item, body, fallback) => {
      try {
        await api.updateWorkItem(item.id, body);
        await reload();
      } catch (cause) {
        toast.error(messageOf(cause, fallback));
      }
    },
    [reload],
  );

  const isPage = Boolean(page);
  // Esc đóng khung, trừ khi đang có hộp thoại, menu hay danh sách xổ mở (Esc dành cho chúng).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Đang gõ (ô soạn tin, ô tìm): Esc là của ô đó, không đóng khung kẻo mất chữ đang soạn.
      if (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable="true"]')) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [aria-modal="true"]')) {
        return;
      }
      // Dạng trang: nút thu/mở nhánh cây công việc luôn `aria-expanded`, chỉ danh sách xổ (có `aria-haspopup`) mới giữ Esc cho nó.
      if (panel.current?.querySelector(isPage ? '[aria-haspopup][aria-expanded="true"]' : '[aria-expanded="true"]')) return;
      onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, isPage]);

  const visibleTabs = QUICK_TABS.filter((entry) => entry.id !== 'finance' || Boolean(detail?.project.finance));
  // Dự án mới không cho xem chi phí: lùi về Tổng quan thay vì để một vùng trống.
  useEffect(() => {
    if (tab === 'finance' && detail && !detail.project.finance) setTab('overview');
  }, [tab, detail]);

  /** Số công việc (gồm cả việc con, bỏ nhóm công việc) cho số đếm trên tab và link "Xem tất cả". */
  const taskCount = useMemo(
    () => (detail?.items ?? []).filter((item) => item.itemType !== 'phase').length,
    [detail?.items],
  );

  const tabCount = (id: QuickTab): number | undefined =>
    id === 'work'
      ? detail
        ? taskCount
        : undefined
      : id === 'documents'
        ? documentCount
        : id === 'members'
          ? detail?.members.length
          : id === 'chats'
            ? unread?.total
            : undefined;

  /* ---------------------------------------------------------- Kéo bề rộng */
  const [dragging, setDragging] = useState(false);
  const dragStart = useRef<{ x: number; width: number } | undefined>(undefined);
  const onHandleDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragStart.current = { x: event.clientX, width: panel.current?.getBoundingClientRect().width ?? width };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDragging(true);
  };
  const onHandleMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = dragStart.current;
    if (!start) return;
    // Tay nắm ở mép trái: kéo sang trái là nới rộng.
    onResize(start.width + (start.x - event.clientX));
  };
  const onHandleUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = dragStart.current;
    if (!start) return;
    dragStart.current = undefined;
    setDragging(false);
    onResize(start.width + (start.x - event.clientX), true);
  };
  const onHandleKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    onResize(width + (event.key === 'ArrowLeft' ? 24 : -24), true);
  };

  /** Đổi trạng thái dự án bằng đúng luồng sửa trên bảng danh sách, rồi tải lại khung. */
  const changeProjectStatus = async (status: ProjectStatus): Promise<void> => {
    await onChangeStatus(projectId, status);
    await reload();
  };

  const panelStyle = { '--quick-panel-w': `${width}px` } as CSSProperties;
  const dates =
    project?.startDate || project?.endDate
      ? `${formatDate(project?.startDate) || '—'} → ${formatDate(project?.endDate) || '—'}`
      : undefined;
  const tone = project ? PROJECT_STATUS_TONE[project.status] : undefined;

  return (
    <>
      {narrow && !page ? <div className={quick.backdrop} aria-hidden onClick={onClose} /> : null}
      <aside
        ref={panel}
        className={page ? `${quick.panel} ${quick.panelPage}` : quick.panel}
        style={panelStyle}
        aria-label={project ? `Xem nhanh dự án ${project.name}` : 'Xem nhanh dự án'}
        data-quick-panel=""
      >
        {page ? null : (
          <div
            className={quick.resizeHandle}
            role="separator"
            aria-orientation="vertical"
            aria-label="Kéo để đổi bề rộng khung"
            aria-valuenow={width}
            tabIndex={0}
            data-dragging={dragging ? 'true' : undefined}
            onPointerDown={onHandleDown}
            onPointerMove={onHandleMove}
            onPointerUp={onHandleUp}
            onPointerCancel={onHandleUp}
            onKeyDown={onHandleKey}
          />
        )}

        <header className={quick.head}>
          <div className={quick.headTop}>
            {project ? (
              <span className={quick.avatar}>
                <ProjectAvatar id={project.id} name={project.name} size="large" />
              </span>
            ) : null}
            <div className={quick.titleBox}>
              <h2 className={quick.title}>{project?.name ?? 'Đang tải dự án…'}</h2>
              {project ? (
                <div className={quick.meta}>
                  <span>Mã: {project.code}</span>
                  {customer ? (
                    <>
                      <span className={quick.metaSep} aria-hidden>
                        |
                      </span>
                      <Tooltip content={customer.name}>
                        <span>Khách hàng: {customer.code}</span>
                      </Tooltip>
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
            <div className={quick.headActions}>
              {page?.onBack ? (
                <button type="button" className={quick.pageBack} onClick={page.onBack}>
                  <ArrowLeft size={14} aria-hidden /> {page.backLabel ?? 'Quay lại'}
                </button>
              ) : null}
              <Tooltip content="Mở toàn trang">
                <button
                  type="button"
                  className={quick.iconButton}
                  aria-label="Mở toàn trang"
                  onClick={() => onOpenFull(projectId)}
                >
                  <Maximize2 size={16} aria-hidden />
                </button>
              </Tooltip>
              {page ? null : (
                <Tooltip content="Đóng (Esc)">
                  <button type="button" className={quick.iconButton} aria-label="Đóng khung xem nhanh" onClick={onClose}>
                    <X size={17} aria-hidden />
                  </button>
                </Tooltip>
              )}
            </div>
          </div>

          {project && tone ? (
            <div className={quick.statusRow}>
              {loaded && access.canChangeStatus ? (
                <StatusPicker status={project.status} onChange={(status) => changeProjectStatus(status)} />
              ) : (
                <span className={`${styles.pill} ${styles.pillCaps}`} style={{ background: tone.bg, color: tone.fg }}>
                  {PROJECT_STATUS_LABELS[project.status]}
                </span>
              )}
              {dates ? (
                <Tooltip content="Thời gian dự án">
                  <span className={quick.dateRange}>
                    <CalendarRange size={13} aria-hidden />
                    {dates}
                  </span>
                </Tooltip>
              ) : null}
              <ProjectProgressBar project={project} />
            </div>
          ) : null}
        </header>

        <ScrollHint className={quick.tabsWrap}>
        <div className={quick.tabs} role="tablist" aria-label="Mục của dự án">
          {visibleTabs.map((entry) => {
            const count = tabCount(entry.id);
            return (
              <button
                key={entry.id}
                type="button"
                role="tab"
                aria-selected={tab === entry.id}
                className={tab === entry.id ? quick.tabActive : quick.tab}
                onClick={() => setTab(entry.id)}
              >
                {entry.label}
                {count ? <span className={quick.tabCount}>{count}</span> : null}
              </button>
            );
          })}
        </div>
        </ScrollHint>

        <div className={tab === 'chats' ? `${quick.body} ${quick.bodyFill}` : quick.body} role="tabpanel">
          {!detail ? (
            error ? (
              <div className={quick.stateError} role="alert">
                <span>{error}</span>
                <button type="button" className={styles.buttonGhost} onClick={() => void reload()}>
                  Thử lại
                </button>
              </div>
            ) : (
              <p className={quick.state}>Đang tải dự án…</p>
            )
          ) : tab === 'overview' ? (
            <OverviewTab
              key={projectId}
              detail={detail}
              customer={customer}
              access={itemAccess}
              statusActions={statusActions}
              onPatchItem={patchItem}
              onEdit={() => setEditOpen(true)}
              onAddItem={() => setItemForm({ open: true })}
              onOpenItem={(item) => openItemById(item.id)}
              onOpenItemChat={openItemChat}
              onOpenChats={() => setTab('chats')}
              workCount={taskCount}
            />
          ) : tab === 'work' ? (
            <WorkTab
              projectId={projectId}
              items={detail.items}
              access={itemAccess}
              statusActions={statusActions}
              onPatchItem={patchItem}
              onAddItem={() => setItemForm({ open: true })}
              onOpenItem={(item) => openItemById(item.id)}
            />
          ) : tab === 'documents' ? (
            <div className={quick.tabFrame}>
              <DocumentPanel
                key={projectId}
                projectId={projectId}
                canWrite={canWrite && canWriteDocuments}
                canDelete={canDeleteDocuments && !access.archived}
                currentUserId={me}
                compact
                workItems={detail.items}
                onCount={setDocumentCount}
              />
            </div>
          ) : tab === 'finance' && detail.project.finance ? (
            // Bọc để xếp lại thẻ số và thanh thu tiền theo bề ngang khung (xem `.finFrame`).
            <div className={`${quick.tabFrame} ${quick.finFrame}`}>
              <TabFinance
                key={projectId}
                projectId={projectId}
                initial={detail.project.finance}
                onChanged={() => void reload()}
              />
            </div>
          ) : tab === 'activity' ? (
            <ActivityTab key={projectId} detail={detail} />
          ) : tab === 'chats' ? (
            <div className={`${quick.tabFrame} ${quick.chatFrame}`}>
              <ChatTab
                detail={detail}
                me={me}
                canWrite={chatAccess.canWrite}
                readOnlyNote={chatAccess.readOnlyNote}
                canUpload={!access.archived}
                documents={files?.documents ?? []}
                folders={files?.folders ?? []}
                unread={unread}
                onDocumentUploaded={onChatUpload}
                onChanged={() => {
                  void refreshUnread();
                  // Tín hiệu realtime không gửi cho chính người nhắn: báo phần tổng hợp tại chỗ.
                  invalidateChatFeed(projectId, []);
                }}
                onOpenItemChat={openItemChat}
              />
            </div>
          ) : tab === 'members' ? (
            <MembersTab
              members={detail.members}
              canManage={loaded && access.canManageMembers}
              onManage={() => setMembersOpen(true)}
            />
          ) : null}
        </div>

        {/* Lối vào trang dự án đầy đủ ở chân khung (cùng việc với nút phóng to ở đầu khung). */}
        <footer className={quick.foot}>
          <button type="button" className={`${styles.linkButton} ${quick.footLink}`} onClick={() => onOpenFull(projectId)}>
            <Maximize2 size={13} aria-hidden /> Xem chi tiết dự án
          </button>
        </footer>
      </aside>

      {detail && openItem ? (
        <QuickWorkItemDialog
          project={detail.project}
          items={detail.items}
          members={detail.members}
          item={openItem}
          access={itemAccess}
          statusActions={statusActions}
          onPatchItem={patchItem}
          onSetProgress={setProgress}
          onReportQuantity={reportQuantity}
          onSelect={setOpenItemId}
          onClose={() => setOpenItemId(undefined)}
          onEdit={(item) => setItemForm({ open: true, edit: item })}
          onAddChild={(item) => setItemForm({ open: true, parent: item })}
          onOpenInProject={onOpenWorkItem ? (item) => onOpenWorkItem(projectId, item.id) : undefined}
          reload={reload}
          escapeBlocked={itemForm.open || editOpen || membersOpen}
          canWriteDocuments={canWriteDocuments}
          canDeleteDocuments={canDeleteDocuments}
          chat={{
            canWrite: chatAccess.canWrite,
            readOnlyNote: chatAccess.readOnlyNote,
            canUpload: !access.archived,
            documents: files?.documents ?? [],
            folders: files?.folders ?? [],
            unread: unread?.byNode[openItem.id] ?? 0,
            onDocumentUploaded: onChatUpload,
            onChanged: () => {
              void refreshUnread();
              // Tín hiệu realtime không gửi cho chính người nhắn, nên màn "Trao đổi" phải được báo tại chỗ.
              invalidateChatFeed(projectId, [openItem.id]);
            },
            openChat: chatRequestFor === openItem.id,
            onOpenChatHandled: () => setChatRequestFor(undefined),
          }}
        />
      ) : null}

      {statusActions.dialogs}
      {progressDialog}

      {detail ? (
        <>
          <WorkItemForm
            open={itemForm.open}
            item={itemForm.edit}
            parent={itemForm.parent}
            parentItem={
              itemForm.edit?.parentId
                ? detail.items.find((candidate) => candidate.id === itemForm.edit?.parentId)
                : undefined
            }
            parentOptions={parentCandidateOptions(detail.items)}
            defaultParentId={itemForm.parent?.id}
            members={detail.members}
            currentUserId={me}
            canAssignOthers={canManage}
            onClose={() => setItemForm({ open: false })}
            onCreate={async (
              input: Omit<CreateWorkItemRequest, 'projectId'>,
              procedureDefinitionId?: string,
              addMemberUserIds?: string[],
            ) => {
              const created = await createProjectWorkItem(projectId, input, procedureDefinitionId, addMemberUserIds);
              await reload();
              return created;
            }}
            onUpdate={async (input: UpdateWorkItemRequest, addMemberUserIds?: string[]) => {
              if (!itemForm.edit) return;
              // Người phụ trách mới ngoài dự án được thêm vào dự án trước — xem `updateProjectWorkItem`.
              await updateProjectWorkItem(projectId, itemForm.edit.id, input, addMemberUserIds);
              await reload();
            }}
          />
          <ProjectForm
            open={editOpen}
            project={detail.project}
            financeEnabled={Boolean(detail.project.finance)}
            onClose={() => setEditOpen(false)}
            // Khung chỉ sửa dự án đang xem; tạo dự án làm ở nút "Tạo dự án" của danh sách.
            onCreate={async () => undefined}
            onUpdate={async (input: UpdateProjectRequest, contractValue?: number | null) => {
              await saveProjectEdit(projectId, input, contractValue);
              await reload();
            }}
          />
          <MembersDialog
            open={membersOpen}
            members={detail.members}
            canTransferOwner={access.canOwn}
            onClose={() => setMembersOpen(false)}
            onSave={async (members) => {
              await api.setMembers(projectId, { members });
              await reload();
            }}
          />
        </>
      ) : null}
    </>
  );
}

/* ------------------------------------------------------------- Phần chung */

type StatusActions = WorkItemStatusActions;

/**
 * Dải cuộn có chỉ báo: còn nội dung bị khuất ở mép nào thì mép đó mờ dần (thanh tab cuộn ngang trên màn hẹp, danh sách
 * công việc cuộn dọc ở Tổng quan). Phần tử cuộn là con đầu tiên.
 */
function ScrollHint({
  className,
  axis = 'x',
  children,
}: {
  className: string;
  axis?: 'x' | 'y';
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  useEffect(() => {
    const scroller = box.current?.firstElementChild as HTMLElement | null | undefined;
    if (!scroller) return undefined;
    const update = () => {
      const offset = axis === 'x' ? scroller.scrollLeft : scroller.scrollTop;
      const visible = axis === 'x' ? scroller.clientWidth : scroller.clientHeight;
      const total = axis === 'x' ? scroller.scrollWidth : scroller.scrollHeight;
      const start = offset > 2;
      const end = offset + visible < total - 2;
      setEdges((current) => (current.start === start && current.end === end ? current : { start, end }));
    };
    update();
    scroller.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : undefined;
    observer?.observe(scroller);
    // Danh sách dài thêm / bớt dòng (mở nhánh, "Hiện thêm") cũng phải đo lại.
    const mutations = typeof MutationObserver !== 'undefined' ? new MutationObserver(update) : undefined;
    mutations?.observe(scroller, { childList: true });
    return () => {
      scroller.removeEventListener('scroll', update);
      observer?.disconnect();
      mutations?.disconnect();
    };
  }, [axis]);
  return (
    <div
      ref={box}
      className={className}
      data-more-start={edges.start ? 'true' : undefined}
      data-more-end={edges.end ? 'true' : undefined}
    >
      {children}
    </div>
  );
}

/* ---------------------------------------------------------- Tab Tổng quan */

function OverviewTab({
  detail,
  customer,
  access,
  statusActions,
  onPatchItem,
  onEdit,
  onAddItem,
  onOpenItem,
  onOpenItemChat,
  onOpenChats,
  workCount,
}: {
  detail: QuickProjectDetail;
  customer?: { readonly code: string; readonly name: string };
  access: QuickItemAccess;
  statusActions: StatusActions;
  onPatchItem: PatchItem;
  onEdit: () => void;
  onAddItem: () => void;
  onOpenItem: (item: WorkItem) => void;
  onOpenItemChat: (item: WorkItem) => void;
  onOpenChats: () => void;
  /** Số công việc (gồm cả việc con, bỏ nhóm công việc) cho tiêu đề khối. */
  workCount: number;
}) {
  const directory = useDirectory();
  const { project, items, members } = detail;
  // Nhóm công việc ("phase") chỉ là vỏ chứa, không phải việc ai làm: không đếm.
  const tasks = items.filter((item) => item.itemType !== 'phase');
  const counted = tasks.filter((item) => item.status !== 'cancelled');
  const done = counted.filter((item) => item.status === 'done');
  const monday = presetRange('week').from;
  const doneThisWeek = done.filter((item) => item.actualEnd && item.actualEnd >= monday).length;
  const activeCount = counted.filter((item) => item.status === 'in_progress' || item.status === 'review').length;
  const overdueCount = counted.filter((item) => isOverdue(item)).length;
  // Toàn bộ công việc theo đúng thứ tự cây (như ở trang dự án), con thụt dưới cha; mở / thu nhánh dùng chung với tab
  // Công việc. Không sắp lại theo trạng thái để thứ tự không nhảy sau mỗi lần đổi trạng thái.
  const [expanded, toggle] = useQuickTreeExpanded(project.id, items);
  const rows = useMemo(
    () => buildQuickWorkRows(items, undefined, directory.nameOf, expanded),
    [items, directory.nameOf, expanded],
  );
  const [limit, setLimit] = useState(OVERVIEW_PAGE);
  const shown = rows.slice(0, limit);
  const owner = members.find((member) => member.role === 'owner');
  const contractValue = project.finance ? project.finance.contractValue : project.contractValue;

  return (
    <>
      <ProjectAssistantSummary
        project={project}
        items={items}
        onOpenItemChat={onOpenItemChat}
        onOpenChats={onOpenChats}
      />
      <div className={quick.stats}>
        <div className={styles.stat}>
          <span className={styles.statLabel}>Công việc</span>
          <span className={styles.statValue}>{counted.length}</span>
          <span className={quick.statSub}>
            Đã hoàn thành {done.length}
            {doneThisWeek > 0 ? ` · tuần này ${doneThisWeek}` : null}
          </span>
        </div>
        <div className={styles.stat}>
          <span className={styles.statLabel}>Đang thực hiện</span>
          <span className={styles.statValue}>{activeCount}</span>
        </div>
        <div className={overdueCount > 0 ? styles.statDanger : styles.stat}>
          <span className={styles.statLabel}>Quá hạn</span>
          <span className={styles.statValue}>{overdueCount}</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.statLabel}>Hoàn thành</span>
          <span className={styles.statValue}>{project.progressPercent}%</span>
        </div>
      </div>

      <section className={styles.panel}>
        <div className={quick.sectionHead}>
          <h3>Thông tin dự án</h3>
          {access.canManage ? (
            <button type="button" className={styles.buttonGhost} onClick={onEdit}>
              <Pencil size={14} aria-hidden /> Chỉnh sửa
            </button>
          ) : null}
        </div>
        <dl className={quick.infoList}>
          <dt>Nhóm dự án</dt>
          <dd>{project.projectType?.trim() || 'Chưa phân loại'}</dd>
          {customer ? (
            <>
              <dt>Khách hàng</dt>
              <dd>{customer.name}</dd>
            </>
          ) : null}
          {contractValue !== undefined ? (
            <>
              <dt>Giá trị hợp đồng</dt>
              <dd>{contractValue === null ? 'Chưa nhập' : formatVnd(contractValue)}</dd>
            </>
          ) : null}
          <dt>Nhân sự</dt>
          <dd>
            {owner ? `Chủ nhiệm: ${directory.nameOf(owner.userId)} · ` : ''}
            {members.length} thành viên
          </dd>
          <dt>Mô tả</dt>
          <dd className={quick.description}>{project.description?.trim() || 'Chưa có mô tả.'}</dd>
        </dl>
      </section>

      <section className={styles.panel}>
        <div className={quick.sectionHead}>
          <h3>
            Công việc <span className={styles.muted}>({workCount})</span>
          </h3>
          {access.canWrite ? (
            <button type="button" className={styles.buttonGhost} onClick={onAddItem}>
              <Plus size={14} aria-hidden /> Thêm công việc
            </button>
          ) : null}
        </div>
        {rows.length === 0 ? (
          <p className={quick.state}>Dự án chưa có công việc nào.</p>
        ) : (
          <ScrollHint className={quick.workListWrap} axis="y">
            <ul className={`${quick.recentList} ${quick.workList}`} aria-label="Công việc của dự án">
              {shown.map(({ item, level, childCount }) => {
                const phase = item.itemType === 'phase';
                const open = expanded.has(item.id);
                return (
                  <li
                    key={item.id}
                    className={phase ? quick.phaseItem : undefined}
                    style={level > 0 ? { paddingLeft: 8 + level * 18 } : undefined}
                    onClick={(event) => {
                      if (!fromItemControl(event.target, event.currentTarget)) onOpenItem(item);
                    }}
                  >
                    <span className={quick.recentCheck}>
                      {phase ? (
                        <span className={quick.checkSpacer} aria-hidden />
                      ) : (
                        <QuickDoneCheckbox item={item} access={access} statusActions={statusActions} />
                      )}
                    </span>
                    <span className={quick.recentTitle}>
                      {childCount > 0 ? (
                        <button
                          type="button"
                          className={quick.treeToggle}
                          aria-expanded={open}
                          aria-label={`${open ? 'Thu gọn' : 'Mở'} ${childCount} việc con của ${item.code}`}
                          onClick={() => toggle(item.id)}
                        >
                          {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={phase ? `${quick.itemLink} ${quick.phaseTitle}` : quick.itemLink}
                        onClick={() => onOpenItem(item)}
                      >
                        <span className={quick.code}>{item.code}</span> {item.title}
                      </button>
                      {childCount > 0 && !open ? <span className={quick.childBadge}>{childCount} việc con</span> : null}
                      {phase ? <span className={quick.childBadge}>{ITEM_TYPE_LABELS.phase}</span> : null}
                    </span>
                    <span className={quick.recentDue}>
                      <QuickDueCell item={item} access={access} onPatch={onPatchItem} />
                    </span>
                    <span className={quick.recentStatus}>
                      <QuickStatusCell item={item} access={access} statusActions={statusActions} />
                    </span>
                  </li>
                );
              })}
            </ul>
          </ScrollHint>
        )}
        {rows.length > limit ? (
          <div className={quick.footRow}>
            <button type="button" className={styles.linkButton} onClick={() => setLimit((value) => value + OVERVIEW_PAGE)}>
              Hiện thêm (còn {rows.length - limit} dòng)
            </button>
          </div>
        ) : null}
      </section>
    </>
  );
}

/* ---------------------------------------------------------- Tab Công việc */

type WorkColumn = 'code' | 'title' | 'assignee' | 'due' | 'status';
const WORK_COLUMNS: readonly WorkColumn[] = ['code', 'title', 'assignee', 'due', 'status'];
const WORK_PINNED: readonly WorkColumn[] = ['code', 'title'];
const WORK_LABELS: Record<WorkColumn, string> = {
  code: 'Mã',
  title: 'Công việc',
  assignee: 'Người phụ trách',
  due: 'Hạn',
  status: 'Trạng thái',
};
const WORK_TABLE_KEY = 'project-quick-work';

export interface WorkSort {
  readonly column: WorkColumn;
  readonly direction: 'asc' | 'desc';
}

/** Bấm tiêu đề: tăng dần → giảm dần → bỏ sắp xếp (về thứ tự trong cây). */
function nextWorkSort(current: WorkSort | undefined, column: WorkColumn): WorkSort | undefined {
  if (current?.column !== column) return { column, direction: 'asc' };
  return current.direction === 'asc' ? { column, direction: 'desc' } : undefined;
}

/**
 * Sắp xếp các việc CÙNG CẤP theo cột; ô trống luôn xuống cuối dù tăng hay giảm. Không sắp theo cột nào thì giữ thứ tự
 * trong cây công việc.
 */
export function sortQuickWorkItems(
  items: readonly WorkItem[],
  sort: WorkSort | undefined,
  nameOf: (userId: string | undefined) => string,
): WorkItem[] {
  const base = [...items].sort((a, b) => a.sortOrder - b.sortOrder);
  if (!sort) return base;
  const statuses = workItemStatusKeys();
  const keyOf = (item: WorkItem): string | number | undefined => {
    switch (sort.column) {
      case 'code':
        return item.code || undefined;
      case 'title':
        return item.title || undefined;
      case 'assignee':
        return item.assigneeUserId ? nameOf(item.assigneeUserId) : undefined;
      case 'due':
        return item.plannedEnd?.slice(0, 10) || undefined;
      case 'status': {
        const rank = statuses.indexOf(item.status);
        return rank < 0 ? statuses.length : rank;
      }
    }
  };
  const sign = sort.direction === 'asc' ? 1 : -1;
  return base.sort((a, b) => {
    const left = keyOf(a);
    const right = keyOf(b);
    if (left === undefined || right === undefined) {
      return left === right ? 0 : left === undefined ? 1 : -1;
    }
    const order =
      typeof left === 'number' && typeof right === 'number'
        ? left - right
        : String(left).localeCompare(String(right), 'vi', { numeric: true });
    return order * sign;
  });
}

/** Một dòng của cây công việc trong khung. */
export interface QuickWorkRow {
  readonly item: WorkItem;
  /** Cấp trong cây (0 là việc cấp trên). */
  readonly level: number;
  /** Số việc con trực tiếp. */
  readonly childCount: number;
}

/**
 * Trải cây công việc thành các dòng: con nằm ngay dưới cha, thụt theo cấp; chỉ đi xuống nhánh đang mở (`expanded`).
 * Sắp xếp theo cột chỉ đổi thứ tự trong CÙNG một cấp, cha – con luôn liền nhau. Việc có cha không nằm trong danh sách
 * được coi là việc cấp trên.
 */
export function buildQuickWorkRows(
  items: readonly WorkItem[],
  sort: WorkSort | undefined,
  nameOf: (userId: string | undefined) => string,
  expanded: ReadonlySet<string>,
): QuickWorkRow[] {
  const ids = new Set(items.map((item) => item.id));
  const byParent = new Map<string, WorkItem[]>();
  for (const item of items) {
    const key = item.parentId && ids.has(item.parentId) ? item.parentId : '';
    const bucket = byParent.get(key);
    if (bucket) bucket.push(item);
    else byParent.set(key, [item]);
  }
  const rows: QuickWorkRow[] = [];
  const seen = new Set<string>();
  const walk = (parentKey: string, level: number) => {
    for (const item of sortQuickWorkItems(byParent.get(parentKey) ?? [], sort, nameOf)) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      const childCount = byParent.get(item.id)?.length ?? 0;
      rows.push({ item, level, childCount });
      if (childCount > 0 && expanded.has(item.id)) walk(item.id, level + 1);
    }
  };
  walk('', 0);
  return rows;
}

const TREE_KEY_PREFIX = 'workspace.projects-quick-panel.tree.';

/**
 * Nhánh nào của cây công việc đang mở, nhớ theo dự án (localStorage). Chưa có bản lưu thì mở sẵn cấp 1: thấy ngay việc
 * con trực tiếp của các việc cấp trên.
 */
function useQuickTreeExpanded(
  projectId: string,
  items: readonly WorkItem[],
): readonly [ReadonlySet<string>, (itemId: string) => void] {
  const [saved, setSaved] = useState<{ projectId: string; ids: ReadonlySet<string> }>();
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(TREE_KEY_PREFIX + projectId);
      const parsed: unknown = raw ? JSON.parse(raw) : undefined;
      setSaved(
        Array.isArray(parsed)
          ? { projectId, ids: new Set(parsed.filter((id): id is string => typeof id === 'string')) }
          : undefined,
      );
    } catch {
      setSaved(undefined);
    }
  }, [projectId]);
  const fallback = useMemo(
    () =>
      new Set(
        items
          .filter((item) => !item.parentId && items.some((child) => child.parentId === item.id))
          .map((item) => item.id),
      ),
    [items],
  );
  const expanded = saved?.projectId === projectId ? saved.ids : fallback;
  const toggle = useCallback(
    (itemId: string) => {
      const next = new Set(expanded);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      setSaved({ projectId, ids: next });
      try {
        window.localStorage.setItem(TREE_KEY_PREFIX + projectId, JSON.stringify([...next]));
      } catch {
        // Không lưu được: trạng thái mở / thu chỉ giữ trong phiên này.
      }
    },
    [expanded, projectId],
  );
  return [expanded, toggle] as const;
}

function WorkTab({
  projectId,
  items,
  access,
  statusActions,
  onPatchItem,
  onAddItem,
  onOpenItem,
}: {
  projectId: string;
  items: readonly WorkItem[];
  access: QuickItemAccess;
  statusActions: StatusActions;
  onPatchItem: PatchItem;
  onAddItem: () => void;
  onOpenItem: (item: WorkItem) => void;
}) {
  const directory = useDirectory();
  const columnOrder = useColumnOrder(WORK_TABLE_KEY, access.me || undefined, WORK_COLUMNS, WORK_PINNED);
  const sizing = useColumnWidths(WORK_TABLE_KEY, access.me || undefined, WORK_COLUMNS);
  const order = columnOrder.order as readonly WorkColumn[];
  const tableStyle = explicitTableStyle(order, sizing.widths);
  const [sort, setSort] = useState<WorkSort>();
  const [expanded, toggle] = useQuickTreeExpanded(projectId, items);
  const rows = useMemo(
    () => buildQuickWorkRows(items, sort, directory.nameOf, expanded),
    [items, sort, directory.nameOf, expanded],
  );
  const taskCount = items.filter((item) => item.itemType !== 'phase').length;
  const phaseCount = items.length - taskCount;

  return (
    <>
      <div className={quick.toolbar}>
        <span className={styles.muted}>
          {taskCount} công việc (gồm cả việc con){phaseCount > 0 ? ` · ${phaseCount} nhóm công việc` : ''}
        </span>
        {access.canWrite ? (
          <button type="button" className={styles.buttonGhost} onClick={onAddItem}>
            <Plus size={14} aria-hidden /> Thêm công việc
          </button>
        ) : null}
      </div>
      {items.length === 0 ? (
        <p className={quick.state}>Dự án chưa có công việc nào.</p>
      ) : (
        <div className={quick.tableScroll}>
          <table
            className={`${styles.table} ${quick.workTable}`}
            style={tableStyle}
            aria-label="Cây công việc của dự án"
          >
            <colgroup>
              {order.map((id) => (
                <col key={id} style={tableStyle && sizing.widths ? { width: sizing.widths[id] } : undefined} />
              ))}
            </colgroup>
            <thead>
              <tr>
                {order.map((id) => (
                  <ReorderableTh
                    key={id}
                    tableKey={WORK_TABLE_KEY}
                    id={id}
                    order={order}
                    pinned={WORK_PINNED}
                    onMove={columnOrder.move}
                    sizing={sizing}
                    label={WORK_LABELS[id]}
                    sortDirection={sort?.column === id ? sort.direction : undefined}
                    onSort={() => setSort((current) => nextWorkSort(current, id))}
                  >
                    {WORK_LABELS[id]}
                  </ReorderableTh>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ item, level, childCount }) => {
                const phase = item.itemType === 'phase';
                const open = expanded.has(item.id);
                const cells: Record<WorkColumn, ReactNode> = {
                  code: (
                    <td key="code">
                      <span className={quick.code}>{item.code}</span>
                    </td>
                  ),
                  title: (
                    <td key="title">
                      <span className={quick.treeCell} style={{ paddingLeft: level * 18 }}>
                        {childCount > 0 ? (
                          <button
                            type="button"
                            className={quick.treeToggle}
                            aria-expanded={open}
                            aria-label={`${open ? 'Thu gọn' : 'Mở'} ${childCount} việc con của ${item.code}`}
                            onClick={() => toggle(item.id)}
                          >
                            {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                          </button>
                        ) : (
                          <span className={quick.treeSpacer} aria-hidden />
                        )}
                        <button
                          type="button"
                          className={phase ? `${quick.itemLink} ${quick.phaseTitle}` : quick.itemLink}
                          onClick={() => onOpenItem(item)}
                        >
                          {item.title}
                        </button>
                        {phase ? <span className={quick.childBadge}>{ITEM_TYPE_LABELS.phase}</span> : null}
                      </span>
                    </td>
                  ),
                  assignee: (
                    <td key="assignee">
                      {phase ? null : item.assigneeUserId ? (
                        directory.nameOf(item.assigneeUserId)
                      ) : (
                        <span className={styles.muted}>—</span>
                      )}
                    </td>
                  ),
                  due: (
                    <td key="due" className={styles.inlineCell}>
                      <QuickDueCell item={item} access={access} onPatch={onPatchItem} />
                    </td>
                  ),
                  status: (
                    <td key="status" className={styles.inlineCell}>
                      <QuickStatusCell item={item} access={access} statusActions={statusActions} />
                    </td>
                  ),
                };
                return (
                  <tr
                    key={item.id}
                    className={phase ? `${quick.workRow} ${quick.phaseRow}` : quick.workRow}
                    data-level={level}
                    onClick={(event) => {
                      if (!fromItemControl(event.target, event.currentTarget)) onOpenItem(item);
                    }}
                  >
                    {order.map((id) => cells[id])}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/* ------------------------------------------------------------ Tab Trao đổi */

/**
 * Tab Trao đổi của khung, đúng hai loại trao đổi của trang dự án:
 *  - "Chung của dự án": kênh trao đổi chung của cả dự án (`entityType: 'project'`), đọc và gửi tin, đính kèm, nhắc tên,
 *    đánh dấu đã đọc — bằng `ChatDrawer` dạng nhúng, cùng thành phần trang dự án dùng cho kênh này.
 *  - "Các công việc": tổng hợp trao đổi của từng công việc (`TabChats`: "Theo công việc" / "Theo thời gian", như tab
 *    "Trao đổi công việc" của trang dự án). Bấm một công việc thì mở hộp công việc ở tab Trao đổi riêng của việc đó.
 */
function ChatTab({
  detail,
  me,
  canWrite,
  readOnlyNote,
  canUpload,
  documents,
  folders,
  unread,
  onDocumentUploaded,
  onChanged,
  onOpenItemChat,
}: {
  detail: QuickProjectDetail;
  me: string;
  canWrite: boolean;
  readOnlyNote?: string;
  canUpload: boolean;
  documents: readonly DocumentSummary[];
  folders: readonly DocumentFolder[];
  unread?: UnreadSummary;
  onDocumentUploaded: () => void;
  onChanged: () => void;
  onOpenItemChat: (item: WorkItem) => void;
}) {
  const { project, items, members } = detail;
  const [section, setSection] = useState<'project' | 'items'>('project');
  const channel = useRef<HTMLDivElement>(null);
  // Kênh chung chiếm đúng phần cao còn lại của khung: ô soạn tin dính đáy, khung không cuộn thêm.
  useFillViewportHeight(channel, undefined, section);
  const projectUnread = unread?.byNode[project.id] ?? 0;
  const itemsUnread = Math.max(0, (unread?.total ?? 0) - projectUnread);
  const badge = (count: number) => (count > 0 ? <span className={quick.tabCount}>{count}</span> : null);

  return (
    <div className={quick.chatTab}>
      <div className={`${styles.segmented} ${quick.chatSwitch}`} role="group" aria-label="Loại trao đổi">
        <button
          type="button"
          aria-pressed={section === 'project'}
          className={section === 'project' ? styles.segmentActive : styles.segment}
          onClick={() => setSection('project')}
        >
          Chung của dự án {badge(projectUnread)}
        </button>
        <button
          type="button"
          aria-pressed={section === 'items'}
          className={section === 'items' ? styles.segmentActive : styles.segment}
          onClick={() => setSection('items')}
        >
          Các công việc {badge(itemsUnread)}
        </button>
      </div>
      {section === 'project' ? (
        <div ref={channel} className={quick.chatChannel}>
          <ChatDrawer
            key={project.id}
            inline
            open
            entityType="project"
            entityId={project.id}
            title={`${project.code} · ${project.name}`}
            members={members}
            canWrite={canWrite}
            canUpload={canUpload}
            readOnlyNote={readOnlyNote}
            documents={documents}
            folders={folders}
            projectId={project.id}
            onDocumentUploaded={onDocumentUploaded}
            currentUserId={me}
            onClose={() => undefined}
            onChanged={onChanged}
          />
        </div>
      ) : (
        <TabChats
          projectId={project.id}
          items={items}
          members={members}
          documents={documents}
          folders={folders}
          canUpload={canUpload}
          onDocumentUploaded={onDocumentUploaded}
          onOpen={onOpenItemChat}
          currentUserId={me}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------- Tab Nhật ký, Thành viên */

/** Nhật ký chuyển trạng thái của cả dự án; chỉ tải khi mở tab. */
function ActivityTab({ detail }: { detail: QuickProjectDetail }) {
  const [entries, setEntries] = useState<readonly WorkItemStatusHistoryEntry[]>();
  const [failed, setFailed] = useState(false);
  const projectId = detail.project.id;
  const version = detail.project.updatedAt;

  useEffect(() => {
    let alive = true;
    setFailed(false);
    api
      .listProjectActivity(projectId)
      .then((result) => alive && setEntries(result.items))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [projectId, version]);

  if (failed && !entries) {
    return <p className={quick.stateError}>Không tải được nhật ký lúc này.</p>;
  }
  if (!entries) return <p className={quick.state}>Đang tải nhật ký…</p>;
  return (
    <TabActivity
      entries={entries}
      items={detail.items}
      created={{ by: detail.project.createdBy, at: detail.project.createdAt }}
    />
  );
}

function MembersTab({
  members,
  canManage,
  onManage,
}: {
  members: readonly ProjectMember[];
  canManage: boolean;
  onManage: () => void;
}) {
  const directory = useDirectory();
  const roles = useProjectRoles();
  // Chủ nhiệm, quản lý lên đầu; cùng vai thì theo tên.
  const rank = (role: string) => ['owner', 'manager', 'member', 'viewer'].indexOf(role);
  const sorted = [...members].sort((a, b) => {
    const left = rank(a.role) < 0 ? 9 : rank(a.role);
    const right = rank(b.role) < 0 ? 9 : rank(b.role);
    return left - right || directory.nameOf(a.userId).localeCompare(directory.nameOf(b.userId), 'vi');
  });
  return (
    <section className={styles.panel}>
      <div className={quick.sectionHead}>
        <h3>Thành viên ({members.length})</h3>
        {canManage ? (
          <button type="button" className={styles.buttonGhost} onClick={onManage}>
            <UserCog size={14} aria-hidden /> Quản lý thành viên
          </button>
        ) : null}
      </div>
      {sorted.length === 0 ? (
        <p className={quick.state}>Dự án chưa có thành viên nào.</p>
      ) : (
        <ul className={quick.memberList}>
          {sorted.map((member) => (
            <li key={member.id}>
              <span className={styles.avatar}>{initials(directory.nameOf(member.userId))}</span>
              <span className={quick.itemTitle}>{directory.nameOf(member.userId)}</span>
              <span className={styles.muted}>{roles.labelOf(member.role)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
