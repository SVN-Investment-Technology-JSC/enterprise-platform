'use client';

import {
  MOBILE_APP_VERSION_ADMIN_ENDPOINT,
  MOBILE_PLATFORM_LABELS,
  MOBILE_PLATFORMS,
  type MobileAppPushRun,
  type MobileAppVersionAdminResponse,
  type MobileAppVersionSettings,
  type MobilePlatform,
  type MobilePlatformRelease,
  type MobileStoreLookupResult,
} from '@enterprise-platform/contracts-identity';
import { authFetch, Popconfirm } from '@enterprise-platform/shared-ui';
import { BellRing, CircleHelp, CloudDownload, KeyRound, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

const BOX = 'h-9 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2 text-sm';
const LABEL = 'text-xs font-medium text-slate-600';
const BUTTON = 'inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-800 hover:bg-slate-50 disabled:opacity-40';

/** Bản nháp của form: mọi ô là chuỗi như người dùng gõ; chuyển sang số khi lưu. */
interface PlatformDraft {
  readonly latestVersion: string;
  readonly latestBuild: string;
  readonly minVersion: string;
  readonly minBuild: string;
  readonly storeUrl: string;
  readonly releaseNotes: string;
  readonly promptEnabled: boolean;
  readonly snoozeHours: string;
}

interface SettingsDraft {
  readonly autoPushOnSave: boolean;
  readonly autoDetectEnabled: boolean;
  readonly autoDetectIntervalMinutes: string;
  readonly iosBundleId: string;
  readonly iosCountry: string;
  readonly androidPackage: string;
  readonly playTrack: string;
}

interface Draft {
  readonly android: PlatformDraft;
  readonly ios: PlatformDraft;
  readonly settings: SettingsDraft;
}

type Message = { readonly kind: 'ok' | 'error'; readonly text: string } | null;

const text = (value: string | number | null | undefined) => (value === null || value === undefined ? '' : String(value));

function platformDraft(release: MobilePlatformRelease): PlatformDraft {
  return {
    latestVersion: text(release.latestVersion),
    latestBuild: text(release.latestBuild),
    minVersion: text(release.minVersion),
    minBuild: text(release.minBuild),
    storeUrl: release.storeUrl,
    releaseNotes: text(release.releaseNotes),
    promptEnabled: release.promptEnabled,
    snoozeHours: text(release.snoozeHours),
  };
}

function settingsDraft(settings: MobileAppVersionSettings): SettingsDraft {
  return { ...settings, autoDetectIntervalMinutes: text(settings.autoDetectIntervalMinutes) };
}

function toDraft(data: MobileAppVersionAdminResponse): Draft {
  return { android: platformDraft(data.android), ios: platformDraft(data.ios), settings: settingsDraft(data.settings) };
}

/** Ô số nguyên: chỉ giữ chữ số (build, số giờ, số phút không cần dấu chấm nghìn). */
const digits = (value: string) => value.replace(/\D/g, '').slice(0, 10);
const orNull = (value: string) => (value.trim() === '' ? null : value.trim());
const intOrNull = (value: string) => (value.trim() === '' ? null : Number(value));

function toBody(draft: Draft) {
  const platform = (item: PlatformDraft) => ({
    latestVersion: orNull(item.latestVersion),
    latestBuild: intOrNull(item.latestBuild),
    minVersion: orNull(item.minVersion),
    minBuild: intOrNull(item.minBuild),
    storeUrl: item.storeUrl.trim(),
    releaseNotes: orNull(item.releaseNotes),
    promptEnabled: item.promptEnabled,
    snoozeHours: intOrNull(item.snoozeHours),
  });
  return {
    android: platform(draft.android),
    ios: platform(draft.ios),
    settings: { ...draft.settings, autoDetectIntervalMinutes: intOrNull(draft.settings.autoDetectIntervalMinutes) },
  };
}

function formatTime(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' });
}

function runLabel(run: MobileAppPushRun): string {
  const version = `${run.version}${run.build === null ? '' : ` (${run.build})`}`;
  if (run.status === 'pending') return `Đang gửi bản ${version}… ${run.devicesSent} thiết bị${run.lastError ? ` · lỗi: ${run.lastError}` : ''}`;
  return `Đã gửi bản ${version} lúc ${formatTime(run.completedAt)} tới ${run.devicesSent} thiết bị${run.lastError ? ` · lỗi: ${run.lastError}` : ''}`;
}

const SOURCE_LABELS: Readonly<Record<MobileAppPushRun['source'], string>> = { manual: 'Gửi tay', save: 'Khi lưu', detect: 'Tự phát hiện' };

/** Nút "?" thay đoạn văn giải thích: rê chuột thấy chú thích, bấm (màn cảm ứng) thì hiện/ẩn dòng giải thích ngay dưới. */
function Help({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative inline-flex">
      <button
        type="button"
        aria-label={text}
        title={text}
        aria-expanded={open}
        onClick={(event) => {
          event.preventDefault();
          setOpen((value) => !value);
        }}
        className="inline-flex size-5 items-center justify-center rounded-full text-slate-400 hover:text-slate-700"
      >
        <CircleHelp size={14} aria-hidden />
      </button>
      {open ? (
        <span role="note" className="absolute left-0 top-6 z-10 w-64 max-w-[80vw] rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs font-normal text-slate-600 shadow">
          {text}
        </span>
      ) : null}
    </span>
  );
}

function Field({ label, hint, children, wide }: { label: string; hint?: string; children: ReactNode; wide?: boolean }) {
  return (
    <label className={`flex min-w-0 flex-col gap-1 ${wide ? 'sm:col-span-2' : ''}`}>
      <span className={`${LABEL} inline-flex items-center gap-1`}>
        {label}
        {hint ? <Help text={hint} /> : null}
      </span>
      {children}
    </label>
  );
}

async function readJson<T>(response: Response, fallback: string): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as T & { message?: string | string[] };
  if (!response.ok) {
    const message = Array.isArray(body.message) ? body.message[0] : body.message;
    throw new Error(message ?? fallback);
  }
  return body;
}

/**
 * Trang Super admin "Phiên bản ứng dụng di động" (docs/mobile-app-version.md): bản mới nhất, bản tối thiểu bắt buộc, link store, ghi chú
 * phát hành theo nền tảng; gửi thông báo đẩy "Đã có SVN ERP x.y.z"; tự phát hiện bản mới trên store; service account Google Play.
 */
export function MobileAppVersionEditor() {
  const [data, setData] = useState<MobileAppVersionAdminResponse | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [playJson, setPlayJson] = useState('');

  const apply = useCallback((next: MobileAppVersionAdminResponse) => {
    setData(next);
    setDraft(toDraft(next));
  }, []);

  useEffect(() => {
    let alive = true;
    authFetch(MOBILE_APP_VERSION_ADMIN_ENDPOINT, { cache: 'no-store' })
      .then((response) => readJson<MobileAppVersionAdminResponse>(response, 'Không tải được cấu hình phiên bản ứng dụng.'))
      .then((body) => {
        if (!alive) return;
        apply(body);
        setMessage(null);
      })
      .catch((error: unknown) => alive && setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Không tải được cấu hình.' }));
    return () => {
      alive = false;
    };
  }, [apply, reloadKey]);

  const saved = useMemo(() => (data ? JSON.stringify(toBody(toDraft(data))) : ''), [data]);
  const dirty = Boolean(draft && data && JSON.stringify(toBody(draft)) !== saved);

  const run = async (key: string, work: () => Promise<string>) => {
    setBusy(key);
    setMessage(null);
    try {
      setMessage({ kind: 'ok', text: await work() });
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Có lỗi xảy ra.' });
    } finally {
      setBusy(null);
    }
  };

  const save = () =>
    run('save', async () => {
      if (!draft) return '';
      const response = await authFetch(MOBILE_APP_VERSION_ADMIN_ENDPOINT, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(toBody(draft)),
      });
      const body = await readJson<MobileAppVersionAdminResponse>(response, 'Không lưu được cấu hình.');
      const before = data?.pushRuns.length ?? 0;
      apply(body);
      return body.pushRuns.length > before
        ? 'Đã lưu. Đang gửi thông báo bản mới tới các máy còn bản cũ; app đọc cấu hình mới trong vài chục giây.'
        : 'Đã lưu. App đọc cấu hình mới trong vài chục giây.';
    });

  const pushNow = (platform: MobilePlatform) =>
    run(`push-${platform}`, async () => {
      const response = await authFetch(`${MOBILE_APP_VERSION_ADMIN_ENDPOINT}/push`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ platform }),
      });
      const body = await readJson<{ created: boolean; run: MobileAppPushRun }>(response, 'Không gửi được thông báo.');
      const refreshed = await authFetch(MOBILE_APP_VERSION_ADMIN_ENDPOINT, { cache: 'no-store' });
      if (refreshed.ok) apply(await readJson<MobileAppVersionAdminResponse>(refreshed, ''));
      return body.created
        ? `Đã xếp lượt gửi thông báo bản ${body.run.version} cho ${MOBILE_PLATFORM_LABELS[platform]}; máy chủ gửi trong khoảng một phút.`
        : `Bản ${body.run.version} đã được báo trước đó (${runLabel(body.run)}). Mỗi phiên bản chỉ báo một lần.`;
    });

  const lookup = (platform: MobilePlatform) =>
    run(`lookup-${platform}`, async () => {
      const response = await authFetch(`${MOBILE_APP_VERSION_ADMIN_ENDPOINT}/store-lookup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ platform }),
      });
      const found = await readJson<MobileStoreLookupResult>(response, 'Không hỏi được store.');
      setDraft((current) =>
        current
          ? {
              ...current,
              [platform]: {
                ...current[platform],
                latestVersion: found.version ?? current[platform].latestVersion,
                latestBuild: found.build === null ? (found.version && found.version !== current[platform].latestVersion ? '' : current[platform].latestBuild) : String(found.build),
                releaseNotes: found.releaseNotes ?? current[platform].releaseNotes,
                storeUrl: found.storeUrl ?? current[platform].storeUrl,
              },
            }
          : current,
      );
      return `Store đang có bản ${found.version ?? '(không rõ)'}${found.build === null ? '' : ` (${found.build})`}${found.releasedAt ? `, phát hành ${formatTime(found.releasedAt)}` : ''}. Đã điền vào form, kiểm lại rồi bấm Lưu.`;
    });

  const savePlay = () =>
    run('play', async () => {
      const response = await authFetch(`${MOBILE_APP_VERSION_ADMIN_ENDPOINT}/play-credentials`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ json: playJson }),
      });
      apply(await readJson<MobileAppVersionAdminResponse>(response, 'Không lưu được service account.'));
      setPlayJson('');
      return 'Đã lưu service account (mã hoá). Bấm "Lấy từ store" ở khối Android để thử.';
    });

  const clearPlay = () =>
    run('play-clear', async () => {
      const response = await authFetch(`${MOBILE_APP_VERSION_ADMIN_ENDPOINT}/play-credentials`, { method: 'DELETE' });
      apply(await readJson<MobileAppVersionAdminResponse>(response, 'Không xoá được service account.'));
      return 'Đã xoá service account Google Play.';
    });

  if (!data || !draft) {
    return (
      <div className="space-y-3 p-6">
        <p className="text-sm text-slate-500" role={message ? 'alert' : undefined}>{message?.text ?? 'Đang tải…'}</p>
        {message ? (
          <button type="button" className={BUTTON} onClick={() => { setMessage(null); setReloadKey((key) => key + 1); }}>
            Thử lại
          </button>
        ) : null}
      </div>
    );
  }

  const setPlatform = (platform: MobilePlatform, patch: Partial<PlatformDraft>) => {
    setMessage(null);
    setDraft((current) => (current ? { ...current, [platform]: { ...current[platform], ...patch } } : current));
  };
  const setSettings = (patch: Partial<SettingsDraft>) => {
    setMessage(null);
    setDraft((current) => (current ? { ...current, settings: { ...current.settings, ...patch } } : current));
  };

  const platformCard = (platform: MobilePlatform) => {
    const item = draft[platform];
    const label = MOBILE_PLATFORM_LABELS[platform];
    const lastRun = data.pushRuns.find((entry) => entry.platform === platform);
    const detect = data.detectStatus[platform];
    const savedLatest = data[platform].latestVersion;
    return (
      <section key={platform} aria-label={label} className="min-w-0 rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-sm font-semibold text-slate-900">{label}</h2>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={BUTTON} disabled={busy !== null} onClick={() => void lookup(platform)}>
              <CloudDownload size={14} aria-hidden />
              {busy === `lookup-${platform}` ? 'Đang hỏi store…' : 'Lấy từ store'}
            </button>
            <Popconfirm
              title={`Gửi thông báo bản ${savedLatest ?? ''}?`}
              description={`Đẩy "Đã có SVN ERP ${savedLatest ?? ''}" tới mọi máy ${label} còn bản cũ. Mỗi phiên bản chỉ gửi một lần.`}
              okText="Gửi"
              cancelText="Huỷ"
              placement="bottom-end"
              onConfirm={() => void pushNow(platform)}
            >
              <button
                type="button"
                className={BUTTON}
                disabled={busy !== null || dirty || !savedLatest}
                title={dirty ? 'Lưu thay đổi trước khi gửi' : !savedLatest ? 'Chưa có phiên bản mới nhất' : undefined}
              >
                <BellRing size={14} aria-hidden />
                Gửi thông báo ngay
              </button>
            </Popconfirm>
          </div>
        </div>
        <div className="grid gap-3 px-4 py-3 sm:grid-cols-2">
          <Field label="Phiên bản mới nhất" hint="Đúng như trên store, ví dụ 1.4.1.">
            <input aria-label={`${label}: phiên bản mới nhất`} className={BOX} value={item.latestVersion} placeholder="1.4.1" maxLength={32} onChange={(event) => setPlatform(platform, { latestVersion: event.target.value })} />
          </Field>
          <Field label="Build mới nhất" hint={platform === 'android' ? 'versionCode, ví dụ 32.' : 'CFBundleVersion; để trống thì chỉ so theo phiên bản.'}>
            <input aria-label={`${label}: build mới nhất`} className={BOX} inputMode="numeric" value={item.latestBuild} placeholder="32" onChange={(event) => setPlatform(platform, { latestBuild: digits(event.target.value) })} />
          </Field>
          <Field label="Tối thiểu bắt buộc" hint="Máy dưới mức này bị chặn, phải cập nhật mới dùng tiếp. Để trống: không bắt buộc.">
            <input aria-label={`${label}: phiên bản tối thiểu`} className={BOX} value={item.minVersion} placeholder="(không bắt buộc)" maxLength={32} onChange={(event) => setPlatform(platform, { minVersion: event.target.value })} />
          </Field>
          <Field label="Build tối thiểu">
            <input aria-label={`${label}: build tối thiểu`} className={BOX} inputMode="numeric" value={item.minBuild} onChange={(event) => setPlatform(platform, { minBuild: digits(event.target.value) })} />
          </Field>
          <Field label="Đường dẫn store" wide>
            <input aria-label={`${label}: đường dẫn store`} className={BOX} value={item.storeUrl} maxLength={500} onChange={(event) => setPlatform(platform, { storeUrl: event.target.value })} />
          </Field>
          <Field label="Ghi chú phát hành" hint="Hiện trong app và trong thông báo đẩy." wide>
            <textarea
              aria-label={`${label}: ghi chú phát hành`}
              className="min-h-20 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm"
              value={item.releaseNotes}
              maxLength={2000}
              onChange={(event) => setPlatform(platform, { releaseNotes: event.target.value })}
            />
          </Field>
          <label className="inline-flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" className="size-4" checked={item.promptEnabled} onChange={(event) => setPlatform(platform, { promptEnabled: event.target.checked })} />
            Nhắc bản mới
            <Help text="Tắt thì app không nhắc bản mới; bản tối thiểu bắt buộc vẫn chặn." />
          </label>
          <Field label="Hoãn (giờ)" hint='Bấm "Để sau" thì không nhắc lại bản này trong số giờ này.'>
            <input aria-label={`${label}: số giờ hoãn`} className={BOX} inputMode="numeric" value={item.snoozeHours} onChange={(event) => setPlatform(platform, { snoozeHours: digits(event.target.value) })} />
          </Field>
        </div>
        <div className="space-y-1 border-t border-slate-100 px-4 py-2.5 text-xs text-slate-600">
          <p>{lastRun ? runLabel(lastRun) : 'Chưa gửi thông báo bản mới nào.'}</p>
          {detect ? (
            <p className={detect.ok ? '' : 'text-amber-700'}>
              Tự phát hiện lúc {formatTime(detect.checkedAt)}: {detect.ok ? `store có bản ${detect.version ?? '?'}${detect.build === null || detect.build === undefined ? '' : ` (${detect.build})`}` : detect.message}
            </p>
          ) : null}
        </div>
      </section>
    );
  };

  const settings = draft.settings;
  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4 md:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="inline-flex items-center gap-1.5 text-2xl font-bold tracking-tight text-slate-900">
            Phiên bản ứng dụng di động
            <Help text="App SVN ERP đọc cấu hình này mỗi lần mở để báo bản mới hoặc chặn bản quá cũ. Store duyệt xong bản mới thì nhập phiên bản ở đây rồi lưu." />
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {message ? (
            <span role={message.kind === 'error' ? 'alert' : 'status'} className={message.kind === 'error' ? 'text-sm text-red-700' : 'text-sm text-emerald-700'}>
              {message.text}
            </span>
          ) : null}
          <button type="button" disabled={!dirty || busy !== null} onClick={() => void save()} className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-40">
            {busy === 'save' ? 'Đang lưu…' : 'Lưu'}
          </button>
          <button type="button" disabled={!dirty || busy !== null} onClick={() => setDraft(toDraft(data))} className={BUTTON}>
            Huỷ thay đổi
          </button>
        </div>
      </header>

      <div className="grid gap-4 lg:grid-cols-2">{MOBILE_PLATFORMS.map(platformCard)}</div>

      <section aria-label="Tự động" className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-sm font-semibold text-slate-900">Tự động</h2>
        </div>
        <div className="grid gap-3 px-4 py-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="inline-flex items-start gap-2 text-sm text-slate-700 sm:col-span-2">
            <input type="checkbox" className="mt-0.5 size-4" checked={settings.autoPushOnSave} onChange={(event) => setSettings({ autoPushOnSave: event.target.checked })} />
            Tự gửi thông báo khi có bản mới
            <Help text="Gửi khi lưu phiên bản cao hơn bản đã lưu hoặc khi tự phát hiện. Lần đầu điền phiên bản chỉ đặt mốc, không gửi." />
          </label>
          <label className="inline-flex items-start gap-2 text-sm text-slate-700 sm:col-span-2">
            <input type="checkbox" className="mt-0.5 size-4" checked={settings.autoDetectEnabled} onChange={(event) => setSettings({ autoDetectEnabled: event.target.checked })} />
            Tự phát hiện bản mới
            <Help text="App Store luôn kiểm được; Google Play chỉ khi đã có service account bên dưới." />
          </label>
          <Field label="Chu kỳ tự phát hiện (phút)">
            <input aria-label="Chu kỳ tự phát hiện (phút)" className={BOX} inputMode="numeric" value={settings.autoDetectIntervalMinutes} onChange={(event) => setSettings({ autoDetectIntervalMinutes: digits(event.target.value) })} />
          </Field>
          <Field label="Bundle ID iOS">
            <input aria-label="Bundle ID iOS" className={BOX} value={settings.iosBundleId} onChange={(event) => setSettings({ iosBundleId: event.target.value })} />
          </Field>
          <Field label="Quốc gia App Store">
            <input aria-label="Quốc gia App Store" className={BOX} value={settings.iosCountry} maxLength={2} onChange={(event) => setSettings({ iosCountry: event.target.value.toLowerCase() })} />
          </Field>
          <Field label="Gói Android">
            <input aria-label="Gói Android" className={BOX} value={settings.androidPackage} onChange={(event) => setSettings({ androidPackage: event.target.value })} />
          </Field>
          <Field label="Kênh Google Play">
            <input aria-label="Kênh Google Play" className={BOX} value={settings.playTrack} onChange={(event) => setSettings({ playTrack: event.target.value })} />
          </Field>
        </div>
      </section>

      <section aria-label="Google Play" className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-4 py-2.5">
          <h2 className="inline-flex items-center gap-1 text-sm font-semibold text-slate-900">
            Google Play Developer API
            <Help text="Google Play không có API công khai cho phiên bản. Muốn tự phát hiện bản Android, dán JSON service account đã được cấp quyền xem app trong Play Console. Máy chủ chỉ lưu bản mã hoá, không hiện lại." />
          </h2>
        </div>
        <div className="space-y-2 px-4 py-3">
          {!data.playCredentials.encryptionReady ? (
            <p role="note" className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              Máy chủ chưa đặt biến MOBILE_APP_SECRET_KEY (tối thiểu 32 ký tự) nên chưa lưu được service account.
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
            <KeyRound size={14} aria-hidden />
            {data.playCredentials.configured ? `Đã cấu hình: ${data.playCredentials.clientEmail ?? ''}` : 'Chưa cấu hình.'}
            {data.playCredentials.configured ? (
              <Popconfirm title="Xoá service account?" description="Bản Android sẽ không tự phát hiện được nữa." okText="Xoá" cancelText="Huỷ" okType="warning" onConfirm={() => void clearPlay()}>
                <button type="button" className={`${BUTTON} border-red-200 text-red-700`} disabled={busy !== null}>
                  <Trash2 size={14} aria-hidden />
                  Xoá
                </button>
              </Popconfirm>
            ) : null}
          </div>
          <textarea
            aria-label="JSON service account Google Play"
            className="min-h-20 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs"
            placeholder='{"type": "service_account", "client_email": "...", "private_key": "..."}'
            value={playJson}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setPlayJson(event.target.value)}
          />
          <button type="button" className={BUTTON} disabled={busy !== null || !playJson.trim() || !data.playCredentials.encryptionReady} onClick={() => void savePlay()}>
            {busy === 'play' ? 'Đang lưu…' : 'Lưu service account'}
          </button>
        </div>
      </section>

      <section aria-label="Lượt gửi gần đây" className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-sm font-semibold text-slate-900">Lượt gửi thông báo gần đây</h2>
        </div>
        {data.pushRuns.length === 0 ? (
          <p className="px-4 py-3 text-sm text-slate-500">Chưa có lượt nào.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {data.pushRuns.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-4 py-2 text-sm">
                <span className="min-w-0 break-words text-slate-800">
                  <strong>{MOBILE_PLATFORM_LABELS[entry.platform]}</strong> · {runLabel(entry)}
                </span>
                <span className="text-xs text-slate-500">
                  {SOURCE_LABELS[entry.source]} · tạo {formatTime(entry.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
