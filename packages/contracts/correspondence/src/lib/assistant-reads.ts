import { defineAssistantReads } from '@enterprise-platform/contracts-assistant';

/** Nguồn số liệu Trợ lý đọc được ở Văn thư. API chỉ trả công văn người hỏi xem được, kể cả công văn mật. */
export const CORRESPONDENCE_ASSISTANT_READS = defineAssistantReads('correspondence', {
  letters: {
    key: 'correspondence.letter',
    title: 'Công văn',
    describe: 'Công văn đến và đi theo số, cơ quan, nội dung: đang ở bước nào, phòng nào xử lý, hạn ngày nào.',
    permission: 'correspondence.read',
    path: '/api/correspondence/v1/letters',
    rows: 'items',
    page: '/modules/correspondence#incoming',
    params: {
      box: {
        describe: 'Nhóm công văn',
        type: 'choice',
        required: true,
        values: {
          incoming: 'Công văn đến',
          outgoing: 'Công văn đi',
          mine: 'Chờ tôi xử lý',
          archive: 'Đã lưu trữ',
          tracking: 'Chưa xong và có hạn, gần hạn nhất trước',
        },
      },
      search: { describe: 'Số công văn, trích yếu, cơ quan gửi hoặc nơi nhận', type: 'text' },
      fromDate: { describe: 'Vào sổ từ ngày', type: 'date' },
      toDate: { describe: 'Vào sổ đến ngày', type: 'date' },
    },
    columns: {
      displayNo: 'Số',
      senderRef: 'Số ký hiệu nơi gửi',
      receivedOn: { label: 'Vào sổ', type: 'date' },
      kindName: 'Loại',
      subject: 'Trích yếu',
      senderOrg: 'Cơ quan gửi, đơn vị soạn',
      recipient: 'Nơi nhận',
      urgencyName: 'Độ khẩn',
      stageLabel: 'Bước xử lý',
      unitNames: 'Phòng được giao',
      currentAssigneeNames: 'Đang chờ',
      dueOn: { label: 'Hạn xử lý', type: 'date' },
    },
    report: {
      label: 'Công văn chờ xử lý',
      unit: 'công văn',
      params: { box: 'mine' },
      id: 'id',
      name: 'subject',
      due: 'dueOn',
      link: '/modules/correspondence#letters/{id}',
    },
  },
});
