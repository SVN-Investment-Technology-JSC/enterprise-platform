/**
 * @jest-environment jsdom
 */
import { CRM_NO_CAPABILITIES, type CustomerDetail as CustomerDetailData } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as api from '../crm-api';
import { CrmDataProvider } from '../crm-context';
import { CustomerDetail } from './customer-detail';

jest.mock('../crm-api', () => ({
  getCustomer: jest.fn(),
  listOpportunities: jest.fn(),
  addContact: jest.fn(),
  updateContact: jest.fn(),
  deleteContact: jest.fn(),
  setPrimaryContact: jest.fn(),
  errorMessage: (cause: { message?: string }, fallback: string) => cause?.message || fallback,
  listGroups: jest.fn().mockResolvedValue([]),
  listKinds: jest.fn().mockResolvedValue([]),
  listPeople: jest.fn().mockResolvedValue([{ userId: 'u1', displayName: 'Nguyễn Văn An' }]),
}));
jest.mock('../opportunities/opportunity-dialogs', () => ({ OpportunityFormDialog: () => null }));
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
const customer: CustomerDetailData = {
  id: 'c1',
  code: 'KH0001',
  name: 'Công ty Ánh Dương',
  taxCode: '0101234567',
  province: 'Hà Nội',
  region: 'Miền Bắc',
  kind: 'CUSTOMER',
  kindName: 'Khách hàng',
  groupId: null,
  groupName: null,
  ownerUserId: 'u1',
  primaryContactName: 'Chị Lan',
  updatedAt: '2026-11-02T00:00:00Z',
  address: null,
  industry: null,
  phone: '0901234567',
  email: null,
  creditLimit: 500000000,
  paymentTermDays: 30,
  note: null,
  profileNote: null,
  version: 2,
  createdAt: '2026-11-01T00:00:00Z',
  contacts: [
    { id: 'p1', customerId: 'c1', fullName: 'Chị Lan', title: 'Kế toán', phone: '0911', email: null, note: null, isPrimary: true },
    { id: 'p2', customerId: 'c1', fullName: 'Anh Minh', title: null, phone: null, email: null, note: null, isPrimary: false },
  ],
};

function renderDetail() {
  render(
    <CrmDataProvider capabilities={{ ...CRM_NO_CAPABILITIES, canWriteOpportunity: true }} currentUserId="u1">
      <CustomerDetail customerId="c1" onBack={jest.fn()} onOpenOpportunity={jest.fn()} />
    </CrmDataProvider>,
  );
}

describe('CustomerDetail', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mocked.listOpportunities.mockResolvedValue({ items: [], total: 4, page: 1, nextCursor: null } as never);
  });

  it('đầu trang, tab có số đếm và cột tóm tắt', async () => {
    mocked.getCustomer.mockResolvedValue(customer);
    renderDetail();
    expect(await screen.findByRole('heading', { name: 'Công ty Ánh Dương' })).toBeTruthy();
    const tabs = screen.getByRole('tablist', { name: 'Hồ sơ khách hàng' });
    expect(within(tabs).getByRole('tab', { name: /Người liên hệ\s*2/ })).toBeTruthy();
    await waitFor(() => expect(within(tabs).getByRole('tab', { name: /Dự án bán hàng\s*4/ })).toBeTruthy());
    expect(mocked.listOpportunities).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'c1', page: 1 }));
    expect(screen.getAllByText('500.000.000 ₫').length).toBeGreaterThan(0);
    expect(await screen.findByText('Nguyễn Văn An')).toBeTruthy();
  });

  it('tab người liên hệ có bảng, liên hệ chính được đánh dấu', async () => {
    mocked.getCustomer.mockResolvedValue(customer);
    renderDetail();
    fireEvent.click(await screen.findByRole('tab', { name: /Người liên hệ/ }));
    const table = await screen.findByLabelText('Bảng người liên hệ');
    expect(within(table).getByText('Anh Minh')).toBeTruthy();
    expect(within(table).getByText('Liên hệ chính')).toBeTruthy();
    expect(within(table).getByRole('button', { name: 'Đặt làm liên hệ chính' })).toBeTruthy();
  });

  it('khách chỉ thấy nhờ phạm vi xem theo nhánh: nhãn Chỉ xem, không nút sửa, thêm, xoá; không tab Tài liệu', async () => {
    mocked.getCustomer.mockResolvedValue({ ...customer, readOnly: true });
    renderDetail();
    expect(await screen.findByRole('heading', { name: 'Công ty Ánh Dương' })).toBeTruthy();
    expect(screen.getByText('Chỉ xem')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Sửa thông tin/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Thêm dự án bán hàng/ })).toBeNull();
    const tabs = screen.getByRole('tablist', { name: 'Hồ sơ khách hàng' });
    expect(within(tabs).queryByRole('tab', { name: /Tài liệu/ })).toBeNull();
    expect(mocked.listOpportunities).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'c1', includeBranch: true }));
    fireEvent.click(within(tabs).getByRole('tab', { name: /Người liên hệ/ }));
    const table = await screen.findByLabelText('Bảng người liên hệ');
    expect(within(table).getByText('Anh Minh')).toBeTruthy();
    expect(within(table).queryByRole('button', { name: 'Đặt làm liên hệ chính' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Thêm người liên hệ/ })).toBeNull();
  });

  it('lỗi tải hồ sơ hiện thông báo và nút Thử lại', async () => {
    mocked.getCustomer.mockRejectedValueOnce({ message: 'Không có quyền xem khách hàng này.' }).mockResolvedValue(customer);
    renderDetail();
    expect(await screen.findByText('Không có quyền xem khách hàng này.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Thử lại/ }));
    expect(await screen.findByRole('heading', { name: 'Công ty Ánh Dương' })).toBeTruthy();
  });
});
