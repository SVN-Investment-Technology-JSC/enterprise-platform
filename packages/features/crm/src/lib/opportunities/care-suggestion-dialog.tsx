'use client';

import type { OpportunityDetail } from '@enterprise-platform/contracts-crm';
import { toast } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { useState } from 'react';
import { CrmDialog, Field } from '../components/crm-ui';
import { createActivity, errorMessage } from '../crm-api';
import { useCrm } from '../crm-context';
import styles from '../sales.module.scss';
import { PersonSelect } from '../ui';
import {
  buildCareActivityRequest,
  defaultCareDate,
  defaultCareDescription,
  defaultCareSubject,
} from './care-suggestion.model';

/**
 * Gợi ý tạo lịch chăm sóc lại sau khi dự án Thua (P2F-01, quyết định P2-D3: chỉ gợi ý).
 * "Bỏ qua" đóng hộp thoại và không tạo gì; "Tạo lịch" tạo một hoạt động gắn dự án (và khách của dự án).
 */
export function CareSuggestionDialog({
  opportunity,
  onClose,
}: {
  opportunity: Pick<OpportunityDetail, 'id' | 'name' | 'ownerUserId'>;
  onClose: () => void;
}) {
  const { people, currentUserId } = useCrm();
  const [initial] = useState(() => ({
    assigneeUserId: opportunity.ownerUserId,
    date: defaultCareDate(),
    subject: defaultCareSubject(opportunity.name),
    description: defaultCareDescription(),
  }));
  const [assigneeUserId, setAssigneeUserId] = useState(initial.assigneeUserId);
  const [date, setDate] = useState(initial.date);
  const [subject, setSubject] = useState(initial.subject);
  const [description, setDescription] = useState(initial.description);
  const dirty =
    assigneeUserId !== initial.assigneeUserId || date !== initial.date || subject !== initial.subject || description !== initial.description;
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();

  async function submit() {
    const request = buildCareActivityRequest({ opportunityId: opportunity.id, subject, description, assigneeUserId, date });
    if ('error' in request) return setError(request.error);
    setSubmitting(true);
    setError(undefined);
    try {
      await createActivity(request);
      toast.success('Đã tạo lịch chăm sóc lại.');
      onClose();
    } catch (cause) {
      setError(errorMessage(cause, 'Không tạo được lịch chăm sóc.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      title="Tạo lịch chăm sóc lại"
      subtitle={`Dự án "${opportunity.name}" đã chuyển sang Thua.`}
      submitLabel="Tạo lịch"
      cancelLabel="Bỏ qua"
      submitting={submitting}
      dirty={dirty}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <div className={styles.fieldGrid}>
        <Field label="Người phụ trách" required>
          <PersonSelect
            people={people}
            currentUserId={currentUserId}
            value={assigneeUserId}
            placeholder="Chọn người"
            clearable={false}
            aria-label="Người phụ trách chăm sóc"
            onChange={setAssigneeUserId}
          />
        </Field>
        <Field label="Ngày chăm sóc" required>
          <DatePickerInput value={date || undefined} onChange={setDate} height={38} aria-label="Ngày chăm sóc" />
        </Field>
        <Field label="Nội dung" required wide>
          <input className={styles.input} value={subject} maxLength={300} onChange={(event) => setSubject(event.target.value)} />
        </Field>
        <Field label="Ghi chú" wide>
          <textarea className={styles.textarea} rows={3} value={description} maxLength={4000} onChange={(event) => setDescription(event.target.value)} />
        </Field>
      </div>
    </CrmDialog>
  );
}
