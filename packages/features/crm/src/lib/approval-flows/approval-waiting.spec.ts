import type { ApprovalWaiting, CrmPerson } from '@enterprise-platform/contracts-crm';
import { waitingNames } from './approval-waiting';

jest.mock('../crm-api', () => ({}));

const people = [
  { userId: 'u1', displayName: 'Nguyễn An' },
  { userId: 'u2', displayName: 'Trần Bình' },
  { userId: 'u3', displayName: 'Lê Chi' },
] as unknown as CrmPerson[];
const waiting = (...approvers: ApprovalWaiting['approvers']): ApprovalWaiting => ({ source: 'PROCEDURE', stepName: null, approvers });
const user = (userId: string, label: string | null = null) => ({ userId, label });

describe('waitingNames', () => {
  it('một, hai người hiện đủ tên; từ ba người gộp phần còn lại', () => {
    expect(waitingNames(waiting(user('u1')), people)?.short).toBe('Nguyễn An');
    expect(waitingNames(waiting(user('u1'), user('u2')), people)?.short).toBe('Nguyễn An, Trần Bình');
    expect(waitingNames(waiting(user('u1'), user('u2'), user('u3')), people)).toEqual({
      short: 'Nguyễn An, Trần Bình +1 người',
      full: 'Nguyễn An, Trần Bình, Lê Chi',
    });
  });

  it('không có trong danh bạ thì dùng nhãn; không có gì để hiện thì undefined', () => {
    expect(waitingNames(waiting(user('x', 'Phạm Dung'), { userId: null, label: 'Giám đốc' }), people)?.short).toBe('Phạm Dung, Giám đốc');
    expect(waitingNames(waiting(user('x')), people)).toBeUndefined();
    expect(waitingNames(null, people)).toBeUndefined();
  });
});
