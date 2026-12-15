'use client';

import { MAIL_SECURITY_LABELS, MAIL_SECURITY_MODES, defaultMailPort, type MailAccountInfo, type MailAccountServerOverride, type MailSecurity, type MailStatus } from '@enterprise-platform/contracts-mail';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { mailApi } from './mail-api';
import { Field, buttonClass, inputClass, primaryClass } from './mail-dialog';

const SECURITY_OPTIONS = MAIL_SECURITY_MODES.map((mode) => ({ value: mode, label: MAIL_SECURITY_LABELS[mode] }));

function EndpointFields({ label, kind, value, onChange }: { label: string; kind: 'imap' | 'smtp'; value: MailAccountServerOverride['imap']; onChange: (next: MailAccountServerOverride['imap']) => void }) {
  return (
    <div className="grid grid-cols-[1fr_84px_120px] items-end gap-2">
      <Field label={`Máy chủ ${label}`}>
        <input className={inputClass} value={value.host} onChange={(event) => onChange({ ...value, host: event.target.value })} />
      </Field>
      <Field label="Cổng">
        <input className={inputClass} inputMode="numeric" value={value.port || ''} onChange={(event) => onChange({ ...value, port: Number(event.target.value.replace(/\D/g, '')) })} />
      </Field>
      <Field label="Bảo mật">
        <SearchableSelect
          options={SECURITY_OPTIONS}
          value={value.security}
          searchInDropdown
          hideDropdownSearch
          height={36}
          onChange={(security) => onChange({ ...value, security: security as MailSecurity, port: defaultMailPort(kind, security as MailSecurity) })}
        />
      </Field>
    </div>
  );
}

export interface MailConnectProps {
  readonly status: MailStatus;
  /** Có thì đổi mật khẩu / thông tin của hộp thư này; không có là thêm hộp thư mới. */
  readonly existing?: MailAccountInfo;
  readonly onDone: (account: MailAccountInfo) => void;
  readonly onCancel?: () => void;
}

/**
 * Nối hộp thư: chỉ cần email và mật khẩu hộp thư của mình (máy chủ do công ty cấu hình sẵn). "Kiểm tra" đăng nhập thử đúng một lần
 * rồi mới lưu; sai mật khẩu thì dừng và báo. Máy chủ riêng chỉ hiện khi quản trị cho phép.
 */
export function MailConnect({ status, existing, onDone, onCancel }: MailConnectProps) {
  const first = status.accounts.length === 0;
  const [email, setEmail] = useState(existing?.email ?? (first ? status.suggestedEmail : ''));
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  // Tên hiển thị không hỏi ở màn đăng nhập: lấy gợi ý từ hồ sơ, đổi sau ở Cài đặt Mail -> Hộp thư.
  const displayName = existing?.displayName ?? (first ? status.suggestedName : '');
  const [custom, setCustom] = useState(false);
  const [override, setOverride] = useState<MailAccountServerOverride>({
    imap: { host: '', port: 993, security: 'ssl' },
    smtp: { host: '', port: 465, security: 'ssl' },
    tlsServername: '',
    allowInvalidCertificate: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const emailPlaceholder = status.emailDomain ? `ten@${status.emailDomain}` : 'ten@congty.vn';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const account = await mailApi.connect({
        ...(existing ? { id: existing.id } : {}),
        email: email.trim(),
        ...(password ? { password } : {}),
        displayName: displayName.trim(),
        ...(custom && status.limits.allowServerOverride ? { serverOverride: override } : {}),
      });
      setPassword('');
      onDone(account);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không kết nối được hộp thư.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3" autoComplete="off">
      <Field label="Email">
        <input className={inputClass} type="email" required value={email} placeholder={emailPlaceholder} disabled={!!existing} onChange={(event) => setEmail(event.target.value)} autoFocus={!existing} />
      </Field>
      <Field label="Mật khẩu" hint="Mật khẩu hộp thư (hoặc mật khẩu ứng dụng nếu nhà cung cấp yêu cầu). Được mã hoá.">
        <div className="relative">
          <input
            className={`${inputClass} pr-9`}
            type={show ? 'text' : 'password'}
            required={!existing}
            autoComplete="new-password"
            value={password}
            placeholder={existing ? 'Để trống nếu giữ mật khẩu cũ' : ''}
            onChange={(event) => setPassword(event.target.value)}
            autoFocus={!!existing}
          />
          <button type="button" aria-label={show ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'} title={show ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'} className="absolute right-1.5 top-1.5 grid h-6 w-6 cursor-pointer place-items-center rounded text-slate-500 hover:bg-slate-100" onClick={() => setShow((value) => !value)}>
            {show ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        </div>
      </Field>
      {status.limits.allowServerOverride ? (
        <div className="rounded border border-slate-200 p-2.5">
          <label className="flex cursor-pointer items-center gap-2 text-[13px] text-slate-700">
            <input type="checkbox" checked={custom} onChange={(event) => setCustom(event.target.checked)} /> Hộp thư này dùng máy chủ khác máy chủ của công ty
          </label>
          {custom ? (
            <div className="mt-2 space-y-2">
              <EndpointFields label="nhận thư (IMAP)" kind="imap" value={override.imap} onChange={(imap) => setOverride({ ...override, imap })} />
              <EndpointFields label="gửi thư (SMTP)" kind="smtp" value={override.smtp} onChange={(smtp) => setOverride({ ...override, smtp })} />
            </div>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="rounded border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-700">
          {error}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-2 pt-1">
        <div className="flex gap-2">
          {onCancel ? (
            <button type="button" className={buttonClass} onClick={onCancel}>
              Huỷ
            </button>
          ) : null}
          <button type="submit" className={primaryClass} disabled={busy}>
            {busy ? <Loader2 size={14} className="animate-spin" /> : null} Đăng nhập
          </button>
        </div>
      </div>
    </form>
  );
}
