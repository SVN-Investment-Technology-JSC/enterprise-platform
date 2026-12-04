/**
 * @jest-environment jsdom
 */
import { CRM_NO_CAPABILITIES } from '@enterprise-platform/contracts-crm';
import { deliverAssistantAction, setAssistantResultSink } from '@enterprise-platform/feature-module-shell';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as api from './crm-api';
import { CrmAssistantFormPage } from './crm-assistant-form';

jest.mock('./crm-api', () => {
  const empty = jest.fn().mockResolvedValue([]);
  return {
    ...Object.fromEntries(Object.keys(jest.requireActual('./crm-api')).map((name) => [name, empty])),
    createActivity: jest.fn(),
    createLead: jest.fn(),
    createQuote: jest.fn(),
    listCustomers: jest.fn(),
    listOpportunities: jest.fn(),
    listPeople: jest.fn(),
    loadCrmStatus: jest.fn(),
    errorMessage: (cause: { message?: string }, fallback: string) => cause?.message || fallback,
  };
});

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
});

const mocked = api as jest.Mocked<typeof api>;
let results: unknown[];
let sequence = 0;

/** Card gửi bản nháp cho trang form nhúng (lần đầu, hoặc sửa tiếp cùng `requestId`). */
function deliver(key: string, draft: Record<string, unknown>, requestId = `crm-${++sequence}`): string {
  act(() => deliverAssistantAction({ key, requestId, draft }));
  return requestId;
}

beforeEach(() => {
  jest.clearAllMocks();
  results = [];
  setAssistantResultSink((result) => results.push(result));
  mocked.loadCrmStatus.mockResolvedValue({ userId: 'u1', tablesReady: true, capabilities: CRM_NO_CAPABILITIES } as never);
  mocked.listPeople.mockResolvedValue([{ userId: 'u2', displayName: 'Người B' }]);
  mocked.listCustomers.mockResolvedValue({ items: [{ id: 'c1', code: 'KH1', name: 'Công ty Ánh Dương' }], nextCursor: null } as never);
  mocked.listOpportunities.mockResolvedValue({ items: [], nextCursor: null });
});
afterEach(() => setAssistantResultSink(undefined));

describe('CrmAssistantFormPage', () => {
  it('lead: form của phân hệ hiện tại chỗ, sửa tiếp chỉ đổi ô có trong bản nháp, lưu rồi báo kết quả', async () => {
    mocked.createLead.mockResolvedValue({ id: 'l1', name: 'Công ty Bình Minh' } as never);
    render(<CrmAssistantFormPage />);
    const requestId = deliver('crm.lead.create', { name: 'Công ty Bình Minh', phone: '0900', ownerUserId: 'khong-co' });
    expect(await screen.findByDisplayValue('Công ty Bình Minh')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(/Để trống thì|bắt buộc/)).toBeNull();

    deliver('crm.lead.create', { phone: '0911', ownerUserId: 'u2' }, requestId);
    expect(await screen.findByDisplayValue('0911')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));

    await waitFor(() => expect(results).toHaveLength(1));
    expect(mocked.createLead).toHaveBeenCalledWith(expect.objectContaining({ name: 'Công ty Bình Minh', phone: '0911', ownerUserId: 'u2' }));
    expect(results[0]).toEqual({ requestId, key: 'crm.lead.create', outcome: 'saved', id: 'l1', label: 'Công ty Bình Minh', href: '/modules/crm#leads' });
  });

  it('hoạt động: chọn khách ngay trên form; mã người lạ bị bỏ', async () => {
    mocked.createActivity.mockResolvedValue({ id: 'a1', subject: 'Gặp khách' } as never);
    render(<CrmAssistantFormPage />);
    deliver('crm.activity.create', { type: 'MEETING', subject: 'Gặp khách', customerId: 'c1', assigneeUserId: 'khong-co', dueAt: '2026-12-08T14:00:00+07:00' });
    expect(await screen.findByDisplayValue('Công ty Ánh Dương')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));

    await waitFor(() => expect(results).toHaveLength(1));
    expect(mocked.createActivity).toHaveBeenCalledWith({
      type: 'MEETING',
      subject: 'Gặp khách',
      description: null,
      customerId: 'c1',
      opportunityId: null,
      assigneeUserId: null,
      dueAt: '2026-12-08T14:00:00+07:00',
    });
    expect(results[0]).toMatchObject({ outcome: 'saved', href: '/modules/crm#activities/a1' });
  });

  it('báo giá: lập với khách và tên trong bản nháp, không có nút mở màn đầy đủ', async () => {
    mocked.createQuote.mockResolvedValue({ id: 'q1', code: 'BG-01' } as never);
    render(<CrmAssistantFormPage />);
    deliver('crm.quote.create', { customerId: 'c1', quoteName: 'Báo giá vật tư' });
    expect(await screen.findByDisplayValue('Báo giá vật tư')).toBeTruthy();
    expect(screen.queryByText(/Mở màn đầy đủ/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Lập báo giá' }));

    await waitFor(() => expect(results).toHaveLength(1));
    expect(mocked.createQuote).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'c1', opportunityId: null, quoteName: 'Báo giá vật tư' }));
    expect(results[0]).toMatchObject({ outcome: 'saved', label: 'BG-01', href: '/modules/crm#quotes/q1' });
  });

  it('Huỷ thì đóng ngay và báo cancelled; bản nháp gửi tiếp không mở lại form', async () => {
    render(<CrmAssistantFormPage />);
    const requestId = deliver('crm.lead.create', { name: 'Công ty Bình Minh' });
    await screen.findByDisplayValue('Công ty Bình Minh');
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    deliver('crm.lead.create', { name: 'Khác' }, requestId);
    expect(results).toEqual([{ requestId, key: 'crm.lead.create', outcome: 'cancelled' }]);
    expect(screen.queryByRole('button', { name: 'Lưu' })).toBeNull();
  });

  it('không vào được phân hệ thì báo unavailable kèm lý do', async () => {
    mocked.loadCrmStatus.mockRejectedValue({ message: 'Không được phép truy cập CRM.' });
    render(<CrmAssistantFormPage />);
    deliver('crm.lead.create', { name: 'X' });
    await waitFor(() => expect(results).toHaveLength(1));
    expect(results[0]).toMatchObject({ outcome: 'unavailable', message: 'Không được phép truy cập CRM.' });
  });
});
