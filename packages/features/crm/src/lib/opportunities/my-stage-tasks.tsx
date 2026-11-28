'use client';

import type { MyStageTask } from '@enterprise-platform/contracts-crm';
import { ChevronDown, ChevronRight, ListChecks, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { StatusPill } from '../components/crm-ui';
import { errorMessage, listMyStageTasks } from '../crm-api';
import { STAGE_PLAN_STATUS_LABELS, isDueOverdue, stagePlanTone } from '../sales.model';
import styles from '../sales.module.scss';
import { Callout, Card, DataTable, DateCell, PrimaryCell, type DataColumn } from '../ui';

type TaskRow = MyStageTask & { readonly rowId: string };

const COLUMNS: DataColumn<TaskRow>[] = [
  {
    title: 'Dự án bán hàng',
    dataIndex: 'opportunityName',
    width: 300,
    render: (value: string, row) => <PrimaryCell title={value} sub={row.customerName} />,
  },
  { title: 'Khách hàng', dataIndex: 'customerName', width: 220 },
  { title: 'Giai đoạn', key: 'stage', dataIndex: ['stage', 'name'], width: 180 },
  {
    title: 'Trạng thái',
    dataIndex: 'status',
    width: 120,
    render: (_: unknown, row) => <StatusPill tone={stagePlanTone(row.status)}>{STAGE_PLAN_STATUS_LABELS[row.status]}</StatusPill>,
  },
  { title: 'Hạn', dataIndex: 'dueDate', width: 120, render: (value: string | null) => <DateCell value={value} overdue={isDueOverdue(value)} /> },
  { title: 'Cập nhật', dataIndex: 'updatedAt', width: 150, render: (value: string) => <DateCell value={value} withTime /> },
];

/**
 * "Giai đoạn tôi đảm nhận": giai đoạn của dự án bán hàng đang giao cho người dùng (đang làm hoặc chưa tới). Ẩn khi
 * không có việc. Mặc định thu gọn thành một dòng (kèm số quá hạn) để danh sách và kanban không bị đẩy xuống.
 */
export function MyStageTasks({ refresh, onOpen }: { refresh: number; onOpen: (id: string) => void }) {
  const [tasks, setTasks] = useState<readonly MyStageTask[]>([]);
  const [error, setError] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let alive = true;
    listMyStageTasks()
      .then((next) => {
        if (!alive) return;
        setTasks(next);
        setError(undefined);
      })
      .catch((cause) => alive && setError(errorMessage(cause, 'Không tải được việc của bạn.')));
    return () => {
      alive = false;
    };
  }, [refresh, retry]);

  const rows = useMemo<TaskRow[]>(() => tasks.map((task) => ({ ...task, rowId: `${task.opportunityId}:${task.stage.id}` })), [tasks]);
  const overdue = tasks.filter((task) => isDueOverdue(task.dueDate)).length;
  const toggle = useCallback(() => setExpanded((value) => !value), []);

  if (error) {
    return (
      <Callout
        tone="danger"
        role="alert"
        actions={
          <button type="button" className={styles.buttonGhost} onClick={() => setRetry((value) => value + 1)}>
            <RotateCw size={14} /> Thử lại
          </button>
        }
      >
        {error}
      </Callout>
    );
  }
  if (!tasks.length) return null;
  return (
    <Card
      flush={expanded}
      aria-label="Giai đoạn tôi đảm nhận"
      icon={<ListChecks size={16} />}
      title={`Giai đoạn tôi đảm nhận (${tasks.length})`}
      subtitle={overdue ? `${overdue} giai đoạn đã quá hạn` : 'Giai đoạn của dự án đang giao cho bạn, đang làm hoặc chưa tới.'}
      extra={
        <button type="button" className={styles.buttonGhost} aria-expanded={expanded} onClick={toggle}>
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />} {expanded ? 'Thu gọn' : 'Xem danh sách'}
        </button>
      }
    >
      {expanded ? (
        <DataTable<TaskRow>
          tableId="crm.opportunities.my-stage-tasks"
          aria-label="Bảng giai đoạn tôi đảm nhận"
          rowKey="rowId"
          columns={COLUMNS}
          rows={rows}
          clientSort
          noun="giai đoạn"
          onRowClick={(row) => onOpen(row.opportunityId)}
        />
      ) : null}
    </Card>
  );
}
