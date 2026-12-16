'use client';

import {
  definitionMaxProjects,
  hasAllocationOverrides,
  projectAllocationTotal,
  type ProcedureInstance,
  type ProcedureProjectAllocation,
} from '@enterprise-platform/contracts-procedure-engine';
import { DataGrid, formatCurrencyVn, type DataGridColumn } from '@enterprise-platform/shared-ui';
import { Pencil } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { saveProcedureProjectAllocations } from '../procedure-api';
import { loadProjectBudgetRoom, loadRelatedProjects, type RelatedProject } from '../workspace-api';
import {
  ProjectAllocationTable,
  allocationDraftIssues,
  allocationDraftRows,
  allocationInputs,
  useNarrow,
  type AllocationDraftRow,
} from './project-allocation-table';
import styles from './project-allocation-table.module.scss';

const ITEM_STATE: Readonly<Record<string, string>> = {
  requested: 'Chờ tạo phiếu',
  linked: 'Chờ ghi sổ',
  posted: 'Đã ghi sổ',
  cancelled: 'Đã huỷ',
};

/** Hồ sơ đang ở trước bước Tài chính (hoặc bị trả về) và người xem đang xử lý bước hiện tại: sửa được bảng phân bổ. */
export function canEditAllocations(instance: ProcedureInstance): boolean {
  if (instance.status !== 'running' || !instance.projectAllocations?.length) return false;
  const current = instance.steps.find((step) => step.id === instance.currentStepId);
  if (!current || current.integration?.module === 'finance') return false;
  const actions = instance.authorization?.availableActions ?? [];
  return Boolean(instance.authorization?.isOverride) || actions.includes('complete') || actions.includes('approve');
}

/** Công việc Workspace của một dòng: dòng đầu là liên kết chính, dòng sau là liên kết ở dự án phụ. */
function workItemLabel(instance: ProcedureInstance, row: ProcedureProjectAllocation): string {
  const primary = instance.workspaceLink;
  const link =
    primary?.allocationKey === row.key || (!primary?.allocationKey && instance.projectAllocations?.[0]?.key === row.key)
      ? primary
      : instance.extraWorkspaceLinks?.find((item) => item.allocationKey === row.key && !item.removedAt);
  if (!link) return '—';
  if (link.status === 'linked') return link.workItemCode ?? 'Đã tạo';
  if (link.status === 'pending') return 'Đang tạo…';
  return `Không tạo được: ${link.error ?? 'lỗi không rõ'}`;
}

type Row = ProcedureProjectAllocation & { readonly index: number };

/**
 * Khối "Phân bổ theo dự án" trên chi tiết hồ sơ nhiều dự án: mỗi dự án, số tiền, công việc bên Workspace và phiếu bên Tài chính.
 * Người đang xử lý bước (trước bước Tài chính, hoặc khi bị trả về) sửa được bảng: thêm/bỏ dự án, sửa số tiền. Dòng đã ghi sổ phiếu
 * và dòng đầu (dự án chính) không bỏ được.
 */
export function ProjectAllocationPanel({
  instance,
  onSaved,
}: {
  instance: ProcedureInstance;
  /** Lưu xong: nạp lại hồ sơ. */
  onSaved?: (instance: ProcedureInstance) => void | Promise<void>;
}) {
  const allocations = instance.projectAllocations;
  const [editing, setEditing] = useState(false);
  const [rows, setRows] = useState<AllocationDraftRow[]>([]);
  const [applyToAll, setApplyToAll] = useState(true);
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [projects, setProjects] = useState<RelatedProject[]>();
  const sectionRef = useRef<HTMLElement>(null);
  const narrow = useNarrow(sectionRef);

  const financeStep = instance.steps.find((step) => step.integration?.splitByProject);
  const vouchers = useMemo(
    () => new Map((financeStep?.financeVoucher?.vouchers ?? []).map((item) => [item.allocationKey, item])),
    [financeStep],
  );
  const postedKeys = useMemo(
    () => new Set([...vouchers.values()].filter((item) => item.state === 'posted').map((item) => item.allocationKey)),
    [vouchers],
  );
  const maxProjects = definitionMaxProjects({ steps: instance.steps });

  useEffect(() => {
    if (!editing) return;
    let alive = true;
    void loadRelatedProjects().then((list) => {
      if (!alive) return;
      // Dự án đã có trong bảng vẫn hiện đúng tên dù người sửa không còn là thành viên.
      const known = new Map(list.map((item) => [item.id, item]));
      for (const row of allocations ?? [])
        if (!known.has(row.projectId))
          known.set(row.projectId, { id: row.projectId, code: row.projectCode, name: row.projectName ?? row.projectCode, canAssignOthers: false, canManageMembers: false });
      setProjects([...known.values()]);
    });
    return () => {
      alive = false;
    };
  }, [editing, allocations]);

  if (!allocations?.length) return null;
  const total = projectAllocationTotal(allocations);
  const overrides = hasAllocationOverrides(allocations);
  const editable = canEditAllocations(instance);

  const startEdit = () => {
    setRows(allocationDraftRows(allocations));
    setApplyToAll(!overrides);
    setTouched(false);
    setError(undefined);
    setEditing(true);
  };

  const save = async () => {
    setTouched(true);
    if (allocationDraftIssues(rows, applyToAll, maxProjects).length) return;
    setSaving(true);
    setError(undefined);
    try {
      const saved = await saveProcedureProjectAllocations(instance.id, allocationInputs(rows, applyToAll));
      setEditing(false);
      await onSaved?.(saved);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được bảng phân bổ.');
    } finally {
      setSaving(false);
    }
  };

  const voucherText = (row: Row) => {
    const item = vouchers.get(row.key);
    return item ? [item.code, ITEM_STATE[item.state]].filter(Boolean).join(' · ') : '—';
  };
  const money = (row: Row) => (Number.isFinite(row.amount) ? `${formatCurrencyVn(row.amount)} đ` : '—');
  // Điện thoại: một cột gộp (dự án, số tiền, công việc, phiếu) thay cho bảng nhiều cột phải cuộn ngang.
  const narrowColumns: DataGridColumn<Row>[] = [
    {
      key: 'project',
      title: 'Dự án',
      sortValue: (row) => row.projectCode,
      render: (row) => (
        <div className={styles.projectCell}>
          <strong className={styles.projectFixed}>
            {row.index}. {row.projectCode}
            {row.projectName ? ` - ${row.projectName}` : ''}
          </strong>
          <span>{money(row)}</span>
          <span className={styles.note}>
            {workItemLabel(instance, row)} · {voucherText(row)}
          </span>
        </div>
      ),
    },
  ];
  const columns: DataGridColumn<Row>[] = [
    { key: 'index', title: '#', width: 40, sortValue: (row) => row.index, render: (row) => row.index },
    {
      key: 'project',
      title: 'Dự án',
      width: 220,
      sortValue: (row) => row.projectCode,
      render: (row) => `${row.projectCode}${row.projectName ? ` - ${row.projectName}` : ''}${row.index === 1 ? ' (chính)' : ''}`,
    },
    {
      key: 'amount',
      title: 'Số tiền',
      width: 140,
      align: 'right',
      sortValue: (row) => (Number.isFinite(row.amount) ? row.amount : null),
      render: (row) => (Number.isFinite(row.amount) ? `${formatCurrencyVn(row.amount)} đ` : '—'),
    },
    ...(overrides
      ? [
          {
            key: 'payee',
            title: 'Riêng',
            width: 220,
            sortValue: (row: Row) => row.counterpartyName ?? row.content ?? '',
            render: (row: Row) =>
              [row.counterpartyName, row.counterpartyAccountNo, row.counterpartyBank, row.content].filter(Boolean).join(' · ') || '—',
          },
        ]
      : []),
    { key: 'work', title: 'Công việc', width: 160, sortValue: (row) => workItemLabel(instance, row), render: (row) => workItemLabel(instance, row) },
    {
      key: 'voucher',
      title: 'Phiếu',
      width: 170,
      sortValue: (row) => vouchers.get(row.key)?.code ?? '',
      render: (row) => {
        const item = vouchers.get(row.key);
        return item ? [item.code, ITEM_STATE[item.state]].filter(Boolean).join(' · ') : '—';
      },
    },
  ];

  return (
    <section className={styles.block} aria-label="Phân bổ theo dự án" ref={sectionRef}>
      {editing ? (
        <>
          <ProjectAllocationTable
            rows={rows}
            onChange={setRows}
            applyToAll={applyToAll}
            onApplyToAllChange={setApplyToAll}
            projects={projects}
            maxProjects={maxProjects}
            lockPrimary
            postedKeys={postedKeys}
            showIssues={touched}
            disabled={saving}
            loadBudgetRoom={loadProjectBudgetRoom}
          />
          {error ? (
            <p className={styles.error} role="alert">
              {error}
            </p>
          ) : null}
          <div className={styles.footer}>
            <button type="button" className={styles.addButton} onClick={() => setEditing(false)} disabled={saving}>
              Huỷ sửa
            </button>
            <button type="button" className={styles.addButton} onClick={() => void save()} disabled={saving}>
              {saving ? 'Đang lưu…' : 'Lưu phân bổ'}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className={styles.header}>
            <strong className={styles.title}>Phân bổ theo dự án</strong>
            <span className={styles.summary}>
              {allocations.length} dự án · {formatCurrencyVn(total)} đ
            </span>
            {editable ? (
              <button type="button" className={styles.addButton} onClick={startEdit}>
                <Pencil size={14} aria-hidden="true" /> Sửa phân bổ
              </button>
            ) : null}
          </div>
          <DataGrid
            columns={narrow ? narrowColumns : columns}
            rows={allocations.map((row, index) => ({ ...row, index: index + 1 }))}
            rowKey={(row) => row.key}
            maxHeight={320}
          />
          {instance.sensitiveRedacted ? <p className={styles.hint}>Số tiền bị ẩn</p> : null}
        </>
      )}
    </section>
  );
}
