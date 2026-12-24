'use client';

import { CONNECT_LINKED_DEFAULT_PERMISSIONS, localPhoneLabel, normalizePhone, type ConnectCrmCustomerOption, type ConnectPortalPermission, type ConnectStaffCapabilities, type QuickInviteResponse } from '@enterprise-platform/contracts-connect';
import { toast } from '@enterprise-platform/shared-ui';
import { MessageSquare, QrCode } from 'lucide-react';
import { useEffect, useState } from 'react';
import { staffApi } from './connect-api';
import { staffCrmApi } from './crm-api';
import { CrmCustomerPicker, PortalPermissionChecks } from './erp-profile';
import { ConnectIcon } from './connect-icon';
import styles from './connect.module.css';
import { CompanyQrPanel, LinkActions, LinkDialogHead, qrFileName } from './staff-contact';
import { Dialog } from './ui-parts';
import ui from './ui.module.css';

/** Câu trạng thái dưới tiêu đề khi máy chủ đã/chưa tự gửi lời mời tới số của khách (trung tính, không nói kênh gửi). */
export function inviteSendStatus(result: Pick<QuickInviteResponse, 'zalo' | 'outcome'>, phone: string | null): string | null {
  if (result.zalo === 'sent') return phone ? `Đã gửi lời mời tới ${localPhoneLabel(phone)}` : 'Đã gửi lời mời';
  if (result.zalo === 'failed') return 'Chưa tự gửi được, hãy sao chép link';
  return null;
}

/** Dòng phụ dưới tiêu đề: chỉ hạn dùng của link vừa cấp. */
export function quickInviteSubtitle(outcome: QuickInviteResponse['outcome']): string {
  return outcome === 'reentry' ? 'Hết hạn sau 7 ngày' : 'Hết hạn sau 48 giờ';
}

/**
 * "Mời khách" gọn: SĐT (tên không bắt buộc) → Mời → QR + "Sao chép link" + "Tải mã QR" (+ báo khi máy chủ đã tự gửi lời mời). Khách vào là hiện ngay trong danh sách chat
 * của người mời. SĐT đã là khách: chưa vào thì cấp link mới, đã vào thì cấp "link vào lại" (khách mất phiên/đổi máy) kèm nút mở trò chuyện. Dùng ở nút "Mời khách" của khung chat và màn Khách hàng.
 */
export function QuickInviteDialog({ caps, onClose, onOpenConversation, onInvited }: {
  readonly caps: ConnectStaffCapabilities;
  readonly meName?: string;
  readonly onClose: () => void;
  /** Mở trò chuyện với khách (đóng hộp thoại trước). */
  readonly onOpenConversation: (conversationId: string) => void;
  /** Đã tạo/cập nhật khách: danh sách nên tải lại. */
  readonly onInvited?: () => void;
}) {
  const [mode, setMode] = useState<'one' | 'company'>('one');
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ result: QuickInviteResponse; phone: string | null; name: string; crmLabel: string | null }>();
  // Gắn sẵn khách hàng CRM (mẫu màn 1 "Mã mời gắn sẵn với khách hàng trong ERP"): chỉ người có quyền gắn khách với CRM.
  const [canLink, setCanLink] = useState(false);
  const [crm, setCrm] = useState<{ customer: ConnectCrmCustomerOption | null; contactId: string | null }>({ customer: null, contactId: null });
  const [crmOpen, setCrmOpen] = useState(false);
  const [permissions, setPermissions] = useState<ConnectPortalPermission[]>([...CONNECT_LINKED_DEFAULT_PERMISSIONS]);
  useEffect(() => {
    void staffCrmApi.capabilities().then((c) => setCanLink(c.canLink)).catch(() => setCanLink(false));
  }, []);
  const typedPhone = phone.trim();
  const phoneOk = !typedPhone || normalizePhone(typedPhone) !== null;
  const canSubmit = !busy && phoneOk && Boolean(typedPhone || name.trim());

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError(undefined);
    try {
      const link = crm.customer ? { crmCustomerId: crm.customer.id, crmContactId: crm.contactId, portalPermissions: permissions } : null;
      const result = await staffApi.quickInvite({ ...(typedPhone ? { phone: typedPhone } : {}), ...(name.trim() ? { displayName: name.trim() } : {}), ...(link ? { crm: link } : {}) });
      onInvited?.();
      if (result.outcome === 'existing' || !result.path) {
        // Khách đã vào kênh chat: không cần link, mở luôn trò chuyện.
        try {
          toast.success('Khách đã có trong kênh chat. Mở trò chuyện.');
        } catch {
          /* không có Toaster */
        }
        onClose();
        onOpenConversation(result.conversationId);
        return;
      }
      setMade({ result, phone: typedPhone ? normalizePhone(typedPhone) : null, name: name.trim() || result.conversation.title || '', crmLabel: crm.customer ? `${crm.customer.code} – ${crm.customer.name}` : null });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không mời được.');
    } finally {
      setBusy(false);
    }
  };

  if (made && made.result.path) {
    const link = caps.portalOrigin ? `${caps.portalOrigin}${made.result.path}` : undefined;
    const status = inviteSendStatus(made.result, made.phone);
    const title = made.result.conversation.title ?? 'khách';
    return (
      <Dialog
        label={`Mời ${title}`}
        onClose={onClose}
        head={<LinkDialogHead title={made.result.outcome === 'reentry' ? `Link vào lại cho ${title}` : `Mời ${title}`} subtitle={quickInviteSubtitle(made.result.outcome)} />}
      >
        {status ? (
          <p className={made.result.zalo === 'sent' ? `${ui.small} ${ui.okText}` : ui.err} role="status" style={{ margin: 0, textAlign: 'center' }}>
            {status}
          </p>
        ) : null}
        {made.crmLabel ? <p className={ui.small} style={{ margin: 0, textAlign: 'center' }}>CRM: {made.crmLabel}</p> : null}
        {link ? (
          <LinkActions link={link} shortCode={made.result.shortCode} fileName={qrFileName(made.name && !/^\+?\d[\d\s]*$/.test(made.name) ? made.name : title, made.result.shortCode)} />
        ) : (
          <p className={ui.err} role="alert">Chưa cấu hình địa chỉ cổng khách</p>
        )}
        <div className={ui.actions}>
          <button type="button" className={ui.link} onClick={() => { onClose(); onOpenConversation(made.result.conversationId); }}>
            <MessageSquare size={14} /> Mở trò chuyện
          </button>
          <button type="button" className={ui.link} style={{ textAlign: 'right' }} onClick={() => { setMade(undefined); setPhone(''); setName(''); setCrm({ customer: null, contactId: null }); setCrmOpen(false); }}>
            Mời thêm
          </button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      label="Mời khách"
      onClose={onClose}
    >
      <div className={styles.filterBar} role="tablist" aria-label="Cách mời" style={{ margin: '0 0 4px' }}>
        <button type="button" role="tab" aria-selected={mode === 'one'} className={styles.filterTab} onClick={() => setMode('one')}>Mời một khách</button>
        <button type="button" role="tab" aria-selected={mode === 'company'} className={styles.filterTab} onClick={() => setMode('company')}>
          <ConnectIcon slot="connect.action.company-qr" icon={QrCode} size={15} /> QR công ty
        </button>
      </div>
      {mode === 'company' ? <CompanyQrPanel caps={caps} /> : (
      <form className={ui.stack} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <label className={ui.field}>
          <span className={ui.label}>Số điện thoại</span>
          <input className={ui.input} autoFocus value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="off" placeholder="0912 345 678" aria-invalid={!phoneOk} />
        </label>
        {!phoneOk ? <p className={ui.err} role="alert" style={{ margin: 0 }}>Số điện thoại chưa đúng.</p> : null}
        <label className={ui.field}>
          <span className={ui.label}>Tên</span>
          <input className={ui.input} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Không bắt buộc" />
        </label>
        {canLink ? (
          crmOpen || crm.customer ? (
            <div className={ui.stack}>
              <span className={ui.label}>Khách hàng CRM</span>
              <CrmCustomerPicker value={crm} onChange={setCrm} />
              {crm.customer ? (
                <>
                  <span className={ui.label}>Quyền người được mời</span>
                  <PortalPermissionChecks value={permissions} onChange={setPermissions} />
                </>
              ) : null}
            </div>
          ) : (
            <button type="button" className={ui.link} style={{ alignSelf: 'flex-start' }} onClick={() => setCrmOpen(true)}>+ Gắn khách hàng CRM</button>
          )
        ) : null}
        {error ? <p className={ui.err} role="alert" style={{ margin: 0 }}>{error}</p> : null}
        <button type="submit" className={`${ui.btn} ${ui.primary}`} disabled={!canSubmit}>{busy ? 'Đang mời…' : 'Mời'}</button>
      </form>
      )}
    </Dialog>
  );
}
