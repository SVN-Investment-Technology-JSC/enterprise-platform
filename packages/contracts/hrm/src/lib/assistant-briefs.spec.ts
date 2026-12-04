import { assistantBriefProblems } from '@enterprise-platform/contracts-assistant';
import { HRM_ASSISTANT_BRIEFS } from './assistant-briefs.js';
import type { HrmBusinessTripRequest, HrmOtRequest } from './contracts-hrm.js';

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

  it('hàng đơn công tác: chỉ đọc đơn chờ người gọi duyệt, ô khai báo là trường có thật của đơn', () => {
    const { key, read, model } = HRM_ASSISTANT_BRIEFS.tripQueue;
    expect(key).toBe('hrm.trip-queue.brief');
    expect(read).toBe('/api/hrm/v1/business-trip-requests?forApproval=1&status=PENDING');
    const fields: readonly (keyof HrmBusinessTripRequest)[] = ['destination', 'fromDate', 'description'];
    expect(Object.keys(model)).toEqual(fields);
  });
});
