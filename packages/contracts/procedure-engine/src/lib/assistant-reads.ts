import { defineAssistantReads } from '@enterprise-platform/contracts-assistant';

/** Nguồn số liệu Trợ lý đọc được ở Quy trình. */
export const PROCEDURE_ASSISTANT_READS = defineAssistantReads('procedure-engine', {
  instances: {
    key: 'procedure.instance',
    title: 'Tra cứu hồ sơ quy trình',
    describe:
      'Hồ sơ quy trình người hỏi xem được, kể cả hồ sơ cũ đã xong: đang ở bước nào, chờ ai, từ khi nào, quá hạn chưa. Không có đơn nhân sự.',
    permission: 'module.access',
    path: '/api/procedure/v1/instances',
    rows: 'items',
    total: 'total',
    page: '/modules/procedure#workspace',
    params: {
      q: { describe: 'Một cụm chữ liền nhau có trong mã, tên hồ sơ hoặc tên quy trình', type: 'text' },
      status: {
        describe: 'Trạng thái hồ sơ',
        type: 'choice',
        values: { running: 'đang xử lý', completed: 'đã hoàn thành', cancelled: 'bị từ chối hoặc huỷ' },
      },
      from: { describe: 'Mở hồ sơ từ ngày', type: 'date' },
      to: { describe: 'Mở hồ sơ đến ngày', type: 'date' },
    },
    columns: {
      code: 'Mã',
      title: 'Hồ sơ',
      definitionName: 'Quy trình',
      status: {
        label: 'Trạng thái',
        values: {
          running: 'Đang xử lý',
          completed: 'Hoàn thành',
          rejected: 'Từ chối',
          cancelled: 'Đã huỷ',
          reversed: 'Đã huỷ hiệu lực',
        },
      },
      currentStepName: 'Bước hiện tại',
      currentAssigneeName: 'Đang chờ',
      stepStartedAt: { label: 'Chờ từ', type: 'datetime' },
      stepDueAt: { label: 'Hạn bước', type: 'datetime' },
      sla: {
        label: 'Tiến độ',
        values: { none: 'Không đặt hạn', ok: 'Trong hạn', warning: 'Sắp tới hạn', breached: 'Quá hạn' },
      },
      initiatorName: 'Người tạo',
      startedAt: { label: 'Ngày mở', type: 'date' },
      completedAt: { label: 'Ngày kết thúc', type: 'date' },
    },
  },
  startable: {
    key: 'procedure.definition',
    title: 'Quy trình tôi khởi tạo được',
    describe: 'Việc người hỏi muốn làm thì dùng quy trình nào của công ty: tên, nhóm và mô tả từng quy trình.',
    permission: 'module.access',
    path: '/api/procedure/v1/definitions/startable',
    page: '/modules/procedure#workspace',
    columns: { code: 'Mã', name: 'Quy trình', category: 'Nhóm', description: 'Mô tả' },
  },
});
