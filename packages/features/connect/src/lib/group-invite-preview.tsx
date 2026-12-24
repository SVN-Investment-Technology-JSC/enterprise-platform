'use client';

import type { ConnectGroupInvitePreview } from '@enterprise-platform/contracts-connect';
import { useEffect, useState } from 'react';
import { customerW3Api, shortName } from './w3-api';
import { errorText, sideClass, W3Avatar } from './w3-parts';
import w3 from './w3.module.css';

/**
 * Màn 21 "Lời mời tham gia nhóm" (người được mời mở link nhóm): ảnh/tên nhóm, số thành viên, thẻ "Được mời bởi X · Quản trị viên nhóm · mã …", lời nhắc riêng tư,
 * [Xin tham gia] [Từ chối]. Bấm "Xin tham gia" là chạy đường vào sẵn có của trang mời (`onJoin`); nhóm cần duyệt thì sau đó hiện "chờ duyệt".
 */
export function GroupInvitePreview({ tenantCode, invitationCode, onJoin, onDecline, busy, error }: {
  readonly tenantCode: string;
  readonly invitationCode: string;
  readonly onJoin: () => void;
  readonly onDecline: () => void;
  readonly busy?: boolean;
  readonly error?: string;
}) {
  const [preview, setPreview] = useState<ConnectGroupInvitePreview>();
  const [loadError, setLoadError] = useState<string>();
  useEffect(() => {
    let live = true;
    customerW3Api.invitePreview(tenantCode, invitationCode).then((value) => live && setPreview(value)).catch((cause: unknown) => live && setLoadError(errorText(cause, 'Lời mời không còn hiệu lực.')));
    return () => {
      live = false;
    };
  }, [tenantCode, invitationCode]);
  if (loadError) return <p className={w3.err} role="alert">{loadError}</p>;
  if (!preview) return <p className={w3.mut}>Đang mở lời mời…</p>;
  return (
    <div className={`${sideClass('customer')} ${w3.screen}`} style={{ borderRadius: 14, overflow: 'hidden', border: '1px solid var(--w3-line)' }} aria-label="Lời mời tham gia nhóm">
      <div className={w3.top}>Lời mời tham gia nhóm</div>
      <div className={`${w3.body} ${w3.center}`}>
        <W3Avatar seed={preview.groupTitle} name={preview.groupTitle} big />
        <h3 style={{ margin: 4 }}>{preview.groupTitle}</h3>
        <p className={w3.mut} style={{ margin: 0 }}>{preview.memberCount} thành viên</p>
        {preview.inviterName ? (
          <div className={w3.card}>
            <b>Được mời bởi {preview.inviterName}</b>
            <span className={w3.mut}>{[preview.inviterRoleLabel, `mã ${preview.code}`].filter(Boolean).join(' · ')}</span>
          </div>
        ) : null}
        <p className={w3.mut}>Khi tham gia, thành viên trong nhóm sẽ thấy tên, ảnh của bạn. Bạn không chia sẻ dữ liệu công việc.</p>
        {error ? <p className={w3.err} role="alert">{error}</p> : null}
        <button type="button" className={w3.btn} disabled={busy} onClick={onJoin}>{busy ? 'Đang gửi…' : 'Xin tham gia'}</button>
        <button type="button" className={`${w3.btn} ${w3.btnO}`} disabled={busy} onClick={onDecline}>Từ chối</button>
        <p className={w3.mut}>
          {preview.requireApproval ? `Quản trị viên nhóm${preview.inviterName ? ` (${shortName(preview.inviterName)})` : ''} sẽ duyệt trước khi bạn vào. ` : ''}Không có mã mời → không thể vào nhóm.
        </p>
      </div>
    </div>
  );
}
