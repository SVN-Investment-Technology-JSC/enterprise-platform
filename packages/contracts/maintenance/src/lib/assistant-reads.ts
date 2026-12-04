import { defineAssistantReads } from '@enterprise-platform/contracts-assistant';
import { OCCURRENCE_KIND_LABEL, OCCURRENCE_STATUS_LABEL } from './contracts-maintenance.js';

/** Nguồn số liệu Trợ lý đọc được ở Bảo trì. */
export const MAINTENANCE_ASSISTANT_READS = defineAssistantReads('maintenance', {
  history: {
    key: 'maintenance.history',
    title: 'Lịch sử bảo trì và sự cố',
    describe: 'Thiết bị đã hỏng gì, mấy lần, đã xử lý thế nào trong một khoảng thời gian; mỗi dòng là một sự cố hoặc lần bảo trì.',
    permission: 'maintenance.read',
    path: '/api/maintenance/v1/occurrences/history?limit=100',
    rows: 'items',
    total: 'stats.total',
    page: '/modules/maintenance#history',
    params: {
      q: { describe: 'Mã thiết bị, nội dung, mã sự cố hoặc người phụ trách', type: 'text' },
      kind: { describe: 'Loại phiếu (hỏng hóc là sự cố)', type: 'choice', values: OCCURRENCE_KIND_LABEL },
      from: { describe: 'Từ ngày', type: 'date' },
      to: { describe: 'Đến ngày', type: 'date' },
    },
    columns: {
      assetCode: 'Mã thiết bị',
      code: 'Mã sự cố',
      kind: { label: 'Loại', values: OCCURRENCE_KIND_LABEL },
      title: 'Nội dung',
      description: 'Mô tả',
      dueAt: { label: 'Xảy ra hoặc đến hạn', type: 'datetime' },
      status: { label: 'Trạng thái', values: OCCURRENCE_STATUS_LABEL },
      assigneeName: 'Người phụ trách',
      completionNote: 'Đã xử lý',
      completedAt: { label: 'Hoàn thành', type: 'date' },
    },
  },
  schedules: {
    key: 'maintenance.schedule',
    title: 'Lịch bảo trì định kỳ',
    describe: 'Thiết bị nào sắp tới kỳ bảo trì, ngày nào, ai phụ trách; mỗi dòng là một lịch.',
    permission: 'maintenance.read',
    path: '/api/maintenance/v1/schedules',
    page: '/modules/maintenance#schedules',
    columns: {
      assetCode: 'Mã thiết bị',
      title: 'Nội dung',
      nextDueAt: { label: 'Kỳ tới', type: 'date' },
      status: { label: 'Trạng thái', values: { active: 'Đang chạy', draft: 'Bản nháp', paused: 'Tạm dừng' } },
      assigneeName: 'Người phụ trách',
    },
  },
});
