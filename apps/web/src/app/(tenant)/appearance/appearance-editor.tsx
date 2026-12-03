'use client';

import {
  UI_THEME_FONTS,
  UI_THEME_GROUP_LABELS,
  UI_THEME_TOKENS,
  UI_THEME_TRANSFORMS,
  UI_THEME_WEIGHTS,
  uiThemeCss,
  type UiThemeGroup,
  type UiThemeOverrides,
  type UiThemeToken,
} from '@enterprise-platform/contracts-identity';
import { applyTenantTheme, authFetch, notifyTenantThemeChanged, TENANT_THEME_ENDPOINT, type TenantThemeCss } from '@enterprise-platform/shared-ui';
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';

const GROUPS: readonly UiThemeGroup[] = ['font', 'color', 'table'];
const TRANSFORM_LABELS: Readonly<Record<string, string>> = { none: 'Giữ nguyên', uppercase: 'IN HOA' };

function sameOverrides(a: UiThemeOverrides, b: UiThemeOverrides): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) if (a[key] !== b[key]) return false;
  return true;
}

function TokenControl({ token, value, onChange }: { token: UiThemeToken; value: string; onChange: (next: string) => void }) {
  const base = 'h-9 rounded-md border border-slate-300 bg-white px-2 text-sm';
  if (token.kind === 'color') {
    return (
      <div className="flex items-center gap-2">
        <input type="color" aria-label={token.label} value={value} onChange={(event) => onChange(event.target.value)} className="h-9 w-12 cursor-pointer rounded-md border border-slate-300 bg-white p-1" />
        <input aria-label={`${token.label} (mã màu)`} value={value} maxLength={7} onChange={(event) => onChange(event.target.value)} className={`${base} w-24 font-mono`} />
      </div>
    );
  }
  if (token.kind === 'px') {
    return (
      <div className="flex items-center gap-2">
        <input
          type="number"
          aria-label={token.label}
          min={token.min}
          max={token.max}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className={`${base} w-20`}
        />
        <span className="text-sm text-slate-500">px</span>
      </div>
    );
  }
  const options =
    token.kind === 'font'
      ? UI_THEME_FONTS.map((font) => ({ value: font.id, label: font.label }))
      : token.kind === 'weight'
        ? UI_THEME_WEIGHTS.map((weight) => ({ value: weight, label: weight }))
        : UI_THEME_TRANSFORMS.map((transform) => ({ value: transform, label: TRANSFORM_LABELS[transform] ?? transform }));
  return (
    <select aria-label={token.label} value={value} onChange={(event) => onChange(event.target.value)} className={`${base} min-w-44`}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

/** Xem trước: các biến CSS chỉ đặt trên khung này nên giao diện thật không đổi cho tới khi bấm Lưu. */
function Preview({ overrides }: { overrides: UiThemeOverrides }) {
  const { vars } = useMemo(() => uiThemeCss(overrides), [overrides]);
  const color = (key: string, fallback: string) => overrides[key] ?? fallback;
  const style = { ...vars, fontFamily: 'var(--font-sans, inherit)' } as CSSProperties;
  return (
    <div
      aria-label="Xem trước giao diện"
      className="rounded-xl border p-4"
      style={{ ...style, background: color('surface', '#ffffff'), color: color('text', '#18181b'), borderColor: color('borderStrong', '#e5e7eb') }}
    >
      <h2 style={{ fontSize: 'var(--fs-heading, 20px)', fontWeight: 700, margin: 0 }}>Tiêu đề trang</h2>
      <p style={{ fontSize: 'var(--fs-body, 14px)', color: color('textSub', '#4b5563'), margin: '4px 0 12px' }}>
        Nội dung chính của trang, <a style={{ color: color('link', '#1d4ed8') }}>một liên kết</a> và <span style={{ color: color('textMuted', '#6b7280') }}>chữ mờ</span>.
      </p>
      <button
        type="button"
        style={{ background: color('accent', '#ffc90a'), color: '#18181b', border: 0, borderRadius: 8, padding: '6px 14px', fontSize: 'var(--fs-small, 13px)', fontWeight: 600 }}
      >
        Nút chính
      </button>
      <table style={{ width: '100%', marginTop: 12, borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            <th style={{ textAlign: 'left', padding: '0 10px', height: 'var(--ep-th-height, 40px)' }}>Mã</th>
            <th style={{ textAlign: 'left', padding: '0 10px' }}>Tên công việc</th>
            <th style={{ textAlign: 'left', padding: '0 10px' }}>Trạng thái</th>
          </tr>
        </thead>
        <tbody>
          {[
            ['CV001', 'Kiểm định định kỳ', 'Đang xử lý'],
            ['CV002', 'Thanh toán vé máy bay', 'Hoàn thành'],
          ].map((row) => (
            <tr key={row[0]}>
              {row.map((cell) => (
                <td key={cell} style={{ padding: '0 10px', height: 'var(--ep-row-height, 44px)', borderTop: '1px solid var(--ep-table-border, #eef0f3)' }}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AppearanceEditor() {
  const [saved, setSaved] = useState<UiThemeOverrides>({});
  const [draft, setDraft] = useState<UiThemeOverrides>({});
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    authFetch(TENANT_THEME_ENDPOINT, { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Không tải được giao diện hiện tại.');
        const body = (await response.json()) as { overrides: UiThemeOverrides };
        if (!alive) return;
        setSaved(body.overrides);
        setDraft(body.overrides);
        setLoaded(true);
      })
      .catch((error: unknown) => alive && setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Không tải được giao diện.' }));
    return () => {
      alive = false;
    };
  }, []);

  const set = useCallback((key: string, value: string | null) => {
    setMessage(null);
    setDraft((current) => {
      const next = { ...current };
      if (value === null) delete next[key];
      else next[key] = value;
      return next;
    });
  }, []);

  const dirty = loaded && !sameOverrides(saved, draft);

  const persist = async (overrides: UiThemeOverrides, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const response = await authFetch(TENANT_THEME_ENDPOINT, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ overrides }),
      });
      const body = (await response.json().catch(() => ({}))) as { overrides?: UiThemeOverrides; css?: TenantThemeCss; message?: string };
      if (!response.ok || !body.overrides) throw new Error(body.message ?? 'Không lưu được giao diện.');
      setSaved(body.overrides);
      setDraft(body.overrides);
      applyTenantTheme(body.css);
      notifyTenantThemeChanged();
      setMessage({ kind: 'ok', text: done });
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Không lưu được giao diện.' });
    } finally {
      setBusy(false);
    }
  };

  if (!loaded) return <p className="text-sm text-slate-500" role={message ? 'alert' : undefined}>{message?.text ?? 'Đang tải…'}</p>;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_420px]">
      <div className="space-y-6">
        {GROUPS.map((group) => (
          <section key={group} className="rounded-xl border border-slate-200 bg-white">
            <h2 className="border-b border-slate-200 px-4 py-3 text-base font-semibold text-slate-900">{UI_THEME_GROUP_LABELS[group]}</h2>
            <div className="divide-y divide-slate-100">
              {UI_THEME_TOKENS.filter((token) => token.group === group).map((token) => {
                const changed = draft[token.key] !== undefined;
                return (
                  <div key={token.key} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <div className="min-w-48 flex-1">
                      <div className="text-sm font-medium text-slate-900">{token.label}</div>
                      {token.hint ? <div className="text-xs text-slate-500">{token.hint}</div> : null}
                    </div>
                    <TokenControl token={token} value={draft[token.key] ?? token.default} onChange={(next) => set(token.key, next)} />
                    <button
                      type="button"
                      className="text-xs text-blue-700 disabled:text-slate-300"
                      disabled={!changed}
                      onClick={() => set(token.key, null)}
                      title="Bỏ thay đổi của mục này, về mặc định"
                    >
                      Mặc định
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>

      <aside className="space-y-4 lg:sticky lg:top-4 lg:self-start">
        <Preview overrides={draft} />
        {message ? (
          <p role={message.kind === 'error' ? 'alert' : 'status'} className={message.kind === 'error' ? 'text-sm text-red-700' : 'text-sm text-emerald-700'}>
            {message.text}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!dirty || busy}
            onClick={() => void persist(draft, 'Đã lưu. Giao diện mới áp dụng cho mọi phân hệ; người dùng khác thấy sau khi tải lại trang.')}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
          >
            {busy ? 'Đang lưu…' : 'Lưu giao diện'}
          </button>
          <button type="button" disabled={!dirty || busy} onClick={() => setDraft(saved)} className="rounded-md border border-slate-300 px-4 py-2 text-sm disabled:opacity-40">
            Huỷ thay đổi
          </button>
          <button
            type="button"
            disabled={busy || Object.keys(saved).length === 0}
            onClick={() => void persist({}, 'Đã đặt lại toàn bộ giao diện về mặc định.')}
            className="rounded-md border border-red-200 px-4 py-2 text-sm text-red-700 disabled:opacity-40"
          >
            Đặt lại mặc định
          </button>
        </div>
      </aside>
    </div>
  );
}
