import type { ProjectArchiveSettings } from '@enterprise-platform/contracts-workspace';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import * as api from '../workspace-api';
import { GeneralSettings } from './general-settings';

jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  toast: { success: jest.fn(), error: jest.fn() },
}));
jest.mock('../workspace-api', () => ({
  loadProjectArchiveSettings: jest.fn(),
  saveProjectArchiveSettings: jest.fn(),
  previewAutoProjectUnits: jest.fn().mockResolvedValue({
    units: [],
    uniqueTotal: 0,
    addedTotal: 0,
    truncated: false,
    truncatedCount: 0,
    cutMembers: [],
    warnings: [],
  }),
  loadDirectory: jest.fn().mockResolvedValue({
    people: [
      { userId: 'a', displayName: 'An', unitNames: ['Kế toán'], positionName: 'Kế toán viên' },
      { userId: 'c', displayName: 'Chi', unitNames: ['Giám đốc'], positionName: 'Trợ lý' },
    ],
    degraded: false,
    orgNodes: [{ id: 'u-kt', name: 'Kế toán', kind: 'unit' }],
  }),
  listProjectRoles: jest.fn().mockResolvedValue({
    items: [
      { key: 'owner', name: 'Chủ nhiệm' },
      { key: 'member', name: 'Thành viên' },
      { key: 'viewer', name: 'Người xem' },
    ],
    canEdit: false,
  }),
}));

afterEach(cleanup);

const settings = (over: Partial<ProjectArchiveSettings> = {}): ProjectArchiveSettings =>
  ({
    autoArchive: false,
    reopenProject: 'reactivate',
    chatOnArchived: 'block',
    defaultTasksEnabled: false,
    defaultTaskTitles: [],
    defaultProgressMethod: 'manual',
    autoProjectUnits: [],
    autoProjectUsers: [],
    autoProjectUserCount: 0,
    canEdit: true,
    ...over,
  }) as unknown as ProjectArchiveSettings;

describe('Cài đặt chung: nhân viên cụ thể và loại trừ', () => {
  const load = api.loadProjectArchiveSettings as jest.Mock;
  const save = api.saveProjectArchiveSettings as jest.Mock;
  beforeEach(() => {
    load.mockReset();
    save.mockReset();
  });

  it('thêm nhân viên cụ thể rồi lưu: chỉ gửi autoProjectUsers (không gửi phần không đổi)', async () => {
    load.mockResolvedValue(settings());
    save.mockImplementation(async (body) => settings({ autoProjectUsers: body.autoProjectUsers }));
    render(<GeneralSettings />);
    const input = await screen.findByPlaceholderText(/Thêm nhân viên/);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    fireEvent.click(input);
    fireEvent.click(await screen.findByRole('option', { name: /Chi/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Lưu cấu hình/ }));
    await screen.findByText('Chi');
    expect(save).toHaveBeenCalledWith({ autoProjectUsers: [{ userId: 'c', projectRoleId: 'member' }] });
  });

  it('không có thay đổi thì nút Lưu bị khoá; thêm rồi bỏ lại không làm bản nháp "bẩn"', async () => {
    load.mockResolvedValue(settings());
    render(<GeneralSettings />);
    const input = await screen.findByPlaceholderText(/Thêm nhân viên/);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const saveButton = screen.getByRole('button', { name: /Lưu cấu hình/ }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);
    fireEvent.click(input);
    fireEvent.click(await screen.findByRole('option', { name: /An/ }));
    expect(saveButton.disabled).toBe(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Bỏ nhân viên An' }));
    expect(saveButton.disabled).toBe(true);
  });

  it('cấu hình cũ chưa có trường nhân viên vẫn mở được (autoProjectUsers vắng)', async () => {
    load.mockResolvedValue({ ...settings(), autoProjectUsers: undefined });
    render(<GeneralSettings />);
    expect(await screen.findByText('Chưa chọn nhân viên nào.')).toBeTruthy();
  });

  it('người không sửa được: không có ô thêm nhân viên', async () => {
    load.mockResolvedValue(settings({ canEdit: false }));
    render(<GeneralSettings />);
    await screen.findByText('Nhân viên cụ thể');
    expect(screen.queryByPlaceholderText(/Thêm nhân viên/)).toBeNull();
  });
});
