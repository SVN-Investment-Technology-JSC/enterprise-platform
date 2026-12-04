import { assistantActionProblems } from '@enterprise-platform/contracts-assistant';
import { CRM_ASSISTANT_ACTIONS } from './assistant-actions.js';

describe('CRM_ASSISTANT_ACTIONS', () => {
  it('khai báo hợp lệ theo chuẩn của Trợ lý', () => {
    expect(assistantActionProblems(CRM_ASSISTANT_ACTIONS)).toEqual([]);
  });

  it('quyền khớp kiểm tra ở API tạo', () => {
    expect(Object.values(CRM_ASSISTANT_ACTIONS).map(({ key, permission }) => [key, permission])).toEqual([
      ['crm.lead.create', 'crm.opportunity.write'],
      ['crm.activity.create', 'crm.opportunity.write'],
      ['crm.quote.create', 'crm.quote.write'],
    ]);
  });
});
