import type { ApprovalBinding } from '@enterprise-platform/contracts-crm';
import { quoteApprovalFlow, roleLimitLadder, roleLimitWarnings } from './approval.model';
import { thresholdErrors } from './approval-settings';

jest.mock('../crm-api', () => ({}));

const binding = (patch: Partial<ApprovalBinding> = {}): ApprovalBinding => ({
  kind: 'QUOTE',
  mode: 'DIRECT',
  procedureDefinitionId: null,
  procedureDefinitionName: null,
  updatedAt: null,
  ...patch,
});

describe('Bậc hạn mức chiết khấu', () => {
  it('ghi hạn mức từng vai trò; trống là không giới hạn', () => {
    const ladder = roleLimitLadder({ staff: 5, teamLead: 15.5, manager: null });
    expect(ladder.map((step) => [step.role, step.value])).toEqual([
      ['Nhân viên', 'Đến 5%'],
      ['Trưởng nhóm', 'Đến 15,5%'],
      ['Quản lý', 'Không giới hạn'],
    ]);
    expect(ladder[0].note).toContain('vượt 5%');
  });

  it('cảnh báo khi bậc trên thấp hơn bậc dưới', () => {
    expect(roleLimitWarnings({ staff: 5, teamLead: 15, manager: null })).toEqual([]);
    expect(roleLimitWarnings({ staff: 10, teamLead: 5, manager: 20 })).toEqual(['Hạn mức trưởng nhóm (5%) thấp hơn nhân viên (10%).']);
    expect(roleLimitWarnings({ staff: null, teamLead: 15, manager: null })).toHaveLength(1);
  });
});

describe('Luồng duyệt báo giá', () => {
  it('nêu biên tối thiểu và cách duyệt đang lưu', () => {
    const direct = quoteApprovalFlow({ roleLimits: { staff: 5, teamLead: 15, manager: null }, minMarginPercent: 10, requireApprovalForFreeLines: false }, binding());
    expect(direct.map((step) => step.id)).toEqual(['submit', 'check', 'approve', 'send']);
    expect(direct[1].sub).toContain('dưới 10%');
    expect(direct[2].sub).toContain('Duyệt trực tiếp trong CRM');
    const procedure = quoteApprovalFlow(undefined, binding({ mode: 'PROCEDURE', procedureDefinitionId: 'p1', procedureDefinitionName: 'Duyệt báo giá' }));
    expect(procedure[2].sub).toBe('Quy trình: Duyệt báo giá');
  });

  it('kiểm ô ngưỡng: trống là không giới hạn, biên bắt buộc, ngoài 0–100 báo lỗi', () => {
    expect(thresholdErrors({ staff: '', teamLead: '15', manager: '', margin: '10' })).toEqual({});
    expect(thresholdErrors({ staff: '101', teamLead: '', manager: '', margin: '' })).toEqual({
      staff: 'Phải là số từ 0 đến 100.',
      margin: 'Vui lòng nhập biên lợi nhuận tối thiểu.',
    });
    // Ô số trả dạng chuẩn: "1.234" là một phẩy hai ba bốn, không phải 1234.
    expect(thresholdErrors({ staff: '1.234', teamLead: '', manager: '', margin: '10' })).toEqual({});
  });
});
