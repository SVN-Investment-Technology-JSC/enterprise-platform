/**
 * @jest-environment jsdom
 */
import { CRM_NO_CAPABILITIES, type Lead } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as api from '../crm-api';
import { CrmDataProvider } from '../crm-context';
import { LeadsPage } from './leads-page';

jest.mock('../crm-api', () => ({
  convertLead: jest.fn(),
  createLead: jest.fn(),
  updateLead: jest.fn(),
  listLeads: jest.fn(),
  errorMessage: (cause: { message?: string }, fallback: string) => cause?.message || fallback,
  listDocuments: jest.fn().mockResolvedValue([]),
  listDocumentFolders: jest.fn().mockResolvedValue([]),
  listDocumentTypes: jest.fn().mockResolvedValue([]),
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
const lead = (patch: Partial<Lead> = {}): Lead => ({
  id: 'l1',
  name: 'Công ty Ánh Dương',
  contactName: 'Chị Lan',
  taxCode: '0101234567',
  phone: null,
  email: null,
  source: 'Hội chợ',
  need: null,
  note: null,
  ownerUserId: 'u1',
  status: 'NEW',
  convertedCustomerId: null,
  convertedOpportunityId: null,
  convertedAt: null,
  version: 1,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  ...patch,
});

function renderPage() {
  const onOpenOpportunity = jest.fn();
  render(
    <CrmDataProvider capabilities={{ ...CRM_NO_CAPABILITIES, canWriteOpportunity: true }} currentUserId="u1">
      <LeadsPage onOpenCustomer={jest.fn()} onOpenOpportunity={onOpenOpportunity} />
    </CrmDataProvider>,
  );
  return { onOpenOpportunity };
}

describe('LeadsPage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mocked.listLeads.mockResolvedValue({ items: [lead()], total: 1, page: 1, nextCursor: null } as never);
  });

  it('chip trạng thái lọc ở server và có nút xoá bộ lọc', async () => {
    renderPage();
    await screen.findByText('Công ty Ánh Dương');
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Lọc theo trạng thái' })).getByRole('radio', { name: 'Đã chuyển đổi' }));
    await waitFor(() => expect(mocked.listLeads).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'CONVERTED', page: 1 })));
    expect(screen.getAllByText('Xoá bộ lọc').length).toBeGreaterThan(0);
  });

  it('bấm tiêu đề cột gửi sort lên server, bấm lại thì giảm dần', async () => {
    renderPage();
    await screen.findByText('Công ty Ánh Dương');
    fireEvent.click(screen.getAllByText('Tên lead')[0]);
    await waitFor(() => expect(mocked.listLeads).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'name' })));
    fireEvent.click(screen.getAllByText('Tên lead')[0]);
    await waitFor(() => expect(mocked.listLeads).toHaveBeenLastCalledWith(expect.objectContaining({ sort: '-name' })));
  });

  it('chuyển đổi: giá trị gõ 1500000 hiện 1.500.000, gửi số và mở dự án vừa tạo', async () => {
    mocked.convertLead.mockResolvedValue({ opportunityId: 'o9', customerId: 'c9', attachedToExistingCustomer: false } as never);
    const { onOpenOpportunity } = renderPage();
    await screen.findByText('Công ty Ánh Dương');
    fireEvent.click(screen.getByRole('button', { name: 'Chuyển thành khách hàng và dự án bán hàng' }));
    const value = screen.getByLabelText(/Giá trị dự kiến/) as HTMLInputElement;
    fireEvent.change(value, { target: { value: '1500000' } });
    expect(value.value).toBe('1.500.000');
    fireEvent.click(screen.getByRole('button', { name: 'Chuyển đổi' }));
    await waitFor(() =>
      expect(mocked.convertLead).toHaveBeenCalledWith('l1', { opportunityName: 'Công ty Ánh Dương', expectedValue: 1500000, expectedCloseDate: null }),
    );
    await waitFor(() => expect(onOpenOpportunity).toHaveBeenCalledWith('o9'));
  });

  it('bấm dòng mở ngăn kéo chi tiết có các bước và tài liệu', async () => {
    renderPage();
    fireEvent.click(await screen.findByText('Công ty Ánh Dương'));
    const drawer = await screen.findByRole('dialog', { name: 'Công ty Ánh Dương' });
    expect(within(drawer).getByRole('list', { name: 'Tiến trình lead' })).toBeTruthy();
    expect(await within(drawer).findByText('Chưa có tài liệu nào')).toBeTruthy();
  });
});
