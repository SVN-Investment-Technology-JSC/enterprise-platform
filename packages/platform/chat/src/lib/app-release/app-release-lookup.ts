import { createSign } from 'node:crypto';
import { parseMobileVersion, type MobileStoreLookupResult } from '@enterprise-platform/contracts-identity';

/** `fetch` tiêm được để test với máy chủ giả. */
export type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}>;

const DEFAULT_TIMEOUT_MS = 8_000;

async function fetchText(fetcher: FetchLike, url: string, init: Parameters<FetchLike>[1] = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<{ status: number; ok: boolean; body: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(url, { ...init, signal: controller.signal });
    return { status: response.status, ok: response.ok, body: await response.text() };
  } catch (error) {
    if (controller.signal.aborted) throw new Error(`Hết thời gian chờ ${Math.round(timeoutMs / 1000)} giây.`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new Error('Máy chủ store trả dữ liệu không phải JSON.');
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** Ghi chú phát hành của store: bỏ khoảng trắng thừa, tối đa 2000 ký tự. */
function notes(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\r\n?/g, '\n').trim();
  return trimmed ? trimmed.slice(0, 2000) : null;
}

/** Đọc kết quả `https://itunes.apple.com/lookup`. Không có bản ghi hợp lệ → `null`. */
export function parseItunesLookupResult(json: unknown): MobileStoreLookupResult | null {
  const results = record(json)?.results;
  if (!Array.isArray(results) || results.length === 0) return null;
  const first = record(results[0]);
  if (!first) return null;
  const version = typeof first.version === 'string' ? first.version.trim() : '';
  if (!parseMobileVersion(version)) return null;
  const url = typeof first.trackViewUrl === 'string' && first.trackViewUrl.startsWith('https://') ? first.trackViewUrl : null;
  return {
    platform: 'ios',
    version: parseMobileVersion(version)!.join('.'),
    build: null,
    // Bỏ tham số theo dõi `?uo=4` của Apple cho gọn.
    storeUrl: url ? url.split('?')[0]! : null,
    releaseNotes: notes(first.releaseNotes),
    releasedAt: typeof first.currentVersionReleaseDate === 'string' ? first.currentVersionReleaseDate : null,
  };
}

/** Hỏi App Store bản hiện hành của app (công khai, không cần khoá). Lỗi mạng/HTTP thì ném lỗi tiếng Việt. */
export async function lookupAppStore(input: {
  readonly bundleId: string;
  readonly country: string;
  readonly fetch?: FetchLike;
  readonly now?: () => number;
  readonly timeoutMs?: number;
}): Promise<MobileStoreLookupResult | null> {
  const fetcher = input.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const query = new URLSearchParams({ bundleId: input.bundleId, country: input.country, t: String((input.now ?? Date.now)()) });
  const response = await fetchText(fetcher, `https://itunes.apple.com/lookup?${query.toString()}`, {}, input.timeoutMs);
  if (!response.ok) throw new Error(`App Store trả mã ${response.status}.`);
  return parseItunesLookupResult(parseJson(response.body));
}

export interface PlayServiceAccount {
  readonly clientEmail: string;
  readonly privateKey: string;
}

const PLAY_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const PUBLISHER = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';

/** JWT RS256 cho luồng service account của Google (không cần thư viện ngoài). */
export function playJwtAssertion(account: PlayServiceAccount, nowMs: number): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const iat = Math.floor(nowMs / 1000);
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iss: account.clientEmail, scope: PLAY_SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 })}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(account.privateKey).toString('base64url');
  return `${unsigned}.${signature}`;
}

/**
 * Đọc kênh phát hành (`production`…) từ `edits.tracks.get`: lấy release đang phát (`completed` hoặc `inProgress` — rollout dần) có
 * versionCode lớn nhất; versionName lấy từ tên release (mặc định Play Console đặt tên theo versionName, vd "1.4.0" hoặc "31 (1.4.0)").
 */
export function parsePlayTrack(json: unknown, packageName: string): MobileStoreLookupResult | null {
  const releases = record(json)?.releases;
  if (!Array.isArray(releases)) return null;
  let best: { build: number; name: string; notes: string | null } | null = null;
  for (const item of releases) {
    const release = record(item);
    if (!release || (release.status !== 'completed' && release.status !== 'inProgress')) continue;
    const codes = Array.isArray(release.versionCodes) ? release.versionCodes : [];
    for (const code of codes) {
      const build = Number(code);
      if (!Number.isInteger(build) || build < 0) continue;
      if (best && best.build >= build) continue;
      const releaseNotes = Array.isArray(release.releaseNotes) ? release.releaseNotes.map(record).filter(Boolean) : [];
      const pick =
        releaseNotes.find((note) => String(note?.language ?? '').toLowerCase().startsWith('vi')) ??
        releaseNotes.find((note) => String(note?.language ?? '').toLowerCase().startsWith('en')) ??
        releaseNotes[0];
      best = { build, name: typeof release.name === 'string' ? release.name : '', notes: notes(pick?.text) };
    }
  }
  if (!best) return null;
  const versionMatch = /\d+\.\d+(?:\.\d+){0,2}/.exec(best.name);
  return {
    platform: 'android',
    version: versionMatch ? versionMatch[0] : null,
    build: best.build,
    storeUrl: `https://play.google.com/store/apps/details?id=${packageName}`,
    releaseNotes: best.notes,
    releasedAt: null,
  };
}

/** Hỏi Google Play Developer API (cần service account đã được cấp quyền xem app trong Play Console). */
export async function lookupGooglePlay(input: {
  readonly account: PlayServiceAccount;
  readonly packageName: string;
  readonly track: string;
  readonly fetch?: FetchLike;
  readonly now?: () => number;
  readonly timeoutMs?: number;
}): Promise<MobileStoreLookupResult | null> {
  const fetcher = input.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const now = input.now ?? Date.now;
  const token = await fetchText(
    fetcher,
    TOKEN_URL,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: playJwtAssertion(input.account, now()) }).toString(),
    },
    input.timeoutMs,
  );
  if (!token.ok) throw new Error(`Google từ chối service account (mã ${token.status}).`);
  const accessToken = record(parseJson(token.body))?.access_token;
  if (typeof accessToken !== 'string' || !accessToken) throw new Error('Google không trả access token.');
  const headers = { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' };
  const base = `${PUBLISHER}/${encodeURIComponent(input.packageName)}/edits`;
  const edit = await fetchText(fetcher, base, { method: 'POST', headers, body: '{}' }, input.timeoutMs);
  if (!edit.ok) throw new Error(`Google Play không mở được phiên đọc (mã ${edit.status}); kiểm quyền của service account trong Play Console.`);
  const editId = record(parseJson(edit.body))?.id;
  if (typeof editId !== 'string' || !editId) throw new Error('Google Play không trả mã phiên đọc.');
  try {
    const track = await fetchText(fetcher, `${base}/${encodeURIComponent(editId)}/tracks/${encodeURIComponent(input.track)}`, { headers }, input.timeoutMs);
    if (!track.ok) throw new Error(`Google Play không đọc được kênh "${input.track}" (mã ${track.status}).`);
    return parsePlayTrack(parseJson(track.body), input.packageName);
  } finally {
    // Phiên đọc không lưu gì; xoá để không để lại bản nháp trong Play Console. Lỗi xoá thì bỏ qua.
    await fetchText(fetcher, `${base}/${encodeURIComponent(editId)}`, { method: 'DELETE', headers }, input.timeoutMs).catch(() => undefined);
  }
}
