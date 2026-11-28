'use client';

import { ORDER_INFO_NOTE_MAX, type SalesOrderDetail } from '@enterprise-platform/contracts-crm';
import { NotebookPen } from 'lucide-react';
import { useState } from 'react';
import { parseNoteInput } from '../care-notes.model';
import { CrmDialog, Field } from '../components/crm-ui';
import { errorMessage, saveOrderInfoNote } from '../crm-api';
import { useCrm } from '../crm-context';
import { personName } from '../sales.model';
import styles from '../sales.module.scss';
import { Card, PersonChip, formatDisplayDate } from '../ui';
import local from './fulfillment.module.scss';

/** Thẻ "Ghi chú thông tin đơn hàng" ở cột tóm tắt của chi tiết đơn bán: hiện người ghi và thời điểm (P2F-03). */
export function OrderInfoNote({
  order,
  canEdit,
  onSaved,
}: {
  order: SalesOrderDetail;
  canEdit: boolean;
  onSaved: (saved: SalesOrderDetail) => void;
}) {
  const { people } = useCrm();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const editable = canEdit && order.status !== 'CANCELLED';

  function open() {
    setText(order.infoNote ?? '');
    setError(undefined);
    setEditing(true);
  }

  async function submit() {
    const parsed = parseNoteInput(text, ORDER_INFO_NOTE_MAX, 'Ghi chú thông tin đơn hàng');
    if (!parsed.ok) return setError(parsed.message);
    setSubmitting(true);
    setError(undefined);
    try {
      onSaved(await saveOrderInfoNote(order.id, { revision: order.revision, infoNote: parsed.value }));
      setEditing(false);
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được ghi chú.'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card
      title="Ghi chú thông tin đơn hàng"
      icon={<NotebookPen size={15} />}
      extra={
        editable ? (
          <button type="button" className={styles.linkButton} onClick={open}>
            {order.infoNote ? 'Sửa' : 'Thêm ghi chú'}
          </button>
        ) : undefined
      }
    >
      {order.infoNote ? <p className={local.prewrap}>{order.infoNote}</p> : <p className={local.sub}>Chưa có ghi chú.</p>}
      {order.infoNote && order.infoNotedAt ? (
        <PersonChip
          name={order.infoNotedBy ? personName(people, order.infoNotedBy) : 'Hệ thống'}
          userId={order.infoNotedBy}
          sub={formatDisplayDate(order.infoNotedAt, true)}
          size={22}
        />
      ) : null}
      <CrmDialog
        open={editing}
        title="Ghi chú thông tin đơn hàng"
        subtitle={`Đơn ${order.code}`}
        submitting={submitting}
        dirty={text !== (order.infoNote ?? '')}
        error={error}
        onClose={() => setEditing(false)}
        onSubmit={submit}
      >
        <Field label="Ghi chú" wide hint={`${text.length.toLocaleString('vi-VN')} / ${ORDER_INFO_NOTE_MAX.toLocaleString('vi-VN')} ký tự`}>
          <textarea className={styles.textarea} rows={6} maxLength={ORDER_INFO_NOTE_MAX} value={text} onChange={(event) => setText(event.target.value)} />
        </Field>
      </CrmDialog>
    </Card>
  );
}
