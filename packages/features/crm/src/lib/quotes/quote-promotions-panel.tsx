'use client';

import type {
  OpportunityPromotion,
  QuotePromotionSnapshot,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { useEffect, useMemo, useState } from 'react';
import {
  errorMessage,
  listOpportunityPromotions,
  saveQuotePromotions,
} from '../crm-api';
import {
  PROMOTION_NOT_DEDUCTED_NOTE,
  QUOTE_PROMOTIONS_NO_PROJECT,
  promotionOption,
  sameIdSet,
  snapshotLabel,
} from '../promotions.model';
import styles from '../sales.module.scss';
import { EmptyState, IconAction } from '../ui';
import local from './quote-workspace.module.scss';
import { Gift, X } from 'lucide-react';

/**
 * Khuyến mãi của báo giá: chọn nhiều từ tập của dự án, lưu một lần (PUT thay toàn bộ) kèm `revision`.
 * Khoá khi `editable = false` (phiên bản không phải Nháp hoặc không có quyền): chỉ hiện ảnh chụp đã áp.
 */
export function QuotePromotionsPanel({
  quoteId,
  opportunityId,
  versionNo,
  revision,
  applied,
  editable,
  onSaved,
}: {
  quoteId: string;
  opportunityId: string | null;
  versionNo: number;
  revision: number;
  applied: readonly QuotePromotionSnapshot[];
  editable: boolean;
  /** Gọi sau khi lưu để màn cha tải lại báo giá (lấy `revision` mới). */
  onSaved: () => void;
}) {
  const [projectSet, setProjectSet] = useState<readonly OpportunityPromotion[]>(
    [],
  );
  const [chosen, setChosen] = useState<string[]>(
    applied.map((item) => item.catalogId),
  );
  const [picker, setPicker] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  const appliedKey = applied.map((item) => item.catalogId).join(',');
  useEffect(() => {
    setChosen(appliedKey ? appliedKey.split(',') : []);
  }, [appliedKey, revision]);

  useEffect(() => {
    if (!editable || !opportunityId) return;
    listOpportunityPromotions(opportunityId)
      .then((rows) => {
        setProjectSet(rows);
        setError(undefined);
      })
      .catch((cause) =>
        setError(errorMessage(cause, 'Không tải được khuyến mãi của dự án.')),
      );
  }, [editable, opportunityId]);

  const labelOf = useMemo(() => {
    const labels = new Map<string, string>();
    for (const item of applied) labels.set(item.catalogId, snapshotLabel(item));
    for (const item of projectSet)
      labels.set(
        item.catalog.id,
        snapshotLabel({ ...item.catalog, catalogId: item.catalog.id }),
      );
    return labels;
  }, [applied, projectSet]);
  const options = useMemo(
    () =>
      projectSet
        .filter(
          (item) => item.catalog.effective && !chosen.includes(item.catalog.id),
        )
        .map((item) => promotionOption(item.catalog)),
    [projectSet, chosen],
  );
  const dirty = !sameIdSet(
    chosen,
    applied.map((item) => item.catalogId),
  );

  async function save() {
    setSaving(true);
    setError(undefined);
    try {
      await saveQuotePromotions(quoteId, versionNo, {
        catalogIds: chosen,
        revision,
      });
      toast.success('Đã lưu khuyến mãi của báo giá.');
      onSaved();
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được khuyến mãi của báo giá.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={local.block} aria-label="Khuyến mãi">
      <div className={local.blockHead}>
        <div>
          <h3 className={local.blockTitle}>Khuyến mãi</h3>
          <p className={local.hint}>{PROMOTION_NOT_DEDUCTED_NOTE}</p>
        </div>
      </div>
      {!opportunityId ? (
        <p className={local.hint}>{QUOTE_PROMOTIONS_NO_PROJECT}</p>
      ) : null}
      {error ? <p className={styles.alert}>{error}</p> : null}
      {editable && opportunityId ? (
        <>
          {chosen.length ? (
            <ul className={local.itemList} aria-label="Khuyến mãi đã chọn">
              {chosen.map((id) => (
                <li key={id} className={local.item}>
                  <span className={local.itemMain}>
                    <Gift size={15} aria-hidden="true" className={local.itemIcon} />
                    <span className={local.itemTitle}>{labelOf.get(id) ?? id}</span>
                  </span>
                  <IconAction
                    label="Bỏ chọn"
                    icon={<X size={15} />}
                    danger
                    onClick={() =>
                      setChosen((current) =>
                        current.filter((item) => item !== id),
                      )
                    }
                  />
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState compact title="Chưa chọn khuyến mãi nào" icon={<Gift size={20} />} />
          )}
          <SearchableSelect
            height={38}
            options={options}
            value={picker}
            placeholder="Thêm khuyến mãi của dự án"
            emptyText="Dự án không còn khuyến mãi nào để chọn. Thêm ở chi tiết dự án."
            onChange={(next) => {
              if (!next) return;
              setChosen((current) =>
                current.includes(next) ? current : [...current, next],
              );
              setPicker('');
            }}
          />
          <div className={local.actionsRow}>
            <button
              type="button"
              className={styles.buttonPrimary}
              disabled={!dirty || saving}
              onClick={() => void save()}
            >
              Lưu khuyến mãi
            </button>
            {dirty ? <span className={local.unsaved}>Có thay đổi chưa lưu</span> : null}
          </div>
        </>
      ) : applied.length ? (
        <ul className={local.itemList} aria-label="Khuyến mãi đã áp">
          {applied.map((item) => (
            <li key={item.catalogId} className={local.item}>
              <span className={local.itemMain}>
                <Gift size={15} aria-hidden="true" className={local.itemIcon} />
                <span className={local.itemTitle}>{snapshotLabel(item)}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : opportunityId ? (
        <EmptyState compact title="Phiên bản này không có khuyến mãi" icon={<Gift size={20} />} />
      ) : null}
    </section>
  );
}
