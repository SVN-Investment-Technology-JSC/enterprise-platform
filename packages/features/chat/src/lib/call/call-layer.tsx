'use client';

import { getDesktopHost, postToHost, toast } from '@enterprise-platform/shared-ui';
import { useEffect, useRef } from 'react';
import { isChatHostQuiet, notifyChat } from '../desktop-notify';
import { CallPreJoin } from './call-prejoin';
import { IncomingCallDialog } from './call-incoming';
import { CallWindow } from './call-window';
import { useCall } from './call-context';
import styles from './call.module.scss';

/**
 * Mọi giao diện cuộc gọi của trang: hộp thoại cuộc gọi đến, màn xem trước thiết bị, cửa sổ cuộc gọi, thẻ "đã kết thúc", thông báo lỗi. Đặt
 * một lần trong khung chat; nút gọi ở đầu hội thoại chỉ bảo bộ điều khiển bắt đầu.
 */
export function CallLayer() {
  const call = useCall();
  const snapshot = call?.snapshot;
  const controller = call?.controller;

  // Lỗi và thông báo ngắn hiện bằng toast rồi xoá khỏi trạng thái.
  useEffect(() => {
    if (!snapshot?.error) return;
    toast.error(snapshot.error);
    controller?.dismissError();
  }, [controller, snapshot?.error]);
  useEffect(() => {
    if (snapshot?.notice) toast(snapshot.notice);
  }, [snapshot?.notice]);

  // Cuộc gọi đến khi người dùng không nhìn trang: thông báo hệ điều hành (cùng cơ chế tin nhắn mới). Trợ lý máy tính tự hiện cửa sổ qua cầu nối.
  const incomingId = snapshot?.incoming?.call.callId;
  const incomingName = snapshot?.incoming ? snapshot.nameOf(snapshot.incoming.call.initiatorId) : '';
  useEffect(() => {
    if (!incomingId) return;
    void notifyChat({
      id: `call:${incomingId}`,
      title: `${incomingName} đang gọi`,
      body: 'Bấm để trả lời cuộc gọi.',
      onClick: () => window.focus(),
    });
  }, [incomingId, incomingName]);

  // Báo trạng thái cuộc gọi cho app trợ lý (hiện cửa sổ chat lên khi có cuộc gọi đến, không tự thu khi đang gọi).
  const lastBridge = useRef('');
  const bridgeState = snapshot?.incoming ? 'incoming' : snapshot && (snapshot.phase === 'in-call' || snapshot.phase === 'joining') ? 'active' : 'idle';
  useEffect(() => {
    const host = getDesktopHost();
    if (!host || !isChatHostQuiet()) return;
    const key = `${bridgeState}:${incomingName}`;
    if (key === lastBridge.current) return;
    lastBridge.current = key;
    postToHost(host, { type: 'call', state: bridgeState, ...(bridgeState === 'incoming' ? { from: incomingName } : {}) });
  }, [bridgeState, incomingName]);

  if (!snapshot || !controller || !snapshot.enabled) return null;
  return (
    <>
      {snapshot.incoming ? (
        <IncomingCallDialog
          incoming={snapshot.incoming}
          nameOf={snapshot.nameOf}
          onAccept={() => controller.beginAccept(false)}
          onPreview={() => controller.beginAccept(true)}
          onDecline={() => void controller.decline()}
        />
      ) : null}
      {snapshot.phase === 'preview' && snapshot.preview ? (
        <CallPreJoin
          key={snapshot.preview.kind === 'start' ? snapshot.preview.conversationId : snapshot.preview.call.callId}
          intent={snapshot.preview}
          prefs={snapshot.prefs}
          devices={snapshot.devices}
          nameOf={snapshot.nameOf}
          inAssistant={isChatHostQuiet()}
          onConfirm={(choice) => void controller.confirmPreview(choice)}
          onCancel={() => controller.cancelPreview()}
        />
      ) : null}
      {snapshot.phase === 'joining' ? (
        <div className={styles.backdrop} role="status" aria-live="polite">
          <div className={styles.endedCard}>
            <strong>Đang vào cuộc gọi...</strong>
          </div>
        </div>
      ) : null}
      {snapshot.phase === 'in-call' ? <CallWindow snapshot={snapshot} controller={controller} /> : null}
      {snapshot.phase === 'ended' && snapshot.ended ? (
        <div className={styles.backdrop} role="alertdialog" aria-label="Cuộc gọi đã kết thúc">
          <div className={styles.endedCard}>
            <strong>{snapshot.ended.text}</strong>
            <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={() => controller.dismissEnded()} autoFocus>
              Đóng
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
