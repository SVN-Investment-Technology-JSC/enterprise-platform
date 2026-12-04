import { defineAssistantReads } from '@enterprise-platform/contracts-assistant';
import { SHARED_CONFIDENTIALITY_LABELS, SHARED_LAUNCH_URL } from './contracts-shared.js';

/** Nguồn số liệu của Tài liệu công ty cho Trợ lý. API chỉ trả thư mục và tài liệu người hỏi được xem. */
export const SHARED_ASSISTANT_READS = defineAssistantReads('shared', {
  documents: {
    key: 'shared.documents',
    title: 'Tài liệu công ty',
    describe: 'Tìm tệp hợp đồng, quyết định, công văn, biểu mẫu của công ty; tối đa 200 tệp mới cập nhật.',
    permission: 'shared.read',
    path: '/api/shared/v1/documents',
    rows: 'items',
    page: `${SHARED_LAUNCH_URL}#library`,
    columns: {
      name: 'Tên tài liệu',
      folderPath: 'Thư mục',
      docNumber: 'Số hiệu',
      partner: 'Đối tác',
      issuedOn: { label: 'Ngày ký', type: 'date' },
      effectiveTo: { label: 'Hiệu lực đến', type: 'date' },
      confidentiality: { label: 'Độ mật', values: SHARED_CONFIDENTIALITY_LABELS },
      updatedAt: { label: 'Cập nhật', type: 'date' },
      launchUrl: 'Đường mở',
    },
    params: {
      search: {
        describe: 'Các từ trong tên, số hiệu, đối tác hoặc tên thư mục; chỉ lấy tên riêng hoặc số hiệu, ví dụ "Sông Hồng".',
        type: 'text',
      },
    },
  },
  folders: {
    key: 'shared.folders',
    title: 'Thư mục tài liệu công ty',
    describe: 'Mỗi dòng một thư mục, thường là hồ sơ của một hợp đồng hay khách hàng; dùng khi tìm tài liệu không ra.',
    permission: 'shared.read',
    path: '/api/shared/v1/folders',
    rows: 'items',
    page: `${SHARED_LAUNCH_URL}#library`,
    columns: {
      folderPath: 'Thư mục',
      documentCount: { label: 'Số tài liệu', type: 'number' },
      updatedAt: { label: 'Cập nhật', type: 'date' },
      launchUrl: 'Đường mở',
    },
  },
});
