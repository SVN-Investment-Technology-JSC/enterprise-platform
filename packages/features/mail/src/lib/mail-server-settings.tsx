'use client';

import {
  MAIL_SECURITY_LABELS,
  MAIL_SECURITY_MODES,
  defaultMailPort,
  mailSettingsProblem,
  suggestMailServers,
  type MailSecurity,
  type MailServerSettings,
  type MailSettingsTestResult,
  type SaveMailServerSettingsRequest,
} from '@enterprise-platform/contracts-mail';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { mailApi } from './mail-api';
import { Field, MailDialog, buttonClass, inputClass, primaryClass } from './mail-dialog';

const SECURITY_OPTIONS = MAIL_SECURITY_MODES.map((mode) => ({ value: mode, label: MAIL_SECURITY_LABELS[mode] }));
const USERNAME_OPTIONS = [
  { value: 'email', label: 'Email đầy đủ (ten@congty.vn)' },
  { value: 'local', label: 'Phần trước @ (ten)' },
];

const EMPTY: SaveMailServerSettingsRequest = {
  enabled: true,
  imap: { host: '', port: 993, security: 'ssl' },
  smtp: { host: '', port: 465, security: 'ssl' },
  emailDomain: '',
  tlsServername: '',
  usernameMode: 'email',
  allowInvalidCertificate: false,
  maxAttachmentMb: 20,
  maxAccountsPerUser: 10,
  allowServerOverride: false,
  saveSentCopy: true,
};

function toForm(settings: MailServerSettings): SaveMailServerSettingsRequest {
  const { configured: _configured, updatedAt: _updatedAt, ...rest } = settings;
  return rest;
}

function Endpoint({ label, kind, value, onChange }: { label: string; kind: 'imap' | 'smtp'; value: SaveMailServerSettingsRequest['imap']; onChange: (next: SaveMailServerSettingsRequest['imap']) => void }) {
  return (
    <div className="grid grid-cols-[1fr_84px_130px] items-end gap-2">
      <Field label={label}>
        <input className={inputClass} value={value.host} placeholder="mail.congty.vn" onChange={(event) => onChange({ ...value, host: event.target.value })} />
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

function Result({ label, part }: { label: string; part: MailSettingsTestResult['imap'] }) {
  return (
    <p className={`flex items-start gap-1.5 text-[13px] ${part.ok ? 'text-emerald-700' : 'text-red-700'}`}>
      {part.ok ? <CheckCircle2 size={15} className="mt-0.5 shrink-0" /> : <XCircle size={15} className="mt-0.5 shrink-0" />}
      <span>
        <b>{label}:</b> {part.message}
      </span>
    </p>
  );
}

/** Cấu hình máy chủ Mail của công ty (người có `mail.settings`): máy chủ IMAP/SMTP, tên miền, giới hạn; có nút Kiểm tra kết nối. */
export function MailServerSettingsDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<SaveMailServerSettingsRequest>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [result, setResult] = useState<MailSettingsTestResult>();
  const [busy, setBusy] = useState<'test' | 'save' | ''>('');
  const [error, setError] = useState('');

  useEffect(() => {
    void mailApi
      .settings()
      .then((settings) => setForm(toForm(settings)))
      .catch((cause) => setError(cause instanceof Error ? cause.message : 'Không tải được cấu hình.'))
      .finally(() => setLoaded(true));
  }, []);

  const suggest = () => {
    const servers = suggestMailServers(form.emailDomain);
    if (!servers.imap.host) return void setError('Nhập tên miền email trước (ví dụ congty.vn).');
    setError('');
    setForm({ ...form, imap: servers.imap, smtp: servers.smtp });
    setResult(undefined);
  };

  const run = async (kind: 'test' | 'save') => {
    const problem = mailSettingsProblem(form);
    if (problem) return void setError(problem);
    setBusy(kind);
    setError('');
    try {
      if (kind === 'test') setResult(await mailApi.testSettings(form));
      else {
        await mailApi.saveSettings(form);
        toast.success('Đã lưu cấu hình Mail.');
        onSaved();
        onClose();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thực hiện được.');
    } finally {
      setBusy('');
    }
  };

  const set = (patch: Partial<SaveMailServerSettingsRequest>) => {
    setForm({ ...form, ...patch });
    setResult(undefined);
  };

  return (
    <MailDialog title="Cấu hình máy chủ Mail" onClose={onClose} width={640}>
      {!loaded ? (
        <p className="text-[13px] text-slate-500">Đang tải...</p>
      ) : (
        <div className="space-y-3">
          <label className="flex cursor-pointer items-center gap-2 text-[13px] text-slate-800">
            <input type="checkbox" checked={form.enabled} onChange={(event) => set({ enabled: event.target.checked })} /> Bật Mail cho công ty
          </label>
          <div className="grid grid-cols-[1fr_auto] items-end gap-2">
            <Field label="Tên miền email của công ty" hint="Dùng để gợi ý máy chủ mail.{tên miền} và điền sẵn email cho nhân viên. Chỉ là gợi ý, chưa xác minh với nhà cung cấp; sửa máy chủ tự do bên dưới.">
              <input className={inputClass} value={form.emailDomain} placeholder="congty.vn" onChange={(event) => set({ emailDomain: event.target.value.trim().toLowerCase() })} />
            </Field>
            <button type="button" className={buttonClass} onClick={suggest}>
              Gợi ý máy chủ
            </button>
          </div>
          <Endpoint label="Máy chủ nhận thư (IMAP)" kind="imap" value={form.imap} onChange={(imap) => set({ imap })} />
          <Endpoint label="Máy chủ gửi thư (SMTP)" kind="smtp" value={form.smtp} onChange={(smtp) => set({ smtp })} />
          <Field label="Tên đăng nhập mặc định" hint="Nhân viên vẫn sửa được khi nối hộp thư.">
            <SearchableSelect options={USERNAME_OPTIONS} value={form.usernameMode} searchInDropdown hideDropdownSearch height={36} onChange={(value) => set({ usernameMode: value as 'email' | 'local' })} />
          </Field>
          <details className="rounded border border-slate-200 px-3 py-2">
            <summary className="cursor-pointer text-[13px] font-medium text-slate-700">Nâng cao</summary>
            <div className="mt-3 space-y-3">
              <Field label="Tên máy chủ trong chứng chỉ" hint="Hosting dùng chung có thể trả chứng chỉ của máy chủ hosting thay vì mail.tên-miền. Nhập tên có trong chứng chỉ (lỗi chứng chỉ sẽ nêu tên này). Để trống là dùng chính tên máy chủ.">
                <input className={inputClass} value={form.tlsServername} placeholder="vd: mail.nhacungcap.vn" onChange={(event) => set({ tlsServername: event.target.value.trim().toLowerCase() })} />
              </Field>
              <label className="flex cursor-pointer items-start gap-2 text-[13px] text-slate-800">
                <input type="checkbox" className="mt-1" checked={form.allowInvalidCertificate} onChange={(event) => set({ allowInvalidCertificate: event.target.checked })} />
                <span>
                  Bỏ qua kiểm tra chứng chỉ TLS
                  {form.allowInvalidCertificate ? <b className="block text-red-700">Cảnh báo: kết nối vẫn mã hoá nhưng không xác thực được máy chủ, mật khẩu có thể bị đánh cắp nếu mạng bị can thiệp. Chỉ bật khi hết cách.</b> : null}
                </span>
              </label>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Tệp đính kèm tối đa mỗi thư (MB)">
                  <input className={inputClass} inputMode="numeric" value={form.maxAttachmentMb} onChange={(event) => set({ maxAttachmentMb: Number(event.target.value.replace(/\D/g, '')) })} />
                </Field>
                <Field label="Số hộp thư tối đa mỗi người">
                  <input className={inputClass} inputMode="numeric" value={form.maxAccountsPerUser} onChange={(event) => set({ maxAccountsPerUser: Number(event.target.value.replace(/\D/g, '')) })} />
                </Field>
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-[13px] text-slate-800">
                <input type="checkbox" checked={form.allowServerOverride} onChange={(event) => set({ allowServerOverride: event.target.checked })} /> Cho phép nhân viên nhập máy chủ riêng cho một hộp thư
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-[13px] text-slate-800">
                <input type="checkbox" checked={form.saveSentCopy} onChange={(event) => set({ saveSentCopy: event.target.checked })} /> Lưu bản sao thư đã gửi vào thư mục Đã gửi (tắt nếu máy chủ tự lưu, tránh trùng)
              </label>
            </div>
          </details>
          {result ? (
            <div className="space-y-1 rounded border border-slate-200 bg-slate-50 p-2.5">
              <Result label="IMAP" part={result.imap} />
              <Result label="SMTP" part={result.smtp} />
              <p className="text-[12px] text-slate-500">Kiểm tra bắt tay TLS và lời chào của máy chủ, chưa đăng nhập (mật khẩu thử khi từng người nối hộp thư).</p>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="rounded border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-700">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" className={buttonClass} disabled={busy !== ''} onClick={() => void run('test')}>
              {busy === 'test' ? <Loader2 size={14} className="animate-spin" /> : null} Kiểm tra kết nối
            </button>
            <button type="button" className={primaryClass} disabled={busy !== ''} onClick={() => void run('save')}>
              {busy === 'save' ? <Loader2 size={14} className="animate-spin" /> : null} Lưu
            </button>
          </div>
        </div>
      )}
    </MailDialog>
  );
}
