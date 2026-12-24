'use client';

import type { CallIncoming, CallState } from '@enterprise-platform/contracts-realtime';
import { getDesktopHost, useRealtimeEvent, useRealtimeStatus } from '@enterprise-platform/shared-ui';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { isChatHostQuiet } from '../desktop-notify';
import { usePeople } from '../people-directory';
import { callApi } from './call-api';
import { meetingApi, type MeetingApi } from './meeting-api';
import { setConnectCallStarter } from './connect-call-start';
import { CallController, type CallSnapshot } from './call-controller';
import { browserRecordingDeps } from './call-recorder';
import { createLiveKitCallRoom, prewarmLiveKit } from './call-room';
import { useRingingPickup } from './call-ringing';
import { createCallTelemetry } from './call-telemetry';
import {
  ALIVE_INTERVAL_MS,
  claimRing,
  createCallChannel,
  openCallWindow,
  readWindowAlive,
  releaseRing,
  ringDelay,
  type CallChannel,
  type CallWindowRequest,
  type WindowAlive,
} from './call-window-link';

/**
 * Nơi cuộc gọi chạy:
 * - `launcher`: trang của một phân hệ web. Chỉ đổ chuông (MỘT tab trong trình duyệt), hiện nút gọi và thanh "Quay lại cuộc gọi"; cuộc gọi thật chạy
 *   trong CỬA SỔ RIÊNG (`/call`) nên chuyển phân hệ không rớt cuộc gọi.
 * - `window`: chính cửa sổ cuộc gọi đó: màn xem trước và toàn bộ giao diện cuộc gọi.
 * - `embedded`: trong trang (cửa sổ chat của trợ lý máy tính, nơi không có popup trình duyệt).
 */
export type CallMode = 'launcher' | 'window' | 'embedded';

export interface CallLauncherState {
  /**
   * Tab này giữ cuộc gọi đến (các tab khác của trình duyệt thì không): đổ chuông và hiện hộp Nhận/Từ chối, hoặc chỉ hiện dải im khi máy chủ
   * báo cuộc gọi đang đổ chuông ở Trợ lý máy tính (`ringOn: 'desktop'`).
   */
  readonly ringingHere: boolean;
  /** Trình duyệt chặn cửa sổ cuộc gọi: giao diện hiện nút để người dùng tự bấm mở. */
  readonly blocked: CallWindowRequest | null;
  /** Cửa sổ cuộc gọi đang mở ở đâu đó trong trình duyệt này. */
  readonly activeWindow: WindowAlive | null;
  readonly requestWindow: (request: CallWindowRequest) => void;
  readonly retryBlocked: () => void;
  readonly dismissBlocked: () => void;
  readonly focusWindow: () => void;
  readonly decline: () => void;
}

interface CallContextValue {
  readonly snapshot: CallSnapshot;
  readonly controller: CallController;
  readonly mode: CallMode;
  readonly launcher: CallLauncherState | null;
}

const CallContext = createContext<CallContextValue | null>(null);

/** Cuộc gọi của trang hiện tại; `null` nếu trang không có nhà cung cấp (nút gọi tự ẩn). */
export function useCall(): CallContextValue | null {
  return useContext(CallContext);
}

const newTabId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

/** Phần điều phối của chế độ `launcher`: giành chuông giữa các tab, mở/đưa lên cửa sổ cuộc gọi, theo dõi cửa sổ còn mở. */
function useLauncher(enabled: boolean, controller: CallController, snapshot: CallSnapshot): CallLauncherState | null {
  const channel = useRef<CallChannel | null>(null);
  const tabId = useMemo(newTabId, []);
  const [claimedId, setClaimedId] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<CallWindowRequest | null>(null);
  const [activeWindow, setActiveWindow] = useState<WindowAlive | null>(null);

  useEffect(() => {
    if (!enabled) return undefined;
    const created = createCallChannel();
    channel.current = created;
    const refresh = () => setActiveWindow(readWindowAlive());
    refresh();
    const timer = setInterval(refresh, ALIVE_INTERVAL_MS);
    const off = created.subscribe((message) => {
      if (message.type === 'alive') setActiveWindow({ callId: message.callId, at: Date.now() });
      if (message.type === 'gone') setActiveWindow(null);
      if (message.type === 'handled') controller.dismissIncoming(message.callId);
    });
    return () => {
      clearInterval(timer);
      off();
      created.close();
      channel.current = null;
    };
  }, [controller, enabled]);

  // Cuộc gọi đến: chỉ tab giành được quyền mới đổ chuông và hiện hộp Nhận/Từ chối.
  const incomingId = snapshot.incoming?.call.callId ?? null;
  useEffect(() => {
    if (!enabled || !incomingId) {
      setClaimedId(null);
      return undefined;
    }
    let active = true;
    void claimRing(incomingId, tabId, typeof document === 'undefined' ? 0 : ringDelay()).then((won) => {
      if (active && won) setClaimedId(incomingId);
    });
    return () => {
      active = false;
    };
  }, [enabled, incomingId, tabId]);
  useEffect(() => {
    if (!incomingId && claimedId) releaseRing(claimedId);
  }, [claimedId, incomingId]);

  const requestWindow = useCallback(
    (request: CallWindowRequest) => {
      const alive = readWindowAlive();
      if (alive && request.kind !== 'accept') {
        // Đã có cửa sổ cuộc gọi / họp: đưa nó lên, không mở cửa sổ thứ hai.
        channel.current?.post({ type: 'focus' });
        return;
      }
      const opened = openCallWindow(request);
      if (!opened) {
        setBlocked(request);
        return;
      }
      setBlocked(null);
      if (request.kind === 'accept') {
        channel.current?.post({ type: 'handled', callId: request.callId });
        controller.dismissIncoming(request.callId);
      }
    },
    [controller],
  );

  if (!enabled) return null;
  return {
    ringingHere: Boolean(incomingId && claimedId === incomingId),
    blocked,
    activeWindow,
    requestWindow,
    retryBlocked: () => blocked && requestWindow(blocked),
    dismissBlocked: () => {
      if (blocked?.kind === 'accept') void controller.decline();
      setBlocked(null);
    },
    focusWindow: () => channel.current?.post({ type: 'focus' }),
    decline: () => {
      if (incomingId) channel.current?.post({ type: 'handled', callId: incomingId });
      void controller.decline();
    },
  };
}

/**
 * Nhà cung cấp cuộc gọi của một trang: giữ một {@link CallController}, nối với tín hiệu realtime (`call.incoming`, `call.state`), hỏi máy chủ
 * có bật tính năng gọi không. Cuộc gọi KHÔNG ghi gì vào hội thoại (chat trong cuộc gọi cũng không lưu). Đặt trong `ChatProvider` (cần người dùng hiện tại).
 */
export function CallProvider({
  me,
  mode = 'embedded',
  children,
  meetingApi: meetingApiOverride,
  guest = false,
}: {
  readonly me: string;
  readonly mode?: CallMode;
  readonly children: ReactNode;
  /** Thay đường tra/vào cuộc họp (trang của khách dùng {@link createGuestMeetingApi}). */
  readonly meetingApi?: MeetingApi;
  /** KHÁCH vào họp (không tài khoản): không ghi âm, không nhặt chuông. */
  readonly guest?: boolean;
}) {
  const { byId } = usePeople();
  const names = useRef(byId);
  names.current = byId;
  const nameOf = useCallback((userId: string) => names.current.get(userId.toLowerCase())?.fullName ?? 'Người dùng', []);

  const controller = useMemo(() => {
    const inAssistant = isChatHostQuiet() || Boolean(getDesktopHost());
    const send = callApi.sendEvents;
    return new CallController({
      me,
      api: callApi,
      meetingApi: meetingApiOverride ?? meetingApi,
      createRoom: createLiveKitCallRoom,
      // Khách vào họp không bao giờ đổ chuông; trang khác làm nóng LiveKit lúc đổ chuông để bấm Nhận là vào ngay.
      ...(guest ? {} : { prewarm: prewarmLiveKit }),
      nameOf,
      inAssistant,
      // Trang phân hệ (launcher) không chạy cuộc gọi nên không cần ghi âm.
      ...(mode !== 'launcher' && !guest ? { recording: browserRecordingDeps() } : {}),
      // Đo đạc cuộc gọi (máy chủ ghi `call.client`): trang chạy trong Trợ lý máy tính báo `desktop`, trình duyệt báo `web`.
      ...(send
        ? {
            telemetry: createCallTelemetry({
              send,
              platform: inAssistant ? 'desktop' : 'web',
              ...(process.env.NEXT_PUBLIC_BUILD_ID ? { appVersion: `web-${process.env.NEXT_PUBLIC_BUILD_ID}` } : {}),
            }),
          }
        : {}),
    });
  }, [me, mode, nameOf, meetingApiOverride, guest]);
  useEffect(() => () => controller.dispose(), [controller]);

  // Danh bạ tải xong/thêm người thì tên trong cuộc gọi cập nhật theo (theo số người, không theo từng lần dựng lại danh bạ: tránh vòng lặp).
  const known = byId.size;
  useEffect(() => controller.setNameResolver((userId) => nameOf(userId)), [controller, known, nameOf]);

  // Máy chủ có bật tính năng gọi không (cần LiveKit); hỏi lại mỗi khi nối lại realtime.
  const connected = useRealtimeStatus();
  useEffect(() => {
    let active = true;
    callApi
      .config()
      .then((config) => active && controller.setConfig(config))
      .catch(() => active && controller.setConfig(null));
    return () => {
      active = false;
    };
  }, [controller, connected]);

  // Realtime nối lại giữa cuộc gọi: nhịp tim ngay để máy chủ không cho mình rời (máy chủ chờ 30 giây sau khi socket cũ ngắt).
  useEffect(() => {
    if (connected) controller.resync();
  }, [controller, connected]);

  // Lỡ tín hiệu `call.incoming` (tab ngủ, mất socket, vừa mở trang): hỏi máy chủ cuộc nào đang đổ chuông. Cửa sổ cuộc gọi riêng không đổ chuông.
  useRingingPickup(controller, mode !== 'window' && !guest, connected);

  useRealtimeEvent('call.incoming', (event) => {
    // Cửa sổ cuộc gọi không đổ chuông (người dùng đang ở trong cuộc gọi; máy chủ đã báo bận cho người gọi khác).
    if (mode !== 'window') controller.onIncoming(event.data as CallIncoming);
  });
  useRealtimeEvent('call.state', (event) => controller.onState(event.data as CallState));

  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const launcher = useLauncher(mode === 'launcher', controller, snapshot);
  // Gọi KHÁCH (ERP Connect) từ hộp thư khách: trang phân hệ mở cửa sổ cuộc gọi riêng, trợ lý gọi ngay trong khung. Cửa sổ cuộc gọi / khách họp thì không.
  const requestWindow = launcher?.requestWindow;
  useEffect(() => {
    if (mode === 'window' || guest) return undefined;
    return setConnectCallStarter((conversationId, media, title) => {
      if (requestWindow) requestWindow({ kind: 'start', conversationId, media, title, connect: true });
      else controller.beginStart(conversationId, media, title, { connect: true });
    });
  }, [controller, mode, guest, requestWindow]);
  const value = useMemo(() => ({ snapshot, controller, mode, launcher }), [snapshot, controller, mode, launcher]);
  return <CallContext.Provider value={value}>{children}</CallContext.Provider>;
}
