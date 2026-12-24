'use client';

import { CONNECT_PROMOTION_CONTENT_MAX, CONNECT_PROMOTION_TITLE_MAX, formatDate, type ConnectCrmCustomerOption, type ConnectPromotionAudience, type ConnectPromotionView } from '@enterprise-platform/contracts-connect';
import type { CrmPortalPromotion } from '@enterprise-platform/contracts-integration';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Gift } from 'lucide-react';
import { useEffect, useState } from 'react';
import { staffCrmApi } from './crm-api';
import styles from './crm-staff.module.css';
import { CrmCustomerPicker } from './erp-profile';
import { buildPromotionPreview } from './promotion-preview';
import { ConnectErpCard } from './erp-card';
import { Dialog } from './ui-parts';
import ui from './ui.module.css';

type AudienceKind = ConnectPromotionAudience['kind'];

const AUDIENCE_LABELS: Record<AudienceKind, string> = {
  all: 'Tất cả khách đã gắn CRM',
  groups: 'Theo nhóm khách hàng',
  customers: 'Chọn từng khách hàng',
};

/**
 * "Thông báo chương trình khuyến mãi" (sơ đồ của user, nhân viên có quyền `connect.promotion.send`): soạn tiêu đề, nội dung, ảnh, thời hạn, chương trình ở
 * danh mục CRM (tuỳ chọn), chọn đối tượng (tất cả / nhóm khách hàng / từng khách), xem trước thẻ và số khách nhận, gửi → mỗi khách nhận một thẻ 🎁 ở kênh chính
 * kèm thông báo đẩy. Hạn mức đợt/ngày và số khách/đợt ở Cài đặt Khách hàng.
 */
export function PromotionComposerDialog({ onClose }: { readonly onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [validFrom, setValidFrom] = useState('');
  const [validTo, setValidTo] = useState('');
  const [crmPromotionId, setCrmPromotionId] = useState('');
  const [catalog, setCatalog] = useState<CrmPortalPromotion[]>([]);
  const [kind, setKind] = useState<AudienceKind>('all');
  const [groups, setGroups] = useState<{ id: string; name: string; customerCount: number }[]>([]);
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [customers, setCustomers] = useState<ConnectCrmCustomerOption[]>([]);
  const [count, setCount] = useState<{ recipients: number; skipped: number }>();
  const [history, setHistory] = useState<ConnectPromotionView[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();

  useEffect(() => {
    void staffCrmApi.promotionCatalog().then(setCatalog).catch(() => setCatalog([]));
    void staffCrmApi.groups().then(setGroups).catch(() => setGroups([]));
    void staffCrmApi.promotions().then(setHistory).catch(() => setHistory([]));
  }, []);

  const audience = (): ConnectPromotionAudience =>
    kind === 'all' ? { kind } : kind === 'groups' ? { kind, groupIds } : { kind, crmCustomerIds: customers.map((c) => c.id) };
  const valid = title.trim() && content.trim() && (kind === 'all' || (kind === 'groups' ? groupIds.length > 0 : customers.length > 0));
  const crmPromotion = catalog.find((p) => p.id === crmPromotionId) ?? null;

  useEffect(() => setCount(undefined), [kind, groupIds, customers]);

  const preview = () => void staffCrmApi.previewPromotion(audience()).then(setCount).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không đếm được số khách.'));
  const send = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await staffCrmApi.sendPromotion({ title: title.trim(), content: content.trim(), imageUrl: imageUrl.trim() || null, validFrom: validFrom || null, validTo: validTo || null, crmPromotionId: crmPromotionId || null, audience: audience() });
      setDone(`Đã gửi tới ${result.recipients} khách${result.skipped ? ` (bỏ qua ${result.skipped} khách tắt nhận khuyến mãi hoặc chưa vào)` : ''}.`);
      setHistory(await staffCrmApi.promotions().catch(() => history));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không gửi được.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog label="Thông báo chương trình khuyến mãi" wide onClose={onClose}>
      <div className={ui.stack}>
        <label className={ui.field}>
          <span className={ui.label}>Tiêu đề</span>
          <input className={ui.input} maxLength={CONNECT_PROMOTION_TITLE_MAX} value={title} placeholder="VD: Giảm 10% gói bảo trì 2027" onChange={(event) => setTitle(event.target.value)} />
        </label>
        <label className={ui.field}>
          <span className={ui.label}>Nội dung</span>
          <textarea className={ui.input} rows={4} maxLength={CONNECT_PROMOTION_CONTENT_MAX} value={content} onChange={(event) => setContent(event.target.value)} />
        </label>
        <label className={ui.field}>
          <span className={ui.label}>Ảnh (đường dẫn https, không bắt buộc)</span>
          <input className={ui.input} inputMode="url" value={imageUrl} placeholder="https://…" onChange={(event) => setImageUrl(event.target.value)} />
        </label>
        <div className={styles.filters}>
          <label className={styles.check}>Áp dụng từ <input type="date" value={validFrom} onChange={(event) => setValidFrom(event.target.value)} /></label>
          <label className={styles.check}>đến <input type="date" value={validTo} onChange={(event) => setValidTo(event.target.value)} /></label>
        </div>
        {catalog.length > 0 ? (
          <label className={ui.field}>
            <span className={ui.label}>Chương trình ở danh mục CRM (tuỳ chọn)</span>
            <SearchableSelect
              options={[{ value: '', label: 'Không gắn' }, ...catalog.map((p) => ({ value: p.id, label: `${p.code} – ${p.name}` }))]}
              value={crmPromotionId}
              placeholder="Không gắn"
              clearable={false}
              searchInDropdown
              onChange={(v) => setCrmPromotionId(v)}
            />
          </label>
        ) : null}
        <span className={ui.label}>Gửi tới</span>
        <div role="radiogroup" aria-label="Đối tượng nhận">
          {(Object.keys(AUDIENCE_LABELS) as AudienceKind[]).map((key) => (
            <label key={key} className={styles.check}>
              <input type="radio" name="promotion-audience" checked={kind === key} onChange={() => setKind(key)} />
              {AUDIENCE_LABELS[key]}
            </label>
          ))}
        </div>
        {kind === 'groups' ? (
          <div role="group" aria-label="Nhóm khách hàng">
            {groups.map((group) => (
              <label key={group.id} className={styles.check}>
                <input type="checkbox" checked={groupIds.includes(group.id)} onChange={(event) => setGroupIds(event.target.checked ? [...groupIds, group.id] : groupIds.filter((id) => id !== group.id))} />
                {group.name} <span className={styles.small}>({group.customerCount} khách hàng)</span>
              </label>
            ))}
            {groups.length === 0 ? <span className={styles.small}>Chưa có nhóm khách hàng ở CRM.</span> : null}
          </div>
        ) : null}
        {kind === 'customers' ? (
          <>
            <div className={ui.chips}>
              {customers.map((c) => (
                <span key={c.id} className={ui.tag}>{c.code} – {c.name} <button type="button" className={ui.link} aria-label={`Bỏ ${c.name}`} onClick={() => setCustomers(customers.filter((x) => x.id !== c.id))}>×</button></span>
              ))}
            </div>
            <CrmCustomerPicker value={{ customer: null, contactId: null }} onChange={(next) => next.customer && !customers.some((c) => c.id === next.customer?.id) && setCustomers([...customers, next.customer])} />
          </>
        ) : null}
        {title.trim() && content.trim() ? (
          <>
            <span className={ui.label}>Xem trước</span>
            <ConnectErpCard card={buildPromotionPreview({ title: title.trim(), content: content.trim(), imageUrl: imageUrl.trim() || null, validFrom: validFrom || null, validTo: validTo || null, crmPromotion })} side="customer" />
          </>
        ) : null}
        {count ? <p className={ui.small} role="status">Sẽ gửi tới {count.recipients} khách{count.skipped ? ` · bỏ qua ${count.skipped}` : ''}.</p> : null}
        {error ? <p className={ui.err} role="alert">{error}</p> : null}
        {done ? <p className={`${ui.small} ${ui.okText}`} role="status">{done}</p> : null}
        <div className={styles.buttons}>
          <button type="button" className={`${ui.btn}`} disabled={!valid || busy} onClick={preview}>Xem số khách nhận</button>
          <button type="button" className={`${ui.btn} ${ui.primary}`} disabled={!valid || busy || Boolean(done)} onClick={() => void send()}>{busy ? 'Đang gửi…' : 'Gửi thông báo'}</button>
        </div>
        {history.length > 0 ? (
          <>
            <span className={ui.label}>Đã gửi gần đây</span>
            {history.slice(0, 10).map((item) => (
              <div key={item.id} className={styles.kv}>
                <span><Gift size={14} aria-hidden="true" /> {item.title}</span>
                <span className={styles.small}>{item.recipients} khách · {item.createdByName} · {formatDate(item.createdAt.slice(0, 10))}</span>
              </div>
            ))}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
