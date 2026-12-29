import { assistantOutlineProblems } from '@enterprise-platform/contracts-assistant';
import { CRM_ASSISTANT_OUTLINES } from './assistant-outlines.js';

describe('CRM_ASSISTANT_OUTLINES', () => {
  it('khai báo hợp lệ theo chuẩn của Trợ lý', () => {
    expect(assistantOutlineProblems(CRM_ASSISTANT_OUTLINES)).toEqual([]);
  });

  it('đọc khối lượng cần quyền sửa báo giá, chỉ tệp của Kinh doanh', () => {
    expect(CRM_ASSISTANT_OUTLINES.quoteVolume).toMatchObject({ permission: 'crm.quote.write', downloads: ['/api/crm/v1/documents/{fileId}/download'], verbatim: 'name' });
  });
});
