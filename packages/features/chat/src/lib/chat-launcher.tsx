'use client';

import type { MyProfile } from '@enterprise-platform/contracts-chat';
import { AppIcon } from '@enterprise-platform/shared-ui';
import { MessageCircle, X } from 'lucide-react';
import { Component, useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { chatApi } from './chat-api';
import { CallLayer } from './call/call-layer';
import { CallProvider } from './call/call-context';
import { ChatProvider, useChat, type ChatProviderOptions } from './chat-context';
import { ChatContextMenuBridge } from './chat-context-menu-bridge';
import { ChatPanel } from './chat-panel';
import { ReloadOnNewBuild } from './reload-on-new-build';
import styles from './chat.module.scss';
import {
  LAUNCHER_DRAG_THRESHOLD,
  clampLauncherPosition,
  readLauncherPosition,
  writeLauncherPosition,
  type LauncherPosition,
} from './launcher-position';

/** Hồ sơ của người đang đăng nhập; chỉ tải một lần mỗi trang. Null khi không phải người dùng doanh nghiệp. */
let profile: Promise<MyProfile | null> | undefined;

function isProfile(value: unknown): value is MyProfile {
  const record = value as Partial<MyProfile> | null;
  return typeof record?.userId === 'string' && record.userId.length > 0 && typeof record.fullName === 'string';
}

function loadProfile(): Promise<MyProfile | null> {
  profile ??= chatApi
    .profile()
    .then((value) => {
      if (isProfile(value)) return value;
      profile = undefined;
      return null;
    })
    .catch(() => {
      // Quản trị nền tảng, phiên hết hạn hay mất mạng: không có chat; lần mở trang sau thử lại.
      profile = undefined;
      return null;
    });
  return profile;
}

/**
 * Nút chat mặc định ở góc phải dưới; nếu che mất chức năng của trang thì kéo sang chỗ khác, vị trí được nhớ.
 * Kéo bằng chuột/cảm ứng; bấm đúp để đưa về góc phải dưới.
 */
function useDraggableLauncher() {
  const ref = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState<LauncherPosition | null>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ startX: number; startY: number; originLeft: number; originTop: number; moved: boolean } | null>(null);
  const justDragged = useRef(false);

  const fit = useCallback((value: LauncherPosition): LauncherPosition => {
    const rect = ref.current?.getBoundingClientRect();
    return clampLauncherPosition(value, { width: rect?.width ?? 54, height: rect?.height ?? 54 }, { width: window.innerWidth, height: window.innerHeight });
  }, []);

  useEffect(() => {
    const saved = readLauncherPosition();
    if (saved) setPosition(fit(saved));
  }, [fit]);

  // Cửa sổ thu nhỏ lại thì kéo nút vào trong màn hình, tránh bị mất.
  useEffect(() => {
    const onResize = () => setPosition((current) => (current ? fit(current) : current));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [fit]);

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const rect = event.currentTarget.getBoundingClientRect();
    drag.current = { startX: event.clientX, startY: event.clientY, originLeft: rect.left, originTop: rect.top, moved: false };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const state = drag.current;
    if (!state) return;
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    if (!state.moved && Math.hypot(dx, dy) < LAUNCHER_DRAG_THRESHOLD) return;
    if (!state.moved) {
      state.moved = true;
      setDragging(true);
    }
    setPosition(fit({ left: state.originLeft + dx, top: state.originTop + dy }));
  };

  const endDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const state = drag.current;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture?.(event.pointerId);
    if (!state?.moved) return;
    setDragging(false);
    // Thả chuột sau khi kéo sinh thêm một cú click: nuốt nó để khung chat không tự mở/đóng.
    justDragged.current = true;
    setTimeout(() => {
      justDragged.current = false;
    }, 0);
    setPosition((current) => {
      if (current) writeLauncherPosition(current);
      return current;
    });
  };

  const reset = () => {
    setPosition(null);
    writeLauncherPosition(null);
  };

  const style: CSSProperties | undefined = position
    ? { left: position.left, top: position.top, right: 'auto', bottom: 'auto', touchAction: 'none' }
    : { touchAction: 'none' };

  return { ref, style, dragging, moved: position !== null, justDragged, reset, handlers: { onPointerDown, onPointerMove, onPointerUp: endDrag, onPointerCancel: endDrag } };
}

function LauncherButton() {
  const { open, setOpen, unreadTotal } = useChat();
  const launcher = useDraggableLauncher();
  const [mounted, setMounted] = useState(false);
  const [pulse, setPulse] = useState(false);
  const previous = useRef(unreadTotal);
  useEffect(() => {
    if (open) setMounted(true);
  }, [open]);
  // Số tin chưa đọc tăng: nút rung nhẹ và toả vòng sáng vài giây để người dùng để ý.
  useEffect(() => {
    const grew = unreadTotal > previous.current;
    previous.current = unreadTotal;
    if (!grew || open) return;
    setPulse(true);
    const timer = setTimeout(() => setPulse(false), 2_600);
    return () => clearTimeout(timer);
  }, [open, unreadTotal]);
  return (
    <>
      <button
        ref={launcher.ref}
        type="button"
        style={launcher.style}
        {...launcher.handlers}
        className={[styles.launcher, open ? styles.launcherOpen : '', pulse ? styles.launcherPulse : '', launcher.dragging ? styles.launcherDragging : ''].filter(Boolean).join(' ')}
        aria-label={open ? 'Đóng chat nội bộ' : unreadTotal > 0 ? `Mở chat nội bộ, ${unreadTotal} tin chưa đọc` : 'Mở chat nội bộ'}
        aria-expanded={open}
        title={launcher.moved ? 'Chat nội bộ (kéo để đổi chỗ, bấm đúp để về góc phải dưới)' : 'Chat nội bộ (kéo để đổi chỗ)'}
        onDoubleClick={launcher.reset}
        onClick={() => {
          if (launcher.justDragged.current) return;
          setOpen(!open);
        }}
      >
        {open ? <X aria-hidden="true" /> : <AppIcon slot="module.chat" fallback={MessageCircle} />}
        {!open && unreadTotal > 0 ? (
          <span className={styles.launcherBadge} aria-hidden="true">
            {unreadTotal > 99 ? '99+' : unreadTotal}
          </span>
        ) : null}
      </button>
      {/* Khung chỉ dựng ở lần mở đầu tiên và giữ lại khi đóng, để không mất nội dung đang soạn. */}
      {mounted ? <ChatPanel hidden={!open} /> : null}
    </>
  );
}

/** Chat gặp lỗi bất ngờ thì chỉ ẩn khung chat, trang của phân hệ vẫn chạy bình thường. */
class ChatBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    console.warn('Chat nội bộ tạm ẩn do lỗi:', error);
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * Chat nội bộ của toàn hệ thống: nút tròn ở góc phải dưới, bấm để mở khung chat. Gắn trong khung chung (ModuleShell)
 * nên có ở mọi trang của mọi phân hệ; không phụ thuộc phân hệ nào được bật. Chỉ hiện cho người dùng doanh nghiệp.
 */
export function ChatLauncher({ onCreateTask, renderUnread }: Pick<ChatProviderOptions, 'onCreateTask' | 'renderUnread'>) {
  const [me, setMe] = useState<MyProfile | null>(null);
  useEffect(() => {
    let active = true;
    void loadProfile().then((value) => active && setMe(value));
    return () => {
      active = false;
    };
  }, []);
  if (!me) return null;
  return (
    <ChatBoundary>
      <ChatProvider me={me} onCreateTask={onCreateTask} renderUnread={renderUnread}>
        <ChatContextMenuBridge />
        {/* Trang phân hệ: cuộc gọi mở trong cửa sổ riêng để chuyển phân hệ không rớt cuộc gọi. */}
        <CallProvider me={me.userId} mode="launcher">
          <LauncherButton />
          <CallLayer />
          <ReloadOnNewBuild />
        </CallProvider>
      </ChatProvider>
    </ChatBoundary>
  );
}
