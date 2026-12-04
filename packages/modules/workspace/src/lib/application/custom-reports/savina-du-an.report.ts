import type { ProjectStatus } from '@enterprise-platform/contracts-workspace';
import type { CustomReportProvider } from './custom-report.provider.js';

const STATUS_LABEL: Readonly<Record<ProjectStatus, string>> = {
  planning: 'Đang lập kế hoạch',
  active: 'Đang thực hiện',
  on_hold: 'Tạm dừng',
  completed: 'Hoàn thành',
  cancelled: 'Đã huỷ',
};

/**
 * Báo cáo dự án riêng của Savina. HIỆN LÀ KHUNG MẪU: chỉ dựng từ số liệu có sẵn (dự án trong phạm vi người xem, tiến độ,
 * việc quá hạn) để chạy thử đường đi từ cấu hình → server → giao diện → Excel. Nội dung thật (cột, nhóm, cách tính) sẽ
 * chốt theo yêu cầu của Savina rồi thay vào `run`.
 */
export const savinaProjectReport: CustomReportProvider = {
  key: 'savina-du-an',
  name: 'Báo cáo Savina',
  description: 'Báo cáo dự án riêng của Savina (khung mẫu, nội dung sẽ chốt theo yêu cầu).',

  async run(context) {
    const rows =
      context.projectIds.length === 0
        ? []
        : await context.store.report.projectProgress(context.actor.tenantId, context.projectIds, context.today);

    const running = rows.filter((row) => row.status === 'active').length;
    const done = rows.filter((row) => row.status === 'completed').length;
    const overdue = rows.reduce((sum, row) => sum + row.overdueItems, 0);

    return {
      key: savinaProjectReport.key,
      title: savinaProjectReport.name,
      subtitle: `Tính đến ${context.today} · ${rows.length} dự án trong phạm vi của bạn`,
      generatedAt: new Date().toISOString(),
      blocks: [
        {
          type: 'kpis',
          items: [
            { label: 'Dự án trong phạm vi', value: String(rows.length) },
            { label: 'Đang thực hiện', value: String(running) },
            { label: 'Hoàn thành', value: String(done), tone: 'good' },
            { label: 'Việc quá hạn', value: String(overdue), tone: overdue > 0 ? 'bad' : 'default' },
          ],
        },
        {
          type: 'table',
          title: 'Danh sách dự án',
          columns: [
            { key: 'code', label: 'Mã dự án' },
            { key: 'name', label: 'Tên dự án' },
            { key: 'status', label: 'Trạng thái' },
            { key: 'progress', label: 'Tiến độ', format: 'percent', align: 'right' },
            { key: 'closed', label: 'Việc xong', format: 'number', align: 'right' },
            { key: 'total', label: 'Tổng việc', format: 'number', align: 'right' },
            { key: 'overdue', label: 'Quá hạn', format: 'number', align: 'right' },
          ],
          rows: rows
            .slice()
            .sort((a, b) => a.projectCode.localeCompare(b.projectCode))
            .map((row) => ({
              code: row.projectCode,
              name: row.projectName,
              status: STATUS_LABEL[row.status] ?? row.status,
              progress: row.progressPercent,
              closed: row.closedItems,
              total: row.totalItems,
              overdue: row.overdueItems,
            })),
        },
      ],
    };
  },
};
