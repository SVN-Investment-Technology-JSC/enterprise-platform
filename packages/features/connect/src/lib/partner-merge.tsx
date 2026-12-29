'use client';

import type { PartnerMergeBody, PartnerMergePreview } from '@enterprise-platform/contracts-connect';
import { useState } from 'react';
import { partnerApi } from './partner-api';
import { Dialog } from './ui-parts';
import ui from './ui.module.css';

/** Chữ của các trạng thái không gộp được (ngắn, không giải thích). */
export function mergeBlockedText(preview: Pick<PartnerMergePreview, 'status' | 'conflicts'>): string | null {
  if (preview.status === 'conflict') return `Cả hai đều là khách của ${preview.conflicts.map((c) => c.tenantName).join(', ')}.`;
  if (preview.status === 'linked') return 'Tài khoản đã gắn với tài khoản ERP khác.';
  if (preview.status === 'unsupported') return 'Không gộp được.';
  return null;
}

const errorText = (cause: unknown, fallback: string): string => (cause instanceof Error && cause.message ? cause.message : fallback);

/**
 * "Gộp tài khoản khách" (tab Khách hàng ⋯): đăng nhập tài khoản SĐT một lần → xem doanh nghiệp của tài khoản đó → Gộp (`partner/merge-preview`, `partner/merge`).
 * Mật khẩu chỉ giữ trong bộ nhớ của hộp này.
 */
export function PartnerMergeDialog({ onClose, onMerged }: { readonly onClose: () => void; readonly onMerged: () => void }) {
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [preview, setPreview] = useState<PartnerMergePreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState(false);
  const body = (): PartnerMergeBody => ({ phone: phone.trim(), password });
  const check = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setPreview(await partnerApi.mergePreview(body()));
    } catch (cause) {
      setError(errorText(cause, 'Không kiểm tra được. Vui lòng thử lại.'));
    } finally {
      setBusy(false);
    }
  };
  const merge = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await partnerApi.merge(body());
      setPassword('');
      setDone(true);
      onMerged();
    } catch (cause) {
      setError(errorText(cause, 'Không gộp được. Vui lòng thử lại.'));
    } finally {
      setBusy(false);
    }
  };
  const blocked = preview ? mergeBlockedText(preview) : null;
  const companies = preview?.companies ?? [];
  return (
    <Dialog label="Gộp tài khoản khách" onClose={onClose}>
      {done || preview?.status === 'already' ? (
        <div className={ui.stack}>
          <p className={ui.cardMsg} role="status">Đã gộp.</p>
          <div className={ui.actions}>
            <button type="button" className={`${ui.btn} ${ui.primary}`} onClick={onClose}>Xong</button>
          </div>
        </div>
      ) : preview ? (
        <div className={ui.stack}>
          <p className={ui.cardMsg}>
            <strong>{preview.displayName}</strong>
            {preview.phoneMasked ? <span className={ui.muted}> · {preview.phoneMasked}</span> : null}
          </p>
          {companies.length > 0 ? (
            <ul aria-label="Doanh nghiệp" style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4, overflowWrap: 'anywhere' }}>
              {companies.map((c) => (
                <li key={c.tenantCode}>
                  {c.tenantName}
                  {c.ownCompany ? <span className={ui.muted}> (công ty mình)</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
          {blocked ? <p className={ui.err} role="alert">{blocked}</p> : null}
          {error ? <p className={ui.err} role="alert">{error}</p> : null}
          <div className={ui.actions}>
            <button type="button" className={ui.btn} onClick={() => { setPreview(undefined); setError(undefined); }} disabled={busy}>Quay lại</button>
            {blocked ? null : <button type="button" className={`${ui.btn} ${ui.primary}`} disabled={busy} onClick={() => void merge()}>{busy ? 'Đang gộp…' : 'Gộp'}</button>}
          </div>
        </div>
      ) : (
        <form className={ui.stack} onSubmit={(event) => { event.preventDefault(); void check(); }}>
          <input className={ui.input} value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="Số điện thoại" aria-label="Số điện thoại" type="tel" inputMode="tel" autoComplete="username" autoFocus maxLength={20} />
          <input className={ui.input} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Mật khẩu" aria-label="Mật khẩu" type="password" autoComplete="current-password" maxLength={128} />
          {error ? <p className={ui.err} role="alert">{error}</p> : null}
          <div className={ui.actions}>
            <button type="button" className={ui.btn} onClick={onClose}>Huỷ</button>
            <button type="submit" className={`${ui.btn} ${ui.primary}`} disabled={busy || !phone.trim() || !password}>{busy ? 'Đang kiểm tra…' : 'Tiếp tục'}</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
