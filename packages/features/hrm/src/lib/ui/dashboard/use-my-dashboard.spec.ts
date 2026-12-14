/**
 * @jest-environment jsdom
 */
import { renderHook, waitFor } from '@testing-library/react';
import { HrmApiError } from '../../hrm-api';
import { useMyDashboard } from './use-my-dashboard';

const mockHrmFetch = jest.fn();
jest.mock('../../hrm-api', () => ({
  ...jest.requireActual('../../hrm-api'),
  hrmFetch: (...args: unknown[]) => mockHrmFetch(...args),
}));

const run = () => renderHook(() => useMyDashboard({ enabled: true, canSeePayslip: false }));

describe('Bàn làm việc: bảng công của tôi (E-04)', () => {
  beforeEach(() => mockHrmFetch.mockReset());

  it('tài khoản chưa liên kết hồ sơ nhân viên: thông báo trung tính, không phải lỗi', async () => {
    mockHrmFetch.mockRejectedValue(
      new HrmApiError('Tài khoản chưa được liên kết hồ sơ nhân viên', 404, 'HRM_EMPLOYEE_NOT_FOUND'),
    );
    const { result } = run();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe('');
    expect(result.current.notice).toContain('chưa liên kết hồ sơ nhân viên');
  });

  it('HRM chưa khởi tạo hồ sơ: hiện đúng thông điệp của máy chủ, không phải lỗi', async () => {
    mockHrmFetch.mockRejectedValue(
      new HrmApiError('Hồ sơ nhân sự HRM của bạn chưa được khởi tạo.', 404, 'HRM_PROFILE_NOT_INITIALIZED'),
    );
    const { result } = run();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe('');
    expect(result.current.notice).toBe('Hồ sơ nhân sự HRM của bạn chưa được khởi tạo.');
  });

  it('lỗi thật (500) vẫn báo lỗi', async () => {
    mockHrmFetch.mockRejectedValue(new HrmApiError('Yêu cầu thất bại (500)', 500));
    const { result } = run();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe('Không tải được bảng công của bạn.');
    expect(result.current.notice).toBe('');
  });
});
