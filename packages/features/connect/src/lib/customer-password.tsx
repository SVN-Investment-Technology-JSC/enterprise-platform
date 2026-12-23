'use client';

import { CONNECT_PASSWORD_MAX_LENGTH, CONNECT_PASSWORD_MIN_LENGTH, looksLikeCustomerPhone, type CustomerPasswordStatus, type SetCustomerPasswordBody } from '@enterprise-platform/contracts-connect';
import { KeyRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { customerApi } from './connect-api';
import styles from './connect.module.css';
import ui from './ui.module.css';

/**
 * Mật khẩu đăng nhập của khách: đặt một lần (số điện thoại + mật khẩu) để lần sau vào bằng ô đăng nhập chung của SVN ERP (web hoặc app) như nhân viên,
 * không cần link hay mã ghép. Mật khẩu thuộc tài khoản khách ở TỪNG doanh nghiệp. Quên mật khẩu: nhờ nhân viên phụ trách gửi "link vào lại", mở link
 * rồi đặt mật khẩu mới (phiên vừa vào bằng link đặt lại được không cần mật khẩu cũ).
 */

export interface PasswordForm {
  readonly phone: string;
  readonly newPassword: string;
  readonly confirm: string;
  readonly currentPassword: string;
}

/** Cần nhập mật khẩu hiện tại: đã có mật khẩu và phiên không phải vừa vào bằng link/QR/ghép máy. */
export const needsCurrentPassword = (status: CustomerPasswordStatus): boolean => status.hasPassword && !status.canResetWithoutCurrent;

/** Kiểm biểu mẫu trước khi gửi; trả câu báo lỗi đầu tiên hoặc null. */
export function passwordFormProblem(form: PasswordForm, status: CustomerPasswordStatus): string | null {
  const phone = form.phone.trim();
  if (!phone && !status.loginPhone) return 'Nhập số điện thoại dùng để đăng nhập.';
  if (phone && !looksLikeCustomerPhone(phone)) return 'Số điện thoại chưa đúng.';
  if (needsCurrentPassword(status) && !form.currentPassword) return 'Nhập mật khẩu hiện tại.';
  if (form.newPassword.length < CONNECT_PASSWORD_MIN_LENGTH || form.newPassword.length > CONNECT_PASSWORD_MAX_LENGTH) {
    return `Mật khẩu cần từ ${CONNECT_PASSWORD_MIN_LENGTH} đến ${CONNECT_PASSWORD_MAX_LENGTH} ký tự.`;
  }
  if (form.newPassword !== form.confirm) return 'Hai lần nhập mật khẩu chưa khớp.';
  return null;
}

const digits = (value: string | null | undefined) => (value ?? '').replace(/\D/g, '');

/** Thân yêu cầu PUT `me/password`: gửi số khi chưa có số đăng nhập hoặc khách đổi sang số khác. */
export function passwordBody(form: PasswordForm, status: CustomerPasswordStatus): SetCustomerPasswordBody {
  const phone = form.phone.trim();
  const login = digits(status.loginPhone);
  // "0901…" và "+84901…" là cùng một số: chỉ gửi khi phần số khác (bỏ 0 đầu / 84 đầu).
  const local = (value: string) => value.replace(/^84/, '').replace(/^0/, '');
  const changed = phone && (!status.loginPhone || local(digits(phone)) !== local(login));
  return {
    newPassword: form.newPassword,
    ...(changed ? { phone } : {}),
    ...(needsCurrentPassword(status) ? { currentPassword: form.currentPassword } : {}),
  };
}

const EMPTY: PasswordForm = { phone: '', newPassword: '', confirm: '', currentPassword: '' };

/** Thẻ "Mật khẩu đăng nhập" trong màn "Thông báo, thiết bị". `startOpen`: mở sẵn biểu mẫu (bấm "Đặt ngay" ở lời nhắc). */
export function PasswordCard({ startOpen = false, onSaved }: { readonly startOpen?: boolean; readonly onSaved?: (status: CustomerPasswordStatus) => void }) {
  const [status, setStatus] = useState<CustomerPasswordStatus>();
  const [loadError, setLoadError] = useState<string>();
  const [open, setOpen] = useState(startOpen);
  const [form, setForm] = useState<PasswordForm>(EMPTY);
  const [problem, setProblem] = useState<string>();
  const [saved, setSaved] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    customerApi
      .passwordStatus()
      .then((value) => {
        if (!live) return;
        setStatus(value);
        setForm((current) => ({ ...current, phone: value.loginPhone ?? value.suggestedPhone ?? '' }));
      })
      .catch((cause: unknown) => live && setLoadError(cause instanceof Error ? cause.message : 'Không tải được trạng thái mật khẩu.'));
    return () => {
      live = false;
    };
  }, []);

  const field = (key: keyof PasswordForm) => ({
    value: form[key],
    onChange: (event: { target: { value: string } }) => {
      setForm((current) => ({ ...current, [key]: event.target.value }));
      setProblem(undefined);
    },
  });

  const submit = async () => {
    if (!status || busy) return;
    const found = passwordFormProblem(form, status);
    if (found) {
      setProblem(found);
      return;
    }
    setBusy(true);
    setProblem(undefined);
    try {
      const next = await customerApi.setPassword(passwordBody(form, status));
      setStatus(next);
      setForm({ ...EMPTY, phone: next.loginPhone ?? form.phone.trim() });
      setOpen(false);
      setSaved(`Đã lưu mật khẩu. Lần sau vào ô đăng nhập của SVN ERP (web hoặc app), nhập số ${next.loginPhone ?? form.phone.trim()} và mật khẩu này.`);
      onSaved?.(next);
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : 'Không lưu được mật khẩu.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={styles.card} aria-label="Mật khẩu đăng nhập">
      <strong><KeyRound size={16} aria-hidden="true" /> Mật khẩu đăng nhập</strong>
      {loadError ? <p className={styles.err} style={{ padding: 0 }} role="alert">{loadError}</p> : null}
      {!status && !loadError ? <span className={styles.muted}>Đang tải…</span> : null}
      {status ? (
        <span className={styles.muted} role="status">
          {status.hasPassword && status.loginPhone ? `Đã đặt mật khẩu cho số ${status.loginPhone}.` : 'Chưa đặt mật khẩu. Đặt để lần sau đăng nhập bằng số điện thoại như nhân viên, không cần link.'}
        </span>
      ) : null}
      {saved ? <p className={ui.okText} style={{ margin: 0 }} role="status">{saved}</p> : null}
      {status && !open ? (
        <button type="button" className={`${styles.btn} ${status.hasPassword ? '' : styles.btnPrimary}`} style={{ justifySelf: 'start' }} onClick={() => { setOpen(true); setSaved(undefined); }}>
          {status.hasPassword ? 'Đổi mật khẩu' : 'Đặt mật khẩu'}
        </button>
      ) : null}
      {status && open ? (
        <form
          style={{ display: 'grid', gap: 10 }}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <label className={styles.field}>
            <span>Số điện thoại đăng nhập</span>
            <input {...field('phone')} type="tel" inputMode="tel" autoComplete="username" placeholder="ví dụ: 0901 234 567" maxLength={20} />
          </label>
          {needsCurrentPassword(status) ? (
            <label className={styles.field}>
              <span>Mật khẩu hiện tại</span>
              <input {...field('currentPassword')} type="password" autoComplete="current-password" maxLength={CONNECT_PASSWORD_MAX_LENGTH} />
            </label>
          ) : status.hasPassword ? (
            <span className={styles.muted} style={{ fontSize: 13 }}>Bạn vừa vào bằng link nên đặt mật khẩu mới không cần mật khẩu cũ.</span>
          ) : null}
          <label className={styles.field}>
            <span>Mật khẩu mới</span>
            <input {...field('newPassword')} type="password" autoComplete="new-password" maxLength={CONNECT_PASSWORD_MAX_LENGTH} aria-describedby="connect-password-rule" />
          </label>
          <label className={styles.field}>
            <span>Nhập lại mật khẩu mới</span>
            <input {...field('confirm')} type="password" autoComplete="new-password" maxLength={CONNECT_PASSWORD_MAX_LENGTH} />
          </label>
          <span id="connect-password-rule" className={styles.muted} style={{ fontSize: 13 }}>
            Từ {CONNECT_PASSWORD_MIN_LENGTH} ký tự. Quên mật khẩu: nhờ nhân viên phụ trách gửi “link vào lại”, mở link rồi đặt mật khẩu mới.
          </span>
          {problem ? <p className={styles.err} style={{ padding: 0, margin: 0 }} role="alert">{problem}</p> : null}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="submit" className={`${styles.btn} ${styles.btnPrimary}`} disabled={busy}>{busy ? 'Đang lưu…' : 'Lưu mật khẩu'}</button>
            <button type="button" className={styles.btn} disabled={busy} onClick={() => { setOpen(false); setProblem(undefined); setForm((current) => ({ ...EMPTY, phone: current.phone })); }}>Huỷ</button>
          </div>
        </form>
      ) : null}
    </section>
  );
}

const promptKey = (tenantCode: string, accountId: string) => `connect.password-prompt-dismissed.${tenantCode}.${accountId}`;

/** Lời nhắc một lần ở đầu danh sách (như lời mời bật thông báo) khi khách chưa đặt mật khẩu; "Để sau" nhớ theo doanh nghiệp + tài khoản trên máy này. */
export function PasswordPrompt({ tenantCode, accountId, hasPassword, onSetNow }: { readonly tenantCode: string; readonly accountId: string; readonly hasPassword: boolean | undefined; readonly onSetNow: () => void }) {
  const [dismissed, setDismissed] = useState(true);
  useEffect(() => {
    try {
      setDismissed(Boolean(localStorage.getItem(promptKey(tenantCode, accountId))));
    } catch {
      // Trình duyệt chặn lưu trữ: vẫn nhắc (không nhớ được "Để sau" qua lần tải trang).
      setDismissed(false);
    }
  }, [tenantCode, accountId]);
  if (hasPassword !== false || dismissed) return null;
  const later = () => {
    try {
      localStorage.setItem(promptKey(tenantCode, accountId), '1');
    } catch {
      /* bỏ qua */
    }
    setDismissed(true);
  };
  return (
    <div className={ui.notice} role="status">
      <KeyRound size={15} aria-hidden="true" />
      <span>Đặt mật khẩu để lần sau đăng nhập bằng số điện thoại</span>
      <button type="button" className={`${ui.btn} ${ui.sm} ${ui.primary}`} onClick={onSetNow}>Đặt ngay</button>
      <button type="button" className={`${ui.btn} ${ui.sm}`} onClick={later}>Để sau</button>
    </div>
  );
}
