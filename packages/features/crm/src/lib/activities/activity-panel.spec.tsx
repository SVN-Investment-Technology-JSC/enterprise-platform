/**
 * @jest-environment jsdom
 */
import { CRM_NO_CAPABILITIES, type Activity, type CrmCapabilities } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as api from '../crm-api';
import { CrmDataProvider } from '../crm-context';
import { ActivityPanel } from './activity-panel';

jest.mock('../crm-api', () => ({
  createActivity: jest.fn(),
  updateActivity: jest.fn(),
  getActivity: jest.fn(),
  listActivities: jest.fn(),
  errorMessage: (cause: { message?: string }, fallback: string) => cause?.message || fallback,
  listGroups: jest.fn().mockResolvedValue([]),
  listKinds: jest.fn().mockResolvedValue([]),
  listPeople: jest.fn().mockResolvedValue([]),
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  toast: { success: jest.fn(), error: jest.fn() },
}));

// antd Table cần ResizeObserver, matchMedia và getComputedStyle có tham số thứ hai; jsdom thiếu cả hai.
beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe = jest.fn();
    unobserve = jest.fn();
    disconnect = jest.fn();
  } as unknown as typeof ResizeObserver;
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    addListener: jest.fn(),
    removeListener: jest.fn(),
  })) as unknown as typeof window.matchMedia;
  const original = window.getComputedStyle.bind(window);
  window.getComputedStyle = ((element: Element) => original(element)) as typeof window.getComputedStyle;
});

const mocked = api as jest.Mocked<typeof api>;
const activity = (patch: Partial<Activity> = {}): Activity => ({
  id: 'a1',
  type: 'CALL',
  subject: 'Gọi xác nhận đơn hàng',
  description: null,
  customerId: 'c1',
  customerName: 'Công ty Ánh Dương',
  opportunityId: null,
  opportunityName: null,
  assigneeUserId: 'u1',
  dueAt: null,
  status: 'OPEN',
  result: null,
  completedAt: null,
  completedBy: null,
  version: 3,
  createdAt: '2026-11-01T00:00:00Z',
  createdBy: 'u1',
  ...patch,
});

function renderPanel(capabilities: Partial<CrmCapabilities>, props: Partial<Parameters<typeof ActivityPanel>[0]> = {}) {
  const onTotalChange = jest.fn();
  render(
    <CrmDataProvider capabilities={{ ...CRM_NO_CAPABILITIES, ...capabilities }} currentUserId="u1">
      <ActivityPanel scope={{ customerId: 'c1' }} onTotalChange={onTotalChange} {...props} />
    </CrmDataProvider>,
  );
  return { onTotalChange };
}

describe('ActivityPanel', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mocked.listActivities.mockResolvedValue({ items: [activity()], total: 1, page: 1, nextCursor: null } as never);
  });

  it('lọc trạng thái mặc định gửi lên server, báo tổng số cho tab', async () => {
    const { onTotalChange } = renderPanel({ canWriteOpportunity: true }, { defaultStatus: 'OPEN' });
    await screen.findByText('Gọi xác nhận đơn hàng');
    expect(mocked.listActivities).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'c1', status: 'OPEN', page: 1 }));
    await waitFor(() => expect(onTotalChange).toHaveBeenCalledWith(1));
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Lọc theo trạng thái' })).getByRole('radio', { name: 'Tất cả' }));
    await waitFor(() => expect(mocked.listActivities).toHaveBeenLastCalledWith(expect.objectContaining({ status: undefined })));
  });

  it('Hoàn tất gửi trạng thái DONE kèm kết quả và phiên bản', async () => {
    mocked.updateActivity.mockResolvedValue(activity({ status: 'DONE' }));
    renderPanel({ canWriteOpportunity: true });
    await screen.findByText('Gọi xác nhận đơn hàng');
    fireEvent.click(screen.getByRole('button', { name: 'Hoàn tất' }));
    const dialog = await screen.findByRole('dialog', { name: 'Hoàn tất hoạt động' });
    fireEvent.change(within(dialog).getByLabelText(/Kết quả/), { target: { value: 'Khách đồng ý giao tuần sau' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hoàn tất' }));
    await waitFor(() => expect(mocked.updateActivity).toHaveBeenCalledWith('a1', { version: 3, status: 'DONE', result: 'Khách đồng ý giao tuần sau' }));
  });

  it('thêm hoạt động thiếu tiêu đề thì báo ngay dưới ô, không gọi API', async () => {
    renderPanel({ canWriteOpportunity: true });
    await screen.findByText('Gọi xác nhận đơn hàng');
    fireEvent.click(screen.getByRole('button', { name: /Thêm hoạt động/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Thêm hoạt động' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
    expect(await within(dialog).findByText('Vui lòng nhập tiêu đề hoạt động.')).toBeTruthy();
    expect(mocked.createActivity).not.toHaveBeenCalled();
  });

  it('chỉ có quyền xem: không có nút thêm, sửa; bấm dòng mở hộp xem', async () => {
    renderPanel({});
    fireEvent.click(await screen.findByText('Gọi xác nhận đơn hàng'));
    expect(screen.queryByRole('button', { name: /Thêm hoạt động/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sửa' })).toBeNull();
    const dialog = await screen.findByRole('dialog', { name: 'Gọi xác nhận đơn hàng' });
    expect(within(dialog).getByText('Công ty Ánh Dương')).toBeTruthy();
  });
});
