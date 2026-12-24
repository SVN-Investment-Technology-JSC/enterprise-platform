'use client';

import { CONNECT_INVITE_VIA_LABELS, type ConnectConversationView, type ConnectGroupMeta, type ConnectInviteGroupSettings, type ConnectMemberReportView, type StaffCustomerInviteTrace } from '@enterprise-platform/contracts-connect';
import { Calendar, Link2, Users } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useW3Refresh } from './w3-parts';
import { GroupCalendarSheet } from './group-events';
import { GroupInviteLinkSheet } from './group-invite-link';
import { GroupMemberTreeSheet } from './group-member-tree';
import { groupW3Api, shortName, staffW3Api, type ConnectSide } from './w3-api';
import { dayMonth, errorText, sideClass, W3Check } from './w3-parts';
import w3 from './w3.module.css';

/**
 * Phần W3 trong cột "Thông tin nhóm" (hai phía; gắn cạnh `GroupPanel` ở customer-info / staff-info): gắn đơn, nhóm đã lưu trữ, "Thành viên & cây người mời" (màn 24),
 * "Mời vào nhóm (QR / link)" (màn 20), "📅 Lịch nhóm & sự kiện" (màn 22–23), thiết lập của trưởng/phó (ẩn lịch sử với người mới, thành viên tạo mã mời, lưu trữ khi đóng đơn),
 * và (nhân viên quản trị nhóm) báo cáo spam.
 */
export function GroupW3Sections({ side, conversation, meId, meName, portalOrigin, onChanged }: {
  readonly side: ConnectSide;
  readonly conversation: ConnectConversationView;
  readonly meId: string;
  readonly meName: string;
  readonly portalOrigin?: string | null;
  readonly onChanged?: () => void;
}) {
  const api = useMemo(() => groupW3Api(side), [side]);
  const [meta, setMeta] = useState<ConnectGroupMeta>();
  const [reports, setReports] = useState<ConnectMemberReportView[]>([]);
  const [open, setOpen] = useState<'tree' | 'invite' | 'calendar' | null>(null);
  const [error, setError] = useState<string>();
  const load = useCallback(() => {
    api.meta(conversation.id).then((value) => { setMeta(value); setError(undefined); }).catch((cause: unknown) => setError(errorText(cause, 'Không tải được thông tin nhóm.')));
  }, [api, conversation.id]);
  useEffect(() => load(), [load]);
  useW3Refresh(load, 120_000);
  useEffect(() => {
    if (side !== 'staff' || !meta?.canManage) return;
    staffW3Api.memberReports(conversation.id).then(setReports).catch(() => setReports([]));
  }, [side, meta?.canManage, conversation.id]);

  const dissolved = Boolean(conversation.dissolvedAt);
  const manager = conversation.myRole === 'owner' || conversation.myRole === 'deputy' || Boolean(meta?.canManage);
  const canCreateEvent = !dissolved && (manager || conversation.groupSettings?.membersPin !== false);
  const patch = (body: Parameters<typeof api.updateMeta>[1]) => void api.updateMeta(conversation.id, body).then((value) => { setMeta(value); onChanged?.(); }).catch((cause: unknown) => setError(errorText(cause, 'Không lưu được.')));
  const title = conversation.title ?? 'Nhóm';
  const rowStyle = { background: 'none', border: 0, borderBottom: '1px solid var(--w3-line)', width: '100%', textAlign: 'left' as const, font: 'inherit', color: 'inherit', cursor: 'pointer' };

  return (
    <div className={sideClass(side)} style={{ display: 'grid', gap: 6 }} aria-label="Mời, thành viên và sự kiện của nhóm">
      {meta?.linkedOrder ? <span className={w3.mut}>Gắn với: <b>Đơn {meta.linkedOrder.code ?? ''}</b></span> : null}
      {meta?.archivedAt ? <span className={w3.notice} role="status">Nhóm đã được lưu trữ ({dayMonth(meta.archivedAt)}) vì đơn hàng đã đóng: chỉ còn xem lại tin nhắn.</span> : null}
      <div className={w3.list}>
        <button type="button" className={w3.row} style={rowStyle} onClick={() => setOpen('tree')}><Users size={16} aria-hidden="true" /> <span className={w3.rowMain}>Thành viên &amp; cây người mời</span>›</button>
        {meta?.canInvite ? <button type="button" className={w3.row} style={rowStyle} onClick={() => setOpen('invite')}><Link2 size={16} aria-hidden="true" /> <span className={w3.rowMain}>Mời vào nhóm (QR / link)</span>›</button> : null}
        <button type="button" className={w3.row} style={rowStyle} onClick={() => setOpen('calendar')}><Calendar size={16} aria-hidden="true" /> <span className={w3.rowMain}>Lịch nhóm &amp; sự kiện</span>›</button>
      </div>
      {meta?.canManage && !dissolved ? (
        <div className={w3.options}>
          <W3Check checked={meta.hideHistoryForNew} onChange={(v) => patch({ hideHistoryForNew: v })}>Ẩn lịch sử cũ với người mới</W3Check>
          <W3Check checked={meta.membersInvite} onChange={(v) => patch({ membersInvite: v })}>Thành viên được tạo mã mời (luôn cần duyệt)</W3Check>
          {meta.linkedOrder ? <W3Check checked={meta.archiveOnOrderClose} onChange={(v) => patch({ archiveOnOrderClose: v })}>Lưu trữ khi đóng đơn</W3Check> : null}
        </div>
      ) : null}
      {reports.length > 0 ? (
        <div className={w3.list} aria-label="Báo cáo spam">
          <b className={w3.section}>Báo cáo spam ({reports.length})</b>
          {reports.map((r) => (
            <div key={r.id} className={`${w3.row} ${w3.rowPending}`}>
              <div className={w3.rowMain}>
                {r.reporter.name} báo cáo <b>{r.reported.name}</b>{r.reason ? `: ${r.reason}` : ''}<br />
                <span className={w3.mut}>{r.inviterChain.length > 0 ? `Người mời: ${r.inviterChain.map((c) => c.name).join(' ← ')}` : 'Không rõ người mời'} · {dayMonth(r.createdAt)}</span>
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {error ? <p className={w3.err} role="alert">{error}</p> : null}
      {open === 'tree' ? <GroupMemberTreeSheet side={side} conversationId={conversation.id} meId={meId} onClose={() => setOpen(null)} onChanged={onChanged} /> : null}
      {open === 'invite' ? <GroupInviteLinkSheet side={side} conversationId={conversation.id} groupTitle={title} portalOrigin={portalOrigin} meName={meName} onClose={() => setOpen(null)} /> : null}
      {open === 'calendar' ? <GroupCalendarSheet side={side} conversationId={conversation.id} groupTitle={title} canCreate={canCreateEvent} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

/**
 * NHÂN VIÊN, cột thông tin hội thoại 1-1 với khách: "Mời bởi X · Qua QR · 02/12", những người khách này đã mời, và yêu cầu đồng nghiệp chờ duyệt với [Duyệt] [Từ chối]
 * ("Staff see who invited whom"). Ẩn khi không có gì để hiện.
 */
export function StaffInviteTrace({ customerId, onChanged }: { readonly customerId: string; readonly onChanged?: () => void }) {
  const [trace, setTrace] = useState<StaffCustomerInviteTrace>();
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  const load = useCallback(() => {
    staffW3Api.inviteTrace(customerId).then(setTrace).catch(() => setTrace(undefined));
  }, [customerId]);
  useEffect(() => load(), [load]);
  useW3Refresh(load, 120_000);
  if (!trace || (!trace.invitedBy && trace.invited.length === 0 && trace.pendingRequests.length === 0)) return null;
  const decide = (id: string, approve: boolean, name: string) =>
    void staffW3Api.decideColleague(id, approve).then(() => { setMessage({ text: approve ? `Đã duyệt ${name}.` : `Đã từ chối ${name}.`, error: false }); load(); onChanged?.(); }).catch((cause: unknown) => setMessage({ text: errorText(cause, 'Không xử lý được.'), error: true }));
  return (
    <div className={sideClass('staff')} style={{ display: 'grid', gap: 4 }} aria-label="Lưu vết người mời">
      {trace.invitedBy ? (
        <span>
          Mời bởi <b>{trace.invitedBy.name}</b>
          <span className={w3.mut}> · {[trace.via ? CONNECT_INVITE_VIA_LABELS[trace.via] : null, dayMonth(trace.invitedAt)].filter(Boolean).join(' · ')}</span>
        </span>
      ) : null}
      {trace.invited.length > 0 ? <span className={w3.mut}>Đã mời: {trace.invited.map((i) => `${i.displayName}${i.pending ? ' (chờ duyệt)' : ''}`).join(', ')}</span> : null}
      {trace.pendingRequests.map((r) => (
        <div key={r.id} className={`${w3.row} ${w3.rowPending}`}>
          <div className={w3.rowMain}>
            Chờ duyệt: <b>{r.displayName}</b><br />
            <span className={w3.mut}>Mời bởi {shortName(r.invitedBy.name)} · {CONNECT_INVITE_VIA_LABELS[r.via]} · {dayMonth(r.createdAt)}</span>
          </div>
          <button type="button" className={w3.textBtn} onClick={() => decide(r.id, true, r.displayName)}>Duyệt</button>
          <button type="button" className={`${w3.textBtn} ${w3.textDanger}`} onClick={() => decide(r.id, false, r.displayName)}>Từ chối</button>
        </div>
      ))}
      {message ? <p className={message.error ? w3.err : w3.ok} role={message.error ? 'alert' : 'status'}>{message.text}</p> : null}
    </div>
  );
}

/** Cài đặt Khách hàng (quản trị) › phần mời/nhóm/sự kiện: mọi bật/tắt, hạn, số lượt theo công ty (không cứng trong code). */
export function InviteGroupSettingsBox() {
  const [value, setValue] = useState<ConnectInviteGroupSettings>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    staffW3Api.settings().then(setValue).catch((cause: unknown) => setError(errorText(cause, 'Không tải được cài đặt mời/nhóm.')));
  }, []);
  const save = (patch: Partial<ConnectInviteGroupSettings>) => void staffW3Api.saveSettings(patch).then((v) => { setValue(v); setError(undefined); }).catch((cause: unknown) => setError(errorText(cause, 'Không lưu được.')));
  const num = (key: keyof ConnectInviteGroupSettings, label: string, unit: string) => (
    <label className={w3.inline} style={{ fontSize: 13 }}>
      {label}
      <input className={w3.input} style={{ width: 90 }} type="number" min={1} defaultValue={Number(value?.[key] ?? 0)} key={`${key}:${String(value?.[key])}`}
        onBlur={(e) => { const n = Number(e.target.value); if (Number.isFinite(n) && n !== value?.[key]) save({ [key]: n } as Partial<ConnectInviteGroupSettings>); }} aria-label={label} />
      {unit}
    </label>
  );
  return (
    <div className={sideClass('staff')} style={{ display: 'grid', gap: 6 }} aria-label="Mời đồng nghiệp, nhóm và sự kiện">
      <b>Khách mời đồng nghiệp, tạo nhóm, sự kiện</b>
      {value ? (
        <>
          <W3Check checked={value.customerColleagueInvite} onChange={(v) => save({ customerColleagueInvite: v })}>Cho khách mời đồng nghiệp</W3Check>
          <W3Check checked={value.colleagueApprovalDefault} onChange={(v) => save({ colleagueApprovalDefault: v })}>Duyệt trước khi vào (bật sẵn)</W3Check>
          <W3Check checked={value.colleagueApprovalRequired} onChange={(v) => save({ colleagueApprovalRequired: v })}>Bắt buộc duyệt (khách không tắt được)</W3Check>
          {num('colleagueInviteDefaultHours', 'Hạn link mời đồng nghiệp mặc định', 'giờ')}
          {num('colleagueInviteMaxHours', 'Hạn dài nhất', 'giờ')}
          {num('colleagueInviteMaxUses', 'Số lượt tối đa của link mời đồng nghiệp', 'lượt')}
          <W3Check checked={value.customerCreateGroups} onChange={(v) => save({ customerCreateGroups: v })}>Cho khách tạo nhóm</W3Check>
          {num('customerGroupMaxMembers', 'Số thành viên tối đa của nhóm do khách tạo', 'người')}
          {num('groupLinkDefaultHours', 'Hạn link mời vào nhóm mặc định', 'giờ')}
          {num('groupLinkDefaultUses', 'Số lượt mặc định của link nhóm', 'lượt')}
          {num('groupLinkMaxUses', 'Số lượt tối đa của link nhóm', 'lượt')}
          <W3Check checked={value.groupEvents} onChange={(v) => save({ groupEvents: v })}>Sự kiện trong nhóm (sinh nhật, gặp mặt, nhắc giờ)</W3Check>
        </>
      ) : null}
      {error ? <p className={w3.err} role="alert">{error}</p> : null}
    </div>
  );
}
