'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import type {
  CoreChatSignal,
  CoreChatTyping,
  PresenceSignal,
  ProcedureCommentSignal,
  ProcedureInstanceSignal,
  ProcedureTypingSignal,
  RealtimeEventEnvelope,
  WorkspaceChatSignal,
  WorkspaceChatTyping,
} from '@enterprise-platform/contracts-realtime';

// Tái xuất để các màn hình dùng bus không phải thêm phụ thuộc vào contracts-realtime.
export type {
  CoreChatSignal,
  CoreChatTyping,
  PresenceSignal,
  ProcedureCommentSignal,
  ProcedureInstanceSignal,
  ProcedureTypingSignal,
  RealtimeEventEnvelope,
  WorkspaceChatSignal,
  WorkspaceChatTyping,
};

/**
 * Cầu nối sự kiện realtime cho mọi màn hình.
 *
 * Trình duyệt chỉ giữ MỘT kết nối socket (do trung tâm thông báo mở). Màn hình
 * nào cần sự kiện riêng (chat dự án, ...) đăng ký ở đây thay vì tự mở thêm một
 * kết nối. Không có trung tâm thông báo trên trang thì không có sự kiện nào đến,
 * và mọi nơi dùng vẫn phải có đường tải lại dự phòng.
 */
type EventListener = (event: RealtimeEventEnvelope) => void;
type StatusListener = (connected: boolean) => void;

const eventListeners = new Set<EventListener>();
const statusListeners = new Set<StatusListener>();

export function publishRealtimeEvent(event: RealtimeEventEnvelope): void {
  for (const listener of [...eventListeners]) {
    try {
      listener(event);
    } catch {
      // Một người nghe lỗi không được chặn những người còn lại.
    }
  }
}

type Sender = (event: string, payload: unknown) => void;
let sender: Sender | undefined;

/** Trung tâm thông báo đăng ký hàm gửi của socket đang mở (và gỡ khi đóng). */
export function registerRealtimeSender(next: Sender | undefined): void {
  sender = next;
}

/**
 * Gửi một sự kiện lên máy chủ qua socket dùng chung. Trả `false` khi không có
 * socket nào (trang không có trung tâm thông báo); người gọi không phải xử lý
 * thêm vì đây chỉ là tín hiệu tạm.
 */
export function sendRealtime(event: string, payload: unknown): boolean {
  if (!sender) return false;
  try {
    sender(event, payload);
    return true;
  } catch {
    return false;
  }
}

type Requester = (event: string, payload: unknown, timeoutMs: number) => Promise<unknown>;
let requester: Requester | undefined;

/** Trung tâm thông báo đăng ký hàm "gửi và chờ trả lời" của socket đang mở (và gỡ khi đóng). */
export function registerRealtimeRequester(next: Requester | undefined): void {
  requester = next;
}

/**
 * Gửi một sự kiện lên máy chủ và chờ trả lời (acknowledgement). Khác `sendRealtime` (gửi và quên): dùng cho thao tác cần biết kết quả,
 * như cuộc gọi. Từ chối khi trang không có socket, socket chưa nối hoặc máy chủ không trả lời trong `timeoutMs`.
 */
export function requestRealtime<T = unknown>(event: string, payload: unknown, timeoutMs = 8_000): Promise<T> {
  if (!requester) return Promise.reject(new Error('Chưa kết nối máy chủ.'));
  return requester(event, payload, timeoutMs) as Promise<T>;
}

// `undefined` = chưa có kết nối nào được thử (hoặc trang không có trung tâm thông báo).
let currentStatus: boolean | undefined;

/** Số nơi đang giữ phòng của từng hồ sơ quy trình trên socket dùng chung (xem `retainProcedureRoom`). */
const procedureRooms = new Map<string, number>();

export function getRealtimeStatus(): boolean | undefined {
  return currentStatus;
}

/** `connected = true` được phát cả lúc nối lại, để người nghe tải bù phần đã lỡ. */
export function publishRealtimeStatus(connected: boolean): void {
  currentStatus = connected;
  // Nối lại: phòng cũ đã mất (hoặc lần xin vào trước bị rơi vì socket chưa mở), xin vào lại mọi phòng còn giữ.
  if (connected) {
    for (const instanceId of procedureRooms.keys()) sendRealtime('procedure.subscribe', { instanceId });
  }
  for (const listener of [...statusListeners]) {
    try {
      listener(connected);
    } catch {
      // như trên
    }
  }
}

export function subscribeRealtime(listener: EventListener): () => void {
  eventListeners.add(listener);
  return () => eventListeners.delete(listener);
}

export function subscribeRealtimeStatus(listener: StatusListener): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

/**
 * Giữ chỗ trong phòng realtime của một hồ sơ quy trình; trả hàm nhả.
 *
 * Máy chủ giữ phòng theo socket, không đếm: hai nơi cùng mở một hồ sơ (khung chi tiết và tab Trao đổi) mà một nơi
 * rời phòng thì nơi kia cũng mất tín hiệu. Vì vậy đếm ở đây: chỉ xin vào khi nơi đầu tiên giữ, chỉ rời khi nơi cuối
 * cùng nhả. Nối lại thì `publishRealtimeStatus(true)` tự xin vào lại.
 */
export function retainProcedureRoom(instanceId: string): () => void {
  const holders = procedureRooms.get(instanceId) ?? 0;
  procedureRooms.set(instanceId, holders + 1);
  if (holders === 0) sendRealtime('procedure.subscribe', { instanceId });
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (procedureRooms.get(instanceId) ?? 1) - 1;
    if (left > 0) {
      procedureRooms.set(instanceId, left);
      return;
    }
    procedureRooms.delete(instanceId);
    sendRealtime('procedure.unsubscribe', { instanceId });
  };
}

/**
 * Trạng thái kết nối realtime để hiện cho người dùng: `true` đang nối,
 * `false` đã mất kết nối, `undefined` chưa nối được lần nào.
 */
export function useRealtimeStatus(): boolean | undefined {
  return useSyncExternalStore(
    (onChange) => subscribeRealtimeStatus(() => onChange()),
    getRealtimeStatus,
    () => undefined,
  );
}

/**
 * Nghe sự kiện realtime theo tên, và (tuỳ chọn) biến động kết nối.
 * Hàm xử lý luôn là bản mới nhất mà không cần đăng ký lại mỗi lần render.
 */
export function useRealtimeEvent(
  eventName: RealtimeEventEnvelope['event'],
  onEvent: EventListener,
  onStatus?: StatusListener,
): void {
  const eventRef = useRef(onEvent);
  const statusRef = useRef(onStatus);
  eventRef.current = onEvent;
  statusRef.current = onStatus;
  useEffect(() => {
    const offEvent = subscribeRealtime((event) => {
      if (event.event === eventName) eventRef.current(event);
    });
    const offStatus = subscribeRealtimeStatus((connected) => statusRef.current?.(connected));
    return () => {
      offEvent();
      offStatus();
    };
  }, [eventName]);
}
