'use client';

import type { WorkItem, WorkItemStatus } from '@enterprise-platform/contracts-workspace';
import { returnPathFor, toast } from '@enterprise-platform/shared-ui';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { branchOf } from '../project-tree.model';
import { RETURN_AFTER_TOAST_MS, toastStatusChanged } from '../status-toast';
import * as api from '../workspace-api';
import { useBlockedReasonPrompt } from './blocked-reason-dialog';
import { CancelWorkItemDialog } from './cancel-work-item-dialog';
import { CompleteWorkItemDialog } from './complete-work-item-dialog';

export interface WorkItemStatusActionsOptions {
  /** Công việc của dự án đang xem: để đếm việc con còn mở khi hỏi huỷ. */
  readonly items: readonly WorkItem[];
  /** Vai trò có quyền "Có thể huỷ công việc". */
  readonly canCancel: boolean;
  /** Nạp lại dữ liệu của dự án sau mỗi lần đổi trạng thái thành công. */
  readonly reload: () => Promise<void>;
  /**
   * Sau Bắt đầu / Hoàn tác / Hoàn thành: số liệu tổng của dự án đổi (tiến độ, số việc đã đóng), nơi gọi nạp lại danh sách
   * dự án và thanh bên.
   */
  readonly onTotalsChanged?: () => Promise<void> | void;
  /** Lỗi không thuộc hộp thoại nào (ví dụ thiếu quyền huỷ). */
  readonly onError: (message: string) => void;
}

export interface WorkItemStatusActions {
  /**
   * Đổi trạng thái một việc theo luật chung: Vướng mắc hỏi lý do, Đã huỷ hỏi xác nhận (kèm kiểm quyền), Hoàn thành qua hộp
   * xác nhận (kèm điều kiện hoàn thành); các chuyển khác lưu ngay. Lỗi của lần lưu ngay ném ra cho nơi gọi.
   */
  readonly changeStatus: (item: WorkItem, next: WorkItemStatus) => Promise<void>;
  /** Đổi trạng thái không qua hộp xác nhận (Bắt đầu, Hoàn tác) rồi báo ngay bằng toast, cả khi lỗi. */
  readonly changeStatusWithToast: (item: WorkItem, next: WorkItemStatus, fallback: string) => Promise<void>;
  /** Hỏi lý do rồi chuyển sang Vướng mắc (hoặc sửa lý do khi việc đã vướng mắc). */
  readonly promptBlockedReason: (item: WorkItem) => void;
  /** Mở hộp xác nhận hoàn thành. */
  readonly requestComplete: (item: WorkItem) => void;
  /** Mở hộp xác nhận huỷ (kèm lý do). */
  readonly requestCancel: (item: WorkItem) => void;
  /** Các hộp thoại của những thao tác trên; đặt một lần trong cây giao diện của nơi gọi. */
  readonly dialogs: ReactNode;
}

const messageOf = (cause: unknown, fallback: string) =>
  (cause as { message?: string })?.message ?? fallback;

/** Người thực hiện của việc: người phụ trách hoặc người cùng làm. */
export function isWorkItemPerformer(item: Pick<WorkItem, 'assigneeUserId' | 'participantUserIds'>, userId: string): boolean {
  return Boolean(userId) && (item.assigneeUserId === userId || (item.participantUserIds ?? []).includes(userId));
}

/**
 * Được "Hoàn tác" việc đã hoàn thành (đưa về Đang làm) không: theo quy định người tạo việc đã chọn (`reopenPolicy`),
 * người quản lý dự án luôn được trừ khi quy định là "không cho mở lại". Server kiểm lại.
 */
export function canUndoDone(
  item: Pick<WorkItem, 'reopenPolicy' | 'assigneeUserId' | 'participantUserIds'>,
  access: { readonly userId: string; readonly canWrite: boolean; readonly canManage: boolean },
): boolean {
  const policy = item.reopenPolicy ?? 'assignee';
  const performer = isWorkItemPerformer(item, access.userId);
  return policy !== 'none' && access.canWrite && (access.canManage || (policy === 'assignee' && performer));
}

/**
 * Nút nhanh trên đầu hộp chi tiết công việc: "Bắt đầu làm" khi chưa làm, "Hoàn thành" khi đang làm / chờ duyệt (chỉ cho
 * người thực hiện), "Hoàn tác" khi đã xong (theo `canUndoDone`). Việc đã huỷ hiệu lực, nhóm công việc hay dự án đã lưu trữ
 * thì không có.
 */
export function workItemQuickAction(
  item: WorkItem,
  access: { readonly userId: string; readonly archived: boolean; readonly canWrite: boolean; readonly canManage: boolean },
  actions: Pick<WorkItemStatusActions, 'changeStatusWithToast' | 'requestComplete'>,
): { readonly label: string; readonly onClick: () => void } | undefined {
  if (access.archived || item.reversal || item.itemType === 'phase') return undefined;
  // Việc đã hoàn thành: "Hoàn tác" đưa về Đang làm, theo quy định người tạo việc đã chọn (server kiểm lại).
  if (item.status === 'done') {
    return canUndoDone(item, access)
      ? {
          label: 'Hoàn tác',
          onClick: () => void actions.changeStatusWithToast(item, 'in_progress', 'Không hoàn tác được công việc.'),
        }
      : undefined;
  }
  if (!isWorkItemPerformer(item, access.userId)) return undefined;
  if (item.status === 'todo') {
    return {
      label: 'Bắt đầu làm',
      onClick: () => void actions.changeStatusWithToast(item, 'in_progress', 'Không đổi được trạng thái.'),
    };
  }
  if (item.status === 'in_progress' || item.status === 'review') {
    return { label: 'Hoàn thành', onClick: () => actions.requestComplete(item) };
  }
  return undefined;
}

/**
 * Thao tác đổi trạng thái công việc của một dự án, kèm các hộp xác nhận (hoàn thành, vướng mắc, huỷ). Dùng chung cho
 * trang chi tiết dự án và khung xem nhanh dự án. Các hàm trả về giữ nguyên tham chiếu giữa các lần vẽ (bảng công việc
 * được bọc `memo`), luôn đọc tuỳ chọn mới nhất.
 */
export function useWorkItemStatusActions(options: WorkItemStatusActionsOptions): WorkItemStatusActions {
  const latest = useRef(options);
  latest.current = options;
  const blockedPrompt = useBlockedReasonPrompt();
  const askBlockedReason = blockedPrompt.ask;
  /** Việc đang hỏi xác nhận hoàn thành (kèm điều kiện hoàn thành nếu có). */
  const [completingItem, setCompletingItem] = useState<WorkItem>();
  /** Việc đang chờ xác nhận huỷ. */
  const [cancellingItem, setCancellingItem] = useState<WorkItem>();

  const changeStatusWithToast = useCallback(async (item: WorkItem, next: WorkItemStatus, fallback: string) => {
    try {
      await api.changeWorkItemStatus(item.id, { status: next });
      await latest.current.reload();
      await latest.current.onTotalsChanged?.();
      toastStatusChanged(item.status, next, item.code);
    } catch (cause) {
      toast.error(messageOf(cause, fallback));
    }
  }, []);

  /**
   * Chuyển sang Vướng mắc (hoặc sửa lý do khi việc đã vướng mắc) luôn qua hộp ghi lý do: server từ chối nếu thiếu `note`.
   * Lỗi ném ra để hộp tự hiện, giữ hộp mở cho người dùng gửi lại.
   */
  const promptBlockedReason = useCallback(
    (item: WorkItem) => {
      askBlockedReason(item, async (reason) => {
        await api.changeWorkItemStatus(item.id, { status: 'blocked', note: reason });
        await latest.current.reload();
        toastStatusChanged(item.status, 'blocked', item.code);
      });
    },
    [askBlockedReason],
  );

  const changeStatus = useCallback(
    async (item: WorkItem, next: WorkItemStatus) => {
      // Vướng mắc phải kèm lý do — hỏi trước, kể cả khi kéo thẻ Kanban sang cột Vướng mắc.
      if (next === 'blocked') {
        promptBlockedReason(item);
        return;
      }
      // Sang Đã huỷ cũng phải qua bước xác nhận.
      if (next === 'cancelled') {
        if (!latest.current.canCancel) {
          latest.current.onError('Vai trò của bạn trong dự án chưa có quyền huỷ công việc.');
          return;
        }
        setCancellingItem(item);
        return;
      }
      // Hoàn thành luôn qua hộp xác nhận (kèm điều kiện hoàn thành nếu việc có đặt), kể cả khi kéo thẻ Kanban.
      if (next === 'done' && item.status !== 'done') {
        setCompletingItem(item);
        return;
      }
      await api.changeWorkItemStatus(item.id, { status: next });
      await latest.current.reload();
      toastStatusChanged(item.status, next, item.code);
    },
    [promptBlockedReason],
  );

  const requestComplete = useCallback((item: WorkItem) => setCompletingItem(item), []);
  const requestCancel = useCallback((item: WorkItem) => setCancellingItem(item), []);

  const dialogs = (
    <>
      <CompleteWorkItemDialog
        target={completingItem}
        onClose={() => setCompletingItem(undefined)}
        onConfirm={async (confirmedConditionIds) => {
          const item = completingItem;
          if (!item) return;
          // Lỗi ném ra để hộp thoại tự hiện, giữ hộp mở cho người dùng sửa rồi bấm lại.
          await api.changeWorkItemStatus(item.id, { status: 'done', confirmedConditionIds });
          setCompletingItem(undefined);
          await latest.current.reload();
          await latest.current.onTotalsChanged?.();
          toastStatusChanged(item.status, 'done', item.code);
          // Mở công việc từ trang chủ (`?returnTo=`): hoàn thành xong thì tự quay về, sau một nhịp để kịp đọc toast.
          const back = returnPathFor(item.id);
          if (back) setTimeout(() => window.location.assign(back), RETURN_AFTER_TOAST_MS);
        }}
      />
      {blockedPrompt.dialog}
      <CancelWorkItemDialog
        item={cancellingItem}
        openChildren={
          cancellingItem
            ? options.items.filter(
                (candidate) =>
                  candidate.id !== cancellingItem.id &&
                  branchOf(options.items, cancellingItem.id).has(candidate.id) &&
                  candidate.status !== 'done' &&
                  candidate.status !== 'cancelled',
              ).length
            : 0
        }
        onClose={() => setCancellingItem(undefined)}
        onConfirm={async (item, note) => {
          await api.changeWorkItemStatus(item.id, { status: 'cancelled', note: note || undefined });
          setCancellingItem(undefined);
          await latest.current.reload();
        }}
      />
    </>
  );

  return { changeStatus, changeStatusWithToast, promptBlockedReason, requestComplete, requestCancel, dialogs };
}
