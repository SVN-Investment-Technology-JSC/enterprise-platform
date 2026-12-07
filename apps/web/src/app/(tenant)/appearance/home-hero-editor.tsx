'use client';

import {
  HOME_HERO_DEFAULTS,
  HOME_HERO_FIELD_LABELS,
  HOME_HERO_MIN_CONTRAST,
  HOME_HERO_PRESETS,
  HOME_HERO_SIZE_LIMITS,
  UI_THEME_FONTS,
  contrastRatio,
  homeHeroBackgroundStops,
  homeHeroContrastIssues,
  mergeHomeHero,
  type HomeHeroOverrides,
  type HomeHeroResponse,
  type HomeHeroSettings,
} from '@enterprise-platform/contracts-identity';
import { authFetch, ColorPicker, SearchableSelect } from '@enterprise-platform/shared-ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { HomeHeroBanner, HomeHeroButton, HomeHeroStrong } from '../dashboard/home-hero-banner';

export const HOME_HERO_ENDPOINT = '/api/platform/v1/home-hero';

const BOX = 'h-9 rounded-md border border-slate-300 bg-white px-2 text-sm';
const FONT_OPTIONS = UI_THEME_FONTS.map((font) => ({ value: font.id, label: `${font.label}${font.group === 'Mặc định' ? '' : ` · ${font.group}`}` }));

function sameOverrides(a: HomeHeroOverrides, b: HomeHeroOverrides): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof HomeHeroSettings>;
  for (const key of keys) if (a[key] !== b[key]) return false;
  return true;
}

function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(-2)
      .map((part) => part[0])
      .join('')
      .toUpperCase() || 'U'
  );
}

/** Dòng "độ tương phản": số đo và đạt hay chưa, để người dùng thấy ngay màu chữ nào khó đọc. */
function ContrastBadge({ color, background }: { color: string; background: readonly string[] }) {
  const ratio = Math.min(...background.map((stop) => contrastRatio(color, stop)));
  const ok = ratio >= HOME_HERO_MIN_CONTRAST;
  return (
    <span className={`text-xs font-medium ${ok ? 'text-emerald-700' : 'text-red-700'}`} data-testid="contrast-badge">
      {ratio.toFixed(1)}:1 {ok ? 'đạt' : `chưa đạt (cần ${HOME_HERO_MIN_CONTRAST}:1)`}
    </span>
  );
}

function Row({ label, children, hint }: { label: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-2.5">
      <div className="min-w-44 flex-1 text-sm font-medium text-slate-900">{label}</div>
      <div className="flex flex-wrap items-center gap-3">{children}</div>
      {hint}
    </div>
  );
}

function SizeSlider({ field, value, onChange }: { field: 'titleSize' | 'bodySize' | 'buttonSize'; value: number; onChange: (next: number) => void }) {
  const limits = HOME_HERO_SIZE_LIMITS[field];
  return (
    <>
      <input
        type="range"
        aria-label={HOME_HERO_FIELD_LABELS[field]}
        min={limits.min}
        max={limits.max}
        step={1}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="w-44 accent-slate-900"
      />
      <span className="w-12 text-sm tabular-nums text-slate-700">{value} px</span>
    </>
  );
}

export function HomeHeroEditor({ canManage, displayName }: { canManage: boolean; displayName: string }) {
  const [state, setState] = useState<HomeHeroResponse | null>(null);
  const [draft, setDraft] = useState<HomeHeroOverrides>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    authFetch(HOME_HERO_ENDPOINT, { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Không tải được tuỳ chỉnh khối chào.');
        const body = (await response.json()) as HomeHeroResponse;
        if (!alive) return;
        setState(body);
        setDraft(body.user);
      })
      .catch((error: unknown) => alive && setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Không tải được tuỳ chỉnh khối chào.' }));
    return () => {
      alive = false;
    };
  }, []);

  const company = state?.company;
  const working = useMemo(() => mergeHomeHero(company, draft), [company, draft]);
  const stops = homeHeroBackgroundStops(working);
  const issues = useMemo(() => homeHeroContrastIssues(working), [working]);
  const dirty = state ? !sameOverrides(state.user, draft) : false;

  const set = useCallback(<K extends keyof HomeHeroSettings>(key: K, value: HomeHeroSettings[K]) => {
    setMessage(null);
    setDraft((current) => ({ ...current, [key]: value }));
  }, []);

  const request = async (url: string, settings: HomeHeroOverrides, done: string, apply: (body: HomeHeroResponse) => void) => {
    setBusy(true);
    setMessage(null);
    try {
      const response = await authFetch(url, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ settings }),
      });
      const body = (await response.json().catch(() => ({}))) as Partial<HomeHeroResponse> & { message?: string };
      if (!response.ok || !body.effective) throw new Error(body.message ?? 'Không lưu được khối chào.');
      apply(body as HomeHeroResponse);
      setMessage({ kind: 'ok', text: done });
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Không lưu được khối chào.' });
    } finally {
      setBusy(false);
    }
  };

  const saveMine = (settings: HomeHeroOverrides, done: string) =>
    request(HOME_HERO_ENDPOINT, settings, done, (body) => {
      setState(body);
      setDraft(body.user);
    });

  if (!state) return <p className="text-sm text-slate-500" role={message ? 'alert' : undefined}>{message?.text ?? 'Đang tải…'}</p>;

  const colorRow = (field: 'bgFrom' | 'bgTo' | 'textPrimary' | 'textSecondary' | 'accent', label: string, withContrast: boolean) => (
    <Row label={label} hint={withContrast ? <ContrastBadge color={working[field]} background={stops} /> : undefined}>
      <ColorPicker aria-label={label} value={working[field]} onChange={(next) => set(field, next)} />
    </Row>
  );

  const preview = (
    <HomeHeroBanner
      compact
      settings={working}
      tenantLabel="Tên công ty"
      displayName={displayName}
      avatar={
        <span className="relative grid size-[84px] place-items-center rounded-full text-[28px] font-bold ring-2" style={{ background: 'var(--hero-chip)', color: 'var(--hero-text)', borderColor: 'var(--hero-line)' }}>
          {initials(displayName)}
        </span>
      }
      summary={
        <>
          Hôm nay có <HomeHeroStrong>3 hồ sơ</HomeHeroStrong> quy trình chờ bạn thao tác, <HomeHeroStrong>5 đơn từ</HomeHeroStrong> Nhân sự chờ bạn duyệt và <HomeHeroStrong>2 công việc</HomeHeroStrong> cần xử lý.
        </>
      }
      actions={
        <>
          <HomeHeroButton>Quản lý người dùng</HomeHeroButton>
          <HomeHeroButton>Thiết lập tổ chức</HomeHeroButton>
        </>
      }
    />
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">Chỉ áp dụng cho khối chào ở Trang chủ của bạn; lưu theo tài khoản nên đồng bộ trên web và ứng dụng di động.</p>
        <div className="flex flex-wrap items-center gap-2">
          {message ? (
            <span role={message.kind === 'error' ? 'alert' : 'status'} className={message.kind === 'error' ? 'text-sm text-red-700' : 'text-sm text-emerald-700'}>
              {message.text}
            </span>
          ) : null}
          <button
            type="button"
            disabled={!dirty || busy || issues.length > 0}
            onClick={() => void saveMine(draft, 'Đã lưu khối chào.')}
            className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-40"
          >
            {busy ? 'Đang lưu…' : 'Lưu khối chào'}
          </button>
          <button type="button" disabled={!dirty || busy} onClick={() => setDraft(state.user)} className="rounded-md border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-40">
            Huỷ thay đổi
          </button>
          <button
            type="button"
            disabled={busy || (Object.keys(state.user).length === 0 && Object.keys(draft).length === 0)}
            onClick={() => void saveMine({}, 'Đã khôi phục khối chào về mặc định.')}
            className="rounded-md border border-red-200 px-3 py-1.5 text-sm text-red-700 disabled:opacity-40"
          >
            Khôi phục mặc định
          </button>
        </div>
      </div>

      {issues.length > 0 ? (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <p className="font-semibold">Chữ khó đọc trên nền đã chọn nên chưa lưu được.</p>
          <ul className="mt-1 list-disc pl-5">
            {issues.map((issue) => (
              <li key={issue.field}>
                {issue.label}: tương phản {issue.ratio}:1, cần tối thiểu {issue.min}:1. Hãy chọn màu chữ sáng hơn trên nền tối (hoặc tối hơn trên nền sáng).
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,520px)]">
        <div className="order-2 space-y-4 lg:order-1">
          <section aria-label="Màu nền" className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-4 py-2.5">
              <h2 className="text-sm font-semibold text-slate-900">Màu nền</h2>
              <p className="text-xs text-slate-500">Chọn bộ màu dựng sẵn hoặc tự chọn màu đơn, dải màu và hướng.</p>
            </div>
            <div className="flex flex-wrap gap-2 px-4 py-3" role="group" aria-label="Bộ màu dựng sẵn">
              {HOME_HERO_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setMessage(null);
                    setDraft((current) => ({ ...current, ...preset.values }));
                  }}
                  className="flex items-center gap-2 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-800 hover:bg-slate-50"
                >
                  <span
                    aria-hidden
                    className="size-5 rounded border border-slate-300"
                    style={{ background: preset.values.bgMode === 'solid' ? preset.values.bgFrom : `linear-gradient(${preset.values.bgAngle}deg, ${preset.values.bgFrom}, ${preset.values.bgTo})` }}
                  />
                  {preset.label}
                </button>
              ))}
            </div>
            <div className="divide-y divide-slate-100 border-t border-slate-100">
              <Row label="Kiểu nền">
                <div role="radiogroup" aria-label="Kiểu nền" className="flex gap-1">
                  {(['solid', 'gradient'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      role="radio"
                      aria-checked={working.bgMode === mode}
                      onClick={() => set('bgMode', mode)}
                      className={`${BOX} ${working.bgMode === mode ? 'border-slate-900 bg-slate-900 text-white' : 'text-slate-800'}`}
                    >
                      {mode === 'solid' ? 'Màu đơn' : 'Dải màu'}
                    </button>
                  ))}
                </div>
              </Row>
              {colorRow('bgFrom', working.bgMode === 'solid' ? 'Màu nền' : 'Màu đầu', false)}
              {working.bgMode === 'gradient' ? (
                <>
                  {colorRow('bgTo', 'Màu cuối', false)}
                  <Row label="Hướng dải màu">
                    <input
                      type="range"
                      aria-label="Hướng dải màu"
                      min={HOME_HERO_SIZE_LIMITS.bgAngle.min}
                      max={HOME_HERO_SIZE_LIMITS.bgAngle.max}
                      step={15}
                      value={working.bgAngle}
                      onChange={(event) => set('bgAngle', Number(event.target.value))}
                      className="w-44 accent-slate-900"
                    />
                    <span className="w-12 text-sm tabular-nums text-slate-700">{working.bgAngle}°</span>
                  </Row>
                </>
              ) : null}
            </div>
          </section>

          <section aria-label="Màu chữ" className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-4 py-2.5">
              <h2 className="text-sm font-semibold text-slate-900">Màu chữ</h2>
              <p className="text-xs text-slate-500">Mỗi màu phải đạt tương phản tối thiểu {HOME_HERO_MIN_CONTRAST}:1 so với nền (chuẩn WCAG AA) mới lưu được.</p>
            </div>
            <div className="divide-y divide-slate-100">
              {colorRow('textPrimary', HOME_HERO_FIELD_LABELS.textPrimary, true)}
              {colorRow('textSecondary', HOME_HERO_FIELD_LABELS.textSecondary, true)}
              {colorRow('accent', HOME_HERO_FIELD_LABELS.accent, true)}
            </div>
          </section>

          <section aria-label="Cỡ chữ và font" className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-4 py-2.5">
              <h2 className="text-sm font-semibold text-slate-900">Cỡ chữ và font</h2>
              <p className="text-xs text-slate-500">Mặc định: lời chào {HOME_HERO_DEFAULTS.titleSize} px, mô tả {HOME_HERO_DEFAULTS.bodySize} px, nút {HOME_HERO_DEFAULTS.buttonSize} px.</p>
            </div>
            <div className="divide-y divide-slate-100">
              <Row label={HOME_HERO_FIELD_LABELS.titleSize}>
                <SizeSlider field="titleSize" value={working.titleSize} onChange={(next) => set('titleSize', next)} />
              </Row>
              <Row label={HOME_HERO_FIELD_LABELS.bodySize}>
                <SizeSlider field="bodySize" value={working.bodySize} onChange={(next) => set('bodySize', next)} />
              </Row>
              <Row label={HOME_HERO_FIELD_LABELS.buttonSize}>
                <SizeSlider field="buttonSize" value={working.buttonSize} onChange={(next) => set('buttonSize', next)} />
              </Row>
              <Row label={HOME_HERO_FIELD_LABELS.fontFamily}>
                <div className="min-w-56" aria-label={HOME_HERO_FIELD_LABELS.fontFamily}>
                  <SearchableSelect options={FONT_OPTIONS} value={working.fontFamily} clearable={false} hideDropdownSearch searchInDropdown height={36} onChange={(next) => set('fontFamily', next)} />
                </div>
              </Row>
            </div>
          </section>

          {canManage ? (
            <section aria-label="Mặc định cho công ty" className="rounded-xl border border-slate-200 bg-white">
              <div className="border-b border-slate-200 px-4 py-2.5">
                <h2 className="text-sm font-semibold text-slate-900">Mặc định cho cả công ty</h2>
                <p className="text-xs text-slate-500">Người dùng chưa tự chỉnh sẽ dùng bộ này; ai đã chỉnh riêng thì giữ của mình.</p>
              </div>
              <div className="flex flex-wrap items-center gap-2 px-4 py-3">
                <button
                  type="button"
                  disabled={busy || issues.length > 0}
                  onClick={() =>
                    void request(`${HOME_HERO_ENDPOINT}/company`, draft, 'Đã đặt bộ này làm mặc định của công ty.', (body) => {
                      setState(body);
                    })
                  }
                  className="rounded-md border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-40"
                >
                  Đặt các mục đang chỉnh làm mặc định công ty
                </button>
                <button
                  type="button"
                  disabled={busy || Object.keys(state.company).length === 0}
                  onClick={() =>
                    void request(`${HOME_HERO_ENDPOINT}/company`, {}, 'Đã bỏ mặc định công ty.', (body) => {
                      setState(body);
                    })
                  }
                  className="rounded-md border border-red-200 px-3 py-1.5 text-sm text-red-700 disabled:opacity-40"
                >
                  Bỏ mặc định công ty
                </button>
              </div>
            </section>
          ) : null}
        </div>

        <aside className="order-1 lg:sticky lg:top-4 lg:order-2 lg:self-start" aria-label="Xem trước khối chào">
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">Xem trước</p>
          {preview}
        </aside>
      </div>
    </div>
  );
}
