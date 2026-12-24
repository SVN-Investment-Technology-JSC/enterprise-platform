'use client';

import {
  CONNECT_PORTAL_PERMISSION_LABELS,
  CONNECT_PORTAL_PERMISSIONS,
  formatVndShort,
  normalizePortalPermissions,
  type ConnectCrmContactOption,
  type ConnectCrmCustomerOption,
  type ConnectCrmLinkView,
  type ConnectErpProfile,
  type ConnectPortalPermission,
  type SetConnectCrmLinkBody,
} from '@enterprise-platform/contracts-connect';
import { ChatInfoSection } from '@enterprise-platform/feature-chat';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { BarChart3 } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { erpCardApi, staffCrmApi, type ConnectCrmCapabilities } from './crm-api';
import styles from './crm-staff.module.css';
import { Dialog, Hint } from './ui-parts';
import ui from './ui.module.css';

/** Ô chọn quyền của khách trong cổng (mẫu màn 5 "Quyền người được mời"): luôn có "Chỉ xem & chat"; "Phê duyệt chứng từ" kéo theo "Xem đơn hàng / hóa đơn". */
export function PortalPermissionChecks({ value, onChange, disabled }: { readonly value: readonly ConnectPortalPermission[]; readonly onChange: (next: ConnectPortalPermission[]) => void; readonly disabled?: boolean }) {
  return (
    <div role="group" aria-label="Quyền của khách">
      {CONNECT_PORTAL_PERMISSIONS.map((permission) => (
        <label key={permission} className={styles.check}>
          <input
            type="checkbox"
            checked={value.includes(permission)}
            disabled={disabled || permission === 'chat'}
            onChange={(event) => {
              const next = event.target.checked ? [...value, permission] : value.filter((p) => p !== permission && !(permission === 'orders.view' && p === 'documents.approve'));
              onChange(normalizePortalPermissions(next));
            }}
          />
          {CONNECT_PORTAL_PERMISSION_LABELS[permission]}
        </label>
      ))}
    </div>
  );
}

/** Chọn khách hàng CRM + người liên hệ (dùng ở hộp "Gắn khách hàng CRM" và ở "Mời khách"); tìm theo phạm vi CRM của chính nhân viên. */
export function CrmCustomerPicker({ value, onChange }: { readonly value: { customer: ConnectCrmCustomerOption | null; contactId: string | null }; readonly onChange: (next: { customer: ConnectCrmCustomerOption | null; contactId: string | null }) => void }) {
  const [q, setQ] = useState('');
  const [options, setOptions] = useState<ConnectCrmCustomerOption[]>([]);
  const [contacts, setContacts] = useState<ConnectCrmContactOption[]>([]);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (value.customer) return undefined;
    const timer = setTimeout(() => void staffCrmApi.customers(q.trim()).then((items) => { setOptions(items); setError(undefined); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tìm được khách hàng CRM.')), 250);
    return () => clearTimeout(timer);
  }, [q, value.customer]);
  useEffect(() => {
    if (!value.customer) return setContacts([]);
    void staffCrmApi.contacts(value.customer.id).then(setContacts).catch(() => setContacts([]));
  }, [value.customer]);
  if (value.customer) {
    return (
      <div className={ui.stack}>
        <div className={styles.kv}>
          <b>{value.customer.code} – {value.customer.name}</b>
          <button type="button" className={ui.link} onClick={() => onChange({ customer: null, contactId: null })}>Đổi</button>
        </div>
        {contacts.length > 0 ? (
          <label className={ui.field}>
            <span className={ui.label}>Người liên hệ</span>
            <SearchableSelect
              options={[{ value: '', label: 'Không chọn' }, ...contacts.map((contact) => ({ value: contact.id, label: `${contact.fullName}${contact.title ? ` – ${contact.title}` : ''}` }))]}
              value={value.contactId ?? ''}
              clearable={false}
              searchInDropdown
              hideDropdownSearch
              onChange={(v) => onChange({ customer: value.customer, contactId: v || null })}
            />
          </label>
        ) : null}
      </div>
    );
  }
  return (
    <div className={ui.stack}>
      <input className={ui.input} aria-label="Tìm khách hàng CRM" placeholder="Tìm mã, tên, MST khách hàng CRM" value={q} onChange={(event) => setQ(event.target.value)} />
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
      <div className={styles.list} role="listbox" aria-label="Khách hàng CRM">
        {options.map((option) => (
          <button key={option.id} type="button" role="option" aria-selected={false} className={styles.option} onClick={() => onChange({ customer: option, contactId: null })}>
            <b>{option.code} – {option.name}</b>
            {option.primaryContactName || option.taxCode ? <span className={styles.small}>{[option.primaryContactName, option.taxCode ? `MST ${option.taxCode}` : null].filter(Boolean).join(' · ')}</span> : null}
          </button>
        ))}
        {options.length === 0 && !error ? <span className={`${styles.option} ${styles.small}`}>Không có khách hàng CRM nào khớp.</span> : null}
      </div>
    </div>
  );
}

/** Hộp "Gắn khách hàng CRM": chọn khách hàng + người liên hệ + quyền cổng; gợi ý sẵn theo SĐT của khách. */
export function CrmLinkDialog({ customerId, view, onClose, onSaved }: { readonly customerId: string; readonly view: ConnectCrmLinkView; readonly onClose: () => void; readonly onSaved: (view: ConnectCrmLinkView) => void }) {
  const [pick, setPick] = useState<{ customer: ConnectCrmCustomerOption | null; contactId: string | null }>(
    view.link ? { customer: { id: view.link.crmCustomerId, code: view.link.crmCustomerCode ?? '', name: view.link.crmCustomerName ?? '', taxCode: null, primaryContactName: null }, contactId: view.link.crmContactId } : { customer: null, contactId: null },
  );
  const [permissions, setPermissions] = useState<ConnectPortalPermission[]>(view.link ? [...view.portalPermissions] : ['chat', 'orders.view']);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const save = async () => {
    if (!pick.customer) return;
    setBusy(true);
    setError(undefined);
    try {
      const body: SetConnectCrmLinkBody = { crmCustomerId: pick.customer.id, crmContactId: pick.contactId, portalPermissions: permissions };
      onSaved(await staffCrmApi.setLink(customerId, body));
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không gắn được.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog label="Gắn khách hàng CRM" onClose={onClose}>
      <div className={ui.stack}>
        {!pick.customer && view.suggestions.length > 0 ? (
          <div className={styles.suggest}>
            <b>Gợi ý theo số điện thoại</b>
            {view.suggestions.map((s) => (
              <button key={`${s.crmCustomerId}:${s.crmContactId ?? ''}`} type="button" className={ui.link} style={{ textAlign: 'left' }} onClick={() => setPick({ customer: { id: s.crmCustomerId, code: s.crmCustomerCode, name: s.crmCustomerName, taxCode: null, primaryContactName: s.crmContactName }, contactId: s.crmContactId })}>
                {s.crmCustomerCode} – {s.crmCustomerName}{s.crmContactName ? ` · ${s.crmContactName}` : ''}
              </button>
            ))}
          </div>
        ) : null}
        <CrmCustomerPicker value={pick} onChange={setPick} />
        <span className={ui.label}>Quyền người được mời <Hint text="Khách chỉ thấy đơn hàng, hợp đồng, chứng từ hướng ra khách của ĐÚNG khách hàng CRM này; không thấy giá vốn, ghi chú nội bộ." /></span>
        <PortalPermissionChecks value={permissions} onChange={setPermissions} />
        {error ? <p className={ui.err} role="alert">{error}</p> : null}
        <button type="button" className={`${ui.btn} ${ui.primary}`} disabled={busy || !pick.customer} onClick={() => void save()}>{busy ? 'Đang lưu…' : 'Gắn khách'}</button>
      </div>
    </Dialog>
  );
}

/**
 * Khối "Hồ sơ ERP" ở cột thông tin khách (mẫu màn 7): KH0123 – Cty Minh Phát · Phụ trách · Công nợ · Đơn mở · Ticket/bảo hành, nút Bảng đơn hàng /
 * Gửi công nợ, đổi liên kết và quyền của khách. Khách chưa gắn: một dòng "Chưa gắn CRM" + nút "Gắn khách hàng CRM" (người có quyền).
 * Không có gì để xem hay làm (công ty chưa bật CRM, hoặc khách chưa gắn mà mình không có quyền gắn) thì không chiếm khối: chỉ còn `fallback`.
 */
export function ErpProfileSection({ customerId, conversationId, onOpenBoard, onChanged, extra, fallback }: {
  readonly customerId: string;
  readonly conversationId: string;
  /** Mở bảng điều khiển đa đơn (màn 28) của khách hàng CRM. */
  readonly onOpenBoard?: (crmCustomerId: string) => void;
  readonly onChanged?: () => void;
  /** Phần khác gắn vào CÙNG khối khi khối có nội dung (W5: bản ghi từ chat + "Tạo ticket từ chat", dạng không khung). */
  readonly extra?: ReactNode;
  /** Vẽ thay khối khi khối không có nội dung của mình (vd. mục ticket có khung riêng, tự ẩn khi trống). */
  readonly fallback?: ReactNode;
}) {
  const [caps, setCaps] = useState<ConnectCrmCapabilities | null>();
  const [view, setView] = useState<ConnectCrmLinkView | null>();
  const [profile, setProfile] = useState<ConnectErpProfile>();
  const [linking, setLinking] = useState(false);
  const [editingPermissions, setEditingPermissions] = useState(false);
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState<string>();

  const load = useCallback(() => {
    setProfile(undefined);
    void staffCrmApi.link(customerId).then((next) => {
      setView(next);
      if (next.link && next.crmAvailable) void staffCrmApi.profile(next.link.crmCustomerId).then(setProfile).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tải được hồ sơ ERP.'));
    }).catch(() => setView(null));
  }, [customerId]);
  useEffect(() => {
    setError(undefined);
    setSent(undefined);
    void staffCrmApi.capabilities().then(setCaps).catch(() => setCaps(null));
    load();
  }, [load]);

  // Đang tải: chưa vẽ gì (tránh nháy khối rồi mất).
  if (caps === undefined || (caps?.crmAvailable && view === undefined)) return null;
  if (!caps?.crmAvailable || !view || (!view.link && !view.canEdit)) return <>{fallback ?? null}</>;
  const link = view.link;
  const sendStatement = async () => {
    if (!link) return;
    setError(undefined);
    try {
      const now = new Date();
      const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const month = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
      await erpCardApi('staff').send(conversationId, { source: 'crm.receivable_statement', recordId: `${link.crmCustomerId}:${month}` });
      setSent(`Đã gửi đối chiếu công nợ T${prev.getMonth() + 1}`);
      onChanged?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không gửi được công nợ.');
    }
  };
  return (
    <ChatInfoSection title="Hồ sơ ERP">
      {link ? (
        <div className={styles.profile}>
          <span className={styles.profileName}>{profile ? `${profile.customer.code} – ${profile.customer.name}` : link.crmCustomerCode ? `${link.crmCustomerCode} – ${link.crmCustomerName ?? ''}` : 'Đang tải…'}</span>
          {profile ? (
            <>
              <div className={styles.kv}><span>Phụ trách</span><span>{profile.customer.ownerName ?? '—'}</span></div>
              {link.crmContactName ? <div className={styles.kv}><span>Người liên hệ</span><span>{link.crmContactName}</span></div> : null}
              <div className={styles.kv}><span>Công nợ</span><span>{profile.receivable ? formatVndShort(profile.receivable.balance) : '—'}</span></div>
              <div className={styles.kv}><span>Đơn mở</span><span>{profile.openOrders}</span></div>
              <div className={styles.kv}><span>Ticket</span><span>{profile.openWarranty}</span></div>
            </>
          ) : null}
          <div className={styles.kv}>
            <span>Quyền khách</span>
            <span>{view.portalPermissions.filter((p) => p !== 'chat').map((p) => CONNECT_PORTAL_PERMISSION_LABELS[p]).join(', ') || CONNECT_PORTAL_PERMISSION_LABELS.chat}</span>
          </div>
          {editingPermissions ? (
            <PortalPermissionChecks
              value={view.portalPermissions}
              onChange={(next) => void staffCrmApi.setPermissions(customerId, next).then((saved) => { setView(saved); onChanged?.(); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không lưu được quyền.'))}
            />
          ) : null}
          <div className={styles.buttons}>
            <button type="button" className={`${ui.btn} ${ui.sm} ${ui.primary}`} onClick={() => (onOpenBoard ? onOpenBoard(link.crmCustomerId) : window.location.assign(`/customers?crm=${encodeURIComponent(link.crmCustomerId)}`))}>Bảng đơn hàng</button>
            {profile?.receivable ? <button type="button" className={`${ui.btn} ${ui.sm}`} title="Gửi đối chiếu công nợ tháng trước" onClick={() => void sendStatement()}><BarChart3 size={14} aria-hidden="true" /> Gửi công nợ</button> : null}
            {view.canEdit ? <button type="button" className={`${ui.btn} ${ui.sm}`} onClick={() => setEditingPermissions((v) => !v)}>{editingPermissions ? 'Xong' : 'Quyền khách'}</button> : null}
            {view.canEdit ? <button type="button" className={ui.link} onClick={() => setLinking(true)}>Đổi liên kết</button> : null}
          </div>
        </div>
      ) : (
        <div className={styles.profile}>
          <div className={styles.kv} style={{ alignItems: 'center' }}>
            <span>Chưa gắn CRM</span>
            <button type="button" className={`${ui.btn} ${ui.sm}`} onClick={() => setLinking(true)}>Gắn khách hàng CRM</button>
          </div>
          {view.suggestions.length > 0 ? <span className={styles.small}>Gợi ý: {view.suggestions.map((s) => `${s.crmCustomerCode} – ${s.crmCustomerName}`).join('; ')}</span> : null}
        </div>
      )}
      {sent ? <p className={`${ui.small} ${ui.okText}`} role="status">{sent}</p> : null}
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
      {linking ? <CrmLinkDialog customerId={customerId} view={view} onClose={() => setLinking(false)} onSaved={(next) => { setView(next); load(); onChanged?.(); }} /> : null}
      {extra}
    </ChatInfoSection>
  );
}
