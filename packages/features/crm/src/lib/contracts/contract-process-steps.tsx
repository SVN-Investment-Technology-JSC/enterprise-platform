'use client';

import {
  CONTRACT_PROCESS_LIMITS,
  CONTRACT_STEP_GATE_LABELS,
  type ContractDetail,
  type ContractStepProgress,
  type CrmPerson,
} from '@enterprise-platform/contracts-crm';
import { formatDateTime, toast } from '@enterprise-platform/shared-ui';
import { ClipboardCheck, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { Field, StatusPill } from '../components/crm-ui';
import { completeContractStep, reopenContractStep } from '../crm-api';
import local from '../orders/fulfillment.module.scss';
import { personName } from '../sales.model';
import styles from '../sales.module.scss';
import { Callout, Card, ConfirmDecision } from '../ui';

/** Bước chặn (trình duyệt hoặc xác nhận) chưa xong: còn thì chưa xác nhận hợp đồng được. */
export function pendingGateSteps(steps: readonly ContractStepProgress[] | undefined): ContractStepProgress[] {
  return (steps ?? []).filter((step) => step.gate !== 'NONE' && !step.done);
}

interface Decision {
  readonly step: ContractStepProgress;
  readonly reopen: boolean;
}

/**
 * Khối "Các bước chuẩn bị" ở chi tiết hợp đồng. Đánh dấu xong và mở lại đều qua hộp xác nhận; ai được làm, còn thiếu gì do
 * máy chủ tính theo cấu hình của công ty.
 */
export function ContractProcessStepsCard({
  contract,
  people,
  onChanged,
  onOpenDocuments,
}: {
  contract: ContractDetail;
  people: readonly CrmPerson[];
  onChanged: (next: ContractDetail) => void;
  onOpenDocuments?: () => void;
}) {
  const steps = contract.processSteps ?? [];
  const [decision, setDecision] = useState<Decision>();
  const [text, setText] = useState('');
  const done = steps.filter((step) => step.done).length;

  const open = (step: ContractStepProgress, reopen: boolean) => {
    setText('');
    setDecision({ step, reopen });
  };

  async function decide({ step, reopen }: Decision) {
    const value = text.trim();
    if (reopen && !value) throw new Error('Vui lòng ghi lý do mở lại.');
    if (!reopen && step.requireNote && !value) throw new Error('Vui lòng ghi nội dung trước khi đánh dấu xong.');
    const next = reopen
      ? await reopenContractStep(contract.id, step.stepId, { reason: value })
      : await completeContractStep(contract.id, step.stepId, { note: value || null });
    onChanged(next);
    toast.success(reopen ? 'Đã mở lại bước.' : 'Đã đánh dấu xong bước.');
  }

  return (
    <Card title="Các bước chuẩn bị" subtitle={`Đã xong ${done}/${steps.length}`} icon={<ClipboardCheck size={15} />} aria-label="Các bước chuẩn bị">
      <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
        {steps.map((step) => (
          <li key={step.stepId} aria-label={step.name} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div className={local.inline}>
              <strong>{step.name}</strong>
              <StatusPill tone={step.done ? 'success' : step.blocker ? 'warning' : 'neutral'}>{step.done ? 'Đã xong' : step.blocker ? 'Còn thiếu' : 'Chưa làm'}</StatusPill>
              <span className={local.sub}>{CONTRACT_STEP_GATE_LABELS[step.gate]}</span>
              {!step.done && step.canComplete ? (
                <button type="button" className={styles.buttonGhost} disabled={Boolean(step.blocker)} title={step.blocker ?? undefined} onClick={() => open(step, false)}>
                  Đánh dấu xong
                </button>
              ) : null}
              {step.done && step.canReopen ? (
                <button type="button" className={styles.buttonGhost} onClick={() => open(step, true)}>
                  <RotateCcw size={14} aria-hidden /> Mở lại
                </button>
              ) : null}
            </div>
            {step.description ? <span className={local.sub}>{step.description}</span> : null}
            <span className={local.sub}>
              Người làm: {step.assignees.length ? step.assignees.map((assignee) => assignee.label).join(', ') : 'người có quyền sửa hợp đồng'}
              {step.requireDocument ? ` · Cần tài liệu${step.documentTypeName ? ` loại ${step.documentTypeName}` : ''}` : ''}
            </span>
            {step.done ? (
              <span>
                {step.doneBy ? personName(people, step.doneBy) : 'Hệ thống'}
                {step.doneAt ? ` · ${formatDateTime(step.doneAt)}` : ''}
              </span>
            ) : null}
            {step.note ? <p className={local.prewrap}>{step.note}</p> : null}
            {!step.done && step.blocker ? (
              <div className={local.inline}>
                <span className={local.danger}>{step.blocker}</span>
                {step.requireDocument && onOpenDocuments ? (
                  <button type="button" className={styles.linkButton} onClick={onOpenDocuments}>
                    Mở tab Tài liệu
                  </button>
                ) : null}
              </div>
            ) : null}
          </li>
        ))}
      </ol>
      {decision ? (
        <ConfirmDecision
          title={decision.reopen ? `Mở lại bước "${decision.step.name}"?` : `Đánh dấu xong bước "${decision.step.name}"?`}
          subtitle={`${contract.code} · ${contract.title}`}
          confirmLabel={decision.reopen ? 'Mở lại' : 'Đánh dấu xong'}
          onClose={() => setDecision(undefined)}
          onConfirm={() => decide(decision)}
        >
          {decision.reopen ? (
            decision.step.gate === 'SUBMIT' && contract.approval?.status === 'APPROVED' ? (
              <Callout tone="warning" title="Hợp đồng đã duyệt sẽ phải trình duyệt lại">
                Lần duyệt hiện tại hết hiệu lực. Đánh dấu xong bước này rồi trình duyệt lại.
              </Callout>
            ) : (
              <p>
                Bước trở về chưa xong.
                {decision.step.gate === 'SUBMIT'
                  ? ' Phải đánh dấu xong lại trước khi trình duyệt và xác nhận hợp đồng.'
                  : decision.step.gate === 'CONFIRM'
                    ? ' Phải đánh dấu xong lại trước khi xác nhận hợp đồng.'
                    : ''}
              </p>
            )
          ) : (
            <p>Hệ thống ghi tên bạn và thời điểm đánh dấu xong.</p>
          )}
          <Field label={decision.reopen ? 'Lý do mở lại' : 'Ghi chú'} required={decision.reopen || decision.step.requireNote} wide>
            <textarea className={styles.textarea} rows={4} maxLength={CONTRACT_PROCESS_LIMITS.note} value={text} onChange={(event) => setText(event.target.value)} />
          </Field>
        </ConfirmDecision>
      ) : null}
    </Card>
  );
}
