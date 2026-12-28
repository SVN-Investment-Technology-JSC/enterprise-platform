'use client';

import { CONNECT_TERMS_BODY_MAX, CONNECT_TERMS_TITLE_MAX, type ConnectAccountTermsAdmin, type SaveConnectAccountTermsBody } from '@enterprise-platform/contracts-connect';
import { authFetch } from '@enterprise-platform/shared-ui';
import { Save } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { errorMessageOf } from '../limits/limits-api';
import { ErrorNote, Field, INPUT_CLASS, NoticeNote, PrimaryButton, Spinner } from '../limits/limits-controls';

const TERMS_URL = '/api/platform/v1/connect-admin/terms';

async function call<T>(init: RequestInit | undefined, fallback: string): Promise<T> {
  let response: Response;
  try {
    response = await authFetch(TERMS_URL, { ...init, cache: 'no-store', headers: init?.body ? { 'content-type': 'application/json' } : undefined });
  } catch {
    throw new Error('Mất kết nối tới máy chủ. Kiểm tra mạng rồi thử lại.');
  }
  const payload: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(errorMessageOf(payload, fallback));
  return payload as T;
}

/**
 * "Thoả thuận ứng dụng" của khách ERP Connect (tài khoản khách dùng chung): khách đăng ký hoặc tạo tài khoản phải đồng ý đúng phiên bản hiện hành. Sửa nội dung
 * thì phiên bản tự tăng (theo ngày); khách đã đồng ý bản cũ phải đồng ý lại ở lần đăng nhập sau (màn "Thoả thuận" chặn trước khi vào). Chưa sửa lần nào: nội dung mặc định.
 */
export function ConnectTerms() {
  const [terms, setTerms] = useState<ConnectAccountTermsAdmin>();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [loadError, setLoadError] = useState<string>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoadError(undefined);
    try {
      const value = await call<ConnectAccountTermsAdmin>(undefined, 'Không tải được thoả thuận ứng dụng.');
      setTerms(value);
      setTitle(value.title);
      setBody(value.body);
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : 'Không tải được thoả thuận ứng dụng.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const payload: SaveConnectAccountTermsBody = { title, body };
      const value = await call<ConnectAccountTermsAdmin>({ method: 'PUT', body: JSON.stringify(payload) }, 'Không lưu được thoả thuận ứng dụng.');
      setTerms(value);
      setNotice(`Đã lưu thoả thuận, phiên bản ${value.version}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được thoả thuận ứng dụng.');
    } finally {
      setBusy(false);
    }
  };

  if (loadError) return <ErrorNote message={loadError} />;
  if (!terms) return <Spinner label="Đang tải thoả thuận ứng dụng..." />;
  const changed = title.trim() !== terms.title || body.trim() !== terms.body;
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5" aria-labelledby="connect-terms-title">
      <h2 id="connect-terms-title" className="m-0 mb-1 text-base font-bold text-slate-900">Thoả thuận ứng dụng của khách</h2>
      <p className="m-0 mb-3 text-sm text-slate-500">
        Phiên bản {terms.version}
        {terms.isDefault ? ' (nội dung mặc định)' : terms.updatedAt ? ` · cập nhật ${new Date(terms.updatedAt).toLocaleString('vi-VN')}` : ''}. Sửa nội dung thì mọi khách phải đồng ý lại ở lần đăng nhập sau.
      </p>
      <form className="grid gap-3" onSubmit={(event) => void save(event)}>
        <Field label="Tiêu đề">
          <input aria-label="Tiêu đề thoả thuận" className={INPUT_CLASS} maxLength={CONNECT_TERMS_TITLE_MAX} onChange={(e) => setTitle(e.target.value)} value={title} />
        </Field>
        <Field label="Nội dung" hint="Văn bản thường; xuống dòng được giữ nguyên.">
          <textarea
            aria-label="Nội dung thoả thuận"
            className={`${INPUT_CLASS} h-auto min-h-[16rem] py-2 leading-relaxed`}
            maxLength={CONNECT_TERMS_BODY_MAX}
            onChange={(e) => setBody(e.target.value)}
            value={body}
          />
        </Field>
        <ErrorNote message={error} />
        <NoticeNote message={notice} />
        <div>
          <PrimaryButton busy={busy} disabled={!changed || !title.trim() || !body.trim()} type="submit">
            <Save />
            Lưu thoả thuận
          </PrimaryButton>
        </div>
      </form>
    </section>
  );
}
