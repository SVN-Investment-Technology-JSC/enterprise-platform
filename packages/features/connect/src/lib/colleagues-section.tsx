'use client';

import type { ConnectColleague, ConnectColleaguesResponse, MyColleagueRequestStatus } from '@enterprise-platform/contracts-connect';
import { useEffect, useState } from 'react';
import { useConnectRealtime } from './connect-realtime';
import { customerW3Api } from './w3-api';
import { errorText, sideClass, W3Avatar } from './w3-parts';
import w3 from './w3.module.css';

const RELATION_LABEL: Record<ConnectColleague['relation'], string> = { same_company: 'Cùng công ty', invited_by_me: 'Bạn mời', invited_me: 'Người mời bạn' };

/**
 * Danh bạ › người cùng công ty của tôi ở doanh nghiệp này (phần W1 gắn vào tab "Danh bạ"): cùng khách hàng CRM, người mình mời, người mời mình.
 * Chỉ tên và quan hệ (không số điện thoại). `onInvite`: nút "＋ Mời đồng nghiệp" (mở màn 5); `onOpen`: bấm một người (W1 tự quyết mở gì).
 */
export function ColleaguesSection({ onInvite, onOpen }: { readonly onInvite?: () => void; readonly onOpen?: (colleague: ConnectColleague) => void }) {
  const [data, setData] = useState<ConnectColleaguesResponse>();
  const [error, setError] = useState<string>();
  const load = () => customerW3Api.colleagues().then((value) => { setData(value); setError(undefined); }).catch((cause: unknown) => setError(errorText(cause, 'Không tải được đồng nghiệp.')));
  useEffect(() => {
    void load();
  }, []);
  useConnectRealtime('customer', () => void load(), 120_000);
  return (
    <section className={`${sideClass('customer')} ${w3.screen}`} aria-label="Đồng nghiệp">
      <div className={w3.body} style={{ paddingTop: 4 }}>
        <b className={w3.section}>Đồng nghiệp{data?.companyName ? ` · ${data.companyName}` : ''}</b>
        {error ? <p className={w3.err} role="alert">{error}</p> : null}
        {!data && !error ? <span className={w3.mut}>Đang tải…</span> : null}
        {data && data.items.length === 0 ? <span className={w3.mut}>Chưa có đồng nghiệp nào trong kênh. Mời người cùng công ty để cùng trao đổi với doanh nghiệp.</span> : null}
        {data?.items.map((c) => (
          <div key={c.id} className={w3.row} role={onOpen ? 'button' : undefined} tabIndex={onOpen ? 0 : undefined} style={onOpen ? { cursor: 'pointer' } : undefined}
            onClick={onOpen ? () => onOpen(c) : undefined} onKeyDown={onOpen ? (e) => { if (e.key === 'Enter') onOpen(c); } : undefined}>
            <W3Avatar seed={c.id} name={c.displayName} />
            <span className={w3.rowMain}>{c.displayName}</span>
            <span className={`${w3.tag} ${c.relation === 'same_company' ? '' : w3.tagE}`}>{RELATION_LABEL[c.relation]}</span>
          </div>
        ))}
        {data?.canInvite && onInvite ? <button type="button" className={`${w3.btn} ${w3.btnO}`} onClick={onInvite}>＋ Mời đồng nghiệp</button> : null}
      </div>
    </section>
  );
}

/** Khách vào bằng link mời đồng nghiệp đang CHỜ DUYỆT: hiện thông báo (tự ẩn khi không chờ). Gắn ở đầu danh sách trò chuyện của cổng khách. */
export function ColleaguePendingNotice({ onApproved }: { readonly onApproved?: () => void }) {
  const [status, setStatus] = useState<MyColleagueRequestStatus>();
  const load = () =>
    customerW3Api
      .myColleagueStatus()
      .then((value) => {
        setStatus((previous) => {
          if (previous?.pending && !value.pending) onApproved?.();
          return value;
        });
      })
      .catch(() => undefined);
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useConnectRealtime('customer', () => void load(), 30_000);
  if (!status?.pending) return null;
  return (
    <div className={sideClass('customer')} style={{ padding: '6px 10px' }}>
      <div className={w3.notice} role="status">
        <b>Đang chờ duyệt vào kênh</b>
        <span>{status.inviterName ? `${status.inviterName} hoặc doanh nghiệp` : 'Doanh nghiệp'} sẽ duyệt yêu cầu của bạn. Khi được duyệt, cuộc trò chuyện sẽ hiện ở đây.</span>
      </div>
    </div>
  );
}
