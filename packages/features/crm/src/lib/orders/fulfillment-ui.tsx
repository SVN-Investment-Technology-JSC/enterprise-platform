'use client';

import { MATERIAL_MISSING_LABEL, MATERIAL_RECREATED_NOTE, type CrmHistoryEntry } from '@enterprise-platform/contracts-crm';
import { History } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import { useCrm } from '../crm-context';
import { personName } from '../sales.model';
import styles from '../sales.module.scss';
import { Card, EmptyState, FlowList, PrimaryCell, Steps, formatDisplayDate, type StepItem } from '../ui';
import { historyFlow } from './fulfillment-steps';
import { contractChangeText } from '../contracts/contract.model';
import local from './fulfillment.module.scss';

/** Số từ giá trị chuẩn của `VnNumberInput` (`1250000.5`); rỗng hoặc sai trả `undefined`. */
export function canonicalNumber(value: string): number | undefined {
  const text = value.trim();
  if (!text) return undefined;
  const number = Number(text);
  return Number.isFinite(number) ? number : undefined;
}

/** Giá trị chuẩn cho `VnNumberInput` từ số đã lưu; rỗng khi không có. */
export function toCanonical(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? '' : String(value);
}

/**
 * Ô mặt hàng trong bảng dòng: tên đậm, mã mờ bên dưới, nhãn "Dịch vụ" nếu là dịch vụ. Dòng dùng vật tư đã bị xoá khỏi
 * Kho (`missing`) hiện nhãn đỏ cạnh tên; `onReplace` có thì thêm nút "Đổi vật tư" (chỉ truyền khi luật cho sửa dòng).
 */
export function MaterialCell({
  code,
  name,
  kind,
  extra,
  missing = false,
  recreated = false,
  onReplace,
  replaceDisabled = false,
}: {
  code: string;
  name: string;
  kind?: string;
  extra?: ReactNode;
  missing?: boolean;
  /** Kèm `missing`: mã vẫn còn ở Kho nhưng là bản ghi khác. */
  recreated?: boolean;
  onReplace?: () => void;
  replaceDisabled?: boolean;
}) {
  return (
    <PrimaryCell
      title={
        <span className={local.inline}>
          {name}
          {kind === 'SERVICE' ? <StatusPill tone="neutral">Dịch vụ</StatusPill> : null}
          {missing ? (
            <span title={recreated ? MATERIAL_RECREATED_NOTE : undefined}>
              <StatusPill tone="danger">{MATERIAL_MISSING_LABEL}</StatusPill>
            </span>
          ) : null}
        </span>
      }
      sub={
        <>
          <span className={styles.mono}>{code}</span>
          {extra ? <> · {extra}</> : null}
          {missing && onReplace ? (
            <>
              {' · '}
              <button type="button" className={styles.linkButton} disabled={replaceDisabled} onClick={onReplace}>
                Đổi vật tư
              </button>
            </>
          ) : null}
        </>
      }
    />
  );
}

/** Thanh các bước của tài liệu đặt trong thẻ, ngay dưới đầu trang chi tiết. */
export function StepsCard({ steps, 'aria-label': ariaLabel }: { steps: readonly StepItem[]; 'aria-label': string }) {
  return (
    <Card aria-label={ariaLabel}>
      <Steps steps={steps} aria-label={ariaLabel} />
    </Card>
  );
}

/** Thẻ nhật ký ở cột tóm tắt: dòng thời gian dọc, mới nhất trên cùng; dài thì thu gọn còn 6 dòng. */
export function HistoryCard({
  entries,
  actionLabels,
  statusLabels,
  title = 'Nhật ký',
}: {
  entries: readonly CrmHistoryEntry[];
  actionLabels: Readonly<Record<string, string>>;
  statusLabels: Readonly<Record<string, string>>;
  title?: string;
}) {
  const { people } = useCrm();
  const [expanded, setExpanded] = useState(false);
  const flow = historyFlow(entries, {
    actionLabels,
    statusLabels,
    personName: (userId) => personName(people, userId),
    formatAt: (at) => formatDisplayDate(at, true),
  });
  // Lần sửa có danh sách trường đã đổi: hiện từng trường với giá trị cũ, mới.
  const changes = new Map(entries.flatMap((entry) => (entry.changes?.length ? [[entry.id, entry.changes] as const] : [])));
  const shown = (expanded ? flow : flow.slice(0, 6)).map((item) => {
    const changed = changes.get(item.id);
    if (!changed) return item;
    return {
      ...item,
      note: (
        <ul className={local.changeList}>
          {changed.map((change, index) => (
            <li key={`${change.field}-${index}`}>{contractChangeText(change, (userId) => personName(people, userId))}</li>
          ))}
        </ul>
      ),
    };
  });
  return (
    <Card
      title={title}
      icon={<History size={15} />}
      extra={
        flow.length > 6 ? (
          <button type="button" className={styles.linkButton} onClick={() => setExpanded((value) => !value)}>
            {expanded ? 'Thu gọn' : `Xem cả ${flow.length} mục`}
          </button>
        ) : undefined
      }
    >
      {flow.length ? <FlowList entries={shown} aria-label={title} /> : <EmptyState compact title="Chưa có thay đổi nào" />}
    </Card>
  );
}

/** Dòng tổng tiền ở cột tóm tắt. */
export function TotalRow({ label, children, grand, tone }: { label: string; children: ReactNode; grand?: boolean; tone?: 'danger' | 'success' }) {
  const className = [local.totalRow, grand ? local.totalGrand : '', tone === 'danger' ? local.totalDanger : tone === 'success' ? local.totalSuccess : '']
    .filter(Boolean)
    .join(' ');
  return (
    <div className={className}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function Totals({ children, 'aria-label': ariaLabel }: { children: ReactNode; 'aria-label'?: string }) {
  return (
    <dl className={local.totals} aria-label={ariaLabel}>
      {children}
    </dl>
  );
}

/** Thanh tiến độ (0–100%) kèm nhãn hai bên. */
export function ProgressBar({ percent, label, value }: { percent: number; label: ReactNode; value: ReactNode }) {
  const width = Math.max(0, Math.min(100, percent));
  return (
    <div className={local.progress}>
      <div className={local.progressLabel}>
        <span>{label}</span>
        <strong>{value}</strong>
      </div>
      <div className={local.progressTrack} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={width}>
        <div className={local.progressBar} style={{ width: `${width}%` }} />
      </div>
    </div>
  );
}

/**
 * Hộp ghi lý do cho thao tác đổi trạng thái (huỷ, đóng, từ chối, thanh lý): bắt buộc ghi lý do; đã gõ thì đóng phải
 * xác nhận. `onConfirm` tự đóng hộp khi thành công.
 */
export function ReasonDialog({
  title,
  subtitle,
  label,
  submitLabel = 'Xác nhận',
  danger,
  notice,
  onClose,
  onConfirm,
}: {
  title: string;
  subtitle?: string;
  label: string;
  submitLabel?: string;
  danger?: boolean;
  notice?: ReactNode;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  async function save() {
    if (!reason.trim()) return setError('Vui lòng ghi lý do.');
    setSaving(true);
    setError(undefined);
    try {
      await onConfirm(reason.trim());
    } finally {
      setSaving(false);
    }
  }
  return (
    <CrmDialog
      open
      danger={danger}
      title={title}
      subtitle={subtitle}
      submitLabel={submitLabel}
      submitting={saving}
      dirty={Boolean(reason.trim())}
      notice={notice}
      onClose={onClose}
      onSubmit={() => void save()}
    >
      <Field label={label} required wide error={error}>
        <textarea
          className={styles.textarea}
          rows={4}
          maxLength={2000}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            if (error) setError(undefined);
          }}
        />
      </Field>
    </CrmDialog>
  );
}
