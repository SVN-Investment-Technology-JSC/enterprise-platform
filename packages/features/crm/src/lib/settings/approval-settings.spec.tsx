/**
 * @jest-environment jsdom
 */
import { CRM_NO_CAPABILITIES, type CrmCapabilities } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ApprovalThresholdsPanel, thresholdErrors } from './approval-settings';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('@enterprise-platform/shared-ui', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
  VnNumberInput: (props: { value: string; onChange: (value: string) => void; disabled?: boolean; 'aria-label'?: string }) => (
    <input aria-label={props['aria-label']} disabled={props.disabled} value={props.value} onChange={(event) => props.onChange(event.target.value)} />
  ),
}));

const mockApi = { loadQuoteApprovalSettings: jest.fn(), saveQuoteApprovalSettings: jest.fn(), loadBusinessPlanSettings: jest.fn(), saveBusinessPlanSettings: jest.fn() };
jest.mock('../crm-api', () => ({
  errorMessage: (cause: { message?: string } | undefined, fallback: string) => cause?.message || fallback,
  loadQuoteApprovalSettings: (...args: unknown[]) => mockApi.loadQuoteApprovalSettings(...args),
  saveQuoteApprovalSettings: (...args: unknown[]) => mockApi.saveQuoteApprovalSettings(...args),
  loadBusinessPlanSettings: (...args: unknown[]) => mockApi.loadBusinessPlanSettings(...args),
  saveBusinessPlanSettings: (...args: unknown[]) => mockApi.saveBusinessPlanSettings(...args),
}));

let mockCapabilities: CrmCapabilities = CRM_NO_CAPABILITIES;
jest.mock('../crm-context', () => ({ useCrm: () => ({ capabilities: mockCapabilities, people: [] }) }));

beforeEach(() => {
  jest.clearAllMocks();
  mockCapabilities = { ...CRM_NO_CAPABILITIES, canReadApprovalFlow: true, canWriteApprovalFlow: true };
  mockApi.loadQuoteApprovalSettings.mockResolvedValue({ roleLimits: { staff: 5, teamLead: 15, manager: null }, minMarginPercent: 10 });
  mockApi.loadBusinessPlanSettings.mockResolvedValue({ mode: 'PROFIT', thresholdPercent: 10 });
});

describe('Ngưỡng của luồng duyệt Báo giá', () => {
  it('không còn phần "Cách duyệt": chỉ hạn mức theo vai, biên tối thiểu và so lệch PAKD', async () => {
    render(<ApprovalThresholdsPanel />);
    expect(await screen.findByText('Ngưỡng duyệt báo giá')).toBeTruthy();
    expect(screen.queryByText('Cách duyệt')).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Duyệt qua Quy trình' })).toBeNull();
  });

  it('người có quyền sửa Quy trình duyệt (không cần quản trị bán hàng) lưu được ngưỡng', async () => {
    mockApi.saveQuoteApprovalSettings.mockResolvedValue({ roleLimits: { staff: 6, teamLead: 15, manager: null }, minMarginPercent: 10 });
    render(<ApprovalThresholdsPanel />);
    const staff = await screen.findByLabelText(/Nhân viên/);
    fireEvent.change(staff, { target: { value: '6' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu ngưỡng duyệt' }));
    await waitFor(() => expect(mockApi.saveQuoteApprovalSettings).toHaveBeenCalled());
    expect(mockApi.saveQuoteApprovalSettings.mock.calls[0][0]).toMatchObject({ roleLimits: { staff: 6 }, minMarginPercent: 10 });
  });

  it('bật "Báo giá có dòng tự do phải duyệt" rồi lưu thì gửi kèm lựa chọn', async () => {
    mockApi.saveQuoteApprovalSettings.mockResolvedValue(undefined);
    render(<ApprovalThresholdsPanel />);
    const box = (await screen.findByRole('checkbox', { name: 'Báo giá có dòng tự do phải duyệt' })) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.getByText('Khi đang dùng quy trình, lựa chọn này chỉ có tác dụng qua điều kiện “Vượt ngưỡng duyệt hiện hành”.')).toBeTruthy();
    fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu ngưỡng duyệt' }));
    await waitFor(() => expect(mockApi.saveQuoteApprovalSettings).toHaveBeenCalled());
    expect(mockApi.saveQuoteApprovalSettings.mock.calls[0][0]).toMatchObject({ requireApprovalForFreeLines: true });
    expect(box.checked).toBe(true);
  });

  it('người chỉ xem: nút lưu bị khoá', async () => {
    mockCapabilities = { ...CRM_NO_CAPABILITIES, canReadApprovalFlow: true };
    render(<ApprovalThresholdsPanel />);
    const staff = await screen.findByLabelText(/Nhân viên/);
    fireEvent.change(staff, { target: { value: '6' } });
    expect((screen.getByRole('button', { name: 'Lưu ngưỡng duyệt' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('kiểm ô: hạn mức trống là không giới hạn, biên tối thiểu bắt buộc, ngoài 0–100 báo lỗi', () => {
    expect(thresholdErrors({ staff: '', teamLead: '', manager: '', margin: '10' })).toEqual({});
    expect(thresholdErrors({ staff: '120', teamLead: '', manager: '', margin: '' })).toMatchObject({ staff: expect.any(String), margin: expect.any(String) });
  });
});
