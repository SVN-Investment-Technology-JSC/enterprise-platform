'use client';

import {
  ASSISTANT_DEFAULT_NAME,
  ASSISTANT_NAME_MAX_LENGTH,
  sanitizeAssistantName,
  type AssistantIdentity,
} from '@enterprise-platform/contracts-identity';
import { prepareAvatarImage } from '@enterprise-platform/feature-chat';
import { AppIcon, AssistantAvatar, authFetch, notifyAssistantIdentityChanged } from '@enterprise-platform/shared-ui';
import { Sparkles } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';

async function readError(response: Response, fallback: string): Promise<string> {
  const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
  return typeof body?.message === 'string' && body.message.trim() ? body.message : fallback;
}

/**
 * Tên + ảnh đại diện của Trợ lý AI cho một công ty: ô tên, ảnh tải lên, xem trước nhỏ. Quản trị công ty dùng ở Giao diện
 * (`endpoint` = API của tenant), super admin dùng ở trang tenant (`endpoint` = API theo `tenantId`, `notify` tắt).
 */
export function AssistantIdentityEditor({ endpoint, notify = true }: { endpoint: string; notify?: boolean }) {
  const [identity, setIdentity] = useState<AssistantIdentity | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    authFetch(endpoint, { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(await readError(response, 'Không tải được cấu hình Trợ lý AI.'));
        return (await response.json()) as AssistantIdentity;
      })
      .then((value) => {
        if (!alive) return;
        setIdentity(value);
        setName(value.customName ? value.name : '');
      })
      .catch((reason: unknown) => alive && setError(reason instanceof Error ? reason.message : 'Không tải được cấu hình Trợ lý AI.'));
    return () => {
      alive = false;
    };
  }, [endpoint]);

  async function run(work: () => Promise<Response>, fallback: string, keepName = false): Promise<void> {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const response = await work();
      if (!response.ok) throw new Error(await readError(response, fallback));
      const next = (await response.json()) as AssistantIdentity;
      setIdentity(next);
      if (!keepName) setName(next.customName ? next.name : '');
      setSaved(true);
      if (notify) notifyAssistantIdentityChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : fallback);
    } finally {
      setBusy(false);
    }
  }

  function saveName(event: FormEvent) {
    event.preventDefault();
    const { error: problem } = sanitizeAssistantName(name);
    if (problem) {
      setError(problem);
      return;
    }
    void run(
      () => authFetch(endpoint, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: name.trim() || null }) }),
      'Không lưu được tên.',
    );
  }

  async function upload(file: File | undefined) {
    if (!file) return;
    let image: Blob;
    try {
      image = await prepareAvatarImage(file);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Không đọc được ảnh.');
      return;
    }
    const form = new FormData();
    form.append('file', image, image.type === 'image/webp' ? 'assistant.webp' : 'assistant.jpg');
    await run(() => authFetch(`${endpoint}/avatar`, { method: 'PUT', body: form }), 'Không tải được ảnh.', true);
  }

  const previewName = sanitizeAssistantName(name).value ?? ASSISTANT_DEFAULT_NAME;
  const icon = (
    <span className="grid size-10 place-items-center rounded-full bg-slate-900 text-white">
      <AppIcon slot="header.assistant" fallback={Sparkles} className="size-5" />
    </span>
  );

  return (
    <form
      aria-label="Trợ lý AI"
      className="grid max-w-xl gap-4 rounded-xl border border-slate-200 bg-white p-4"
      onSubmit={saveName}
    >
      <div className="flex min-w-0 items-center gap-3 rounded-lg bg-slate-50 p-3" data-testid="assistant-preview">
        <AssistantAvatar src={identity?.avatarUrl ?? null} size={40} fallback={icon} />
        <b className="min-w-0 truncate text-base text-slate-900">{previewName}</b>
      </div>

      <label className="grid gap-1.5 text-sm font-medium text-slate-900">
        Tên trợ lý
        <input
          className="h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-base font-normal"
          disabled={!identity || busy}
          maxLength={ASSISTANT_NAME_MAX_LENGTH}
          onChange={(event) => {
            setName(event.target.value);
            setSaved(false);
          }}
          placeholder={ASSISTANT_DEFAULT_NAME}
          value={name}
        />
      </label>

      <div className="grid gap-1.5">
        <span className="text-sm font-medium text-slate-900">Ảnh đại diện</span>
        <div className="flex flex-wrap gap-2">
          <button
            className="h-9 rounded-md border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            disabled={!identity || busy}
            onClick={() => fileRef.current?.click()}
            type="button"
          >
            Tải ảnh
          </button>
          {identity?.avatarUrl ? (
            <button
              className="h-9 rounded-md border border-slate-300 bg-white px-3 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
              disabled={busy}
              onClick={() => void run(() => authFetch(`${endpoint}/avatar`, { method: 'DELETE' }), 'Không gỡ được ảnh.', true)}
              type="button"
            >
              Gỡ ảnh
            </button>
          ) : null}
          <input
            accept="image/png,image/jpeg,image/webp"
            aria-label="Chọn ảnh đại diện"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              void upload(file);
            }}
            ref={fileRef}
            type="file"
          />
        </div>
      </div>

      {error ? (
        <p className="m-0 text-sm text-red-700" role="alert">
          {error}
        </p>
      ) : null}

      <div className="flex items-center gap-3">
        <button
          className="h-9 rounded-md bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          disabled={!identity || busy}
          type="submit"
        >
          {busy ? 'Đang lưu…' : 'Lưu'}
        </button>
        {saved ? <span className="text-sm text-emerald-700">Đã lưu</span> : null}
      </div>
    </form>
  );
}
