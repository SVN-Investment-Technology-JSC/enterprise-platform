'use client';

import {
  canTransitionWorkItem,
  type DocumentFolder,
  type DocumentSummary,
  type ExternalReference,
  type ProjectMember,
  type ProjectSummary,
  type UpdateWorkItemRequest,
  type WorkItem,
  type WorkItemDependency,
  type WorkItemPriority,
  type WorkItemStatus,
  type WorkItemStatusHistoryEntry,
} from '@enterprise-platform/contracts-workspace';
import { toast } from '@enterprise-platform/shared-ui';
import { ExternalLink, FolderOpen } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { canEditChecklist, canShowChecklist } from '../checklist-access';
import * as api from '../workspace-api';
import {
  WORK_ITEM_STATUS_LABELS,
  formatDate,
  isOverdue,
  priorityKeys,
  priorityLabel,
  priorityTone,
  workItemStatusKeys,
  workItemStatusLabel,
  workItemStatusTone,
} from '../workspace-labels';
import styles from '../workspace.module.scss';
import { BlockedReasonNotice } from './blocked-reason-dialog';
import { ChatDrawer } from './chat-drawer';
import { ChecklistPanel } from './checklist-panel';
import { DocumentPanel } from './document-panel';
import { ChipSelect, DateChip, PriorityIcon } from './inline-cells';
import { NodeHeader } from './node-header';
import quick from './project-quick-panel.module.scss';
import { TabActivity } from './tab-activity';
import { TabOverview } from './tab-overview';
import { Tooltip } from './tooltip';
import {
  canUndoDone,
  isWorkItemPerformer,
  workItemQuickAction,
  type WorkItemStatusActions,
} from './use-work-item-status-actions';
import { ChildItems, WorkItemDialog } from './work-item-dialog';

/**
 * Phần dùng chung của khung xem nhanh dự án cho từng công việc: chip trạng thái, ô hạn, và hộp chi tiết công việc mở
 * ngay trong khung (cùng các khối của hộp chi tiết ở trang dự án).
 */

const messageOf = (cause: unknown, fallback: string) =>
  (cause as { message?: string })?.message ?? fallback;

/** Sửa nhanh một trường của công việc rồi tải lại; lỗi báo bằng thông báo, không ném ra. */
export type PatchItem = (item: WorkItem, body: UpdateWorkItemRequest, fallback: string) => Promise<void>;

/** Quyền của người đang xem với dự án trong khung (đã khoá hết khi chưa tải xong chi tiết). */
export interface QuickItemAccess {
  readonly me: string;
  readonly canWrite: boolean;
  readonly canManage: boolean;
  readonly canCancel: boolean;
  readonly archived: boolean;
}

/** Việc khoá hẳn (không đổi trạng thái hay hạn): dự án lưu trữ, việc đã huỷ hiệu lực, nhóm công việc. */
const lockedRecord = (item: WorkItem, archived: boolean) =>
  archived || Boolean(item.reversal) || item.itemType === 'phase';

export function StatusPill({ item }: { item: WorkItem }) {
  const tone = workItemStatusTone(item);
  return (
    <span className={styles.pill} style={{ background: tone.bg, color: tone.fg }}>
      {workItemStatusLabel(item)}
    </span>
  );
}

export function DueDate({ item }: { item: WorkItem }) {
  if (!item.plannedEnd) return <span className={quick.date}>—</span>;
  const late = isOverdue(item);
  return (
    <Tooltip content={late ? 'Đã quá hạn' : 'Hạn hoàn thành'}>
      <span className={late ? `${quick.date} ${quick.overdue}` : quick.date}>{formatDate(item.plannedEnd)}</span>
    </Tooltip>
  );
}

/** Chip trạng thái của một việc: chọn bước chuyển hợp lệ ngay tại chỗ; không đủ quyền hoặc việc đã khoá thì chỉ hiện nhãn. */
export function QuickStatusCell({
  item,
  access,
  statusActions,
}: {
  item: WorkItem;
  access: QuickItemAccess;
  statusActions: Pick<WorkItemStatusActions, 'changeStatus'>;
}) {
  const { me, canWrite, canManage, canCancel, archived } = access;
  const editable = !lockedRecord(item, archived) && (canWrite || isWorkItemPerformer(item, me));
  const reopen = item.status === 'done' && canUndoDone(item, { userId: me, canWrite, canManage });
  const options = workItemStatusKeys()
    .filter(
      (status) =>
        status === item.status ||
        (canTransitionWorkItem(item.status, status) &&
          (item.status !== 'done' || reopen) &&
          (status !== 'cancelled' || canCancel)),
    )
    .map((status) => ({
      value: status,
      label: status === item.status ? workItemStatusLabel(item) : WORK_ITEM_STATUS_LABELS[status],
      tone: status === item.status ? workItemStatusTone(item) : workItemStatusTone({ status }),
    }));
  if (!editable || options.length <= 1) return <StatusPill item={item} />;
  return (
    <ChipSelect
      label={`Trạng thái của ${item.code}`}
      value={item.status}
      options={options}
      dot
      onChange={(next) => {
        void (async () => {
          try {
            await statusActions.changeStatus(item, next as WorkItemStatus);
          } catch (cause) {
            toast.error(messageOf(cause, 'Không đổi được trạng thái công việc.'));
          }
        })();
      }}
    />
  );
}

/** Hạn của một việc: người có quyền đặt/đổi hạn ngay tại chỗ (lịch), người khác chỉ xem. */
export function QuickDueCell({
  item,
  access,
  onPatch,
}: {
  item: WorkItem;
  access: QuickItemAccess;
  onPatch: PatchItem;
}) {
  const locked = lockedRecord(item, access.archived) || item.status === 'done' || item.status === 'cancelled';
  const editable = !locked && (access.canWrite || isWorkItemPerformer(item, access.me));
  if (!editable) return <DueDate item={item} />;
  return (
    <DateChip
      label={`Hạn của ${item.code}`}
      value={item.plannedEnd ?? undefined}
      min={item.plannedStart ?? undefined}
      overdue={isOverdue(item)}
      onChange={(value) => void onPatch(item, { plannedEnd: value || null }, 'Không đổi được hạn của công việc.')}
    />
  );
}

/** Ô chọn "đã hoàn thành" của một việc: tích để hoàn thành (qua hộp xác nhận), bỏ tích để hoàn tác. */
export function QuickDoneCheckbox({
  item,
  access,
  statusActions,
}: {
  item: WorkItem;
  access: QuickItemAccess;
  statusActions: WorkItemStatusActions;
}) {
  const { me, canWrite, canManage, archived } = access;
  const done = item.status === 'done';
  const closedRecord = lockedRecord(item, archived);
  const allowed = closedRecord
    ? false
    : done
      ? canUndoDone(item, { userId: me, canWrite, canManage })
      : (canWrite || isWorkItemPerformer(item, me)) && canTransitionWorkItem(item.status, 'done');
  const hint = closedRecord
    ? undefined
    : done
      ? allowed
        ? 'Bỏ tích để hoàn tác (về Đang làm)'
        : 'Bạn không được hoàn tác công việc này'
      : item.status === 'todo'
        ? 'Chưa bắt đầu: chuyển sang Đang làm trước khi hoàn thành'
        : allowed
          ? 'Tích để hoàn thành'
          : undefined;
  return (
    <Tooltip content={hint}>
      <input
        type="checkbox"
        className={quick.doneBox}
        aria-label={done ? `Hoàn tác ${item.code}` : `Hoàn thành ${item.code}`}
        checked={done}
        disabled={!allowed}
        onChange={() => {
          if (done) void statusActions.changeStatusWithToast(item, 'in_progress', 'Không hoàn tác được công việc.');
          else void statusActions.changeStatus(item, 'done');
        }}
      />
    </Tooltip>
  );
}

/**
 * Bấm vào điều khiển trong dòng (nút, ô chọn, chip, liên kết...) thì làm việc của điều khiển đó, không mở hộp chi tiết
 * công việc.
 */
export function fromItemControl(target: EventTarget | null, row: Element): boolean {
  if (!(target instanceof Element)) return false;
  const control = target.closest(
    'button, a, input, textarea, select, label, [role="button"], [role="group"], [role="listbox"], [role="option"], [role="menu"], [contenteditable="true"]',
  );
  return Boolean(control && row.contains(control));
}

/* ------------------------------------------------------- Hộp chi tiết công việc */

/** Dữ liệu phụ của hộp (nhật ký, phụ thuộc, liên kết hồ sơ), chỉ tải khi mở hộp. */
interface ItemExtras {
  readonly activity?: readonly WorkItemStatusHistoryEntry[];
  readonly activityFailed: boolean;
  readonly dependencies: readonly WorkItemDependency[];
  readonly externalRefs: readonly ExternalReference[];
  readonly externalDegraded: boolean;
}

function useItemExtras(projectId: string, version: string): ItemExtras & { readonly reloadDependencies: () => Promise<void> } {
  const [extras, setExtras] = useState<ItemExtras>({
    activityFailed: false,
    dependencies: [],
    externalRefs: [],
    externalDegraded: false,
  });
  useEffect(() => {
    let alive = true;
    void Promise.all([
      api.listProjectActivity(projectId).then(
        (result) => ({ activity: result.items, activityFailed: false }),
        () => ({ activity: undefined, activityFailed: true }),
      ),
      api.listProjectDependencies(projectId).then(
        (result) => result.items,
        () => [] as WorkItemDependency[],
      ),
      // Con trỏ sang module khác là phụ trợ: hỏng thì coi như rỗng và đánh dấu degraded.
      api
        .listProjectExternalReferences(projectId)
        .catch(() => ({ items: [] as ExternalReference[], degraded: true })),
    ]).then(([activity, dependencies, external]) => {
      if (!alive) return;
      setExtras({
        ...activity,
        dependencies,
        externalRefs: external.items,
        externalDegraded: external.degraded,
      });
    });
    return () => {
      alive = false;
    };
  }, [projectId, version]);
  const reloadDependencies = useCallback(async () => {
    const result = await api.listProjectDependencies(projectId);
    setExtras((current) => ({ ...current, dependencies: result.items }));
  }, [projectId]);
  return { ...extras, reloadDependencies };
}

/** Trao đổi của công việc trong hộp: cùng quyền và nguồn tệp đính kèm như trang dự án. */
export interface QuickItemChat {
  /** Được nhắn tin (dự án lưu trữ theo Cấu hình chung). */
  readonly canWrite: boolean;
  /** Lời báo khi không nhắn được vì dự án đã lưu trữ. */
  readonly readOnlyNote?: string;
  /** Được tải tệp mới lên (dự án đã lưu trữ thì không). */
  readonly canUpload: boolean;
  /** Tài liệu và thư mục của dự án để đính kèm. */
  readonly documents: readonly DocumentSummary[];
  readonly folders: readonly DocumentFolder[];
  /** Tin chưa đọc của riêng công việc này, cho số trên tab Trao đổi. */
  readonly unread: number;
  readonly onDocumentUploaded: () => void;
  /** Vừa gửi / đọc tin: nạp lại số chưa đọc và báo màn Trao đổi của dự án. */
  readonly onChanged: () => void;
  /** Mở hộp thẳng ở tab Trao đổi (vd. bấm công việc trong phần trao đổi của dự án); báo lại khi đã chuyển tab. */
  readonly openChat?: boolean;
  readonly onOpenChatHandled?: () => void;
}

export interface QuickWorkItemDialogProps {
  readonly project: ProjectSummary;
  readonly items: readonly WorkItem[];
  readonly members: readonly ProjectMember[];
  readonly item: WorkItem;
  readonly access: QuickItemAccess;
  readonly statusActions: WorkItemStatusActions;
  readonly onPatchItem: PatchItem;
  /** Cập nhật tiến độ (luồng báo cáo tiến độ của trang dự án). */
  readonly onSetProgress: (item: WorkItem, next: number | null) => Promise<void>;
  readonly onReportQuantity: (item: WorkItem) => void;
  /** Chuyển hộp sang công việc khác (việc con, đường dẫn cha). */
  readonly onSelect: (itemId: string) => void;
  readonly onClose: () => void;
  /** Mở form sửa đầy đủ (`WorkItemForm`) và form thêm việc con. */
  readonly onEdit: (item: WorkItem) => void;
  readonly onAddChild: (item: WorkItem) => void;
  /** Mở công việc này ở trang chi tiết dự án; vắng thì không có nút. */
  readonly onOpenInProject?: (item: WorkItem) => void;
  /** Xem tổng thể dự án cha ngay trong cửa sổ (trợ lý máy tính); vắng thì không có nút. Đường dẫn (tên dự án) cũng dùng `onClose`. */
  readonly onOpenProjectOverview?: () => void;
  /** Tải lại dữ liệu khung sau khi sửa (checklist, gỡ liên kết...). */
  readonly reload: () => Promise<void>;
  /** Có form / hộp xác nhận mở đè lên: Esc dành cho chúng. */
  readonly escapeBlocked: boolean;
  readonly canWriteDocuments: boolean;
  readonly canDeleteDocuments: boolean;
  /** Trao đổi của công việc (tab đầu của hộp, như trang dự án). */
  readonly chat: QuickItemChat;
  /** Hiện ngay tại chỗ như một trang thay vì hộp nổi (khung chi tiết công việc của trợ lý máy tính); mặc định hộp nổi như cũ. */
  readonly inline?: boolean;
  /** Dạng trang: nút X ở dải đầu (xem `WorkItemDialog.onDismiss`). */
  readonly onDismiss?: () => void;
}

/**
 * Hộp chi tiết của một công việc, mở ngay trong khung xem nhanh dự án (không rời danh sách). Dựng lại đúng các khối của
 * hộp chi tiết ở trang dự án — `WorkItemDialog`, `NodeHeader`, `ChildItems`, `ChecklistPanel`, `TabOverview` (chi tiết,
 * lịch sử tiến độ, phụ thuộc, tài liệu, Trao đổi bằng `ChatDrawer` như trang dự án), `TabActivity` — cùng quy tắc quyền.
 * Quy trình liên kết chỉ có ở trang dự án ("Mở trong trang dự án").
 */
export function QuickWorkItemDialog({
  project,
  items,
  members,
  item,
  access,
  statusActions,
  onPatchItem,
  onSetProgress,
  onReportQuantity,
  onSelect,
  onClose,
  onEdit,
  onAddChild,
  onOpenInProject,
  onOpenProjectOverview,
  reload,
  escapeBlocked,
  canWriteDocuments,
  canDeleteDocuments,
  chat,
  inline = false,
  onDismiss,
}: QuickWorkItemDialogProps) {
  const { me, canWrite, canManage, archived } = access;
  const extras = useItemExtras(project.id, `${item.id}|${item.updatedAt}`);
  const closed = Boolean(item.reversal);

  return (
    <WorkItemDialog
      item={item}
      heading={`Chi tiết công việc · ${item.code}`}
      escapeBlocked={escapeBlocked}
      onClose={onClose}
      overlayClassName={quick.itemOverlay}
      inline={inline}
      onDismiss={onDismiss}
      aside={
        <section className={styles.panel}>
          <h3>Lịch sử hoạt động</h3>
          {extras.activity ? (
            <TabActivity entries={extras.activity} items={items} selected={item} onOpen={(entry) => onSelect(entry.id)} />
          ) : extras.activityFailed ? (
            <p className={quick.stateError}>Không tải được lịch sử hoạt động lúc này.</p>
          ) : (
            <p className={quick.state}>Đang tải lịch sử…</p>
          )}
        </section>
      }
    >
      <div className={styles.itemDialogTop}>
        <div className={quick.itemToolbar} role="toolbar" aria-label="Sửa nhanh công việc">
          <span className={quick.itemToolbarField}>
            <span className={styles.muted}>Trạng thái</span>
            <QuickStatusCell item={item} access={access} statusActions={statusActions} />
          </span>
          <span className={quick.itemToolbarField}>
            <span className={styles.muted}>Hạn</span>
            <QuickDueCell item={item} access={access} onPatch={onPatchItem} />
          </span>
          {onOpenProjectOverview ? (
            <button type="button" className={`${styles.linkButton} ${quick.itemToolbarLink}`} onClick={onOpenProjectOverview}>
              <FolderOpen size={13} aria-hidden /> Tổng thể dự án
            </button>
          ) : null}
          {onOpenInProject ? (
            <button type="button" className={`${styles.linkButton} ${quick.itemToolbarLink}`} onClick={() => onOpenInProject(item)}>
              Mở trong trang dự án <ExternalLink size={13} aria-hidden />
            </button>
          ) : null}
        </div>
        <NodeHeader
          project={project}
          items={items}
          selected={item}
          onSelect={(node) => (node.kind === 'work-item' ? onSelect(node.id) : onClose())}
          // Việc đã huỷ hiệu lực là hồ sơ đóng: không sửa, không thêm con.
          canEdit={canWrite && !closed}
          // Cây tối đa 10 cấp; cấp 9 là sâu nhất nên không còn chỗ cho con.
          canWrite={canWrite && item.depth < 9 && !closed}
          onEdit={() => onEdit(item)}
          onSetProgress={(next) => onSetProgress(item, next)}
          onReportQuantity={() => onReportQuantity(item)}
          onAddChild={() => onAddChild(item)}
          unread={0}
          quickAction={workItemQuickAction(item, { userId: me, archived, canWrite, canManage }, statusActions)}
          startableProcedures={[]}
        />
        {item.status === 'blocked' && !closed ? (
          <BlockedReasonNotice
            reason={item.blockedReason}
            onEdit={canWrite ? () => statusActions.promptBlockedReason(item) : undefined}
          />
        ) : null}
        <ChildItems
          items={items}
          parent={item}
          canAdd={canWrite && item.depth < 9 && !closed}
          onOpen={(child) => onSelect(child.id)}
          onAdd={() => onAddChild(item)}
        />
        {canShowChecklist(item, items) ? (
          <ChecklistPanel
            item={item}
            canEdit={canEditChecklist({ item, userId: me, canWrite, canManage })}
            userId={me}
            onChanged={reload}
          />
        ) : null}
      </div>
      <TabOverview
        key={item.id}
        project={project}
        items={items}
        members={members}
        selected={item}
        externalRefs={extras.externalRefs}
        externalDegraded={extras.externalDegraded}
        canEditProgress={canWrite && !closed}
        onReportQuantity={onReportQuantity}
        dependencies={extras.dependencies}
        canEditDependencies={canManage && !closed}
        // Ném lỗi ra để khung Phụ thuộc tự hiện ngay dưới hàng nhập.
        onAddDependency={async (successorId, input) => {
          await api.addDependency(successorId, input);
          await extras.reloadDependencies();
          await reload();
        }}
        onRemoveDependency={async (successorId, dependencyId) => {
          await api.removeDependency(successorId, dependencyId);
          await extras.reloadDependencies();
          await reload();
        }}
        canUnlinkRefs={canWrite}
        onUnlinkRef={async (workItemId, referenceId) => {
          try {
            await api.unlinkWorkItem(workItemId, referenceId);
            await reload();
          } catch (cause) {
            toast.error(messageOf(cause, 'Không gỡ được liên kết.'));
          }
        }}
        // Trao đổi của công việc: một tab riêng (mặc định mở trước, như trang dự án), chỉ dựng khi tab đang mở.
        chatUnread={chat.unread}
        tabRequest={chat.openChat ? 'chat' : undefined}
        onTabRequestHandled={chat.onOpenChatHandled}
        renderChat={() => (
          <ChatDrawer
            key={item.id}
            inline
            open
            entityType="work_item"
            entityId={item.id}
            title={`${item.code} · ${item.title}`}
            members={members}
            canWrite={chat.canWrite}
            canUpload={chat.canUpload}
            readOnlyNote={chat.readOnlyNote}
            documents={chat.documents}
            folders={chat.folders}
            projectId={project.id}
            onDocumentUploaded={chat.onDocumentUploaded}
            currentUserId={me}
            onClose={() => undefined}
            onChanged={chat.onChanged}
          />
        )}
        renderDocuments={(onCount) => (
          <DocumentPanel
            projectId={project.id}
            linkedTo={{ entityType: 'work_item', entityId: item.id }}
            canWrite={canWrite && canWriteDocuments}
            canDelete={canDeleteDocuments && !archived}
            currentUserId={me}
            compact
            workItems={items}
            onCount={onCount}
          />
        )}
      />
    </WorkItemDialog>
  );
}

/**
 * Chip mức ưu tiên của một việc: người có quyền ghi (hoặc người thực hiện việc) đổi ngay tại chỗ. Việc đã khoá, đã xong hay đã
 * huỷ thì hiện `fallback` (nhãn chỉ xem của nơi gọi). Server kiểm lại quyền.
 */
export function QuickPriorityCell({
  item,
  access,
  onPatch,
  fallback,
}: {
  item: WorkItem;
  access: QuickItemAccess;
  onPatch: PatchItem;
  fallback: ReactNode;
}) {
  const locked = lockedRecord(item, access.archived) || item.status === 'done' || item.status === 'cancelled';
  const editable = !locked && (access.canWrite || isWorkItemPerformer(item, access.me));
  if (!editable) return <>{fallback}</>;
  const options = [...priorityKeys()]
    .reverse()
    .map((priority) => ({ value: priority, label: priorityLabel(priority), tone: priorityTone(priority) }));
  if (!options.some((option) => option.value === item.priority)) {
    options.push({ value: item.priority, label: priorityLabel(item.priority), tone: priorityTone(item.priority) });
  }
  return (
    <ChipSelect
      label={`Ưu tiên của ${item.code}`}
      value={item.priority}
      options={options}
      toned={false}
      lead={<PriorityIcon priority={item.priority} />}
      onChange={(priority) => void onPatch(item, { priority: priority as WorkItemPriority }, 'Không đổi được mức ưu tiên.')}
    />
  );
}
