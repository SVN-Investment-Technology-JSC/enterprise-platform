'use client';

/**
 * Mục "Chữ ký báo giá" ở cột trái màn lập và sửa báo giá, dưới "Tổ chức báo giá". Thu gọn mặc định (một dòng tóm tắt), bấm
 * tiêu đề để mở. Chữ ký của người lập được tự điền sẵn từ chữ ký đã lưu của họ; sửa ở đây chỉ đổi báo giá này, bấm "Lưu
 * làm chữ ký của tôi" để các báo giá sau tự điền. Chữ ký ra bản in ở biến người phụ trách (`owner.*`).
 */
import { toast } from '@enterprise-platform/shared-ui';
import { BookmarkPlus, ChevronDown, ChevronUp } from 'lucide-react';
import { useState } from 'react';
import { Field } from '../components/crm-ui';
import { errorMessage, saveMyQuoteSignature } from '../crm-api';
import styles from '../sales.module.scss';
import { InfoItem, InfoList } from '../ui';
import local from './quote-workspace.module.scss';
import { buildSignature, isSignatureStateEmpty, signatureSummary, type SignatureState } from './quote-signature.model';

export const SIGNATURE_SECTION_TITLE = 'Chữ ký báo giá';
export const SAVE_MY_SIGNATURE_TEXT = 'Lưu làm chữ ký của tôi';

export function QuoteSignatureSection({
  value,
  onChange,
  editable,
  loading = false,
}: {
  value: SignatureState;
  onChange: (next: SignatureState) => void;
  /** Báo giá còn Nháp và người xem được lập báo giá: không thì chỉ xem. */
  editable: boolean;
  /** Đang tải chữ ký đã lưu của người dùng (màn lập mới). */
  loading?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<SignatureState>) => onChange({ ...value, ...patch });

  async function saveMine() {
    const built = buildSignature(value);
    if (!built.ok) {
      toast.error(built.error);
      return;
    }
    setSaving(true);
    try {
      await saveMyQuoteSignature(built.signature ?? {});
      toast.success(built.signature ? 'Đã lưu chữ ký của bạn, các báo giá sau sẽ tự điền.' : 'Đã xoá chữ ký của bạn.');
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không lưu được chữ ký.'));
    } finally {
      setSaving(false);
    }
  }

  const header = (
    <button type="button" className={local.detailsToggle} aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
      <span>{SIGNATURE_SECTION_TITLE}</span>
      {open ? null : <span className={local.detailsSummary}>{loading ? 'Đang tải...' : signatureSummary(value)}</span>}
    </button>
  );

  if (!editable) {
    return (
      <section className={local.sellerCard} aria-label={SIGNATURE_SECTION_TITLE}>
        {header}
        {open ? (
          isSignatureStateEmpty(value) ? (
            <p className={local.hint}>Báo giá này chưa có chữ ký.</p>
          ) : (
            <InfoList columns={2}>
              <InfoItem label="Họ tên">{value.name || null}</InfoItem>
              <InfoItem label="Chức danh">{value.title || null}</InfoItem>
              <InfoItem label="Điện thoại">{value.phone || null}</InfoItem>
              <InfoItem label="Email">{value.email || null}</InfoItem>
              <InfoItem label="Dòng khác" wide>
                {value.lines ? <span className={local.preWrap}>{value.lines}</span> : null}
              </InfoItem>
            </InfoList>
          )
        ) : null}
      </section>
    );
  }

  return (
    <section className={local.sellerCard} aria-label={SIGNATURE_SECTION_TITLE}>
      {header}
      {open ? (
        <>
          <div className={styles.fieldGrid}>
            <Field label="Họ tên">
              <input className={styles.input} value={value.name} maxLength={100} onChange={(event) => set({ name: event.target.value })} />
            </Field>
            <Field label="Chức danh">
              <input className={styles.input} value={value.title} maxLength={100} onChange={(event) => set({ title: event.target.value })} />
            </Field>
            <Field label="Điện thoại">
              <input className={styles.input} value={value.phone} maxLength={30} onChange={(event) => set({ phone: event.target.value })} />
            </Field>
            <Field label="Email">
              <input className={styles.input} value={value.email} maxLength={120} onChange={(event) => set({ email: event.target.value })} />
            </Field>
            <Field label="Dòng khác (mỗi dòng một dòng in, tối đa 5)" wide>
              <textarea className={styles.textarea} rows={2} value={value.lines} onChange={(event) => set({ lines: event.target.value })} />
            </Field>
          </div>
          <div className={local.actionsRow}>
            <button type="button" className={styles.buttonGhost} disabled={saving} onClick={() => void saveMine()}>
              <BookmarkPlus size={14} aria-hidden="true" /> {SAVE_MY_SIGNATURE_TEXT}
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}
