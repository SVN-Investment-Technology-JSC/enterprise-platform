'use client';

import type { CallIncoming, CallState } from '@enterprise-platform/contracts-realtime';
import { getDesktopHost, useRealtimeEvent, useRealtimeStatus } from '@enterprise-platform/shared-ui';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { chatApi } from '../chat-api';
import { isChatHostQuiet } from '../desktop-notify';
import { usePeople } from '../people-directory';
import { callApi } from './call-api';
import { CallController, type CallSnapshot } from './call-controller';
import { createLiveKitCallRoom } from './call-room';

interface CallContextValue {
  readonly snapshot: CallSnapshot;
  readonly controller: CallController;
}

const CallContext = createContext<CallContextValue | null>(null);

/** Cuộc gọi của trang hiện tại; `null` nếu trang không có nhà cung cấp (nút gọi tự ẩn). */
export function useCall(): CallContextValue | null {
  return useContext(CallContext);
}

/**
 * Nhà cung cấp cuộc gọi của một trang: giữ một {@link CallController}, nối với tín hiệu realtime (`call.incoming`, `call.state`), hỏi máy chủ
 * có bật tính năng gọi không, và ghi lịch sử cuộc gọi vào hội thoại. Đặt trong `ChatProvider` (cần người dùng hiện tại).
 */
export function CallProvider({ me, children }: { readonly me: string; readonly children: ReactNode }) {
  const { byId } = usePeople();
  const names = useRef(byId);
  names.current = byId;
  const nameOf = useCallback((userId: string) => names.current.get(userId.toLowerCase())?.fullName ?? 'Người dùng', []);

  const controller = useMemo(
    () =>
      new CallController({
        me,
        api: callApi,
        createRoom: createLiveKitCallRoom,
        nameOf,
        inAssistant: isChatHostQuiet() || Boolean(getDesktopHost()),
        postHistory: async (conversationId, text) => {
          await chatApi.send(conversationId, { body: text });
        },
      }),
    [me, nameOf],
  );
  useEffect(() => () => controller.dispose(), [controller]);

  // Danh bạ tải xong/đổi thì tên trong cuộc gọi cập nhật theo.
  useEffect(() => controller.setNameResolver(nameOf), [byId, controller, nameOf]);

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

  useRealtimeEvent('call.incoming', (event) => controller.onIncoming(event.data as CallIncoming));
  useRealtimeEvent('call.state', (event) => controller.onState(event.data as CallState));

  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const value = useMemo(() => ({ snapshot, controller }), [snapshot, controller]);
  return <CallContext.Provider value={value}>{children}</CallContext.Provider>;
}
