'use client';

import type { OpportunityDetail } from '@enterprise-platform/contracts-crm';
import { VnNumberInput } from '@enterprise-platform/shared-ui';
import { Pencil } from 'lucide-react';
import { useState } from 'react';
import { COMPETITOR_NAME_MAX, parseCompetitorInput } from '../care-notes.model';
import { CrmDialog, Field } from '../components/crm-ui';
import { errorMessage, updateOpportunity } from '../crm-api';
import { formatMoney } from '../sales.model';
import styles from '../sales.module.scss';
import { Card, InfoItem, InfoList } from '../ui';

/** Khối "Đối thủ" trên trang dự án: tên đối thủ và giá đối thủ chào (P2F-03), kèm chênh lệch với giá trị dự kiến. */
export function CompetitorPanel({
  opportunity,
  canEdit,
  onSaved,
}: {
  opportunity: OpportunityDetail;
  canEdit: boolean;
  onSaved: (saved: OpportunityDetail) => void;
}) {
  const [editing, setEditing] = useState(false);
  const gap =
    opportunity.competitorPrice !== null && opportunity.expectedValue !== null ? opportunity.expectedValue - opportunity.competitorPrice : null;

  return (
    <Card
      title="Đối thủ"
      extra={
        canEdit ? (
          <button type="button" className={styles.buttonGhost} onClick={() => setEditing(true)}>
            <Pencil size={14} /> Sửa thông tin đối thủ
          </button>
        ) : null
      }
    >
      <InfoList columns={3}>
        <InfoItem label="Đối thủ cạnh tranh">{opportunity.competitorName ?? 'Chưa nhập'}</InfoItem>
        <InfoItem label="Giá đối thủ">{formatMoney(opportunity.competitorPrice) || 'Chưa nhập'}</InfoItem>
        <InfoItem label="Giá trị dự kiến của mình so với đối thủ">
          {gap === null ? null : gap === 0 ? 'Bằng giá đối thủ' : `${gap > 0 ? 'Cao hơn' : 'Thấp hơn'} ${formatMoney(Math.abs(gap))}`}
        </InfoItem>
      </InfoList>
      {editing ? (
        <CompetitorDialog
          opportunity={opportunity}
          onClose={() => setEditing(false)}
          onSaved={(saved) => {
            onSaved(saved);
            setEditing(false);
          }}
        />
      ) : null}
    </Card>
  );
}

function CompetitorDialog({ opportunity, onClose, onSaved }: { opportunity: OpportunityDetail; onClose: () => void; onSaved: (saved: OpportunityDetail) => void }) {
  const initialName = opportunity.competitorName ?? '';
  const initialPrice = opportunity.competitorPrice === null ? '' : String(opportunity.competitorPrice);
  const [name, setName] = useState(initialName);
  const [price, setPrice] = useState(initialPrice);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();

  async function submit() {
    const parsed = parseCompetitorInput({ name, price });
    if (!parsed.ok) return setError(parsed.message);
    setSubmitting(true);
    setError(undefined);
    try {
      const saved = await updateOpportunity(opportunity.id, {
        name: opportunity.name,
        version: opportunity.version,
        competitorName: parsed.name,
        competitorPrice: parsed.price,
      });
      onSaved(saved);
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được thông tin đối thủ.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      title="Đối thủ của dự án"
      subtitle="Để trống một ô là xoá giá trị đó."
      submitting={submitting}
      dirty={name !== initialName || price !== initialPrice}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <div className={styles.fieldGrid}>
        <Field label="Tên đối thủ" wide>
          <input className={styles.input} maxLength={COMPETITOR_NAME_MAX} value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="Giá đối thủ chào (đồng)" wide>
          <VnNumberInput className={styles.input} maxDecimals={0} value={price} placeholder="0" onChange={setPrice} />
        </Field>
      </div>
    </CrmDialog>
  );
}
