'use client';

import {
  LOGIN_THEME_ADMIN_ENDPOINT,
  LOGIN_THEME_GROUP_LABELS,
  LOGIN_THEME_PRESETS,
  LOGIN_THEME_TOKENS,
  loginPresetOverrides,
  loginThemeContrastIssues,
  resolveLoginTheme,
  type LoginThemeGroup,
  type LoginThemeOverrides,
  type LoginThemeToken,
} from '@enterprise-platform/contracts-identity';
import { authFetch, ColorPicker, Popconfirm } from '@enterprise-platform/shared-ui';
import { Info, Monitor, RotateCcw, Smartphone } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { LoginForm } from '../../_components/login-form';

const BOX = 'h-9 rounded-md border border-slate-300 bg-white px-2 text-sm';
const GROUPS: readonly LoginThemeGroup[] = ['color', 'text', 'show'];
const VIEWS = {
  desktop: { label: 'Máy tính', width: 1280, height: 720, icon: Monitor },
  phone: { label: 'Điện thoại', width: 390, height: 780, icon: Smartphone },
} as const;
type ViewId = keyof typeof VIEWS;

/** Giá trị mặc định đã đổi hay chưa (khác bản đã lưu). */
function same(a: LoginThemeOverrides, b: LoginThemeOverrides): boolean {
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) if (a[key] !== b[key]) return false;
  return true;
}

function TokenControl({ token, value, onChange }: { token: LoginThemeToken; value: string; onChange: (next: string) => void }) {
  if (token.kind === 'color') return <ColorPicker aria-label={token.label} value={value} onChange={onChange} />;
  if (token.kind === 'px') {
    return (
      <div className="flex items-center gap-1.5">
        <input type="number" aria-label={token.label} min={token.min} max={token.max} value={value} onChange={(event) => onChange(event.target.value)} className={`${BOX} w-20`} />
        <span className="text-sm text-slate-500">px</span>
      </div>
    );
  }
  if (token.kind === 'toggle') {
    return (
      <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" aria-label={token.label} checked={value === '1'} onChange={(event) => onChange(event.target.checked ? '1' : '0')} className="size-4" />
        {value === '1' ? 'Hiện' : 'Ẩn'}
      </label>
    );
  }
  return <input type="text" aria-label={token.label} maxLength={token.maxLength} value={value} onChange={(event) => onChange(event.target.value)} className={`${BOX} w-full min-w-48 max-w-md flex-1`} />;
}

/** Khung xem trước: vẽ trang đăng nhập thật ở cỡ máy tính hoặc điện thoại rồi thu nhỏ vừa bề rộng khung. */
function Preview({ overrides, view }: { overrides: LoginThemeOverrides; view: ViewId }) {
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const spec = VIEWS[view];
  useLayoutEffect(() => {
    const node = frame.current;
    if (!node) return;
    setWidth(node.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const theme = useMemo(() => resolveLoginTheme(overrides), [overrides]);
  const scale = width > 0 ? Math.min(1, width / spec.width) : 1;
  return (
    <div ref={frame} className="w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-100" style={{ height: spec.height * scale }}>
      <div style={{ width: spec.width, height: spec.height, transform: `scale(${scale})`, transformOrigin: 'top left', margin: view === 'phone' && width > spec.width ? '0 auto' : undefined }}>
        <LoginForm portal="tenant" theme={theme} previewHeight={spec.height} />
      </div>
    </div>
  );
}

export function LoginThemeEditor() {
  const [saved, setSaved] = useState<LoginThemeOverrides>({});
  const [draft, setDraft] = useState<LoginThemeOverrides>({});
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<ViewId>('desktop');
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    authFetch(LOGIN_THEME_ADMIN_ENDPOINT, { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Không tải được giao diện đăng nhập hiện tại.');
        const body = (await response.json().catch(() => undefined)) as { overrides?: LoginThemeOverrides } | undefined;
        if (!body || typeof body.overrides !== 'object' || body.overrides === null) {
          throw new Error('Máy chủ trả dữ liệu giao diện đăng nhập không đúng định dạng.');
        }
        if (!alive) return;
        setSaved(body.overrides);
        setDraft(body.overrides);
        setMessage(null);
        setLoaded(true);
      })
      .catch((error: unknown) => alive && setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Không tải được giao diện đăng nhập.' }));
    return () => {
      alive = false;
    };
  }, [reloadKey]);

  const set = useCallback((key: string, value: string | null) => {
    setMessage(null);
    setDraft((current) => {
      const next = { ...current };
      if (value === null) delete next[key];
      else next[key] = value;
      return next;
    });
  }, []);

  const applyPreset = (base: string) => {
    setMessage(null);
    setDraft((current) => ({ ...current, ...loginPresetOverrides(base) }));
  };

  const issues = useMemo(() => loginThemeContrastIssues(draft), [draft]);
  const dirty = loaded && !same(saved, draft);

  const persist = async (overrides: LoginThemeOverrides, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const response = await authFetch(LOGIN_THEME_ADMIN_ENDPOINT, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ overrides }),
      });
      const body = (await response.json().catch(() => ({}))) as { overrides?: LoginThemeOverrides; message?: string };
      if (!response.ok || !body.overrides) throw new Error(body.message ?? 'Không lưu được giao diện đăng nhập.');
      setSaved(body.overrides);
      setDraft(body.overrides);
      setMessage({ kind: 'ok', text: done });
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Không lưu được giao diện đăng nhập.' });
    } finally {
      setBusy(false);
    }
  };

  if (!loaded) {
    return (
      <div className="space-y-3 p-6">
        <p className="text-sm text-slate-500" role={message ? 'alert' : undefined}>{message?.text ?? 'Đang tải…'}</p>
        {message ? (
          <button className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50" onClick={() => { setMessage(null); setReloadKey((key) => key + 1); }} type="button">
            Thử lại
          </button>
        ) : null}
      </div>
    );
  }

  const row = (token: LoginThemeToken) => {
    const changed = draft[token.key] !== undefined;
    return (
      <div key={token.key} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
        <div className="flex min-w-44 flex-1 items-center gap-1.5 text-sm font-medium text-slate-900">
          {token.label}
          {token.usedFor ? (
            <span title={token.usedFor} tabIndex={0} role="img" aria-label={token.usedFor} className="inline-flex cursor-help text-slate-400 hover:text-slate-600 focus:text-slate-600">
              <Info size={14} aria-hidden />
            </span>
          ) : null}
        </div>
        <TokenControl
          token={token}
          value={draft[token.key] ?? token.default}
          // Chữ có mặc định trống (Dòng cuối thẻ): xoá hết chữ là về mặc định (không hiện), không lưu chuỗi rỗng.
          onChange={(next) => set(token.key, next === '' && token.default === '' ? null : next)}
        />
        <button type="button" className="text-xs text-blue-700 disabled:text-slate-300" disabled={!changed} onClick={() => set(token.key, null)} title="Bỏ thay đổi của mục này, về mặc định">
          Mặc định
        </button>
      </div>
    );
  };

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4 md:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Giao diện đăng nhập</h1>
          <p className="text-sm text-slate-600">Một giao diện chung cho trang đăng nhập của mọi doanh nghiệp (/login) và cổng quản trị nền tảng (/login/admin). Logo lấy từ vị trí "Logo chính hệ thống" ở Vị trí sử dụng.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {message ? (
            <span role={message.kind === 'error' ? 'alert' : 'status'} className={message.kind === 'error' ? 'text-sm text-red-700' : 'text-sm text-emerald-700'}>
              {message.text}
            </span>
          ) : null}
          <button
            type="button"
            disabled={!dirty || busy || issues.length > 0}
            onClick={() => void persist(draft, 'Đã lưu. Trang đăng nhập dùng giao diện mới trong vài chục giây.')}
            className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-40"
          >
            {busy ? 'Đang lưu…' : 'Lưu giao diện'}
          </button>
          <button type="button" disabled={!dirty || busy} onClick={() => setDraft(saved)} className="rounded-md border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-40">
            Huỷ thay đổi
          </button>
          <Popconfirm
            title="Khôi phục mặc định?"
            description="Trang đăng nhập trở về giao diện mặc định của hệ thống."
            okText="Khôi phục"
            cancelText="Huỷ"
            okType="warning"
            placement="bottom-end"
            onConfirm={() => void persist({}, 'Đã khôi phục giao diện đăng nhập mặc định.')}
          >
            <button type="button" disabled={busy || Object.keys(saved).length === 0} className="inline-flex items-center gap-1.5 rounded-md border border-red-200 px-3 py-1.5 text-sm text-red-700 disabled:opacity-40">
              <RotateCcw size={14} aria-hidden />
              Khôi phục mặc định
            </button>
          </Popconfirm>
        </div>
      </header>

      {issues.length > 0 ? (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800">
          Chữ chưa đủ rõ nên chưa lưu được:
          <ul className="mt-1 list-disc pl-5">
            {issues.map((issue) => (
              <li key={issue.label}>
                {issue.label}: {issue.ratio}:1 (cần tối thiểu {issue.min}:1)
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <section aria-label="Xem trước" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Xem trước</h2>
          <div role="group" aria-label="Kích thước xem trước" className="flex gap-1">
            {(Object.keys(VIEWS) as ViewId[]).map((id) => {
              const Icon = VIEWS[id].icon;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={view === id}
                  onClick={() => setView(id)}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm ${view === id ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-300 text-slate-700 hover:bg-slate-50'}`}
                >
                  <Icon size={14} aria-hidden />
                  {VIEWS[id].label}
                </button>
              );
            })}
          </div>
        </div>
        <Preview overrides={draft} view={view} />
      </section>

      <section aria-label="Bảng màu mẫu" className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-sm font-semibold text-slate-900">Bảng màu mẫu</h2>
          <p className="text-xs text-slate-500">Chọn nhanh một tông; nền, đường sóng, nút và icon đổi theo, chữ và nền thẻ giữ nguyên. Sau đó vẫn chỉnh tay từng màu được.</p>
        </div>
        <div className="flex flex-wrap gap-2 px-4 py-3">
          {LOGIN_THEME_PRESETS.map((preset) => (
            <button key={preset.id} type="button" onClick={() => applyPreset(preset.base)} className="inline-flex items-center gap-2 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-800 hover:bg-slate-50">
              <span aria-hidden className="size-4 rounded-full border border-slate-200" style={{ backgroundColor: preset.base }} />
              {preset.label}
            </button>
          ))}
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        {GROUPS.map((group) => (
          <section key={group} aria-label={LOGIN_THEME_GROUP_LABELS[group]} className={`rounded-xl border border-slate-200 bg-white ${group === 'text' ? 'lg:row-span-2' : ''}`}>
            <div className="border-b border-slate-200 px-4 py-2.5">
              <h2 className="text-sm font-semibold text-slate-900">{LOGIN_THEME_GROUP_LABELS[group]}</h2>
            </div>
            <div className="divide-y divide-slate-100">{LOGIN_THEME_TOKENS.filter((token) => token.group === group).map(row)}</div>
          </section>
        ))}
      </div>
    </div>
  );
}
