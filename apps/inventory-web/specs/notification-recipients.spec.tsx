import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const POSITION_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const mockSave = jest.fn();
const mockPositions = jest.fn();
const mockPeople = jest.fn();

jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('../../../packages/shared/ui/src/lib/currency-format'),
  // Ô chọn tìm kiếm thật là thành phần dùng chung; bản giả là <select> đủ để chọn giá trị.
  SearchableSelect: ({ options, onChange, placeholder, disabled }: { options: { value: string; label: string }[]; onChange: (v: string) => void; placeholder?: string; disabled?: boolean }) => (
    <select aria-label={placeholder} disabled={disabled} value="" onChange={(event) => onChange(event.target.value)}>
      <option value="">—</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

jest.mock('../../../packages/features/inventory/src/lib/inventory-api', () => ({
  loadApprovalPositions: () => mockPositions(),
  saveInventorySetting: (...args: unknown[]) => mockSave(...args),
}));

jest.mock('../../../packages/features/inventory/src/lib/user-names', () => ({
  loadDirectoryPeople: () => mockPeople(),
}));

// eslint-disable-next-line @nx/enforce-module-boundaries
import { NotificationRecipientsSection } from '../../../packages/features/inventory/src/lib/components/notification-recipients-section';

const settings = (routes: unknown, version = 3) =>
  ({ 'notifications.recipients': { key: 'notifications.recipients', value: { routes }, version, updatedAt: '' } }) as never;

beforeEach(() => {
  mockSave.mockReset().mockResolvedValue({});
  mockPositions.mockResolvedValue([{ id: POSITION_ID, name: 'Thủ kho' }]);
  mockPeople.mockResolvedValue([{ userId: USER_ID, name: 'Nguyễn Văn An' }]);
});
afterEach(cleanup);

describe('Cài đặt Kho: Người nhận thông báo', () => {
  it('mỗi loại thông báo một dòng; loại chưa có người nhận hiện cảnh báo, không fallback', async () => {
    render(<NotificationRecipientsSection settings={settings({})} canManage onSaved={jest.fn()} />);
    expect(await screen.findByText('Yêu cầu xuất mới từ đơn bán')).toBeTruthy();
    expect(screen.getByText('Chứng từ chờ duyệt')).toBeTruthy();
    expect(screen.getByText('Phiếu nhập trả chờ thủ kho')).toBeTruthy();
    expect(screen.getAllByText(/Chưa có người nhận — thông báo sẽ không gửi tới ai/)).toHaveLength(6);
    expect(screen.getByText('6 loại chưa có người nhận')).toBeTruthy();
  });

  it('chọn chức danh và nhân viên cho một loại rồi lưu đúng cấu hình với phiên bản đã đọc', async () => {
    const onSaved = jest.fn();
    render(<NotificationRecipientsSection settings={settings({})} canManage onSaved={onSaved} />);
    await screen.findByText('Yêu cầu xuất mới từ đơn bán');
    const positionGroup = screen.getByRole('group', { name: 'Chức danh nhận: Yêu cầu xuất mới từ đơn bán' });
    await waitFor(() => expect(within(positionGroup).getByRole('option', { name: 'Thủ kho' })).toBeTruthy());
    fireEvent.change(within(positionGroup).getByRole('combobox'), { target: { value: POSITION_ID } });
    const userGroup = screen.getByRole('group', { name: 'Nhân viên nhận: Yêu cầu xuất mới từ đơn bán' });
    await waitFor(() => expect(within(userGroup).getByRole('option', { name: 'Nguyễn Văn An' })).toBeTruthy());
    fireEvent.change(within(userGroup).getByRole('combobox'), { target: { value: USER_ID } });
    expect(screen.getByRole('button', { name: 'Bỏ Thủ kho' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Bỏ Nguyễn Văn An' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Lưu người nhận thông báo' }));
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
    expect(mockSave).toHaveBeenCalledWith(
      'notifications.recipients',
      { routes: { ISSUE_REQUEST_CREATED: { positionIds: [POSITION_ID], userIds: [USER_ID] } } },
      3,
    );
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Đã lưu người nhận thông báo của Kho.'));
  });

  it('hiện người đã lưu bằng tên đầy đủ và bỏ được; nút Lưu chỉ bật khi có thay đổi', async () => {
    render(
      <NotificationRecipientsSection
        settings={settings({ STOCK_LOW: { positionIds: [POSITION_ID], userIds: [USER_ID] } })}
        canManage
        onSaved={jest.fn()}
      />,
    );
    const save = screen.getByRole('button', { name: 'Lưu người nhận thông báo' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Bỏ Thủ kho' }));
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() =>
      expect(mockSave).toHaveBeenCalledWith('notifications.recipients', { routes: { STOCK_LOW: { positionIds: [], userIds: [USER_ID] } } }, 3),
    );
  });

  it('người không có quyền quản trị Kho chỉ xem, không sửa được', async () => {
    render(<NotificationRecipientsSection settings={settings({})} canManage={false} onSaved={jest.fn()} />);
    await screen.findByText('Yêu cầu xuất mới từ đơn bán');
    expect((screen.getByRole('button', { name: 'Lưu người nhận thông báo' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Chỉ quản trị Kho mới sửa được.')).toBeTruthy();
  });

  it('không tải được chức danh thì báo lỗi nhưng vẫn dùng được phần nhân viên', async () => {
    mockPositions.mockRejectedValue(new Error('503'));
    render(<NotificationRecipientsSection settings={settings({})} canManage onSaved={jest.fn()} />);
    expect(await screen.findByText(/Không tải được danh sách chức danh \(sơ đồ tổ chức\)/)).toBeTruthy();
    await waitFor(() => expect(screen.getAllByRole('option', { name: 'Nguyễn Văn An' }).length).toBeGreaterThan(0));
  });
});
