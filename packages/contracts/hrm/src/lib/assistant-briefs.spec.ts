import { assistantBriefProblems } from '@enterprise-platform/contracts-assistant';
import { HRM_ASSISTANT_BRIEFS } from './assistant-briefs.js';
import type { HrmOtRequest } from './contracts-hrm.js';

describe('HRM_ASSISTANT_BRIEFS', () => {
  it('khai báo hợp lệ theo chuẩn của Trợ lý', () => {
    expect(assistantBriefProblems(HRM_ASSISTANT_BRIEFS)).toEqual([]);
  });

  it('hàng đơn làm thêm giờ: chỉ đọc đơn chờ người gọi duyệt, ô khai báo là trường có thật của đơn', () => {
    const { key, read, model, checks } = HRM_ASSISTANT_BRIEFS.otQueue;
    expect(key).toBe('hrm.ot-queue.brief');
    expect(read).toBe('/api/hrm/v1/ot-requests?forApproval=1&status=PENDING');
    const fields: readonly (keyof HrmOtRequest)[] = ['workDate', 'description', 'singleRangeMinutes'];
    expect([...Object.keys(model), checks?.['hours-mismatch'].field]).toEqual(fields);
  });
});
