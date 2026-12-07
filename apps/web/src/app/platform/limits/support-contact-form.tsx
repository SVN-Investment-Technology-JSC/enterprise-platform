'use client';

import type { PlatformSupportContact } from '@enterprise-platform/contracts-tenancy';
import { Mail, Phone, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { fetchSupportContact, saveSupportContact } from './limits-api';
import { ErrorNote, Field, INPUT_CLASS, NoticeNote, PrimaryButton, Spinner, WarningNote } from './limits-controls';
import { formatDay } from './limits-model';
import {
  CONTACT_MAX_LENGTH,
  contactDraftFrom,
  contactDraftToRequest,
  contactPreviewLines,
  isContactConfigured,
  sameContactDraft,
  validateContactDraft,
  type ContactField,
  type SupportContactDraft,
} from './support-contact-model';

/** Lời nhắc cho super admin khi chưa cấu hình liên hệ; tự biến mất khi đã có ít nhất một cách liên hệ. */
export function SupportContactReminder() {
  const [contact, setContact] = useState<PlatformSupportContact | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    fetchSupportContact()
      .then((value) => {
        if (!cancelled) setContact(value);
      })
      // Không tải được thì không nhắc nhầm là "chưa cấu hình".
      .catch(() => {
        if (!cancelled) setContact(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (contact === undefined || contact === null || isContactConfigured(contact)) return null;
  return (
    <div className="space-y-2">
      <WarningNote message="Chưa cấu hình thông tin liên hệ, tenant sẽ không biết liên hệ ai khi hết hạn mức." />
      <Link className="inline-block text-sm font-semibold text-blue-700 hover:underline" href="/platform/support-contact">
        Cấu hình thông tin liên hệ
      </Link>
    </div>
  );
}

export const FIELD_LABELS: Readonly<Record<ContactField, string>> = {
  displayName: 'Tên người hoặc đơn vị liên hệ',
  phone: 'Số điện thoại',
  email: 'Email',
  zalo: 'Zalo',
  website: 'Website',
  workingHours: 'Giờ làm việc',
  message: 'Lời nhắn hiển thị trong bảng liên hệ',
};

export const PLACEHOLDERS: Readonly<Record<ContactField, string>> = {
  displayName: 'Ví dụ: Phòng Chăm sóc khách hàng SVN',
  phone: 'Ví dụ: 0901 234 567',
  email: 'ví dụ: hotro@svn.vn',
  zalo: 'Số Zalo hoặc đường dẫn zalo.me',
  website: 'https://svn.vn',
  workingHours: 'Ví dụ: Thứ hai đến thứ sáu, 8:00 - 17:30',
  message: 'Ví dụ: Liên hệ để nâng gói hoặc mua thêm dung lượng, người dùng.',
};

/** Các ô nhập thông tin liên hệ; `placeholders` cho phép hiện giá trị kế thừa mờ khi ô để trống. */
export function ContactFields({
  draft,
  errors,
  touched,
  placeholders = PLACEHOLDERS,
  onChange,
}: {
  draft: SupportContactDraft;
  errors: Partial<Record<ContactField, string>>;
  touched: boolean;
  placeholders?: Readonly<Record<ContactField, string>>;
  onChange: (field: ContactField, value: string) => void;
}) {
  const text = (field: ContactField, type: 'text' | 'email' | 'tel' | 'url' = 'text') => (
    <Field label={FIELD_LABELS[field]}>
      <input
        aria-invalid={touched && errors[field] ? true : undefined}
        className={`${INPUT_CLASS} aria-[invalid=true]:border-red-500`}
        maxLength={CONTACT_MAX_LENGTH[field] + 20}
        onChange={(event) => onChange(field, event.target.value)}
        placeholder={placeholders[field]}
        type={type}
        value={draft[field]}
      />
      {errors[field] && (touched || draft[field].trim() !== '') ? (
        <span className="text-xs font-medium text-red-700" role="alert">
          {errors[field]}
        </span>
      ) : null}
    </Field>
  );
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div className="md:col-span-2">{text('displayName')}</div>
      {text('phone', 'tel')}
      {text('email', 'email')}
      {text('zalo')}
      {text('website', 'url')}
      <div className="md:col-span-2">{text('workingHours')}</div>
      <Field className="md:col-span-2" label={FIELD_LABELS.message}>
        <Textarea
          className="min-h-20 border-slate-300 text-sm"
          maxLength={CONTACT_MAX_LENGTH.message + 20}
          onChange={(event) => onChange('message', event.target.value)}
          placeholder={placeholders.message}
          rows={3}
          value={draft.message}
        />
        {errors.message ? <span className="text-xs font-medium text-red-700">{errors.message}</span> : null}
      </Field>
    </div>
  );
}

/** Trang "Thông tin liên hệ": form bên trái, xem trước bảng tenant sẽ thấy bên phải. */
export function SupportContactForm() {
  const [saved, setSaved] = useState<PlatformSupportContact>();
  const [draft, setDraft] = useState<SupportContactDraft>(contactDraftFrom(null));
  const [loadError, setLoadError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [touched, setTouched] = useState(false);

  const load = useCallback(async () => {
    setLoadError(undefined);
    try {
      const contact = await fetchSupportContact();
      setSaved(contact);
      setDraft(contactDraftFrom(contact));
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : 'Không tải được thông tin liên hệ.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const initial = useMemo(() => contactDraftFrom(saved), [saved]);
  const dirty = !sameContactDraft(draft, initial);
  const errors = useMemo(() => validateContactDraft(draft), [draft]);
  const hasErrors = Object.keys(errors).length > 0;

  // Cảnh báo của trình duyệt khi rời trang lúc đang nhập dở.
  useEffect(() => {
    if (!dirty || saving) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, saving]);

  function set(field: ContactField, value: string) {
    setNotice(undefined);
    setDraft((current) => ({ ...current, [field]: value }));
  }

  async function save() {
    setTouched(true);
    if (hasErrors) return;
    setSaving(true);
    setError(undefined);
    try {
      const next = await saveSupportContact(contactDraftToRequest(draft));
      setSaved(next);
      setDraft(contactDraftFrom(next));
      setTouched(false);
      setNotice('Đã lưu thông tin liên hệ. Tenant sẽ thấy thông tin này khi bị chặn hoặc hết hạn dùng thử.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được thông tin liên hệ.');
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <Spinner label="Đang tải thông tin liên hệ..." />;
  if (loadError && !saved) {
    return (
      <div className="space-y-3">
        <ErrorNote message={loadError} />
        <Button onClick={() => { setLoading(true); void load(); }} variant="outline">
          <RefreshCw />
          Thử lại
        </Button>
      </div>
    );
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <form
        className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <NoticeNote message={notice} />
        <ErrorNote message={error} />
        <ContactFields draft={draft} errors={errors} onChange={set} touched={touched} />
        <div className="flex items-center justify-between gap-3 border-t border-slate-200 pt-4">
          <p className="text-xs text-slate-500">
            {saved?.updatedAt ? `Cập nhật lần cuối ${formatDay(saved.updatedAt)}.` : 'Chưa từng lưu.'}
          </p>
          <PrimaryButton busy={saving} disabled={!dirty} type="submit">
            Lưu thông tin liên hệ
          </PrimaryButton>
        </div>
      </form>

      <ContactPreview draft={draft} />
    </div>
  );
}

/** Bảng "Liên hệ quản trị" đúng như tenant sẽ thấy khi bị chặn hoặc hết hạn dùng thử. */
export function ContactPreview({ draft }: { draft: SupportContactDraft }) {
  const lines = contactPreviewLines(draft);
  const empty = lines.length === 0 && draft.displayName.trim() === '' && draft.message.trim() === '';
  return (
    <aside aria-label="Xem trước bảng liên hệ tenant" className="space-y-2">
      <p className="text-sm font-semibold text-slate-700">Xem trước: bảng tenant sẽ thấy</p>
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h3 className="flex items-center gap-2 text-lg font-bold text-slate-900">
          <Phone className="size-4 text-blue-600" />
          Liên hệ quản trị
        </h3>
        {empty ? (
          <p className="mt-3 text-sm text-slate-500">Chưa có thông tin. Nhập ở form bên cạnh để xem trước.</p>
        ) : (
          <div className="mt-3 space-y-3">
            {draft.displayName.trim() ? <p className="font-semibold text-slate-900">{draft.displayName.trim()}</p> : null}
            {draft.message.trim() ? <p className="text-sm leading-relaxed break-words text-slate-700">{draft.message.trim()}</p> : null}
            {lines.length > 0 ? (
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
                {lines.map((line) => (
                  <div className="contents" key={line.label}>
                    <dt className="text-slate-500">{line.label}</dt>
                    <dd className="font-medium break-words text-slate-900">{line.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </div>
        )}
        <p className="mt-4 flex items-center gap-1.5 border-t border-slate-100 pt-3 text-xs text-slate-500">
          <Mail className="size-3.5" />
          Hiện khi tenant hết hạn mức, tính năng bị tắt hoặc hết hạn dùng thử.
        </p>
      </div>
    </aside>
  );
}
