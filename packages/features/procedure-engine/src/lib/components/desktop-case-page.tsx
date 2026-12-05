'use client';

import type { ProcedureApplyAction, ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';
import {
  NotificationProvider,
  SessionKeepAlive,
  authFetch,
  getDesktopHost,
  postToHost,
  useDesktopLinkGuard,
  useDesktopSessionExpired,
  type DesktopHost,
} from '@enterprise-platform/shared-ui';
import { ArrowLeft, CheckCircle2, Loader2, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import styles from './desktop-case-page.module.scss';
import { ProcedureInstanceDrawer, type ProcedureDrawerActor } from './procedure-instance-drawer';

/** Đường dẫn trang xử lý một hồ sơ của trợ lý máy tính, TÍNH CẢ basePath của app module Quy trình (hợp đồng mục 5f). */
export const DESKTOP_CASE_PATH = '/modules/procedure/desktop/xu-ly';

const DONE_LABEL: Readonly<Record<ProcedureApplyAction | 'delete', string>> = {
  approve: 'Đã duyệt hồ sơ',
  reject: 'Đã từ chối hồ sơ',
  return: 'Đã trả về hồ sơ',
  complete: 'Đã hoàn tất bước của hồ sơ',
  cancel: 'Đã huỷ hồ sơ',
  delete: 'Đã xoá hồ sơ',
  comment: 'Đã gửi trao đổi',
  withdraw: 'Đã hoàn duyệt hồ sơ',
} as Record<ProcedureApplyAction | 'delete', string>;

type Phase =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly actor: ProcedureDrawerActor }
  | { readonly kind: 'expired' }
  | { readonly kind: 'error'; readonly message: string };

interface MeResponse {
  readonly kind?: string;
  readonly userId?: string;
  readonly displayName?: string;
}

/**
 * Trang xử lý MỘT hồ sơ quy trình ngay trong khung trợ lý máy tính (`/desktop/xu-ly/<id hồ sơ>`, hợp đồng mục 5f): duyệt, từ chối,
 * trả về, trao đổi, xem tệp... như trên web. Dùng lại nguyên `ProcedureInstanceDrawer` (tức `WorkspaceBoard` + case-layout-a) ở biến thể
 * trang; quyền do máy chủ kiểm theo phiên web hiện có.
 *
 * Trong trợ lý (`window.chrome.webview`): gửi `ready` khi hồ sơ đã mở (hoặc đã báo lỗi), `case-done {instanceId, action}` sau khi xử lý
 * xong một lượt, `back` khi bấm Quay lại, `open-external` cho liên kết ra ngoài, `session-expired` khi phiên hết. `?embed=1` bỏ tiêu đề
 * thừa, chỉ còn thanh quay lại gọn.
 */
export function DesktopCasePage({ instanceId, search }: { readonly instanceId: string; readonly search: string }) {
  const [params] = useState(() => new URLSearchParams(search));
  const embed = params.get('embed') === '1';
  const [host, setHost] = useState<DesktopHost | null | undefined>(undefined);
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [instance, setInstance] = useState<ProcedureInstance>();
  const [done, setDone] = useState<ProcedureApplyAction | 'delete'>();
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

  const loadActor = useCallback(
    async (currentHost: DesktopHost | null) => {
      setPhase({ kind: 'loading' });
      try {
        const response = await authFetch('/api/auth/v1/me', { cache: 'no-store' });
        if (response.status === 401) {
          expire(currentHost);
          return;
        }
        if (!response.ok) throw new Error('Không tải được thông tin đăng nhập.');
        const me = (await response.json()) as MeResponse;
        if (me.kind !== 'tenant-user' || !me.userId) {
          setPhase({ kind: 'error', message: 'Trang này dành cho người dùng doanh nghiệp.' });
          ready(currentHost);
          return;
        }
        setPhase({ kind: 'ready', actor: { id: me.userId, name: me.displayName ?? 'Bạn' } });
      } catch (cause) {
        setPhase({ kind: 'error', message: cause instanceof Error ? cause.message : 'Không tải được hồ sơ.' });
        ready(currentHost);
      }
    },
    [expire, ready],
  );

  useEffect(() => {
    const found = getDesktopHost() ?? null;
    setHost(found);
    if (params.get('expired') === '1') {
      expire(found);
      return;
    }
    void loadActor(found);
  }, [expire, loadActor, params]);

  useDesktopSessionExpired(host, () => expire(host));
  useDesktopLinkGuard(host);

  const back = useCallback(() => {
    if (host) {
      postToHost(host, { type: 'back' });
      return;
    }
    if (window.history.length > 1) window.history.back();
    else window.location.assign('/dashboard');
  }, [host]);

  const onDone = useCallback(
    (action: ProcedureApplyAction | 'delete') => {
      setDone(action);
      postToHost(host ?? undefined, { type: 'case-done', instanceId, action });
    },
    [host, instanceId],
  );

  const onLoaded = useCallback(
    (result: { readonly instance?: ProcedureInstance; readonly error?: string }) => {
      if (result.instance) setInstance(result.instance);
      ready(host);
    },
    [host, ready],
  );

  const bar = (
    <header className={embed ? `${styles.bar} ${styles.barEmbed}` : styles.bar}>
      {/* Trong trợ lý (nhúng), thanh tiêu đề của app đã có nút "Quay lại": không lặp lại trong trang. */}
      {embed && host ? null : (
        <button type="button" className={styles.back} onClick={back}>
          <ArrowLeft aria-hidden="true" />
          Quay lại
        </button>
      )}
      {instance ? (
        <p className={styles.heading} title={`${instance.code} · ${instance.title}`}>
          <strong>{instance.code}</strong>
          {embed ? null : <span> · {instance.title}</span>}
        </p>
      ) : null}
    </header>
  );

  if (host === undefined || phase.kind === 'loading') {
    return (
      <main className={styles.shell}>
        <div className={styles.state} role="status">
          <Loader2 className={styles.spin} aria-hidden="true" />
          Đang mở hồ sơ…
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
            <a className={styles.action} href={`/login?next=${encodeURIComponent(`${DESKTOP_CASE_PATH}/${instanceId}${search}`)}`}>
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
        {bar}
        <div className={styles.state} role="alert">
          <strong>Không mở được hồ sơ</strong>
          {phase.message}
          <button type="button" className={styles.action} onClick={() => void loadActor(host)}>
            <RefreshCw aria-hidden="true" />
            Thử lại
          </button>
        </div>
      </main>
    );
  }
  if (done) {
    return (
      <main className={styles.shell}>
        <div className={styles.state} role="status">
          <CheckCircle2 className={styles.success} aria-hidden="true" />
          <strong>
            {DONE_LABEL[done] ?? 'Đã xử lý hồ sơ'}
            {instance ? ` ${instance.code}` : ''}.
          </strong>
          <button type="button" className={styles.action} onClick={back}>
            <ArrowLeft aria-hidden="true" />
            Quay lại danh sách
          </button>
        </div>
      </main>
    );
  }
  return (
    <NotificationProvider toasts={false} realtimeClient={host ? 'desktop-chat' : undefined} onSessionRevoked={host ? () => expire(host) : undefined}>
      <SessionKeepAlive />
      <main className={styles.shell}>
        {bar}
        <ProcedureInstanceDrawer
          variant="page"
          instanceId={instanceId}
          actor={phase.actor}
          onClose={back}
          onDone={onDone}
          onLoaded={onLoaded}
          onChanged={() => undefined}
        />
      </main>
    </NotificationProvider>
  );
}
