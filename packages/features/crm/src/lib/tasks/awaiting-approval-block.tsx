'use client';

import { CRM_TASK_KIND_LABELS, type CrmTask } from '@enterprise-platform/contracts-crm';
import { ChevronDown, ChevronRight, ClipboardCheck } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { getMyTasks } from '../crm-api';
import styles from '../sales.module.scss';
import { Card, DataTable, MoneyCell, NUMERIC_COLUMN, TextCell, actionsColumn, type DataColumn } from '../ui';
import { openTask, type TaskOpeners } from './tasks-page';
import { CRM_QUOTES_PATH, approvalModeText, isQuoteTask, taskActionLabel, taskQuoteLabel, taskRowId } from './tasks.model';

type TaskRow = CrmTask & { readonly rowId: string };

/**
 * Khối thu gọn "Cần tôi duyệt (n)" ở đầu danh sách báo giá (D3-33). Ẩn khi không có việc; lỗi tải cũng ẩn (khối chỉ là
 * lối tắt, danh sách báo giá và bộ lọc "Cần tôi duyệt" vẫn dùng được). Việc qua Quy trình quay về danh sách báo giá.
 * Chỉ việc của báo giá, PAKD; việc duyệt khác nằm ở trang Việc cần xử lý.
 */
export function AwaitingApprovalBlock({ refresh = 0, ...openers }: TaskOpeners & { refresh?: number }) {
  const [tasks, setTasks] = useState<readonly CrmTask[]>([]);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    let alive = true;
    getMyTasks()
      .then((list) => alive && setTasks(list.awaitingMe.filter(isQuoteTask)))
      .catch(() => alive && setTasks([]));
    return () => {
      alive = false;
    };
  }, [refresh]);

  const rows = useMemo<TaskRow[]>(() => tasks.map((task) => ({ ...task, rowId: taskRowId(task) })), [tasks]);
  const columns = useMemo<DataColumn<TaskRow>[]>(() => {
    const open = (task: CrmTask) => openTask(task, openers, { returnTo: CRM_QUOTES_PATH, fromTasks: false });
    return [
      {
        title: 'Báo giá',
        key: 'quote',
        width: 300,
        sortValue: (row) => row.quoteCode,
        render: (_: unknown, row) => (
          <button type="button" className={styles.linkButton} onClick={() => open(row)}>
            {taskQuoteLabel(row)}
          </button>
        ),
      },
      { title: 'Khách hàng', dataIndex: 'customerName', width: 220, render: (value: string | null) => <TextCell value={value} /> },
      { title: 'Việc', key: 'kind', width: 200, sortValue: (row) => CRM_TASK_KIND_LABELS[row.kind], render: (_: unknown, row) => CRM_TASK_KIND_LABELS[row.kind] },
      { title: 'Tổng cộng', dataIndex: 'totalAmount', width: 160, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
      {
        title: 'Cách duyệt',
        key: 'mode',
        width: 180,
        sortValue: (row) => approvalModeText(row.approval),
        render: (_: unknown, row) => <TextCell value={approvalModeText(row.approval)} />,
      },
      actionsColumn<TaskRow>(
        (row) => (
          <button type="button" className={styles.buttonGhost} onClick={() => open(row)}>
            {taskActionLabel(row)}
          </button>
        ),
        170,
      ),
    ];
  }, [openers]);

  if (!tasks.length) return null;
  return (
    <Card
      flush={expanded}
      aria-label="Cần tôi duyệt"
      icon={<ClipboardCheck size={16} />}
      title={`Cần tôi duyệt (${tasks.length})`}
      subtitle="Báo giá, phương án kinh doanh đang chờ bạn duyệt."
      extra={
        <button type="button" className={styles.buttonGhost} aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
          {expanded ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
          {expanded ? 'Thu gọn' : 'Mở rộng'}
        </button>
      }
    >
      {expanded ? (
        <DataTable<TaskRow> tableId="crm.quotes.awaiting-approval" aria-label="Bảng báo giá cần tôi duyệt" rowKey="rowId" columns={columns} rows={rows} clientSort noun="việc" />
      ) : null}
    </Card>
  );
}
