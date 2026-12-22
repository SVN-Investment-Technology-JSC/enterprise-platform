'use client';

import { getDesktopHost, postToHost, toast } from '@enterprise-platform/shared-ui';
import { Phone, PhoneCall, PhoneOff } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { isChatHostQuiet, notifyChat } from '../desktop-notify';
import { CallErrorBoundary } from './call-error-boundary';
import { CallPreJoin } from './call-prejoin';
import { IncomingCallDialog, IncomingOnAssistantBar, useRingback } from './call-incoming';
import { CallWindow } from './call-window';
import { formatDuration, JOIN_ATTEMPT_TIMEOUTS_MS, type CallController, type CallSnapshot } from './call-controller';
import { formatBytes } from './call-recording';
import { useCall } from './call-context';
import styles from './call.module.scss';

/**
 * Hộp lưu bản ghi âm sau khi dừng (bấm Dừng ghi hoặc cuộc gọi kết thúc): "Lưu bản ghi âm vào đâu?" → hộp chọn nơi lưu của hệ điều hành;
 * huỷ hộp chọn hoặc bấm Bỏ thì hỏi lại "Bỏ bản ghi âm này?". Hiện ở mọi giai đoạn (kể cả sau khi cuộc gọi đã kết thúc) cho tới khi lưu/bỏ.
 */
export function RecordingSaveDialog({ snapshot, controller }: { snapshot: CallSnapshot; controller: CallController }) {
  const pending = snapshot.recordingSave;
  if (!pending) return null;
  const facts = `${formatDuration(pending.durationMs)} · ${formatBytes(pending.size)}`;
  if (pending.step === 'confirm-discard') {
    return (
      <div className={styles.backdrop} role="alertdialog" aria-modal="true" aria-label="Bỏ bản ghi âm này?">
        <div className={styles.endedCard}>
          <strong>Bỏ bản ghi âm này?</strong>
          <span className={styles.recSaveText}>Bản ghi ({facts}) chưa được lưu và chỉ nằm trong bộ nhớ máy này. Bỏ thì mất hẳn, không khôi phục được.</span>
          <div className={styles.rowEnd}>
            <button type="button" className={`${styles.btn} ${styles.btnDanger}`} disabled={pending.busy} onClick={() => controller.discardRecording()}>
              Bỏ
            </button>
            <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} disabled={pending.busy} onClick={() => void controller.saveRecording()} autoFocus>
              Lưu
            </button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className={styles.backdrop} role="dialog" aria-modal="true" aria-label="Lưu bản ghi âm vào đâu?">
      <div className={styles.endedCard}>
        <strong>Lưu bản ghi âm vào đâu?</strong>
        <span className={styles.recSaveText}>Bản ghi ({facts}) chỉ lưu về máy của bạn, không tải lên máy chủ.</span>
        <span className={styles.recSaveName} title={pending.fileName}>
          {pending.fileName}
        </span>
        <div className={styles.rowEnd}>
          <button type="button" className={styles.btn} disabled={pending.busy} onClick={() => controller.askDiscardRecording()}>
            Bỏ
          </button>
          <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} disabled={pending.busy} onClick={() => void controller.saveRecording()} autoFocus>
            {pending.busy ? 'Đang lưu...' : 'Chọn nơi lưu'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Chữ của màn "đang vào": họp; nối phòng lần đầu ("Đang kết nối…"); nối lại sau lần hỏng (kèm số lần, để người dùng biết máy vẫn đang cố). */
export function joiningText(snapshot: Pick<CallSnapshot, 'meeting' | 'joinAttempt'>): string {
  if (snapshot.meeting) return 'Đang vào cuộc họp...';
  const attempt = snapshot.joinAttempt;
  return attempt > 1 ? `Mạng chậm, đang thử kết nối lại (lần ${attempt}/${JOIN_ATTEMPT_TIMEOUTS_MS.length})…` : 'Đang kết nối…';
}

/**
 * Đang ghi âm hoặc còn bản ghi chưa lưu: đóng thẻ/cửa sổ thì trình duyệt hỏi lại (bản ghi chỉ nằm trong bộ nhớ, đóng là mất). Dấu
 * `data-ep-recording` trên `<html>` cho cửa sổ họp của trợ lý máy tính biết để hỏi "Bỏ bản ghi âm?" thay vì "Rời cuộc họp?" khi đóng.
 */
function useWarnUnsavedRecording(active: boolean): void {
  useEffect(() => {
    if (!active) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    document.documentElement.setAttribute('data-ep-recording', '1');
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.documentElement.removeAttribute('data-ep-recording');
    };
  }, [active]);
}

/**
 * Mọi giao diện cuộc gọi của trang: hộp thoại cuộc gọi đến, màn xem trước thiết bị, cửa sổ cuộc gọi, thẻ "đã kết thúc", thông báo lỗi. Đặt
 * một lần trong khung chat; nút gọi ở đầu hội thoại chỉ bảo bộ điều khiển bắt đầu.
 */
export function CallLayer() {
  const call = useCall();
  const snapshot = call?.snapshot;
  const controller = call?.controller;
  const mode = call?.mode ?? 'embedded';
  const launcher = call?.launcher ?? null;

  // Lỗi và thông báo ngắn hiện bằng toast rồi xoá khỏi trạng thái.
  useEffect(() => {
    if (!snapshot?.error) return;
    toast.error(snapshot.error);
    controller?.dismissError();
  }, [controller, snapshot?.error]);
  useEffect(() => {
    // Trang phân hệ: nhiều tab cùng nhận tín hiệu, chỉ tab người dùng đang nhìn báo.
    if (!snapshot?.notice) return;
    if (mode === 'launcher' && typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    toast(snapshot.notice);
  }, [mode, snapshot?.notice]);

  // Cuộc gọi đến khi người dùng không nhìn trang: thông báo hệ điều hành (cùng cơ chế tin nhắn mới). Trợ lý máy tính tự hiện cửa sổ qua cầu nối.
  const incomingId = snapshot?.incoming?.call.callId;
  const incomingName = snapshot?.incoming ? snapshot.nameOf(snapshot.incoming.call.initiatorId) : '';
  const ringsHere = mode === 'embedded' || Boolean(launcher?.ringingHere);
  // Người gọi nghe "tút... tút" NGAY từ lúc bấm gọi (kể cả lúc đang vào phòng) cho tới khi có người nhận / từ chối / hết giờ. Ở trang phân hệ
  // (mode launcher) cuộc gọi chạy trong cửa sổ riêng nên chỉ cửa sổ đó phát, tránh hai nơi cùng kêu.
  const waitingForAnswer = Boolean(
    snapshot &&
      mode !== 'launcher' &&
      (snapshot.phase === 'joining' || snapshot.phase === 'in-call') &&
      snapshot.call &&
      !snapshot.call.answeredAt &&
      snapshot.call.initiatorId === snapshot.me &&
      snapshot.call.status !== 'ended',
  );
  useRingback(waitingForAnswer);
  // Máy chủ bảo cuộc gọi này đang đổ chuông ở Trợ lý máy tính của mình: trang web im (chỉ một dải nhỏ), trừ chính trang chat trong trợ lý.
  const inAssistant = isChatHostQuiet() || Boolean(getDesktopHost());
  const onAssistant = snapshot?.incoming?.ringOn === 'desktop' && !(mode === 'embedded' && inAssistant);
  useEffect(() => {
    if (!incomingId || !ringsHere || onAssistant) return;
    void notifyChat({
      id: `call:${incomingId}`,
      title: `${incomingName} đang gọi`,
      body: 'Bấm để trả lời cuộc gọi.',
      onClick: () => window.focus(),
    });
  }, [incomingId, incomingName, ringsHere, onAssistant]);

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

  const unsavedRecording = Boolean(snapshot && mode !== 'launcher' && (snapshot.recording.status !== 'idle' || snapshot.recordingSave));
  useWarnUnsavedRecording(unsavedRecording);

  if (!snapshot || !controller || !snapshot.enabled) return null;

  if (mode === 'launcher' && launcher) {
    // Trang phân hệ: cuộc gọi chạy trong cửa sổ riêng; ở đây chỉ chuông, chặn popup và "Quay lại cuộc gọi".
    return (
      <>
        {snapshot.incoming && launcher.ringingHere && onAssistant ? (
          <IncomingOnAssistantBar
            incoming={snapshot.incoming}
            nameOf={snapshot.nameOf}
            onAcceptHere={() => launcher.requestWindow({ kind: 'accept', callId: snapshot.incoming!.call.callId, preview: false })}
          />
        ) : null}
        {snapshot.incoming && launcher.ringingHere && !onAssistant ? (
          <IncomingCallDialog
            incoming={snapshot.incoming}
            nameOf={snapshot.nameOf}
            onAccept={() => launcher.requestWindow({ kind: 'accept', callId: snapshot.incoming!.call.callId, preview: false })}
            onPreview={() => launcher.requestWindow({ kind: 'accept', callId: snapshot.incoming!.call.callId, preview: true })}
            onDecline={launcher.decline}
          />
        ) : null}
        {launcher.blocked ? (
          <div className={styles.incoming} role="alertdialog" aria-label="Trình duyệt đã chặn cửa sổ cuộc gọi">
            <div className={styles.incomingText}>
              <strong>Trình duyệt đã chặn cửa sổ cuộc gọi</strong>
              <span>Bấm nút dưới để mở. Có thể cho phép cửa sổ bật lên cho ERP ở biểu tượng bên phải thanh địa chỉ để lần sau tự mở.</span>
            </div>
            <div className={styles.incomingActions}>
              <button type="button" className={styles.btn} onClick={launcher.dismissBlocked}>
                Huỷ
              </button>
              <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={launcher.retryBlocked} autoFocus>
                Mở cửa sổ cuộc gọi
              </button>
            </div>
          </div>
        ) : null}
        {launcher.activeWindow && !launcher.blocked && !(snapshot.incoming && launcher.ringingHere) ? (
          <div className={styles.returnBar} role="status">
            <PhoneCall aria-hidden="true" />
            <span>Đang trong cuộc gọi</span>
            <button type="button" className={`${styles.btn} ${styles.btnOk}`} onClick={launcher.focusWindow}>
              Quay lại cuộc gọi
            </button>
          </div>
        ) : null}
      </>
    );
  }

  const standalone = mode === 'window';
  return (
    <>
      {snapshot.incoming && !standalone && onAssistant ? (
        <IncomingOnAssistantBar incoming={snapshot.incoming} nameOf={snapshot.nameOf} onAcceptHere={() => controller.beginAccept(false)} />
      ) : null}
      {snapshot.incoming && !standalone && !onAssistant ? (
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
          key={snapshot.preview.kind === 'start' ? snapshot.preview.conversationId : snapshot.preview.kind === 'meeting' ? snapshot.preview.meeting.code : snapshot.preview.call.callId}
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
            <strong>{joiningText(snapshot)}</strong>
            {snapshot.call && !snapshot.meeting ? (
              <button type="button" className={`${styles.btn} ${styles.btnDanger}`} onClick={() => void controller.hangup()}>
                <PhoneOff aria-hidden="true" /> Huỷ
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {snapshot.phase === 'in-call' ? (
        <CallErrorBoundary onLeave={() => void controller.hangup()}>
          <CallWindow snapshot={snapshot} controller={controller} standalone={standalone} />
        </CallErrorBoundary>
      ) : null}
      {snapshot.phase === 'ended' && snapshot.ended ? (
        <div className={styles.backdrop} role="alertdialog" aria-label={snapshot.meeting ? 'Cuộc họp đã kết thúc' : 'Cuộc gọi đã kết thúc'}>
          <div className={styles.endedCard}>
            <strong>{snapshot.ended.text}</strong>
            <div className={styles.rowEnd}>
              <button
                type="button"
                className={`${styles.btn} ${snapshot.ended.canRedial ? '' : styles.btnPrimary}`}
                // Cửa sổ họp là một trang (có thể là tab thường, không đóng bằng `window.close`): đóng thẻ rồi trang `/meet` hiện lối vào lại / về ERP.
                onClick={() => (standalone && !snapshot.meeting ? window.close() : controller.dismissEnded())}
                autoFocus={!snapshot.ended.canRedial}
              >
                {standalone && !snapshot.meeting ? 'Đóng cửa sổ' : 'Đóng'}
              </button>
              {snapshot.ended.canRedial ? (
                // Không kết nối được / mất kết nối / không ai bắt máy: gọi lại ngay đúng hội thoại, cùng loại.
                <button type="button" className={`${styles.btn} ${styles.btnOk}`} onClick={() => controller.redial()} autoFocus>
                  <Phone aria-hidden="true" /> Gọi lại
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
      <RecordingSaveDialog snapshot={snapshot} controller={controller} />
    </>
  );
}
