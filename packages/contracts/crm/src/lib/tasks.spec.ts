import { CRM_TASK_KINDS, CRM_TASK_KIND_LABELS, CRM_TASK_KIND_SUBJECT, CRM_TASK_SUBJECTS, CRM_TASK_SUBJECT_LABELS, crmTaskDeepLink, crmTaskSubject } from './tasks.js';

describe('Việc cần xử lý: loại việc và đối tượng', () => {
  it('mọi loại việc có nhãn tiếng Việt và đối tượng; mọi đối tượng có nhãn', () => {
    for (const kind of CRM_TASK_KINDS) {
      expect(CRM_TASK_KIND_LABELS[kind]).toBeTruthy();
      expect(CRM_TASK_SUBJECTS).toContain(CRM_TASK_KIND_SUBJECT[kind]);
    }
    for (const subject of CRM_TASK_SUBJECTS) expect(CRM_TASK_SUBJECT_LABELS[subject]).toBeTruthy();
  });

  it('đối tượng lấy từ subjectType, thiếu thì suy từ kind (máy chủ cũ)', () => {
    expect(crmTaskSubject({ kind: 'QUOTE_APPROVAL' })).toBe('QUOTE');
    expect(crmTaskSubject({ kind: 'BUSINESS_PLAN_PENDING' })).toBe('BUSINESS_PLAN');
    expect(crmTaskSubject({ kind: 'ADJUSTMENT_APPROVAL' })).toBe('ADJUSTMENT');
    expect(crmTaskSubject({ kind: 'TENDER_PLAN_PENDING', subjectType: 'TENDER_PLAN' })).toBe('TENDER_PLAN');
    expect(crmTaskSubject({ kind: 'RECEIPT_RETURNED' })).toBe('RECEIPT');
  });

  it('liên kết việc chờ duyệt chỉ sẵn đúng việc trong Việc cần xử lý', () => {
    expect(crmTaskDeepLink('adj-1')).toBe('/modules/crm#tasks/adj-1');
    expect(crmTaskDeepLink('a/b c')).toBe('/modules/crm#tasks/a%2Fb%20c');
  });
});
