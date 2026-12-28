'use client';

import { CONNECT_INVITE_VIA_LABELS, type ConnectMemberTree, type ConnectTreeMember } from '@enterprise-platform/contracts-connect';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createGroupApi } from './connect-api';
import { groupW3Api, shortName, type ConnectSide } from './w3-api';
import { dayMonth, errorText, W3Avatar, W3Check, W3Sheet } from './w3-parts';
import w3 from './w3.module.css';

/** Dòng phụ của một thành viên như mẫu: "Qua QR · 02/12 · mời thêm 6 người", "Qua link của Tuấn". */
export function memberLine(member: ConnectTreeMember, founderId: string | null): string {
  const parts: string[] = [];
  if (member.via) {
    const viaText = CONNECT_INVITE_VIA_LABELS[member.via];
    const ofWhom = member.invitedBy && member.invitedBy.id !== founderId && member.invitedBy.kind !== 'company_link' && (member.via === 'link' || member.via === 'qr') ? ` của ${shortName(member.invitedBy.name)}` : '';
    parts.push(`${viaText}${ofWhom}`);
  }
  if (member.joinedAt) parts.push(dayMonth(member.joinedAt));
  if (member.invitedCount > 0) parts.push(`mời thêm ${member.invitedCount} người`);
  return parts.join(' · ');
}

const roleTag = (member: ConnectTreeMember): string | null => (member.founder ? (member.role === 'owner' ? 'Admin · Người sáng lập' : 'Người sáng lập') : member.role === 'owner' ? 'Admin' : member.role === 'deputy' ? 'Quản trị' : null);

/**
 * Màn 24 "Thành viên (n)" và cây người mời (hai phía): người sáng lập, nhóm "Do X mời (n)", dòng "Qua QR · 02/12 · mời thêm 6 người", người chờ duyệt kèm người mời
 * với [Duyệt] [Từ chối] (trưởng/phó), gỡ thành viên kèm tuỳ chọn "gỡ cả nhánh người họ mời", "Báo cáo spam" (truy ngược người mời, nhân viên được báo).
 */
export function GroupMemberTreeSheet({ side, conversationId, meId, onClose, onChanged }: {
  readonly side: ConnectSide;
  readonly conversationId: string;
  readonly meId: string;
  readonly onClose: () => void;
  readonly onChanged?: () => void;
}) {
  const api = useMemo(() => groupW3Api(side), [side]);
  const groupApi = useMemo(() => createGroupApi(side), [side]);
  const [tree, setTree] = useState<ConnectMemberTree>();
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  const [acting, setActing] = useState<ConnectTreeMember>();
  const [branch, setBranch] = useState(false);
  const [reason, setReason] = useState('');
  const load = useCallback(() => {
    api.tree(conversationId).then(setTree).catch((cause: unknown) => setMessage({ text: errorText(cause, 'Không tải được danh sách thành viên.'), error: true }));
  }, [api, conversationId]);
  useEffect(() => load(), [load]);

  const done = (text: string) => {
    setMessage({ text, error: false });
    setActing(undefined);
    setBranch(false);
    setReason('');
    load();
    onChanged?.();
  };
  const fail = (cause: unknown, fallback: string) => setMessage({ text: errorText(cause, fallback), error: true });
  const founderId = tree?.founder?.id ?? null;
  const canRemove = (m: ConnectTreeMember) => Boolean(tree?.canManage) && m.role !== 'owner' && m.id !== meId && !(side === 'customer' && m.type === 'staff');

  const row = (m: ConnectTreeMember) => (
    <div key={`${m.type}:${m.id}`} className={w3.row}>
      <W3Avatar seed={m.id} name={m.displayName} />
      <div className={w3.rowMain}>
        {m.id === meId ? `${m.displayName} (bạn)` : m.displayName}
        {roleTag(m) ? <span className={`${w3.tag} ${m.founder ? '' : w3.tagE}`}>{roleTag(m)}</span> : null}
        {m.type === 'staff' && side === 'customer' ? <span className={`${w3.tag} ${w3.tagE}`}>Doanh nghiệp</span> : null}
        {memberLine(m, founderId) ? <><br /><span className={w3.mut}>{memberLine(m, founderId)}</span></> : null}
        {acting?.id === m.id ? (
          <div className={w3.options} style={{ marginTop: 6 }}>
            {canRemove(m) ? (
              <>
                {m.invitedCount > 0 ? <W3Check checked={branch} onChange={setBranch}>Gỡ cả nhánh người {shortName(m.displayName)} mời ({m.invitedCount}+)</W3Check> : null}
                <button type="button" className={`${w3.btn} ${w3.btnSm} ${w3.btnDanger}`} onClick={() => void api.remove(conversationId, { memberType: m.type, memberId: m.id, includeBranch: branch }).then((r) => done(`Đã gỡ ${r.removed.length} người khỏi nhóm.`)).catch((cause: unknown) => fail(cause, 'Không gỡ được thành viên.'))}>Gỡ khỏi nhóm</button>
              </>
            ) : null}
            {m.id !== meId ? (
              <>
                <input className={w3.input} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="Lý do (tuỳ chọn)" aria-label="Lý do báo cáo" />
                <button type="button" className={`${w3.btn} ${w3.btnSm} ${w3.btnO}`} onClick={() => void api.report(conversationId, m.id, { memberType: m.type, reason }).then((r) => done(`Đã báo cáo ${m.displayName}.${r.inviterChain.length > 0 ? ` Người mời: ${r.inviterChain.map((c) => c.name).join(' ← ')}.` : ''}`)).catch((cause: unknown) => fail(cause, 'Không gửi được báo cáo.'))}>Báo cáo spam</button>
              </>
            ) : null}
            <button type="button" className={w3.textBtn} onClick={() => setActing(undefined)}>Đóng</button>
          </div>
        ) : null}
      </div>
      {m.id !== meId && acting?.id !== m.id ? <button type="button" className={w3.textBtn} aria-label={`Tuỳ chọn cho ${m.displayName}`} onClick={() => { setActing(m); setBranch(false); setReason(''); }}>⋯</button> : null}
    </div>
  );

  return (
    <W3Sheet side={side} label="Thành viên và cây người mời" title={`Thành viên (${tree?.total ?? '…'})`} onClose={onClose}>
      {message ? <p className={message.error ? w3.err : w3.ok} role={message.error ? 'alert' : 'status'}>{message.text}</p> : null}
      {tree ? (
        <div className={w3.list}>
          {tree.founder ? row(tree.founder) : null}
          {tree.groups.map((g) => (
            <div key={`${g.inviter.kind}:${g.inviter.id ?? '-'}`} className={w3.list}>
              <b className={w3.section}>{g.inviter.kind === 'company_link' ? 'Qua QR công ty' : `Do ${shortName(g.inviter.name)} mời`} ({g.members.length})</b>
              {g.members.map(row)}
            </div>
          ))}
          {tree.others.length > 0 ? (
            <div className={w3.list}>
              <b className={w3.section}>Thành viên khác ({tree.others.length})</b>
              {tree.others.map(row)}
            </div>
          ) : null}
          {tree.pending.map((p) => (
            <div key={p.customerId} className={`${w3.row} ${w3.rowPending}`}>
              <span className={w3.av} aria-hidden="true">?</span>
              <div className={w3.rowMain}>
                Chờ duyệt: {p.displayName}<br />
                <span className={w3.mut}>{p.invitedBy ? `Mời bởi ${shortName(p.invitedBy.name)}` : 'Không rõ người mời'}</span><br />
                <span className={w3.inline}>
                  <button type="button" className={w3.textBtn} onClick={() => void groupApi.decideJoin(conversationId, p.customerId, true).then(() => done(`Đã duyệt ${p.displayName}.`)).catch((cause: unknown) => fail(cause, 'Không duyệt được.'))}>[Duyệt]</button>
                  <button type="button" className={w3.textBtn} onClick={() => void groupApi.decideJoin(conversationId, p.customerId, false).then(() => done(`Đã từ chối ${p.displayName}.`)).catch((cause: unknown) => fail(cause, 'Không từ chối được.'))}>[Từ chối]</button>
                </span>
              </div>
            </div>
          ))}
          <p className={w3.mut}>Gỡ thành viên có thể kèm “gỡ cả nhánh người họ mời”. Báo cáo spam sẽ truy ngược người mời.</p>
        </div>
      ) : !message ? <p className={w3.mut}>Đang tải…</p> : null}
    </W3Sheet>
  );
}
