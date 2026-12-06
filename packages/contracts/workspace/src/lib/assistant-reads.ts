import { defineAssistantReads } from '@enterprise-platform/contracts-assistant';
import {
  DEFAULT_WORKSPACE_LABEL_SETTINGS,
  WORKSPACE_LAUNCH_URL,
  type WorkspaceLabelOption,
} from './contracts-workspace.js';

const labels = (options: readonly WorkspaceLabelOption[]) =>
  Object.fromEntries(options.map((option) => [option.key, option.label]));
const { projectStatuses, workItemStatuses, priorities } = DEFAULT_WORKSPACE_LABEL_SETTINGS;

/** Khoảng ngày của hai nguồn lịch: API hiểu ngày trơn là 0 giờ ngày đó. */
const DAYS = {
  from: { describe: 'Ngày đầu cần xem.', type: 'date', required: true },
  to: { describe: 'Ngày LIỀN SAU ngày cuối cần xem; xem một ngày thì là ngày hôm sau.', type: 'date', required: true },
} as const;

/** Nguồn số liệu của Không gian làm việc cho Trợ lý. Quyền khớp `WorkspaceAccessGuard`. */
export const WORKSPACE_ASSISTANT_READS = defineAssistantReads('workspace', {
  projects: {
    key: 'workspace.projects',
    title: 'Dự án',
    describe: 'Mỗi dòng một dự án, mới tạo trước: trạng thái, tiến độ, số việc quá hạn, đường mở.',
    permission: 'workspace.read',
    path: '/api/workspace/v1/projects?pageSize=500',
    rows: 'items',
    total: 'total',
    page: `${WORKSPACE_LAUNCH_URL}#projects`,
    columns: {
      code: 'Mã',
      name: 'Tên dự án',
      status: { label: 'Trạng thái', values: labels(projectStatuses) },
      projectType: 'Nhóm',
      startDate: { label: 'Bắt đầu', type: 'date' },
      endDate: { label: 'Kết thúc', type: 'date' },
      progressPercent: 'Tiến độ %',
      overdueItems: { label: 'Việc quá hạn', type: 'number' },
      // Cột chữ: API chỉ trả giá trị của dự án người hỏi được xem tiền, cộng lại sẽ thành tổng thiếu.
      contractValue: 'Giá trị hợp đồng trước VAT',
      createdAt: { label: 'Ngày tạo', type: 'date' },
      launchUrl: 'Đường mở',
    },
    params: {
      search: { describe: 'Một cụm liền nhau trong tên hoặc mã dự án.', type: 'text' },
      status: { describe: 'Trạng thái dự án.', type: 'choice', values: labels(projectStatuses) },
    },
  },
  projectWork: {
    key: 'workspace.project-work',
    title: 'Công việc của dự án',
    describe: 'Công việc của một dự án và người phụ trách: việc quá hạn, việc đang vướng kèm lý do.',
    permission: 'workspace.read',
    path: '/api/workspace/v1/work-items',
    rows: 'items',
    page: `${WORKSPACE_LAUNCH_URL}#projects`,
    columns: {
      projectCode: 'Mã dự án',
      projectName: 'Dự án',
      code: 'Mã việc',
      title: 'Công việc',
      status: { label: 'Trạng thái', values: labels(workItemStatuses) },
      priority: { label: 'Ưu tiên', values: labels(priorities) },
      assigneeName: 'Phụ trách',
      plannedEnd: { label: 'Hạn', type: 'date' },
      progressPercent: 'Tiến độ %',
      blockedReason: 'Lý do vướng',
    },
    params: {
      project: { describe: 'Mã dự án, hoặc một cụm liền nhau trong tên dự án.', type: 'text', required: true },
      state: {
        describe: 'Bỏ trống là mọi công việc.',
        type: 'choice',
        values: { open: 'Chưa xong', overdue: 'Quá hạn', blocked: 'Đang vướng' },
      },
    },
  },
  documents: {
    key: 'workspace.documents',
    title: 'Tài liệu dự án',
    describe: 'Tìm tệp tài liệu của dự án theo tên, mới cập nhật trước.',
    permission: 'workspace.document.read',
    path: '/api/workspace/v1/documents',
    rows: 'items',
    page: `${WORKSPACE_LAUNCH_URL}#documents`,
    columns: {
      name: 'Tên tài liệu',
      projectName: 'Dự án',
      folderName: 'Thư mục',
      updatedAt: { label: 'Cập nhật', type: 'date' },
      launchUrl: 'Đường mở',
    },
    params: {
      search: {
        describe: 'Một cụm liền nhau trong tên tài liệu, chỉ lấy tên riêng hoặc số hiệu, ví dụ "Sông Hồng".',
        type: 'text',
        required: true,
      },
    },
  },
  calendar: {
    key: 'workspace.calendar',
    title: 'Lịch biểu của tôi',
    describe: 'Lịch họp, lịch làm việc của người hỏi trên Lịch biểu chung của công ty, kèm phòng họp.',
    permission: 'module.access',
    path: '/api/platform/v1/calendar/items?sources=EVENT',
    rows: 'items',
    page: `${WORKSPACE_LAUNCH_URL}/calendar`,
    columns: {
      title: 'Nội dung',
      typeName: 'Loại',
      startAt: { label: 'Bắt đầu', type: 'datetime' },
      endAt: { label: 'Kết thúc', type: 'datetime' },
      roomName: 'Phòng họp',
    },
    params: DAYS,
  },
  events: {
    key: 'workspace.events',
    title: 'Cuộc họp dự án của tôi',
    describe: 'Cuộc họp, sự kiện của người hỏi tạo trong Công việc và dự án. Hỏi lịch của tôi thì đọc cả nguồn này lẫn Lịch biểu.',
    permission: 'workspace.read',
    path: '/api/workspace/v1/calendar',
    rows: 'occurrences',
    page: `${WORKSPACE_LAUNCH_URL}#my-work`,
    columns: {
      title: 'Nội dung',
      eventType: { label: 'Loại', values: { meeting: 'Họp', activity: 'Sinh hoạt', other: 'Khác' } },
      startAt: { label: 'Bắt đầu', type: 'datetime' },
      endAt: { label: 'Kết thúc', type: 'datetime' },
      location: 'Địa điểm',
    },
    params: DAYS,
  },
  myDone: {
    key: 'workspace.my-done',
    title: 'Việc tôi đã xong',
    describe: 'Việc người hỏi đã hoàn thành trong kỳ, gồm cả việc ngoài dự án; dùng để soạn báo cáo tuần, tháng.',
    permission: 'workspace.read',
    path: '/api/workspace/v1/my-work/done',
    rows: 'items',
    page: `${WORKSPACE_LAUNCH_URL}#my-work`,
    columns: {
      code: 'Mã việc',
      title: 'Công việc',
      projectName: 'Dự án',
      dueDate: { label: 'Hạn', type: 'date' },
      doneAt: { label: 'Ngày xong', type: 'date' },
    },
    params: {
      from: { describe: 'Ngày đầu của kỳ. Bỏ trống cả hai ngày là tuần này.', type: 'date' },
      to: { describe: 'Ngày cuối của kỳ, tính cả ngày đó; cách ngày đầu tối đa 3 tháng.', type: 'date' },
    },
  },
});
