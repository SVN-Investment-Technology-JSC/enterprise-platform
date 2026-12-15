/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HRM_PAYSLIP_POLICY_DEFAULTS, type HrmPayslipPolicySettings } from '@enterprise-platform/contracts-hrm';
import { hrmEmployeeOptions, hrmFetch } from '../hrm-api';
import { draftOf, PayslipPolicyCard, settingsOf } from './payslip-policy-card';
import { PayslipFeedbackPanel } from './payslip-feedback-panel';
import { FinalizeConfirmDialog } from './payroll-run/finalize-confirm-dialog';

const mockActions = new Set<string>(['hrm.payroll.configure']);
jest.mock('../hrm-permissions', () => ({
  useHrmPermissions: () => ({
    actions: [...mockActions],
    loading: false,
    error: '',
    displayName: '',
    can: (p: string) => mockActions.has(p),
    any: (list: readonly string[]) => list.some((p) => mockActions.has(p)),
  }),
}));

jest.mock('../hrm-api', () => {
  const actual = jest.requireActual('../hrm-api');
  return { ...actual, hrmFetch: jest.fn(), hrmEmployeeOptions: jest.fn() };
});

const fetchMock = hrmFetch as jest.MockedFunction<typeof hrmFetch>;
const employeesMock = hrmEmployeeOptions as jest.MockedFunction<typeof hrmEmployeeOptions>;

beforeEach(() => {
  fetchMock.mockReset();
  employeesMock.mockReset();
  employeesMock.mockResolvedValue([{ value: 'e1', label: 'NV001 · An', userId: 'u1' }]);
});

describe('bản nháp cài đặt phiếu lương', () => {
  it('mặc định đi qua bản nháp không đổi', () => {
    expect(settingsOf(draftOf(HRM_PAYSLIP_POLICY_DEFAULTS))).toEqual(HRM_PAYSLIP_POLICY_DEFAULTS);
  });

  it('tắt trao đổi = 0 ngày; bật mà để trống = không giới hạn; bật giới hạn mà để trống thì lấy số nhỏ nhất', () => {
    const d = draftOf(HRM_PAYSLIP_POLICY_DEFAULTS);
    expect(settingsOf({ ...d, feedbackOn: false }).payslipFeedbackDays).toBe(0);
    expect(settingsOf({ ...d, feedbackOn: true, feedbackDays: '' }).payslipFeedbackDays).toBeNull();
    expect(settingsOf({ ...d, historyOn: true, historyMonths: '' }).payslipHistoryMonths).toBe(1);
    expect(settingsOf({ ...d, reopenOn: true, reopenDays: '5' }).reopenWindowDays).toBe(5);
    expect(settingsOf({ ...d, reopenOn: false, reopenDays: '5' }).reopenWindowDays).toBeNull();
  });
});

describe('PayslipPolicyCard', () => {
  it('bật luật chức vụ và lưu đúng cài đặt', async () => {
    let saved: HrmPayslipPolicySettings | null = null;
    fetchMock.mockImplementation((async (path: string, init?: RequestInit) => {
      if (path === '/payslip-policy-settings') {
        if (init?.method === 'PUT') saved = JSON.parse(String(init.body));
        return { data: { ...(saved ?? HRM_PAYSLIP_POLICY_DEFAULTS), enforced: true } };
      }
      if (path === '/pay-items') return { data: [] };
      throw new Error(`Unexpected ${path}`);
    }) as never);
    render(<PayslipPolicyCard />);
    const rule = await screen.findByRole('switch', { name: 'Chức vụ thấp hơn không xem, sửa lương và phụ cấp của chức vụ cao hơn' });
    fireEvent.click(rule);
    fireEvent.click(screen.getByRole('button', { name: /Lưu thay đổi/ }));
    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved).toMatchObject({ salaryRankRestrict: true, payslipFeedbackDays: 7 });
  });
});

describe('PayslipFeedbackPanel', () => {
  it('nhân viên gửi trao đổi; hiện tin vừa gửi', async () => {
    const thread = { payslipId: 'p1', status: null, count: 0, deadline: '2026-12-20T00:00:00.000Z', canSend: true, messages: [] as unknown[] };
    fetchMock.mockImplementation((async (path: string, init?: RequestInit) => {
      expect(path).toBe('/my-payslips/p1/feedback');
      if (init?.method === 'POST')
        return {
          data: {
            ...thread,
            status: 'OPEN',
            count: 1,
            messages: [{ id: 'm1', side: 'EMPLOYEE', authorName: 'An', body: JSON.parse(String(init.body)).message, createdAt: '2026-12-14T01:00:00.000Z' }],
          },
        };
      return { data: thread };
    }) as never);
    const changed = jest.fn();
    render(<PayslipFeedbackPanel payslipId="p1" side="EMPLOYEE" onChanged={changed} />);
    const box = await screen.findByRole('textbox', { name: 'Nội dung gửi phòng nhân sự' });
    fireEvent.change(box, { target: { value: 'Thiếu 2 ngày làm thêm' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));
    expect(await screen.findByText('Thiếu 2 ngày làm thêm')).toBeTruthy();
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ status: 'OPEN', count: 1 }));
  });

  it('hết hạn thì không còn ô nhập', async () => {
    fetchMock.mockResolvedValue({
      data: { payslipId: 'p1', status: null, count: 0, deadline: '2026-12-01T00:00:00.000Z', canSend: false, messages: [] },
    } as never);
    render(<PayslipFeedbackPanel payslipId="p1" side="EMPLOYEE" />);
    expect(await screen.findByText(/Đã hết hạn trao đổi/)).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});

describe('FinalizeConfirmDialog', () => {
  it('có cảnh báo: liệt kê ngắn gọn, nút "Vẫn chốt" vẫn chốt được', async () => {
    fetchMock.mockResolvedValue({
      data: [
        {
          code: 'MISSING_BANK',
          label: 'Chưa có tài khoản ngân hàng',
          employees: [{ employeeId: 'e1', fullName: 'Người Mới', employeeCode: null, detail: 'Thực lĩnh 500.000, chưa có số tài khoản hoặc ngân hàng' }],
        },
      ],
    } as never);
    const confirm = jest.fn(async () => undefined);
    const close = jest.fn();
    render(<FinalizeConfirmDialog runId="r1" adjustment={false} onConfirm={confirm} onClose={close} />);
    const dialog = await screen.findByTestId('payroll-finalize-confirm');
    expect(await within(dialog).findByText('Người Mới')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith('/payroll-runs/r1/finalize-warnings');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Vẫn chốt' }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    await waitFor(() => expect(close).toHaveBeenCalled());
  });

  it('không có cảnh báo hoặc không tải được: nút là "Chốt"', async () => {
    fetchMock.mockRejectedValue(new Error('mạng lỗi'));
    render(<FinalizeConfirmDialog runId="r1" adjustment={false} onConfirm={jest.fn()} onClose={jest.fn()} />);
    expect(await screen.findByText('Không có cảnh báo.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Chốt' })).toBeTruthy();
  });
});
