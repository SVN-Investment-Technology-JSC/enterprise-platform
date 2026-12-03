'use client';

import {
  COLOR_STEPS,
  FAMILY_DEFAULT_BASE,
  NEUTRAL_TONES,
  UI_THEME_FONTS,
  UI_THEME_GROUP_HINTS,
  UI_THEME_GROUP_LABELS,
  UI_THEME_TOKENS,
  UI_THEME_TRANSFORMS,
  UI_THEME_WEIGHTS,
  colorRamp,
  uiThemeCss,
  type UiThemeGroup,
  type UiThemeOverrides,
  type UiThemeToken,
} from '@enterprise-platform/contracts-identity';
import { applyTenantTheme, authFetch, ensureFontCss, SearchableSelect, notifyTenantThemeChanged, TENANT_THEME_ENDPOINT, type TenantThemeCss } from '@enterprise-platform/shared-ui';
import { Download, LayoutDashboard, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';

const GROUPS: readonly UiThemeGroup[] = ['font', 'scale', 'role', 'icon', 'brand', 'color', 'table'];
const TRANSFORM_LABELS: Readonly<Record<string, string>> = { none: 'Giữ nguyên', uppercase: 'IN HOA' };

function sameOverrides(a: UiThemeOverrides, b: UiThemeOverrides): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) if (a[key] !== b[key]) return false;
  return true;
}

/** Dải 11 sắc độ sinh từ màu gốc: người quản trị thấy ngay mọi sắc độ (nền mờ, viền, chữ, hover) sẽ ra màu gì. */
function RampStrip({ base }: { base: string }) {
  const ramp = colorRamp(/^#[0-9a-f]{6}$/i.test(base) ? base : '#999999');
  return (
    <div className="flex h-5 w-full overflow-hidden rounded border border-slate-200" role="img" aria-label={`Sắc độ sinh từ ${base}`}>
      {COLOR_STEPS.map((step) => (
        <span key={step} title={`${step}: ${ramp[step]}`} style={{ background: ramp[step] }} className="flex-1" />
      ))}
    </div>
  );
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
    token.kind === 'tone'
      ? Object.entries(NEUTRAL_TONES).map(([id, tone]) => ({ value: id, label: tone.label }))
      : token.kind === 'font'
      ? UI_THEME_FONTS.map((font) => ({ value: font.id, label: `${font.label}${font.group === 'Mặc định' ? '' : ` · ${font.group}`}` }))
      : token.kind === 'weight'
        ? UI_THEME_WEIGHTS.map((weight) => ({ value: weight, label: weight }))
        : UI_THEME_TRANSFORMS.map((transform) => ({ value: transform, label: TRANSFORM_LABELS[transform] ?? transform }));
  return (
    <div className="min-w-52" aria-label={token.label}>
      <SearchableSelect options={options} value={value} clearable={false} hideDropdownSearch searchInDropdown height={36} onChange={onChange} />
    </div>
  );
}

/** Xem trước: các biến CSS chỉ đặt trên khung này nên giao diện thật không đổi cho tới khi bấm Lưu. */
function Preview({ overrides }: { overrides: UiThemeOverrides }) {
  const { vars } = useMemo(() => uiThemeCss(overrides), [overrides]);
  const color = (key: string, fallback: string) => overrides[key] ?? fallback;
  const family = (name: 'primary' | 'info' | 'success' | 'warning' | 'danger', step: number, fallback: string) => `var(--ept-${name}-${step}, ${fallback})`;
  const roleSize = (id: string, scale: string) => `var(--ept-role-${id}-size, var(${scale}))`;
  const roleWeight = (id: string, weight: number) => `var(--ept-role-${id}-weight, ${weight})`;
  const icon = (level: 'xs' | 'sm' | 'md' | 'lg' | 'xl', fallback: number) => ({ width: `var(--ept-icon-${level}, ${fallback}px)`, height: `var(--ept-icon-${level}, ${fallback}px)` });
  const primaryText = 'var(--ept-primary-contrast, #18181b)';
  const style = { ...vars, fontFamily: 'var(--font-sans, inherit)' } as CSSProperties;
  const chip = (name: 'info' | 'success' | 'warning' | 'danger', text: string, base: string) => (
    <span
      key={text}
      style={{
        background: family(name, 100, colorRamp(base)[100]),
        color: family(name, 700, colorRamp(base)[700]),
        border: `1px solid ${family(name, 200, colorRamp(base)[200])}`,
        borderRadius: 999,
        padding: '1px 8px',
        fontSize: roleSize('badge', '--fs-caption'),
        fontWeight: roleWeight('badge', 600),
      }}
    >
      {text}
    </span>
  );
  return (
    <div
      aria-label="Xem trước giao diện"
      className="rounded-xl border p-4"
      style={{ ...style, background: color('surface', '#ffffff'), color: color('text', '#18181b'), borderColor: color('borderStrong', '#e5e7eb') }}
    >
      <div style={{ fontSize: roleSize('nav-group', '--fs-caption'), fontWeight: roleWeight('nav-group', 700), textTransform: 'uppercase', color: color('textMuted', '#6b7280') }}>Tổng quan và ứng dụng</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '4px 0 10px', fontSize: roleSize('nav-item', '--fs-body'), fontWeight: roleWeight('nav-item', 500) }}>
        <LayoutDashboard style={icon('lg', 20)} aria-hidden />
        Bảng điều khiển
        <span style={{ marginLeft: 'auto', background: family('danger', 500, '#dc2626'), color: '#fff', borderRadius: 999, padding: '0 6px', fontSize: roleSize('badge', '--fs-caption'), fontWeight: roleWeight('badge', 600) }}>26</span>
      </div>
      <div style={{ fontSize: roleSize('breadcrumb', '--fs-body'), fontWeight: roleWeight('breadcrumb', 500), color: color('textMuted', '#6b7280') }}>Trang chủ › Quy trình</div>
      <h2 style={{ fontSize: roleSize('page-title', '--fs-heading'), fontWeight: roleWeight('page-title', 700), margin: '2px 0 0' }}>Tiêu đề trang</h2>
      <p style={{ fontSize: 'var(--fs-body, 14px)', color: color('textSub', '#4b5563'), margin: '2px 0 10px' }}>
        Nội dung chính, <a style={{ color: family('info', 700, '#1d4ed8') }}>một liên kết</a> và <span style={{ color: color('textMuted', '#6b7280') }}>chữ mờ</span>.
      </p>
      <div style={{ fontSize: roleSize('section-title', '--fs-title'), fontWeight: roleWeight('section-title', 600), marginBottom: 6 }}>Tiêu đề khối</div>
      <label style={{ display: 'block', fontSize: roleSize('label', '--fs-small'), fontWeight: roleWeight('label', 600), marginBottom: 2 }}>Nhãn ô nhập</label>
      <input readOnly value="Chữ trong ô nhập" style={{ width: '100%', boxSizing: 'border-box', padding: '4px 8px', border: `1px solid ${color('borderStrong', '#e5e7eb')}`, borderRadius: 6, fontSize: roleSize('input', '--fs-body'), fontWeight: roleWeight('input', 400) }} />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, margin: '10px 0' }}>
        <button
          type="button"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: family('primary', 500, '#ffc90a'), color: primaryText, border: 0, borderRadius: 8, padding: '6px 12px', fontSize: roleSize('button', '--fs-small'), fontWeight: roleWeight('button', 600) }}
        >
          <Plus style={icon('md', 16)} aria-hidden /> Giao việc
        </button>
        <button
          type="button"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'transparent', color: family('info', 700, '#1d4ed8'), border: `1px solid ${family('info', 300, '#93c5fd')}`, borderRadius: 8, padding: '6px 12px', fontSize: roleSize('button', '--fs-small'), fontWeight: roleWeight('button', 600) }}
        >
          <Download style={icon('md', 16)} aria-hidden /> Xuất Excel
        </button>
        <button
          type="button"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: family('danger', 500, '#dc2626'), color: '#fff', border: 0, borderRadius: 8, padding: '6px 12px', fontSize: roleSize('button', '--fs-small'), fontWeight: roleWeight('button', 600) }}
        >
          <Trash2 style={icon('sm', 14)} aria-hidden /> Xoá
        </button>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
        {chip('info', 'Thông tin', FAMILY_DEFAULT_BASE.info)}
        {chip('success', 'Hoàn thành', FAMILY_DEFAULT_BASE.success)}
        {chip('warning', 'Sắp hết hạn', FAMILY_DEFAULT_BASE.warning)}
        {chip('danger', 'Quá hạn', FAMILY_DEFAULT_BASE.danger)}
      </div>
      <div role="tablist" style={{ display: 'flex', gap: 12, borderBottom: `1px solid ${color('border', '#eef0f3')}`, fontSize: roleSize('tab', '--fs-small'), fontWeight: roleWeight('tab', 600) }}>
        <span style={{ borderBottom: `2px solid ${family('primary', 500, '#ffc90a')}`, padding: '4px 0' }}>Đang xử lý</span>
        <span style={{ color: color('textMuted', '#6b7280'), padding: '4px 0' }}>Hoàn thành</span>
      </div>
      <table style={{ width: '100%', marginTop: 8, borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            <th style={{ textAlign: 'left', padding: '0 10px', height: 'var(--ep-th-height, 36px)' }}>Mã</th>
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
                <td key={cell} style={{ padding: '0 10px', height: 'var(--ep-row-height, 40px)', borderTop: '1px solid var(--ep-table-border, #eef0f3)' }}>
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

  // Xem trước font đang chọn trong khung bên phải: nạp CSS của font đó (font hệ thống không cần).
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
            <div className="border-b border-slate-200 px-4 py-3">
              <h2 className="text-base font-semibold text-slate-900">{UI_THEME_GROUP_LABELS[group]}</h2>
              <p className="mt-0.5 text-xs text-slate-500">{UI_THEME_GROUP_HINTS[group]}</p>
            </div>
            <div className="divide-y divide-slate-100">
              {UI_THEME_TOKENS.filter((token) => token.group === group).map((token) => {
                const changed = draft[token.key] !== undefined;
                return (
                  <div key={token.key} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <div className="min-w-48 flex-1">
                      <div className="text-sm font-medium text-slate-900">{token.label}</div>
                      {token.usedFor ? (
                        <div className="text-xs text-slate-500">
                          <span className="font-medium text-slate-600">Áp dụng cho:</span> {token.usedFor}
                        </div>
                      ) : null}
                      {token.hint ? <div className="text-xs text-slate-500">{token.hint}</div> : null}
                      {token.group === 'brand' ? (
                        <div className="mt-1.5 max-w-sm">
                          <RampStrip base={draft[token.key] ?? token.default} />
                        </div>
                      ) : null}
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
