import {
  assigneeLabelFrom,
  completionBlockedMessage,
  isProcedureAttached,
  isProcedureStatus,
} from './procedure-tracking.js';

describe('phiếu gắn hồ sơ Quy trình', () => {
  it('có hồ sơ, có bản chiếu hoặc đã gửi lại đều là đã gắn; phiếu chưa gửi được thì chưa gắn', () => {
    expect(isProcedureAttached({ procedureInstanceId: 'i' })).toBe(true);
    expect(isProcedureAttached({ procedureStatus: 'rejected' })).toBe(true);
    expect(isProcedureAttached({ procedureAttempt: 2 })).toBe(true);
    expect(isProcedureAttached({})).toBe(false);
    expect(isProcedureAttached({ procedureInstanceId: null, procedureStatus: null, procedureAttempt: 1 })).toBe(false);
  });

  it('nhận đúng năm trạng thái hồ sơ', () => {
    for (const status of ['running', 'completed', 'rejected', 'cancelled', 'reversed']) expect(isProcedureStatus(status)).toBe(true);
    expect(isProcedureStatus('active')).toBe(false);
    expect(isProcedureStatus(undefined)).toBe(false);
  });
});

describe('lời báo chặn hoàn thành thủ công', () => {
  it('nêu mã hồ sơ, bước hiện tại và việc cần làm', () => {
    expect(completionBlockedMessage({ instanceCode: 'PR-0007', procedureStatus: 'running', stepName: 'Quản lý xác nhận' })).toBe(
      'Phiếu gắn hồ sơ Quy trình PR-0007 nên chỉ hoàn thành khi hồ sơ hoàn thành (hiện đang ở bước “Quản lý xác nhận”). Hoàn thành các đầu việc và chờ người duyệt xác nhận.',
    );
  });

  it('hồ sơ bị từ chối: hướng dẫn gửi lại thay vì chờ duyệt', () => {
    const message = completionBlockedMessage({ instanceCode: 'PR-0007', procedureStatus: 'rejected' });
    expect(message).toContain('hồ sơ đã bị từ chối');
    expect(message).toContain('gửi lại Quy trình');
  });

  it('chưa biết bước: vẫn đọc được', () => {
    expect(completionBlockedMessage({ procedureStatus: 'running' })).toContain('(hiện chưa hoàn thành)');
  });
});

describe('nhãn người đang chờ', () => {
  it('ưu tiên nhãn; không có thì dùng assignees nhưng bỏ id thô', () => {
    expect(assigneeLabelFrom(['Quản lý vận hành', 'Tổ điện'], ['x'])).toBe('Quản lý vận hành, Tổ điện');
    expect(assigneeLabelFrom(undefined, ['Nguyễn A', '632ee275-2508-4acf-ab20-aa586a3b0afb'])).toBe('Nguyễn A');
    expect(assigneeLabelFrom([], ['632ee275-2508-4acf-ab20-aa586a3b0afb'])).toBeUndefined();
    expect(assigneeLabelFrom(undefined, undefined)).toBeUndefined();
  });
});
