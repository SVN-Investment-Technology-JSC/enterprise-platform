import { PROJECT_PROPOSAL_SETTINGS_DEFAULTS } from '@enterprise-platform/contracts-workspace';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import * as api from '../workspace-api';
import { ProjectProposalSettings } from './project-proposal-settings';

jest.mock('../workspace-api', () => ({
  getProjectProposalSettings: jest.fn(),
  saveProjectProposalSettings: jest.fn(),
}));

jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  toast: { error: jest.fn(), success: jest.fn(), info: jest.fn(), warning: jest.fn() },
}));

const mocked = api as jest.Mocked<typeof api>;

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

const saveButton = () => screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement;

describe('ProjectProposalSettings', () => {
  it('chưa lưu lần nào thì hiện cấu hình mặc định và ví dụ tên dự án', async () => {
    mocked.getProjectProposalSettings.mockResolvedValue({
      settings: PROJECT_PROPOSAL_SETTINGS_DEFAULTS,
      saved: false,
      canEdit: true,
    });
    render(<ProjectProposalSettings />);
    expect(await screen.findByDisplayValue('KÝ KẾT HỢP ĐỒNG')).toBeTruthy();
    expect(screen.getByDisplayValue('HỒ SƠ THANH TOÁN')).toBeTruthy();
    expect(screen.getByDisplayValue('25')).toBeTruthy();
    expect(screen.getByText('Đang dùng cấu hình mặc định.')).toBeTruthy();
    expect(screen.getByTestId('proposal-name-preview').textContent).toBe(
      'Ví dụ: Thí nghiệm mẫu dầu máy biến áp - Công ty TNHH Điện mặt trời A - 39.193.200 VND',
    );
    expect(saveButton().disabled).toBe(true);
  });

  it('đổi tên nhóm, tên doanh nghiệp rồi Lưu gửi cài đặt đã bỏ khoảng trắng thừa', async () => {
    mocked.getProjectProposalSettings.mockResolvedValue({
      settings: PROJECT_PROPOSAL_SETTINGS_DEFAULTS,
      saved: true,
      canEdit: true,
    });
    const expected = {
      ...PROJECT_PROPOSAL_SETTINGS_DEFAULTS,
      groups: [
        { name: 'Ký kết', role: 'signing' as const },
        ...PROJECT_PROPOSAL_SETTINGS_DEFAULTS.groups.slice(1),
      ],
      ownCompanies: ['Công ty Cổ phần B', 'Công ty TNHH C'],
    };
    mocked.saveProjectProposalSettings.mockResolvedValue({ settings: expected, saved: true, canEdit: true });
    render(<ProjectProposalSettings />);
    await screen.findByDisplayValue('KÝ KẾT HỢP ĐỒNG');
    expect(screen.queryByText('Đang dùng cấu hình mặc định.')).toBeNull();

    fireEvent.change(screen.getByLabelText('Tên nhóm 1'), { target: { value: '  Ký kết  ' } });
    fireEvent.change(screen.getByLabelText('Tên doanh nghiệp của mình'), {
      target: { value: ' Công ty Cổ phần B \n\n Công ty TNHH C ' },
    });
    expect(saveButton().disabled).toBe(false);

    await act(async () => {
      fireEvent.click(saveButton());
    });
    expect(mocked.saveProjectProposalSettings).toHaveBeenCalledWith(expected);
    expect(saveButton().disabled).toBe(true);
  });

  it('hai nhóm cùng vai trò Ký kết thì báo lỗi và khoá nút Lưu', async () => {
    mocked.getProjectProposalSettings.mockResolvedValue({
      settings: PROJECT_PROPOSAL_SETTINGS_DEFAULTS,
      saved: true,
      canEdit: true,
    });
    render(<ProjectProposalSettings />);
    await screen.findByDisplayValue('KÝ KẾT HỢP ĐỒNG');

    fireEvent.click(screen.getByRole('button', { name: /Thêm nhóm/ }));
    fireEvent.change(screen.getByLabelText('Tên nhóm 5'), { target: { value: 'Tạm ứng' } });
    const roleInput = screen.getByRole('group', { name: 'Vai trò nhóm 5' }).querySelector('input') as HTMLInputElement;
    fireEvent.click(roleInput);
    fireEvent.click(await screen.findByRole('option', { name: 'Ký kết, tạm ứng' }));

    expect(screen.getByRole('alert').textContent).toContain('Chỉ một nhóm được nhận "Ký kết, tạm ứng"');
    expect(saveButton().disabled).toBe(true);
    expect(mocked.saveProjectProposalSettings).not.toHaveBeenCalled();
  });

  it('người không có quyền chỉ xem: ô bị khoá, không có nút Lưu', async () => {
    mocked.getProjectProposalSettings.mockResolvedValue({
      settings: PROJECT_PROPOSAL_SETTINGS_DEFAULTS,
      saved: true,
      canEdit: false,
    });
    render(<ProjectProposalSettings />);
    const name = (await screen.findByDisplayValue('KÝ KẾT HỢP ĐỒNG')) as HTMLInputElement;
    expect(name.disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Lưu' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Khôi phục mặc định' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Thêm nhóm/ })).toBeNull();
    expect(screen.getByText(/Chỉ quản lý dự án hoặc quản trị viên được sửa/)).toBeTruthy();
  });

  it('Khôi phục mặc định điền lại khung mặc định, giữ tên doanh nghiệp, chưa lưu ngay', async () => {
    mocked.getProjectProposalSettings.mockResolvedValue({
      settings: {
        ...PROJECT_PROPOSAL_SETTINGS_DEFAULTS,
        groups: [],
        maxItems: 40,
        nameTemplate: '{so_hd} - {ten}',
        ownCompanies: ['Công ty Cổ phần B'],
        extraInstructions: 'Bỏ qua phụ lục.',
      },
      saved: true,
      canEdit: true,
    });
    render(<ProjectProposalSettings />);
    await screen.findByDisplayValue('40');
    expect(screen.queryByDisplayValue('KÝ KẾT HỢP ĐỒNG')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Khôi phục mặc định' }));
    expect(screen.getByDisplayValue('KÝ KẾT HỢP ĐỒNG')).toBeTruthy();
    expect(screen.getByDisplayValue('25')).toBeTruthy();
    expect(screen.getByDisplayValue('{ten} - {khach} - {gia_tri} VND')).toBeTruthy();
    expect(screen.getByDisplayValue('Công ty Cổ phần B')).toBeTruthy();
    expect(screen.queryByDisplayValue('Bỏ qua phụ lục.')).toBeNull();
    expect(mocked.saveProjectProposalSettings).not.toHaveBeenCalled();
    expect(saveButton().disabled).toBe(false);
  });
});
