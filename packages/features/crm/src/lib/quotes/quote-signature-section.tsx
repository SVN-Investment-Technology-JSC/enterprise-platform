'use client';

/**
 * Mục "Chữ ký báo giá" ở cột trái màn lập và sửa báo giá, dưới "Tổ chức báo giá". Thu gọn mặc định (một dòng tóm tắt = dòng
 * đầu của nội dung), bấm tiêu đề để mở: chỉ MỘT ô nhiều dòng. Chữ ký của người lập được tự điền sẵn từ chữ ký đã lưu của họ;
 * sửa ở đây chỉ đổi báo giá này, bấm "Lưu làm chữ ký của tôi" để các báo giá sau tự điền. Chữ ký ra bản in ở mục "Người liên
 * hệ" (hoặc biến `owner.contact` của mẫu).
 */
import { QUOTE_SIGNATURE_LIMITS } from '@enterprise-platform/contracts-crm';
import { toast } from '@enterprise-platform/shared-ui';
import { BookmarkPlus, ChevronDown, ChevronUp } from 'lucide-react';
import { useState } from 'react';
import { errorMessage, saveMyQuoteSignature } from '../crm-api';
import styles from '../sales.module.scss';
import local from './quote-workspace.module.scss';
import { buildSignature, isSignatureEmpty, signatureSummary } from './quote-signature.model';

export const SIGNATURE_SECTION_TITLE = 'Chữ ký báo giá';
export const SAVE_MY_SIGNATURE_TEXT = 'Lưu làm chữ ký của tôi';
export const SIGNATURE_PLACEHOLDER = 'Họ tên / chức danh / SĐT / email...';

export function QuoteSignatureSection({
  value,
  onChange,
  editable,
  loading = false,
}: {
  value: string;
  onChange: (next: string) => void;
  /** Báo giá còn Nháp và người xem được lập báo giá: không thì chỉ xem. */
  editable: boolean;
  /** Đang tải chữ ký đã lưu của người dùng (màn lập mới). */
  loading?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  async function saveMine() {
    const built = buildSignature(value);
    if (!built.ok) {
      toast.error(built.error);
      return;
    }
    setSaving(true);
    try {
      await saveMyQuoteSignature({ signature: built.signature });
      toast.success(built.signature ? 'Đã lưu chữ ký của bạn, các báo giá sau sẽ tự điền.' : 'Đã xoá chữ ký của bạn.');
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không lưu được chữ ký.'));
    } finally {
      setSaving(false);
    }
  }

  const summary = loading ? 'Đang tải...' : signatureSummary(value) || 'Chưa có chữ ký';
  const header = (
    <button type="button" className={local.detailsToggle} aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
      <span>{SIGNATURE_SECTION_TITLE}</span>
      {open ? null : <span className={local.detailsSummary}>{summary}</span>}
    </button>
  );

  if (!editable) {
    return (
      <section className={local.sellerCard} aria-label={SIGNATURE_SECTION_TITLE}>
        {header}
        {open ? isSignatureEmpty(value) ? <p className={local.hint}>Báo giá này chưa có chữ ký.</p> : <p className={local.preWrap}>{value}</p> : null}
      </section>
    );
  }

  return (
    <section className={local.sellerCard} aria-label={SIGNATURE_SECTION_TITLE}>
      {header}
      {open ? (
        <>
          <textarea
            className={styles.textarea}
            rows={4}
            value={value}
            maxLength={QUOTE_SIGNATURE_LIMITS.chars}
            placeholder={SIGNATURE_PLACEHOLDER}
            aria-label={SIGNATURE_SECTION_TITLE}
            onChange={(event) => onChange(event.target.value)}
          />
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
