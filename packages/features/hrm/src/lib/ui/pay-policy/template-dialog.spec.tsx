/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { payPolicyApi } from '../../hrm-pay-policy-api';
import { TemplateDialog } from './template-dialog';

jest.mock('../../hrm-pay-policy-api', () => ({ payPolicyApi: { fromTemplate: jest.fn() } }));

describe('Tạo nhanh từ mẫu: gọn, mỗi nhóm một dòng tóm tắt', () => {
  it('mặc định chỉ hiện tóm tắt đã điền sẵn; bấm Sửa mới mở chi tiết; tắt nhóm thì không gửi khoản đó', async () => {
    const fromTemplate = payPolicyApi.fromTemplate as jest.Mock;
    fromTemplate.mockResolvedValue({ policy: { name: 'Chính sách chung' }, items: [], assignment: null });
    render(<TemplateDialog onClose={() => undefined} onCreated={() => undefined} />);
    const sections = screen.getByTestId('template-sections');
    expect(within(sections).getByText('Ngày thường 150% · nghỉ tuần 200% · lễ 300%')).toBeTruthy();
    expect(within(sections).getByText(/1–10 phút: 10k→20k→30k · 11–30 phút: 20k→30k→50k/)).toBeTruthy();
    expect(within(sections).getByText(/BHXH 8% · BHYT 1,5% · BHTN 1%|BHXH 8% · BHYT 1.5% · BHTN 1%/)).toBeTruthy();
    // Chưa mở: không có ô nhập chi tiết.
    expect(screen.queryByLabelText('Ngày thường (%)')).toBeNull();
    fireEvent.click(within(sections).getAllByRole('button', { name: 'Sửa' })[1]);
    expect(screen.getByLabelText('Ngày thường (%)')).toBeTruthy();
    // Tắt phạt quên chấm công.
    fireEvent.click(screen.getByRole('switch', { name: 'Phạt quên chấm công' }));
    expect(within(sections).getByText('Không tạo khoản này')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tạo từ mẫu' }));
    await waitFor(() => expect(fromTemplate).toHaveBeenCalled());
    const body = fromTemplate.mock.calls[0][0];
    expect(body.otRates).toEqual({ weekday: 150, restDay: 200, holiday: 300 });
    expect(body.latePenaltyTiers).toHaveLength(2);
    expect(body.missingPunchAmounts).toBeNull();
    expect(body.insuranceSplit).toEqual({ social: 8, health: 1.5, unemployment: 1 });
    expect(body.mealBasis).toBe('MEAL_DAYS');
    expect(body.otPremiumExempt).toBe(true);
  });
});
