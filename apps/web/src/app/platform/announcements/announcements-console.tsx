'use client';

import {
  PLATFORM_ANNOUNCEMENT_BODY_MAX,
  PLATFORM_ANNOUNCEMENT_KIND_LABELS,
  PLATFORM_ANNOUNCEMENT_KINDS,
  PLATFORM_ANNOUNCEMENT_TARGETS_ENDPOINT,
  PLATFORM_ANNOUNCEMENT_TITLE_MAX,
  PLATFORM_ANNOUNCEMENTS_ENDPOINT,
  parseSendPlatformAnnouncement,
  type PlatformAnnouncement,
  type PlatformAnnouncementKind,
  type PlatformAnnouncementList,
  type PlatformAnnouncementScope,
  type PlatformAnnouncementTarget,
  type PlatformAnnouncementTargets,
} from '@enterprise-platform/contracts-identity';
import { authFetch, formatDateTime, removeVietnameseTones } from '@enterprise-platform/shared-ui';
import { Search, Send } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ErrorNote, Field, INPUT_CLASS, NoticeNote, PrimaryButton, SegmentedControl, Spinner } from '../limits/limits-controls';
import { errorMessageOf } from '../limits/limits-api';
import { formatNumber } from '../limits/limits-model';
import { ResizableTable, type GridColumn } from '../limits/resizable-table';

async function call<T>(url: string, init: RequestInit | undefined, fallback: string): Promise<T> {
  let response: Response;
  try {
    response = await authFetch(url, {
      ...init,
      cache: 'no-store',
      headers: init?.body ? { 'content-type': 'application/json' } : undefined,
    });
  } catch {
    throw new Error('Mất kết nối tới máy chủ. Kiểm tra mạng rồi thử lại.');
  }
  const payload: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(errorMessageOf(payload, fallback));
  return payload as T;
}

const KIND_OPTIONS = PLATFORM_ANNOUNCEMENT_KINDS.map((value) => ({ value, label: PLATFORM_ANNOUNCEMENT_KIND_LABELS[value] }));
const SCOPE_OPTIONS: readonly { value: PlatformAnnouncementScope; label: string }[] = [
  { value: 'all', label: 'Tất cả doanh nghiệp' },
  { value: 'tenants', label: 'Chọn doanh nghiệp' },
];

function newId(): string {
  return globalThis.crypto.randomUUID();
}

/** Số doanh nghiệp và số người dự kiến của lựa chọn hiện tại; `users` null khi không đếm được doanh nghiệp nào. */
export function audienceOf(
  targets: readonly PlatformAnnouncementTarget[],
  scope: PlatformAnnouncementScope,
  selected: ReadonlySet<string>,
): { tenants: number; users: number | null } {
  const chosen = scope === 'all' ? targets : targets.filter((tenant) => selected.has(tenant.id));
  const counts = chosen.map((tenant) => tenant.activeUsers);
  const users = counts.length === 0 || counts.every((count) => count === null) ? null : counts.reduce<number>((sum, count) => sum + (count ?? 0), 0);
  return { tenants: chosen.length, users };
}

function scopeText(row: PlatformAnnouncement): string {
  if (row.scope === 'all') return 'Tất cả doanh nghiệp';
  return row.tenants.map((tenant) => tenant.name).join(', ') || `${formatNumber(row.tenantCount)} doanh nghiệp`;
}

function sortValueOf(row: PlatformAnnouncement, key: string): string | number | null {
  switch (key) {
    case 'createdAt':
      return row.createdAt;
    case 'kind':
      return PLATFORM_ANNOUNCEMENT_KIND_LABELS[row.kind];
    case 'content':
      return row.title;
    case 'scope':
      return row.scope === 'all' ? '' : scopeText(row);
    case 'recipients':
      return row.recipientCount;
    case 'sender':
      return row.createdByName;
    default:
      return null;
  }
}

export function AnnouncementsConsole() {
  const [targets, setTargets] = useState<readonly PlatformAnnouncementTarget[]>();
  const [history, setHistory] = useState<readonly PlatformAnnouncement[]>([]);
  const [loadError, setLoadError] = useState<string>();
  const [draftId, setDraftId] = useState(newId);
  const [kind, setKind] = useState<PlatformAnnouncementKind>('maintenance');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [scope, setScope] = useState<PlatformAnnouncementScope>('all');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const load = useCallback(async () => {
    setLoadError(undefined);
    try {
      const [targetList, sent] = await Promise.all([
        call<PlatformAnnouncementTargets>(PLATFORM_ANNOUNCEMENT_TARGETS_ENDPOINT, undefined, 'Không tải được danh sách doanh nghiệp.'),
        call<PlatformAnnouncementList>(PLATFORM_ANNOUNCEMENTS_ENDPOINT, undefined, 'Không tải được thông báo đã gửi.'),
      ]);
      setTargets(targetList.tenants);
      setHistory(sent.items);
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : 'Không tải được dữ liệu.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const audience = useMemo(() => audienceOf(targets ?? [], scope, selected), [targets, scope, selected]);
  const visibleTargets = useMemo(() => {
    const needle = removeVietnameseTones(query.trim().toLowerCase());
    if (!needle) return targets ?? [];
    return (targets ?? []).filter((tenant) =>
      removeVietnameseTones(`${tenant.name} ${tenant.slug}`.toLowerCase()).includes(needle),
    );
  }, [targets, query]);

  const payload = { id: draftId, kind, title, body, scope, ...(scope === 'tenants' ? { tenantIds: [...selected] } : {}) };

  function edit<T>(setter: (value: T) => void) {
    return (value: T) => {
      setter(value);
      setConfirming(false);
      setNotice(undefined);
    };
  }

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setConfirming(false);
  }

  function askConfirm() {
    setError(undefined);
    setNotice(undefined);
    const parsed = parseSendPlatformAnnouncement(payload);
    if (!parsed.ok) {
      setError(parsed.message);
      return;
    }
    if (audience.tenants === 0) {
      setError('Chưa có doanh nghiệp nào để gửi.');
      return;
    }
    setConfirming(true);
  }

  async function send() {
    setSending(true);
    setError(undefined);
    try {
      const sent = await call<PlatformAnnouncement>(
        PLATFORM_ANNOUNCEMENTS_ENDPOINT,
        { method: 'POST', body: JSON.stringify(payload) },
        'Không gửi được thông báo.',
      );
      setHistory((current) => [sent, ...current.filter((item) => item.id !== sent.id)]);
      setNotice(`Đã gửi tới ${formatNumber(sent.tenantCount)} doanh nghiệp.`);
      setTitle('');
      setBody('');
      setSelected(new Set());
      setScope('all');
      setConfirming(false);
      // Lần soạn mới có mã mới; gửi lỗi thì giữ mã cũ để bấm lại không phát trùng.
      setDraftId(newId());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không gửi được thông báo.');
    } finally {
      setSending(false);
    }
  }

  const columns = useMemo<GridColumn<PlatformAnnouncement>[]>(
    () => [
      { key: 'createdAt', title: 'Thời gian', width: 150, render: (row) => formatDateTime(row.createdAt) },
      { key: 'kind', title: 'Loại', width: 100, render: (row) => PLATFORM_ANNOUNCEMENT_KIND_LABELS[row.kind] },
      {
        key: 'content',
        title: 'Nội dung',
        width: 360,
        render: (row) => (
          <div className="grid gap-1">
            <strong className="text-slate-900">{row.title}</strong>
            <span className="whitespace-pre-line text-slate-600">{row.body}</span>
          </div>
        ),
      },
      { key: 'scope', title: 'Phạm vi', width: 200, render: scopeText },
      {
        key: 'recipients',
        title: 'Người nhận',
        width: 120,
        align: 'right',
        render: (row) => (row.recipientCount === null ? '—' : formatNumber(row.recipientCount)),
      },
      { key: 'sender', title: 'Người gửi', width: 160, render: (row) => row.createdByName ?? '—' },
    ],
    [],
  );
  const groups = useMemo(() => [{ key: 'all', label: '', items: history }], [history]);

  if (loadError) return <ErrorNote message={loadError} />;
  if (!targets) return <Spinner label="Đang tải..." />;

  const usersText = audience.users === null ? '' : ` · ${formatNumber(audience.users)} người`;

  return (
    <div className="grid gap-6">
      <form
        aria-label="Soạn thông báo hệ thống"
        className="grid max-w-3xl gap-5 rounded-xl border border-slate-200 bg-white p-4 sm:p-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!confirming) askConfirm();
        }}
      >
        <Field label="Loại">
          <SegmentedControl aria-label="Loại" options={KIND_OPTIONS} value={kind} onChange={edit(setKind)} />
        </Field>
        <Field label="Tiêu đề">
          <input
            aria-label="Tiêu đề"
            className={INPUT_CLASS}
            maxLength={PLATFORM_ANNOUNCEMENT_TITLE_MAX}
            onChange={(event) => edit(setTitle)(event.target.value)}
            value={title}
          />
        </Field>
        <Field label="Nội dung">
          <textarea
            aria-label="Nội dung"
            className={`${INPUT_CLASS} h-auto min-h-32 py-2 leading-relaxed`}
            maxLength={PLATFORM_ANNOUNCEMENT_BODY_MAX}
            onChange={(event) => edit(setBody)(event.target.value)}
            rows={6}
            value={body}
          />
          <span className="justify-self-end text-xs text-slate-500">
            {formatNumber([...body].length)}/{formatNumber(PLATFORM_ANNOUNCEMENT_BODY_MAX)}
          </span>
        </Field>
        <Field label="Gửi tới">
          <SegmentedControl aria-label="Gửi tới" options={SCOPE_OPTIONS} value={scope} onChange={edit(setScope)} />
        </Field>
        {scope === 'tenants' ? (
          <div className="grid gap-2 rounded-lg border border-slate-200 p-3">
            <label className="relative block">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
              <input
                aria-label="Tìm doanh nghiệp"
                className={`${INPUT_CLASS} pl-9`}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Tìm doanh nghiệp"
                value={query}
              />
            </label>
            <ul aria-label="Doanh nghiệp" className="grid max-h-64 gap-0.5 overflow-y-auto">
              {visibleTargets.length === 0 ? (
                <li className="px-2 py-3 text-sm text-slate-500">Không có doanh nghiệp phù hợp.</li>
              ) : (
                visibleTargets.map((tenant) => (
                  <li key={tenant.id}>
                    <label className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-slate-50">
                      <input
                        checked={selected.has(tenant.id)}
                        className="mt-0.5 size-4 shrink-0"
                        onChange={() => toggle(tenant.id)}
                        type="checkbox"
                      />
                      <span className="min-w-0 flex-1 break-words text-slate-800">{tenant.name}</span>
                      <span className="shrink-0 text-slate-500">
                        {tenant.activeUsers === null ? '—' : `${formatNumber(tenant.activeUsers)} người`}
                      </span>
                    </label>
                  </li>
                ))
              )}
            </ul>
          </div>
        ) : null}

        <ErrorNote message={error} />
        <NoticeNote message={notice} />
        {confirming ? (
          <div className="grid gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 sm:flex sm:items-center sm:justify-between" role="alert">
            <p className="text-sm font-semibold text-slate-900">
              Gửi tới {formatNumber(audience.tenants)} doanh nghiệp{usersText}?
            </p>
            <div className="flex flex-wrap gap-2">
              <Button disabled={sending} onClick={() => setConfirming(false)} type="button" variant="outline">
                Huỷ
              </Button>
              <PrimaryButton autoFocus busy={sending} onClick={() => void send()} type="button">
                <Send />
                Gửi
              </PrimaryButton>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <PrimaryButton type="submit">
              <Send />
              Gửi
            </PrimaryButton>
            <span className="text-sm text-slate-600">
              {formatNumber(audience.tenants)} doanh nghiệp{usersText}
            </span>
          </div>
        )}
      </form>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <h2 className="border-b border-slate-200 px-4 py-3 text-base font-bold text-slate-900 sm:px-5">Đã gửi</h2>
        <ResizableTable
          aria-label="Thông báo đã gửi"
          columns={columns}
          emptyText="Chưa gửi thông báo nào."
          groups={groups}
          rowKey={(row) => row.id}
          sortValueOf={sortValueOf}
          tableId="platform.announcements"
        />
      </section>
    </div>
  );
}
