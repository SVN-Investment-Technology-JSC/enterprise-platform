'use client';

import {
  NEUTRAL_TONES,
  UI_THEME_FONTS,
  UI_THEME_GROUP_HINTS,
  UI_THEME_GROUP_LABELS,
  UI_THEME_ROLES,
  UI_THEME_TABS,
  UI_THEME_TOKENS,
  UI_THEME_TRANSFORMS,
  UI_THEME_WEIGHTS,
  type UiThemeGroup,
  type UiThemeOverrides,
  type UiThemeTab,
  type UiThemeToken,
} from '@enterprise-platform/contracts-identity';
import { applyTenantTheme, authFetch, ColorPicker, ensureFontCss, notifyTenantThemeChanged, SearchableSelect, TENANT_THEME_ENDPOINT, type TenantThemeCss } from '@enterprise-platform/shared-ui';
import { Info } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppearanceDemo } from './appearance-demos';

const TRANSFORM_LABELS: Readonly<Record<string, string>> = { none: 'Giữ nguyên', uppercase: 'IN HOA' };

function sameOverrides(a: UiThemeOverrides, b: UiThemeOverrides, keys?: ReadonlySet<string>): boolean {
  const all = keys ?? new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of all) if (a[key] !== b[key]) return false;
  return true;
}

/** Khoá các token của một tab (để biết tab nào có thay đổi chưa lưu). */
function tabKeys(tab: UiThemeTab): Set<string> {
  return new Set(UI_THEME_TOKENS.filter((token) => tab.groups.includes(token.group)).map((token) => token.key));
}

const BOX = 'h-9 rounded-md border border-slate-300 bg-white px-2 text-sm';

function TokenControl({ token, value, onChange, onFocus }: { token: UiThemeToken; value: string; onChange: (next: string) => void; onFocus?: () => void }) {
  if (token.kind === 'color') {
    return (
      <ColorPicker aria-label={token.label} value={value} onFocus={onFocus} onChange={onChange} />
    );
  }
  if (token.kind === 'px') {
    return (
      <div className="flex items-center gap-1.5">
        <input type="number" aria-label={token.label} min={token.min} max={token.max} value={value} onFocus={onFocus} onChange={(event) => onChange(event.target.value)} className={`${BOX} w-20`} />
        <span className="text-sm text-slate-500">px</span>
      </div>
    );
  }
  const options =
    token.kind === 'tone'
      ? Object.entries(NEUTRAL_TONES).map(([id, tone]) => ({ value: id, label: tone.label }))
      : token.kind === 'font'
        ? UI_THEME_FONTS.map((font) => ({ value: font.id, label: `${font.label}${font.group === 'Mặc định' ? '' : ` · ${font.group}`}` }))
        : token.kind === 'weight'
          ? UI_THEME_WEIGHTS.map((weight) => ({ value: weight, label: weight }))
          : UI_THEME_TRANSFORMS.map((transform) => ({ value: transform, label: TRANSFORM_LABELS[transform] ?? transform }));
  return (
    <div className="min-w-44" aria-label={token.label}>
      <SearchableSelect options={options} value={value} clearable={false} hideDropdownSearch searchInDropdown height={36} onChange={onChange} />
    </div>
  );
}

/** Biểu tượng "i": rê chuột hoặc focus để xem mục này áp dụng cho chỗ nào (không chiếm chỗ trên trang). */
function InfoTip({ text }: { text: string }) {
  return (
    <span title={text} tabIndex={0} role="img" aria-label={text} className="inline-flex cursor-help text-slate-400 hover:text-slate-600 focus:text-slate-600">
      <Info size={14} aria-hidden />
    </span>
  );
}

function ResetButton({ changed, onReset }: { changed: boolean; onReset: () => void }) {
  return (
    <button type="button" className="text-xs text-blue-700 disabled:text-slate-300" disabled={!changed} onClick={onReset} title="Bỏ thay đổi của mục này, về mặc định">
      Mặc định
    </button>
  );
}

export function AppearanceEditor() {
  const [saved, setSaved] = useState<UiThemeOverrides>({});
  const [draft, setDraft] = useState<UiThemeOverrides>({});
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<UiThemeTab['id']>('colors');
  const [activeRole, setActiveRole] = useState<string | null>(null);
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

  // Xem trước font đang chọn: nạp CSS của font đó (font hệ thống không cần).
  useEffect(() => {
    const css = UI_THEME_FONTS.find((font) => font.id === draft['fontFamily'])?.css;
    if (css) ensureFontCss(css);
  }, [draft]);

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
  const tabs = useMemo(() => UI_THEME_TABS.map((entry) => ({ ...entry, dirty: loaded && !sameOverrides(saved, draft, tabKeys(entry)) })), [saved, draft, loaded]);
  const current = UI_THEME_TABS.find((entry) => entry.id === tab) ?? (UI_THEME_TABS[0] as UiThemeTab);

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

  const row = (token: UiThemeToken) => {
    const changed = draft[token.key] !== undefined;
    return (
      <div key={token.key} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
        <div className="flex min-w-40 flex-1 items-center gap-1.5 text-sm font-medium text-slate-900">
          {token.label}
          {token.usedFor || token.hint ? <InfoTip text={[token.usedFor, token.hint].filter(Boolean).join('. ')} /> : null}
        </div>
        <TokenControl token={token} value={draft[token.key] ?? token.default} onChange={(next) => set(token.key, next)} />
        <ResetButton changed={changed} onReset={() => set(token.key, null)} />
      </div>
    );
  };

  /** Tab Vai trò chữ: mỗi vai trò một dòng gồm cỡ chữ và độ đậm; đang chỉnh vai trò nào thì demo làm nổi bật vai trò đó. */
  const roleRows = (area: 'menu' | undefined) => UI_THEME_ROLES.filter((role) => role.area === area).map((role) => {
    const size = UI_THEME_TOKENS.find((token) => token.key === `role_${role.id}_size`) as UiThemeToken;
    const weight = UI_THEME_TOKENS.find((token) => token.key === `role_${role.id}_weight`) as UiThemeToken;
    const changed = draft[size.key] !== undefined || draft[weight.key] !== undefined;
    return (
      <div
        key={role.id}
        className="flex flex-wrap items-center gap-3 px-4 py-2.5"
        onMouseEnter={() => setActiveRole(role.id)}
        onFocusCapture={() => setActiveRole(role.id)}
      >
        <div className="flex min-w-40 flex-1 items-center gap-1.5 text-sm font-medium text-slate-900">
          {role.label}
          <InfoTip text={role.usedFor} />
        </div>
        <TokenControl token={size} value={draft[size.key] ?? size.default} onChange={(next) => set(size.key, next)} />
        <TokenControl token={weight} value={draft[weight.key] ?? weight.default} onChange={(next) => set(weight.key, next)} />
        <ResetButton
          changed={changed}
          onReset={() => {
            set(size.key, null);
            set(weight.key, null);
          }}
        />
      </div>
    );
  });

  const sections = current.groups.map((group: UiThemeGroup) => (
    <section key={group} aria-label={UI_THEME_GROUP_LABELS[group]} className="rounded-xl border border-slate-200 bg-white">
      <div className="border-b border-slate-200 px-4 py-2.5">
        <h2 className="text-sm font-semibold text-slate-900">{UI_THEME_GROUP_LABELS[group]}</h2>
        <p className="text-xs text-slate-500">{UI_THEME_GROUP_HINTS[group]}</p>
      </div>
      <div className="divide-y divide-slate-100">{group === 'role' ? roleRows(undefined) : group === 'menu' ? roleRows('menu') : UI_THEME_TOKENS.filter((token) => token.group === group).map(row)}</div>
    </section>
  ));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200">
        <div role="tablist" aria-label="Nhóm cấu hình giao diện" className="flex flex-wrap gap-1">
          {tabs.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={entry.id === tab}
              onClick={() => setTab(entry.id)}
              className={`relative -mb-px border-b-2 px-3 py-2 text-sm font-medium ${entry.id === tab ? 'border-slate-900 text-slate-900' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
            >
              {entry.label}
              {entry.dirty ? <span aria-label="Có thay đổi chưa lưu" title="Có thay đổi chưa lưu" className="ml-1.5 inline-block size-2 rounded-full bg-amber-500 align-middle" /> : null}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 pb-2">
          {message ? (
            <span role={message.kind === 'error' ? 'alert' : 'status'} className={message.kind === 'error' ? 'text-sm text-red-700' : 'text-sm text-emerald-700'}>
              {message.text}
            </span>
          ) : null}
          <button
            type="button"
            disabled={!dirty || busy}
            onClick={() => void persist(draft, 'Đã lưu. Người dùng khác thấy sau khi tải lại trang.')}
            className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-40"
          >
            {busy ? 'Đang lưu…' : 'Lưu giao diện'}
          </button>
          <button type="button" disabled={!dirty || busy} onClick={() => setDraft(saved)} className="rounded-md border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-40">
            Huỷ thay đổi
          </button>
          <button
            type="button"
            disabled={busy || Object.keys(saved).length === 0}
            onClick={() => void persist({}, 'Đã đặt lại toàn bộ giao diện về mặc định.')}
            className="rounded-md border border-red-200 px-3 py-1.5 text-sm text-red-700 disabled:opacity-40"
          >
            Đặt lại mặc định
          </button>
        </div>
      </div>

      <div role="tabpanel" aria-label={current.label} className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,440px)]">
        <div className="order-2 space-y-4 lg:order-1">{sections}</div>
        <aside className="order-1 lg:sticky lg:top-4 lg:order-2 lg:self-start">
          <AppearanceDemo tab={current.id} overrides={draft} activeRole={activeRole} />
        </aside>
      </div>
    </div>
  );
}
