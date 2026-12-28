'use client';

import { Phone, Video } from 'lucide-react';
import { useEffect, useState } from 'react';
import styles from './call.module.scss';
import { callApi } from './call-api';
import { useCall } from './call-context';
import { openCallWindow, readWindowAlive } from './call-window-link';

let enabledOnce: Promise<boolean> | null = null;

/** Tính năng gọi có bật không (hỏi máy chủ một lần cho cả trang) khi nút nằm NGOÀI `CallProvider` (trang `/customers`). */
function callsEnabled(): Promise<boolean> {
  enabledOnce ??= callApi
    .config()
    .then((config) => Boolean(config.enabled))
    .catch(() => {
      enabledOnce = null;
      return false;
    });
  return enabledOnce;
}

/**
 * Nút gọi thoại / video ở đầu khung chat với KHÁCH (ERP Connect, hội thoại riêng). Cùng luồng với gọi nội bộ: trang phân hệ mở cửa sổ cuộc gọi riêng
 * (`/call?start=<hội thoại>&connect=1`), trợ lý máy tính mở ngay trong khung chat; màn xem trước micro/camera trước khi gọi. Nằm ngoài khung chat nội bộ
 * (trang `/customers`) thì tự mở cửa sổ cuộc gọi. Ẩn khi tính năng gọi tắt; khoá khi đang có cuộc gọi khác. `disabledReason`: lý do khoá do bên gọi biết (khách chưa
 * vào, đã chặn...).
 */
export function ConnectCallButtons({
  conversationId,
  title,
  disabledReason,
  className,
}: {
  readonly conversationId: string;
  readonly title: string;
  readonly disabledReason?: string | null;
  readonly className?: string;
}) {
  const call = useCall();
  const [standaloneEnabled, setStandaloneEnabled] = useState<boolean>(false);
  useEffect(() => {
    if (call) return;
    let active = true;
    void callsEnabled().then((value) => active && setStandaloneEnabled(value));
    return () => {
      active = false;
    };
  }, [call]);
  const enabled = call ? call.snapshot.enabled : standaloneEnabled;
  if (!enabled) return null;
  const launcher = call?.launcher;
  const busy = call
    ? call.snapshot.phase !== 'idle' || call.snapshot.incoming !== null || Boolean(launcher?.activeWindow)
    : readWindowAlive() !== null;
  const reason = disabledReason || (busy ? 'Bạn đang trong một cuộc gọi' : null);
  const start = (media: 'audio' | 'video') => {
    const request = { kind: 'start' as const, conversationId, media, title, connect: true };
    if (call && launcher) launcher.requestWindow(request);
    else if (call) call.controller.beginStart(conversationId, media, title, { connect: true });
    else openCallWindow(request);
  };
  return (
    <>
      <button type="button" className={className ?? styles.headButton} aria-label="Gọi thoại" title={reason ?? 'Gọi thoại'} disabled={Boolean(reason)} onClick={() => start('audio')}>
        <Phone aria-hidden="true" />
      </button>
      <button type="button" className={className ?? styles.headButton} aria-label="Gọi video" title={reason ?? 'Gọi video'} disabled={Boolean(reason)} onClick={() => start('video')}>
        <Video aria-hidden="true" />
      </button>
    </>
  );
}
