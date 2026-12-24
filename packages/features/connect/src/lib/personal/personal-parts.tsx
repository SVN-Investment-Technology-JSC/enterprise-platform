'use client';

import { CONNECT_PERSONAL_ERRORS, type ConnectPersonalSessionResponse } from '@enterprise-platform/contracts-connect';
import { ChevronLeft } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ConnectApiError, setCustomerChatBearer } from '../connect-api';
import { initials } from '../ui-parts';
import { personalBearer, personalSession } from './personal-api';
import p from './personal.module.css';

export const personalErrorText = (cause: unknown, fallback: string): string => (cause instanceof Error && cause.message ? cause.message : fallback);

/** Ảnh tròn như mẫu: ảnh thật nếu có, không thì chữ viết tắt trên nền xanh / xanh lá / cam theo tên. */
export function PersonalAvatar({ name, url, big, seed }: { readonly name: string; readonly url?: string | null; readonly big?: boolean; readonly seed?: string }) {
  const key = seed ?? name;
  let sum = 0;
  for (const ch of key) sum = (sum + ch.charCodeAt(0)) % 3;
  const tone = sum === 1 ? p.avG : sum === 2 ? p.avO : '';
  return (
    <span className={`${p.av} ${tone} ${big ? p.avBig : ''}`} aria-hidden="true">
      {url ? <img src={url} alt="" /> : initials(name)}
    </span>
  );
}

export function PersonalTop({ title, onBack, right }: { readonly title: ReactNode; readonly onBack?: () => void; readonly right?: ReactNode }) {
  return (
    <div className={p.top}>
      <span>
        {onBack ? <button type="button" onClick={onBack} aria-label="Quay lại"><ChevronLeft size={18} aria-hidden="true" /></button> : null} {title}
      </span>
      {right ? <span>{right}</span> : null}
    </div>
  );
}

export type PersonalState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly session: ConnectPersonalSessionResponse }
  | { readonly kind: 'signed-out' }
  | { readonly kind: 'unavailable'; readonly message: string };

/**
 * Phiên vùng cá nhân cho một thành phần: xin thẻ bằng phiên tài khoản; `bindChat` = trong lúc thành phần hiện, lõi chat (`chat/*`) dùng thẻ cá nhân thay cookie doanh
 * nghiệp (cho `ConnectThread`, link nhóm, cây người mời, sự kiện của W3). Chưa đăng nhập tài khoản → `signed-out`.
 */
export function usePersonalSession(bindChat: boolean): PersonalState {
  const [state, setState] = useState<PersonalState>({ kind: 'loading' });
  useEffect(() => {
    let live = true;
    personalSession()
      .then((session) => live && setState({ kind: 'ready', session }))
      .catch((cause: unknown) => {
        if (!live) return;
        if (cause instanceof ConnectApiError && cause.status === 401) setState({ kind: 'signed-out' });
        else if ((cause as { code?: string })?.code === CONNECT_PERSONAL_ERRORS.disabled || (cause as { code?: string })?.code === CONNECT_PERSONAL_ERRORS.notProvisioned) setState({ kind: 'unavailable', message: personalErrorText(cause, 'Vùng Cá nhân chưa sẵn sàng.') });
        else setState({ kind: 'unavailable', message: personalErrorText(cause, 'Không mở được vùng Cá nhân.') });
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (!bindChat || state.kind !== 'ready') return;
    setCustomerChatBearer(personalBearer);
    return () => setCustomerChatBearer(null);
  }, [bindChat, state.kind]);
  return state;
}

/** Tải lại định kỳ khi trang đang hiện (vùng cá nhân trên web chưa có socket riêng: xem tài liệu W7). */
export function usePersonalPoll(onTick: () => void, everyMs: number): void {
  const tick = useRef(onTick);
  tick.current = onTick;
  useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') tick.current();
    }, everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
}

export function PersonalGate({ state, children }: { readonly state: PersonalState; readonly children: ReactNode }) {
  if (state.kind === 'loading') return <div className={p.body}><p className={p.mut}>Đang mở vùng Cá nhân…</p></div>;
  if (state.kind === 'signed-out') {
    return (
      <div className={`${p.body} ${p.center}`}>
        <p>Đăng nhập tài khoản để dùng vùng Cá nhân: bạn bè, nhóm, sự kiện, nhật ký.</p>
        <p className={p.mut}>Mở link mời của doanh nghiệp hoặc bạn bè, hoặc đăng nhập bằng số điện thoại và mật khẩu.</p>
      </div>
    );
  }
  if (state.kind === 'unavailable') return <div className={p.body}><p className={p.err} role="alert">{state.message}</p></div>;
  return <>{children}</>;
}

export const shortDate = (iso: string | null | undefined): string => {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
};
