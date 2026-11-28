'use client';

import { BUSINESS_PLAN_STATUS_LABELS, type OpportunityDetail } from '@enterprise-platform/contracts-crm';
import { VnNumberInput } from '@enterprise-platform/shared-ui';
import { Pencil } from 'lucide-react';
import { useState } from 'react';
import { CrmDialog, Field } from '../components/crm-ui';
import { errorMessage, updateOpportunity } from '../crm-api';
import { formatMoney } from '../sales.model';
import styles from '../sales.module.scss';
import { Callout, Card, InfoItem, InfoList } from '../ui';
import { compareEstimateWithPlan, parseEstimateInput, planFiguresOf, summarizeEstimate } from './estimate.model';

const amountText = (value: number | null) => (value === null ? '' : String(value));

/**
 * Khối "Dự toán" trên trang dự án: tổng giá trị dự toán, giá vốn dự kiến, lợi nhuận, và đối chiếu với phương án kinh
 * doanh (PAKD) mới nhất khi đã có. File dự toán đính ở tab Tài liệu với loại tài liệu "Dự toán" (mã ESTIMATE).
 */
export function EstimatePanel({
  opportunity,
  canEdit,
  onSaved,
}: {
  opportunity: OpportunityDetail;
  canEdit: boolean;
  onSaved: (saved: OpportunityDetail) => void;
}) {
  const [editing, setEditing] = useState(false);
  const summary = summarizeEstimate(opportunity.estimateTotalValue, opportunity.estimateCostValue);
  const businessPlan = opportunity.latestBusinessPlan ?? null;
  const comparison = compareEstimateWithPlan(opportunity.estimateTotalValue, opportunity.estimateCostValue, planFiguresOf(businessPlan));

  return (
    <Card
      title="Dự toán"
      subtitle="File dự toán đính ở tab Tài liệu, loại tài liệu Dự toán."
      extra={
        canEdit ? (
          <button type="button" className={styles.buttonGhost} onClick={() => setEditing(true)}>
            <Pencil size={14} /> Sửa dự toán
          </button>
        ) : null
      }
    >
      <InfoList columns={3}>
        <InfoItem label="Tổng giá trị dự toán">{formatMoney(opportunity.estimateTotalValue) || 'Chưa nhập'}</InfoItem>
        <InfoItem label="Giá vốn dự kiến">{formatMoney(opportunity.estimateCostValue) || 'Chưa nhập'}</InfoItem>
        <InfoItem label="Lợi nhuận dự kiến">
          {summary ? `${formatMoney(summary.profit)}${summary.marginPercent === null ? '' : ` (${summary.marginPercent}%)`}` : null}
        </InfoItem>
      </InfoList>
      {businessPlan ? (
        <InfoList columns={3}>
          <InfoItem label="PAKD đối chiếu">
            {businessPlan.quoteCode} · phiên bản {businessPlan.versionNo} · {BUSINESS_PLAN_STATUS_LABELS[businessPlan.status]}
          </InfoItem>
          <InfoItem label="Doanh thu theo PAKD">{formatMoney(businessPlan.revenue)}</InfoItem>
          {businessPlan.costVisible && businessPlan.totalCost !== null ? <InfoItem label="Tổng chi phí theo PAKD">{formatMoney(businessPlan.totalCost)}</InfoItem> : null}
        </InfoList>
      ) : null}
      <Callout tone={comparison.status === 'DIFFERENT' ? 'warning' : comparison.status === 'MATCH' ? 'success' : 'info'} title={comparison.message}>
        {comparison.status === 'DIFFERENT' ? (
          <span>
            {comparison.totalDelta !== null ? `Tổng giá trị lệch ${formatMoney(comparison.totalDelta)}. ` : ''}
            {comparison.costDelta !== null ? `Giá vốn lệch ${formatMoney(comparison.costDelta)}.` : ''}
          </span>
        ) : null}
      </Callout>
      {editing ? (
        <EstimateDialog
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

function EstimateDialog({ opportunity, onClose, onSaved }: { opportunity: OpportunityDetail; onClose: () => void; onSaved: (saved: OpportunityDetail) => void }) {
  const initialTotal = amountText(opportunity.estimateTotalValue);
  const initialCost = amountText(opportunity.estimateCostValue);
  const [total, setTotal] = useState(initialTotal);
  const [cost, setCost] = useState(initialCost);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const preview = summarizeEstimate(total ? Number(total) : null, cost ? Number(cost) : null);

  async function submit() {
    const parsed = parseEstimateInput({ total, cost });
    if (!parsed.ok) return setError(parsed.message);
    setSubmitting(true);
    setError(undefined);
    try {
      const saved = await updateOpportunity(opportunity.id, {
        name: opportunity.name,
        version: opportunity.version,
        estimateTotalValue: parsed.total,
        estimateCostValue: parsed.cost,
      });
      onSaved(saved);
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được dự toán.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      title="Dự toán của dự án"
      subtitle="Để trống một ô là xoá giá trị đó."
      submitting={submitting}
      dirty={total !== initialTotal || cost !== initialCost}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <div className={styles.fieldGrid}>
        <Field label="Tổng giá trị dự toán (đồng)" wide>
          <VnNumberInput className={styles.input} maxDecimals={0} value={total} placeholder="0" onChange={setTotal} />
        </Field>
        <Field label="Giá vốn dự kiến của dự toán (đồng)" wide>
          <VnNumberInput className={styles.input} maxDecimals={0} value={cost} placeholder="0" onChange={setCost} />
        </Field>
      </div>
      {preview ? (
        <Callout tone={preview.profit < 0 ? 'warning' : 'info'}>
          Lợi nhuận dự kiến: <strong>{formatMoney(preview.profit)}</strong>
          {preview.marginPercent === null ? '' : ` (${preview.marginPercent}%)`}
        </Callout>
      ) : null}
    </CrmDialog>
  );
}
