'use client';

import { PARTNER_GROUP_INVITE_MAX, type PartnerColleagueStatus, type PartnerGroupInviteOptions } from '@enterprise-platform/contracts-connect';
import { useCallback, useEffect, useState } from 'react';
import { partnerApi } from './partner-api';
import { errorText, W3Avatar, W3Check, W3Sheet } from './w3-parts';
import w3 from './w3.module.css';

const STATUS_LABEL: Readonly<Record<PartnerColleagueStatus, string | null>> = {
  available: null,
  invited: 'Đã mời',
  pending: 'Chờ duyệt',
  member: 'Trong nhóm',
};

const foldText = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase();

/**
 * "Mời đồng nghiệp" trong thông tin nhóm khi người dùng ERP đang là KHÁCH của doanh nghiệp khác (cầu nối `partner/<mã-dn>`): chọn người trong danh bạ ERP công ty mình,
 * máy chủ tạo link nhóm và báo chuông từng người (người được mời tự bấm nhận bằng tài khoản ERP). Người đã trong nhóm / chờ duyệt không chọn được.
 */
export function PartnerColleagueInviteSheet({ tenantCode, conversationId, onClose }: {
  readonly tenantCode: string;
  readonly conversationId: string;
  readonly onClose: () => void;
}) {
  const [options, setOptions] = useState<PartnerGroupInviteOptions>();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [sending, setSending] = useState(false);

  const load = useCallback(() => {
    partnerApi.groupInviteOptions(tenantCode, conversationId)
      .then((value) => {
        setOptions(value);
        setError(undefined);
      })
      .catch((cause: unknown) => setError(errorText(cause, 'Không tải được danh bạ.')));
  }, [tenantCode, conversationId]);
  useEffect(() => load(), [load]);

  const needle = foldText(query.trim());
  const shown = (options?.colleagues ?? []).filter((c) => !needle || foldText([c.displayName, c.jobTitle, c.unitName].filter(Boolean).join(' ')).includes(needle));
  const toggle = (userId: string, on: boolean) =>
    setPicked((current) => {
      const next = new Set(current);
      if (on && next.size < PARTNER_GROUP_INVITE_MAX) next.add(userId);
      else next.delete(userId);
      return next;
    });

  const send = async () => {
    if (picked.size === 0 || sending) return;
    setSending(true);
    setError(undefined);
    try {
      const result = await partnerApi.groupInvite({ tenantCode, conversationId, userIds: [...picked] });
      setPicked(new Set());
      setDone(result.invited === 0 ? 'Không có ai cần mời.' : `Đã gửi lời mời ${result.invited} người.${result.requireApproval ? ' Trưởng/phó nhóm sẽ duyệt.' : ''}`);
      load();
    } catch (cause) {
      setError(errorText(cause, 'Không gửi được lời mời.'));
    } finally {
      setSending(false);
    }
  };

  return (
    <W3Sheet
      side="customer"
      label="Mời đồng nghiệp vào nhóm"
      title="Mời đồng nghiệp"
      onClose={onClose}
      action={<button type="button" disabled={picked.size === 0 || sending} onClick={() => void send()}>{picked.size > 0 ? `Mời (${picked.size})` : 'Mời'}</button>}
    >
      {options ? <span className={w3.mut}>{options.companyName || 'Công ty mình'} → {options.groupTitle}</span> : null}
      {options && !options.canInvite ? <p className={w3.mut}>Chỉ trưởng/phó nhóm mời được.</p> : null}
      {options?.canInvite ? (
        <>
          <input className={w3.input} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Tìm" aria-label="Tìm đồng nghiệp" />
          {options.requireApproval ? <span className={w3.mut}>Cần trưởng/phó nhóm duyệt</span> : null}
          {shown.length === 0 ? <span className={w3.mut}>Không có</span> : null}
          {shown.map((c) => {
            const locked = c.status === 'member' || c.status === 'pending';
            const tag = STATUS_LABEL[c.status];
            return (
              <div key={c.userId} className={w3.row}>
                <W3Check checked={picked.has(c.userId)} disabled={locked} onChange={locked ? undefined : (on) => toggle(c.userId, on)} label={`Chọn ${c.displayName}`} />
                <W3Avatar seed={c.userId} name={c.displayName} />
                <span className={w3.rowMain}>
                  {c.displayName}
                  {tag ? <span className={w3.tag}>{tag}</span> : null}
                  {c.jobTitle || c.unitName ? <span className={w3.mut}> · {[c.jobTitle, c.unitName].filter(Boolean).join(' · ')}</span> : null}
                </span>
              </div>
            );
          })}
        </>
      ) : null}
      {!options && !error ? <p className={w3.mut}>Đang tải…</p> : null}
      {done ? <p className={w3.ok} role="status">{done}</p> : null}
      {error ? <p className={w3.err} role="alert">{error}</p> : null}
    </W3Sheet>
  );
}
