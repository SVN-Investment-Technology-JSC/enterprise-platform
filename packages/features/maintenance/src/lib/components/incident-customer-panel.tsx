'use client';

import type { MaintenanceOccurrence } from '@enterprise-platform/contracts-maintenance';
import { MapPin, MessageCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { checkInMaintenanceOccurrence } from '../maintenance-api';
import { Button } from '../ui/button';
import { Input } from '../ui/input';

/** "SLA còn 3h12" / "Quá hạn SLA 25 phút" (như thẻ phiếu trong chat). */
export function slaText(dueAt: string | undefined, now: Date = new Date(), done = false): string | null {
  if (!dueAt || done) return null;
  const diff = Math.round((Date.parse(dueAt) - now.getTime()) / 60_000);
  if (!Number.isFinite(diff)) return null;
  const m = Math.abs(diff);
  const span = m < 60 ? `${m} phút` : m >= 1440 ? `${Math.floor(m / 1440)} ngày${Math.floor((m % 1440) / 60) ? ` ${Math.floor((m % 1440) / 60)}h` : ''}` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
  return diff >= 0 ? `SLA còn ${span}` : `Quá hạn SLA ${span}`;
}

const time = (iso: string) => new Date(iso).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/**
 * Phần "Khách hàng & SLA" của chi tiết phiếu sự cố (sự cố tạo từ chat SVN Connect hoặc có SLA): hạn phản hồi / xử lý, check-in hiện trường
 * (người được giao bấm "Check-in"; máy chủ kiểm đúng người), kết quả nghiệm thu của khách, nút mở chat phiếu. Phiếu không có gì trong số đó thì ẩn.
 */
export function IncidentCustomerPanel({ occurrence, canHandle, onChanged }: {
  readonly occurrence: MaintenanceOccurrence;
  readonly canHandle: boolean;
  readonly onChanged?: (occurrence: MaintenanceOccurrence) => void;
}) {
  const [current, setCurrent] = useState(occurrence);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => setCurrent(occurrence), [occurrence]);
  const relevant = Boolean(current.connect || current.slaResolveDueAt || current.checkedInAt || current.acceptance || current.crmCustomerId);
  if (!relevant || current.kind !== 'incident') return null;
  const done = current.status === 'completed';
  const resolve = slaText(current.slaResolveDueAt, new Date(), done);
  const checkIn = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const saved = await checkInMaintenanceOccurrence(current.id, note.trim() || undefined);
      setCurrent(saved);
      setNote('');
      onChanged?.(saved);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không check-in được.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="flex flex-col gap-2 rounded-lg border border-amber-200 bg-amber-50/60 p-3.5 text-sm text-slate-800" aria-label="Khách hàng và SLA">
      <strong className="font-semibold">Khách hàng &amp; SLA</strong>
      {current.slaResponseDueAt || current.slaResolveDueAt ? (
        <span>
          {current.slaResponseDueAt ? `Phản hồi trước ${time(current.slaResponseDueAt)}` : null}
          {current.slaResponseDueAt && current.slaResolveDueAt ? ' · ' : null}
          {current.slaResolveDueAt ? `Hạn xử lý ${time(current.slaResolveDueAt)}` : null}
          {resolve ? <b className={resolve.startsWith('Quá hạn') ? 'ml-2 text-red-700' : 'ml-2 text-amber-800'}>{resolve}</b> : null}
        </span>
      ) : null}
      {current.checkedInAt ? (
        <span className="inline-flex items-center gap-1.5"><MapPin className="size-4" aria-hidden="true" /> Đã check-in {time(current.checkedInAt)}{current.checkInNote ? ` tại ${current.checkInNote}` : ''}</span>
      ) : null}
      {current.acceptance ? (
        <span className={current.acceptance.decision === 'accepted' ? 'text-green-800' : 'text-red-800'}>
          {current.acceptance.decision === 'accepted' ? 'Khách đã nghiệm thu' : 'Khách báo chưa đạt'}{current.acceptance.byName ? ` (${current.acceptance.byName})` : ''} · {time(current.acceptance.at)}
          {current.acceptance.note ? `: ${current.acceptance.note}` : ''}
        </span>
      ) : done && current.connect ? <span>Chờ khách nghiệm thu trong chat.</span> : null}
      {current.connect ? (
        <a className="inline-flex items-center gap-1.5 text-blue-700 hover:underline" href={`/customers?conversation=${encodeURIComponent(current.connect.conversationId)}`}>
          <MessageCircle className="size-4" aria-hidden="true" /> Mở chat phiếu với khách
        </a>
      ) : null}
      {!done && canHandle ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input className="max-w-56" aria-label="Nơi check-in" placeholder="Nơi check-in (vd. Line B)" value={note} maxLength={200} disabled={busy} onChange={(event) => setNote(event.target.value)} />
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void checkIn()}>
            <MapPin /> {busy ? 'Đang gửi…' : 'Check-in hiện trường'}
          </Button>
        </div>
      ) : null}
      {error ? <span role="alert" className="text-red-700">{error}</span> : null}
    </section>
  );
}
