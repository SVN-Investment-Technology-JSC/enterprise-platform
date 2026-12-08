'use client';

import type {
  CreateWorkItemRequest,
  DocumentFolder,
  DocumentSummary,
  ProjectStatus,
  UpdateWorkItemRequest,
  WorkItem,
} from '@enterprise-platform/contracts-workspace';
import {
  NotificationProvider,
  SessionKeepAlive,
  authFetch,
  getDesktopHost,
  postToHost,
  toast,
  useDesktopLinkGuard,
  useDesktopSessionExpired,
  type DesktopHost,
} from '@enterprise-platform/shared-ui';
import { Loader2, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invalidateChatFeed } from '../chat-feed-store';
import { projectAccess } from '../project-access';
import { parentCandidateOptions } from '../project-tree.model';
import { createProjectWorkItem, updateProjectWorkItem } from '../project-writes';
import * as api from '../workspace-api';
import styles from './desktop-work-item-page.module.scss';
import { ProjectQuickPanel, useQuickProjectDetail } from './project-quick-panel';
import { QuickWorkItemDialog, type PatchItem, type QuickItemAccess } from './project-quick-work-item';
import { useProgressReport } from './use-progress-report';
import { useProjectChatWrite, useProjectUnread } from './use-project-chat';
import { useWorkItemStatusActions } from './use-work-item-status-actions';
import { WorkItemForm } from './work-item-form';

/** Đường dẫn trang chi tiết một công việc của trợ lý máy tính, TÍNH CẢ basePath của app module Dự án & Công việc. */
export const DESKTOP_WORK_ITEM_PATH = '/modules/workspace/desktop/cong-viec';

type Phase =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'ready';
      readonly item: WorkItem;
      readonly me: string;
      /** Có xem/tải tài liệu lên được không (cùng cách tính của màn Dự án & Công việc). */
      readonly canWriteDocuments: boolean;
      readonly canDeleteDocuments: boolean;
    }
  | { readonly kind: 'expired' }
  | { readonly kind: 'error'; readonly message: string };

interface MeResponse {
  readonly kind?: string;
  readonly userId?: string;
}

const messageOf = (cause: unknown, fallback: string) => (cause as { message?: string })?.message ?? fallback;

/** Lỗi tải công việc → một câu tiếng Việt gọn. 404/403 theo mã của máy chủ, còn lại dùng câu của máy chủ hoặc câu chung. */
export function workItemLoadMessage(cause: unknown): string {
  const status = (cause as { statusCode?: unknown; status?: unknown } | undefined)?.statusCode ?? (cause as { status?: unknown } | undefined)?.status;
  if (status === 404) return 'Không tìm thấy công việc này. Có thể đã bị xoá.';
  if (status === 403) return 'Bạn không có quyền xem công việc này.';
  const message = messageOf(cause, '');
  return message && message !== 'unauthenticated' ? message : 'Không mở được công việc này.';
}

/** Cùng cách màn Dự án & Công việc quyết định người dùng có dùng được tài liệu (server vẫn kiểm lại). */
function documentCapabilities(status: api.WorkspaceStatus | undefined): { write: boolean; delete: boolean } {
  const capabilities = status?.capabilities;
  return {
    write: !capabilities || Boolean(capabilities.canReadDocuments || capabilities.canWriteDocuments || capabilities.isTenantAdmin),
    delete: Boolean(capabilities?.canDeleteDocuments),
  };
}

/**
 * Chi tiết MỘT công việc, hiện ở khung bên trái cửa sổ chat của Trợ lý desktop ERP khi người dùng chọn một cuộc chat công việc. Dùng lại
 * nguyên `QuickWorkItemDialog` (hộp "Chi tiết công việc · CV002" của khung xem nhanh dự án: trạng thái, hạn, công việc con, các tab
 * Trao đổi / Chi tiết / Lịch sử tiến độ / Phụ thuộc / Tài liệu, trường tuỳ chỉnh, lịch sử hoạt động bên phải) ở dạng `inline` (không
 * hộp nổi), cùng luật quyền như web. Trang tự tìm dự án từ id công việc.
 *
 * Hai màn trong CÙNG trang (không đổi địa chỉ, app Rust không cần biết): chi tiết công việc, và tổng thể dự án cha. Bấm tên dự án trên
 * đường dẫn (Dự án › việc cha › việc con) thì sang tổng thể dự án; bấm một công việc ở đó thì về chi tiết công việc ấy; nút "Quay lại"
 * và phím Esc ở tổng thể dự án về công việc vừa xem. Việc cha / việc con trên đường dẫn vẫn chuyển ngay trong màn chi tiết.
 *
 * Trong trợ lý (`window.chrome.webview`): gửi `ready` khi đã mở (hoặc đã báo lỗi), `open-external` cho liên kết ra ngoài, `session-expired`
 * khi phiên hết. Phiên hết giữa chừng không đưa cửa sổ về trang đăng nhập (app tự xin phiên mới). Realtime mang nhãn `desktop-chat`, không toast.
 */
export function DesktopWorkItemPage({ workItemId, search }: { readonly workItemId: string; readonly search: string }) {
  const [params] = useState(() => new URLSearchParams(search));
  const [host, setHost] = useState<DesktopHost | null | undefined>(undefined);
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const expiredSent = useRef(false);
  const readySent = useRef(false);

  const expire = useCallback((currentHost: DesktopHost | null | undefined) => {
    setPhase({ kind: 'expired' });
    if (expiredSent.current) return;
    expiredSent.current = true;
    postToHost(currentHost ?? undefined, { type: 'session-expired' });
  }, []);

  const ready = useCallback((currentHost: DesktopHost | null | undefined) => {
    if (readySent.current) return;
    readySent.current = true;
    postToHost(currentHost ?? undefined, { type: 'ready' });
  }, []);

  const load = useCallback(
    async (currentHost: DesktopHost | null) => {
      setPhase({ kind: 'loading' });
      try {
        const response = await authFetch('/api/auth/v1/me', { cache: 'no-store' });
        if (response.status === 401) {
          expire(currentHost);
          return;
        }
        if (!response.ok) throw new Error('Không tải được thông tin đăng nhập.');
        const principal = (await response.json()) as MeResponse;
        if (principal.kind !== 'tenant-user' || !principal.userId) {
          setPhase({ kind: 'error', message: 'Trang này dành cho người dùng doanh nghiệp.' });
          ready(currentHost);
          return;
        }
        const item = await api.getWorkItem(workItemId);
        const docs = documentCapabilities(await api.loadWorkspaceStatus().catch(() => undefined));
        setPhase({ kind: 'ready', item, me: principal.userId, canWriteDocuments: docs.write, canDeleteDocuments: docs.delete });
      } catch (cause) {
        if (messageOf(cause, '') === 'unauthenticated') {
          expire(currentHost);
          return;
        }
        setPhase({ kind: 'error', message: workItemLoadMessage(cause) });
        ready(currentHost);
      }
    },
    [expire, ready, workItemId],
  );

  useEffect(() => {
    const found = getDesktopHost() ?? null;
    setHost(found);
    // Trong trợ lý, 401 không đưa cửa sổ về trang đăng nhập: app xin phiên mới khi nhận `session-expired`.
    if (found) api.setRedirectOnUnauthenticated(false);
    if (params.get('expired') === '1') {
      expire(found);
      return undefined;
    }
    void load(found);
    return () => api.setRedirectOnUnauthenticated(true);
  }, [expire, load, params]);

  useDesktopSessionExpired(host, () => expire(host));
  useDesktopLinkGuard(host);

  if (host === undefined || phase.kind === 'loading') {
    return (
      <main className={styles.shell}>
        <div className={styles.state} role="status">
          <Loader2 className={styles.spin} aria-hidden="true" />
          Đang mở công việc…
        </div>
      </main>
    );
  }
  if (phase.kind === 'expired') {
    return (
      <main className={styles.shell}>
        <div className={styles.state} role="alert">
          <strong>Phiên đăng nhập đã hết hạn</strong>
          {host ? (
            'Đang đăng nhập lại…'
          ) : (
            <a className={styles.action} href={`/login?next=${encodeURIComponent(`${DESKTOP_WORK_ITEM_PATH}/${workItemId}${search}`)}`}>
              Đăng nhập lại
            </a>
          )}
        </div>
      </main>
    );
  }
  if (phase.kind === 'error') {
    return (
      <main className={styles.shell}>
        <div className={styles.state} role="alert">
          <strong>Không mở được công việc</strong>
          {phase.message}
          <button type="button" className={styles.action} onClick={() => void load(host)}>
            <RefreshCw aria-hidden="true" />
            Thử lại
          </button>
        </div>
      </main>
    );
  }
  return (
    <NotificationProvider toasts={false} realtimeClient={host ? 'desktop-chat' : undefined} onSessionRevoked={host ? () => expire(host) : undefined}>
      <SessionKeepAlive />
      <main className={styles.shell}>
        <DesktopWorkItemBody
          initialItem={phase.item}
          me={phase.me}
          canWriteDocuments={phase.canWriteDocuments}
          canDeleteDocuments={phase.canDeleteDocuments}
          host={host}
          onSettled={() => ready(host)}
        />
      </main>
    </NotificationProvider>
  );
}

/**
 * Phần có dữ liệu dự án: dựng đúng các điểm nối mà `ProjectQuickPanel` truyền cho `QuickWorkItemDialog` (quyền, đổi trạng thái, báo tiến
 * độ, sửa nhanh, trao đổi + tệp đính kèm, form sửa/thêm việc con), nhưng chỉ cho MỘT công việc và ở dạng inline.
 */
function DesktopWorkItemBody({
  initialItem,
  me,
  canWriteDocuments,
  canDeleteDocuments,
  host,
  onSettled,
}: {
  readonly initialItem: WorkItem;
  readonly me: string;
  readonly canWriteDocuments: boolean;
  readonly canDeleteDocuments: boolean;
  readonly host: DesktopHost | null;
  readonly onSettled: () => void;
}) {
  const projectId = initialItem.projectId;
  const { detail, error, reload } = useQuickProjectDetail(projectId);
  const [currentId, setCurrentId] = useState(initialItem.id);
  /** Màn đang hiện: chi tiết công việc, hay tổng thể dự án cha (bấm tên dự án trên đường dẫn). */
  const [view, setView] = useState<'item' | 'project'>('item');
  const [itemForm, setItemForm] = useState<{ open: boolean; edit?: WorkItem; parent?: WorkItem }>({ open: false });

  const settled = useRef(false);
  useEffect(() => {
    if ((detail || error) && !settled.current) {
      settled.current = true;
      onSettled();
    }
  }, [detail, error, onSettled]);

  const access = useMemo(() => projectAccess(detail?.project), [detail?.project]);
  // Chưa tải xong chi tiết thì chưa biết quyền: khoá mọi nút ghi cho tới khi có.
  const loaded = Boolean(detail);
  const canWrite = loaded && access.canWrite;
  const canManage = loaded && access.canManage;

  const reloadVoid = useCallback(async () => {
    await reload();
  }, [reload]);
  const statusActions = useWorkItemStatusActions({
    items: detail?.items ?? [],
    canCancel: access.canCancelItem,
    reload: reloadVoid,
    onError: (text) => toast.error(text),
  });
  const { setProgress, reportQuantity, dialog: progressDialog } = useProgressReport(reloadVoid);
  const itemAccess = useMemo<QuickItemAccess>(
    () => ({ me, canWrite, canManage, canCancel: access.canCancelItem, archived: access.archived }),
    [me, canWrite, canManage, access.canCancelItem, access.archived],
  );

  /** Sửa nhanh một trường (vd. hạn) rồi tải lại; lỗi báo bằng thông báo, không ném ra. */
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

  /* -------------------------------------------------------------- Trao đổi */
  const { unread, refresh: refreshUnread } = useProjectUnread(projectId);
  const chatAccess = useProjectChatWrite({ archived: access.archived, canWrite, granted: access.granted });
  /** Tài liệu và thư mục của dự án để đính kèm vào tin; tab Trao đổi mở sẵn nên tải ngay khi có dữ liệu dự án. */
  const [chatFiles, setChatFiles] = useState<{ documents: readonly DocumentSummary[]; folders: readonly DocumentFolder[] }>();
  const [chatFilesToken, setChatFilesToken] = useState(0);
  const needFiles = loaded && (!chatFiles || chatFilesToken > 0);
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
      setChatFiles({ documents, folders });
      setChatFilesToken(0);
    });
    return () => {
      alive = false;
    };
  }, [needFiles, projectId]);
  /** Vừa tải tệp lên từ khung trao đổi: nạp lại danh sách tài liệu để lần đính kèm sau thấy tệp đó. */
  const onChatUpload = useCallback(() => setChatFilesToken((value) => value + 1), []);

  /**
   * Từ tổng thể dự án về chi tiết một công việc. Tải lại dữ liệu trước để việc mới tạo / thay đổi trong lúc ở tổng thể dự án đã có mặt
   * (tránh nháy "Công việc này không còn").
   */
  const showItem = useCallback(
    async (itemId: string) => {
      await reload();
      setCurrentId(itemId);
      setView('item');
    },
    [reload],
  );

  /** Đổi trạng thái dự án ở màn tổng thể (cùng API như bảng dự án); lỗi báo bằng thông báo. */
  const changeProjectStatus = useCallback(async (id: string, status: ProjectStatus) => {
    try {
      await api.updateProject(id, { status });
    } catch (cause) {
      toast.error(messageOf(cause, 'Không đổi được trạng thái dự án.'));
    }
  }, []);

  /** Mở một trang của web ở trình duyệt mặc định (trong trợ lý: nhờ app; ngoài trợ lý: tab mới). */
  const openOnWeb = useCallback(
    (path: string) => {
      if (host) postToHost(host, { type: 'open-external', url: path });
      else window.open(path, '_blank', 'noopener,noreferrer');
    },
    [host],
  );

  if (!detail) {
    return error ? (
      <div className={styles.state} role="alert">
        <strong>Không mở được công việc</strong>
        {error}
        <button type="button" className={styles.action} onClick={() => void reload()}>
          <RefreshCw aria-hidden="true" />
          Thử lại
        </button>
      </div>
    ) : (
      <div className={styles.state} role="status">
        <Loader2 className={styles.spin} aria-hidden="true" />
        Đang tải công việc…
      </div>
    );
  }

  const openItem = detail.items.find((item) => item.id === currentId);
  if (!openItem) {
    // Công việc bị xoá (hoặc chuyển dự án) sau khi tải lại: báo thay vì trỏ vào việc không còn.
    return (
      <div className={styles.state} role="status">
        <strong>Công việc này không còn</strong>
        Có thể đã bị xoá hoặc chuyển đi.
      </div>
    );
  }

  const projectLink = `/modules/workspace?project=${encodeURIComponent(projectId)}#projects/project/${projectId}`;

  if (view === 'project') {
    return (
      <ProjectQuickPanel
        projectId={projectId}
        summary={detail.project}
        // Khung chiếm trọn cửa sổ: bề rộng/kéo/ngăn kéo của khung xem nhanh không dùng tới.
        width={0}
        narrow={false}
        onResize={() => undefined}
        onClose={() => void showItem(openItem.id)}
        onOpenFull={() => openOnWeb(projectLink)}
        onChangeStatus={changeProjectStatus}
        canWriteDocuments={canWriteDocuments}
        canDeleteDocuments={canDeleteDocuments}
        page={{
          onOpenWorkItem: (itemId) => void showItem(itemId),
          onBack: () => void showItem(openItem.id),
          backLabel: `Quay lại ${openItem.code}`,
        }}
      />
    );
  }

  return (
    <>
      <QuickWorkItemDialog
        inline
        project={detail.project}
        items={detail.items}
        members={detail.members}
        item={openItem}
        access={itemAccess}
        statusActions={statusActions}
        onPatchItem={patchItem}
        onSetProgress={setProgress}
        onReportQuantity={reportQuantity}
        onSelect={setCurrentId}
        // Dạng trang không có gì để đóng; bấm tên dự án ở đường dẫn cha thì sang tổng thể dự án ngay trong cửa sổ (không mở trình duyệt).
        onClose={() => setView('project')}
        // Nút X trên dải xanh: nhờ app thu khung chi tiết (chỉ trong trợ lý; mở bằng trình duyệt thì không có khung để đóng).
        onDismiss={host ? () => postToHost(host, { type: 'back' }) : undefined}
        onEdit={(target) => setItemForm({ open: true, edit: target })}
        onAddChild={(target) => setItemForm({ open: true, parent: target })}
        onOpenProjectOverview={() => setView('project')}
        onOpenInProject={(target) => openOnWeb(`/modules/workspace?project=${encodeURIComponent(projectId)}#projects/work-item/${target.id}`)}
        reload={reloadVoid}
        escapeBlocked={itemForm.open}
        canWriteDocuments={canWriteDocuments}
        canDeleteDocuments={canDeleteDocuments}
        chat={{
          canWrite: chatAccess.canWrite,
          readOnlyNote: chatAccess.readOnlyNote,
          canUpload: !access.archived,
          documents: chatFiles?.documents ?? [],
          folders: chatFiles?.folders ?? [],
          unread: unread?.byNode[openItem.id] ?? 0,
          onDocumentUploaded: onChatUpload,
          onChanged: () => {
            void refreshUnread();
            // Tín hiệu realtime không gửi cho chính người nhắn: báo phần tổng hợp tại chỗ.
            invalidateChatFeed(projectId, [openItem.id]);
          },
        }}
      />

      {statusActions.dialogs}
      {progressDialog}

      <WorkItemForm
        open={itemForm.open}
        item={itemForm.edit}
        parent={itemForm.parent}
        parentItem={itemForm.edit?.parentId ? detail.items.find((candidate) => candidate.id === itemForm.edit?.parentId) : undefined}
        parentOptions={parentCandidateOptions(detail.items)}
        defaultParentId={itemForm.parent?.id}
        members={detail.members}
        currentUserId={me}
        canAssignOthers={canManage}
        onClose={() => setItemForm({ open: false })}
        onCreate={async (input: Omit<CreateWorkItemRequest, 'projectId'>, procedureDefinitionId?: string, addMemberUserIds?: string[]) => {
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
    </>
  );
}
