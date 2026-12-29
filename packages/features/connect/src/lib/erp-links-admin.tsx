'use client';

import type { ConnectErpLinkAdminItem, ConnectErpLinkAdminList, ConnectErpLinkRevokeResponse } from '@enterprise-platform/contracts-connect';
import { DeleteConversationDialog, lastSeenLabel } from '@enterprise-platform/feature-chat';
import { toast } from '@enterprise-platform/shared-ui';
import { useCallback, useEffect, useState } from 'react';
import { connectJson } from './connect-api';
import { Avatar, Dialog } from './ui-parts';
import ui from './ui.module.css';

/** API quản trị liên kết tài khoản ERP (hợp đồng `connect-erp-link-admin.ts`). */
export const erpLinksAdminApi = {
  list: (): Promise<ConnectErpLinkAdminList> => Promise.resolve().then(() => connectJson<ConnectErpLinkAdminList>('staff', '/erp-links')),
  revoke: (userId: string): Promise<ConnectErpLinkRevokeResponse> => Promise.resolve().then(() => connectJson<ConnectErpLinkRevokeResponse>('staff', `/erp-links/${encodeURIComponent(userId)}/revoke`, 'POST')),
};

function usedLabel(at: string | null): string {
  if (!at) return 'Chưa dùng';
  const label = lastSeenLabel(at);
  return label === 'Ngoại tuyến' ? new Date(at).toLocaleDateString('vi-VN') : label.replace('Hoạt động', 'Dùng');
}

/** Mục trong Cài đặt Khách hàng (quản trị): số nhân viên đang là khách nơi khác bằng tài khoản ERP + nút mở danh sách. */
export function ErpLinksSection() {
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    erpLinksAdminApi.list().then((value) => { if (live) setCount(value.links.length); }).catch(() => { if (live) setCount(null); });
    return () => { live = false; };
  }, [open]);
  return (
    <div className={ui.box} data-erp-links-section="">
      <div className={ui.switchRow} style={{ justifyContent: 'space-between', cursor: 'default' }}>
        <b>Tài khoản ERP làm khách nơi khác{count !== null ? ` (${count})` : ''}</b>
        <button type="button" className={`${ui.btn} ${ui.sm}`} style={{ flex: 'none' }} onClick={() => setOpen(true)}>Xem</button>
      </div>
      {open ? <ErpLinksDialog onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

/** Danh sách nhân viên công ty mình đang là khách của doanh nghiệp khác bằng tài khoản ERP; thu hồi từng người. */
export function ErpLinksDialog({ onClose }: { readonly onClose: () => void }) {
  const [links, setLinks] = useState<readonly ConnectErpLinkAdminItem[]>();
  const [error, setError] = useState<string>();
  const [revoking, setRevoking] = useState<ConnectErpLinkAdminItem | null>(null);
  const load = useCallback(() => {
    erpLinksAdminApi.list().then((value) => { setLinks(value.links); setError(undefined); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tải được danh sách.'));
  }, []);
  useEffect(load, [load]);
  return (
    <Dialog label="Tài khoản ERP làm khách nơi khác" onClose={onClose} wide>
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
      {!links && !error ? <p className={ui.muted}>Đang tải…</p> : null}
      {links && links.length === 0 ? <p className={ui.muted}>Chưa có ai</p> : null}
      {links && links.length > 0 ? (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }} aria-label="Liên kết tài khoản ERP">
          {links.map((link) => (
            <li key={link.userId} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', minWidth: 0 }} data-erp-link={link.userId}>
              <Avatar seed={link.userId} name={link.userName} size={34} />
              <div style={{ flex: 1, minWidth: 0, display: 'grid', gap: 2 }}>
                <span style={{ display: 'flex', gap: 6, alignItems: 'center', minWidth: 0, flexWrap: 'wrap' }}>
                  <b style={{ overflowWrap: 'anywhere' }}>{link.userName}</b>
                  {link.userActive ? null : <span className={ui.tag}>Đã khoá</span>}
                </span>
                {link.companies.length === 0 ? <span className={`${ui.muted} ${ui.small}`}>Chưa vào công ty nào</span> : null}
                {link.companies.map((company) => (
                  <span key={company.tenantCode} className={`${ui.muted} ${ui.small}`} style={{ overflowWrap: 'anywhere' }}>
                    {company.tenantName} · {usedLabel(company.lastUsedAt)}
                  </span>
                ))}
              </div>
              <button type="button" className={`${ui.btn} ${ui.sm} ${ui.danger}`} style={{ flex: 'none' }} onClick={() => setRevoking(link)}>Thu hồi</button>
            </li>
          ))}
        </ul>
      ) : null}
      {revoking ? (
        <DeleteConversationDialog
          title="Thu hồi liên kết?"
          name={revoking.userName}
          description={revoking.companies.map((company) => company.tenantName).join(', ') || 'Không còn vào được bằng tài khoản ERP.'}
          confirmLabel="Thu hồi"
          busyLabel="Đang thu hồi…"
          errorFallback="Không thu hồi được."
          onConfirm={async () => {
            await erpLinksAdminApi.revoke(revoking.userId);
            setLinks((current) => current?.filter((link) => link.userId !== revoking.userId));
            try {
              toast.success('Đã thu hồi');
            } catch {
              /* không có Toaster */
            }
          }}
          onClose={() => setRevoking(null)}
        />
      ) : null}
    </Dialog>
  );
}
