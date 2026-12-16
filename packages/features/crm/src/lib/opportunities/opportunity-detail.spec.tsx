/**
 * @jest-environment jsdom
 */
import { CRM_NO_CAPABILITIES, type CrmCapabilities, type OpportunityDetail } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { OpportunityDetailView } from './opportunity-detail';

jest.mock('antd', () => ({ Table: jest.requireActual('../tasks/table.fixtures').FixtureTable }));
jest.mock('@enterprise-platform/shared-ui', () => ({
  Popconfirm: ({ children }: { children: unknown }) => children,
  SearchableSelect: () => null,
  VnNumberInput: () => null,
  formatDateTime: (value: string) => `lúc ${value}`,
  toast: { success: jest.fn(), error: jest.fn() },
}));
jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({ DatePickerInput: () => null }));
jest.mock('../activities/activity-panel', () => ({ ActivityPanel: () => <p>Khối hoạt động</p> }));
jest.mock('../documents', () => ({ DocumentsPanel: () => <p>Khối tài liệu</p> }));
jest.mock('../quotes/quotes-page', () => ({ CreateQuoteDialog: () => null }));
jest.mock('../tender/tender-panel', () => ({ TenderPanel: () => <p>Khối hồ sơ thầu</p> }));

const mockApi = {
  getOpportunity: jest.fn(),
  getStagePlan: jest.fn(),
  listQuotes: jest.fn(),
  listOpportunityPromotions: jest.fn(),
  listPipelines: jest.fn(),
};
jest.mock('../crm-api', () => ({
  errorMessage: (cause: { message?: string } | undefined, fallback: string) => cause?.message || fallback,
  getOpportunity: (...args: unknown[]) => mockApi.getOpportunity(...args),
  getStagePlan: (...args: unknown[]) => mockApi.getStagePlan(...args),
  listQuotes: (...args: unknown[]) => mockApi.listQuotes(...args),
  listOpportunityPromotions: (...args: unknown[]) => mockApi.listOpportunityPromotions(...args),
  listPipelines: (...args: unknown[]) => mockApi.listPipelines(...args),
}));

let mockCapabilities: CrmCapabilities = CRM_NO_CAPABILITIES;
let mockUserId = 'u1';
jest.mock('../crm-context', () => ({
  useCrm: () => ({ people: [{ userId: 'u1', displayName: 'Nguyễn Văn An' }], capabilities: mockCapabilities, currentUserId: mockUserId }),
  useCanWrite: () => mockCapabilities.isTenantAdmin || mockCapabilities.canWriteOpportunity,
  readOnlyCapabilities: jest.requireActual('../crm-context').readOnlyCapabilities,
  CrmReadOnlyScope: ({ children }: { children: unknown }) => children,
}));

const stage = (code: string, name: string, semantic: 'OPEN' | 'WON' | 'LOST' = 'OPEN') => ({ id: `s-${code}`, code, name, semantic });

const detail = (patch: Partial<OpportunityDetail> = {}): OpportunityDetail =>
  ({
    id: 'o1',
    name: 'Cung cấp máy bơm',
    customerId: 'c1',
    customerCode: 'KH01',
    customerName: 'Công ty A',
    stage: 'SURVEY',
    pipeline: { id: 'p1', code: 'SALES', name: 'Bán hàng' },
    stageInfo: stage('SURVEY', 'Khảo sát'),
    probability: 40,
    expectedValue: 200000000,
    expectedCloseDate: '2026-12-31',
    ownerUserId: 'u1',
    version: 4,
    updatedAt: '2026-11-20T02:00:00Z',
    need: 'Bơm nước thải',
    budget: null,
    estimateTotalValue: null,
    estimateCostValue: null,
    competitorName: null,
    competitorPrice: null,
    lostReason: null,
    leadId: null,
    closedAt: null,
    createdAt: '2026-11-01T02:00:00Z',
    history: [
      { id: 'h1', fromStage: null, toStage: 'SURVEY', fromStageId: null, toStageId: 's-SURVEY', fromStageName: null, toStageName: 'Khảo sát', actorId: 'u1', reason: null, at: '2026-11-01T02:00:00Z', kind: 'CHANGE' },
    ],
    nextStages: [stage('QUOTE', 'Báo giá'), stage('LOST', 'Thua', 'LOST')],
    ...patch,
  }) as OpportunityDetail;

const planItem = (code: string, name: string, status: 'DONE' | 'ACTIVE' | 'PENDING', assigneeUserId: string | null) => ({
  stage: stage(code, name),
  sortOrder: 0,
  status,
  skippable: false,
  assigneeUserId,
  assigneeWarning: null,
  assignedBy: null,
  assignedAt: null,
  dueDate: null,
  skippedReason: null,
  skippedBy: null,
  skippedAt: null,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockCapabilities = { ...CRM_NO_CAPABILITIES, canWriteOpportunity: true };
  mockUserId = 'u1';
  mockApi.getOpportunity.mockResolvedValue(detail());
  mockApi.getStagePlan.mockResolvedValue({ opportunityId: 'o1', items: [planItem('SURVEY', 'Khảo sát', 'ACTIVE', 'u1'), planItem('QUOTE', 'Báo giá', 'PENDING', null)] });
  mockApi.listQuotes.mockResolvedValue({ items: [], total: 0 });
  mockApi.listOpportunityPromotions.mockResolvedValue([{ id: 'l1' }, { id: 'l2' }]);
  mockApi.listPipelines.mockResolvedValue([]);
});

const renderDetail = () =>
  render(<OpportunityDetailView opportunityId="o1" onBack={jest.fn()} onChanged={jest.fn()} onOpenCustomer={jest.fn()} onOpenQuote={jest.fn()} />);

describe('Trang chi tiết dự án bán hàng', () => {
  it('đầu trang, thanh giai đoạn, tab có số đếm, lịch sử giai đoạn; chủ dự án thấy Sửa và Chuyển giai đoạn', async () => {
    renderDetail();
    expect(await screen.findByRole('heading', { name: 'Cung cấp máy bơm' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sửa' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Chuyển giai đoạn' })).toBeTruthy();
    const steps = await screen.findByRole('list', { name: 'Các giai đoạn của dự án' });
    expect(within(steps).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['1Khảo sátNguyễn Văn An', '2Báo giáChưa giao']);
    expect(within(steps).getAllByRole('listitem')[0].getAttribute('aria-current')).toBe('step');
    expect((await screen.findByRole('tab', { name: /Khuyến mãi/ })).textContent).toBe('Khuyến mãi2');
    expect(screen.getByRole('tab', { name: /Báo giá/ }).textContent).toBe('Báo giá0');
    expect(screen.queryByRole('tab', { name: /Hồ sơ thầu/ })).toBeNull();
    expect(screen.getByRole('list', { name: 'Lịch sử giai đoạn' }).textContent).toContain('Tạo ở Khảo sát');
    expect(screen.getByText('Bơm nước thải')).toBeTruthy();
  });

  it('người chỉ xem: không có nút Sửa, Chuyển giai đoạn; tab chuyển được', async () => {
    mockCapabilities = CRM_NO_CAPABILITIES;
    renderDetail();
    await screen.findByRole('heading', { name: 'Cung cấp máy bơm' });
    expect(screen.queryByRole('button', { name: 'Sửa' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Chuyển giai đoạn' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Hoạt động' }));
    expect(screen.getByText('Khối hoạt động')).toBeTruthy();
  });

  it('dự án chỉ thấy nhờ phạm vi xem theo nhánh: nhãn Chỉ xem, không Sửa, Chuyển giai đoạn, không tab Tài liệu', async () => {
    mockApi.getOpportunity.mockResolvedValue(detail({ readOnly: true }));
    renderDetail();
    await screen.findByRole('heading', { name: 'Cung cấp máy bơm' });
    expect(screen.getByText('Chỉ xem')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sửa' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Chuyển giai đoạn' })).toBeNull();
    expect(screen.queryByRole('tab', { name: /Tài liệu/ })).toBeNull();
    expect(mockApi.listQuotes).toHaveBeenCalledWith(expect.objectContaining({ opportunityId: 'o1', includeBranch: true }));
  });

  it('người ghi được nhưng không phải chủ, không đảm nhận giai đoạn hiện tại: sửa được, không chuyển giai đoạn', async () => {
    mockUserId = 'u2';
    renderDetail();
    await screen.findByRole('heading', { name: 'Cung cấp máy bơm' });
    expect(screen.getByRole('button', { name: 'Sửa' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Chuyển giai đoạn' })).toBeNull();
  });

  it('dự án đã Thua: báo lý do, không sửa được', async () => {
    mockApi.getOpportunity.mockResolvedValue(detail({ stageInfo: stage('LOST', 'Thua', 'LOST'), stage: 'LOST', lostReason: 'Giá cao hơn đối thủ', nextStages: [] }));
    renderDetail();
    expect(await screen.findByText('Dự án đã thua')).toBeTruthy();
    expect(screen.getAllByText('Lý do: Giá cao hơn đối thủ').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Sửa' })).toBeNull();
  });

  it('lỗi tải: khối lỗi có nút Thử lại', async () => {
    mockApi.getOpportunity.mockRejectedValueOnce({ message: 'Không có quyền xem dự án.' });
    renderDetail();
    expect(await screen.findByText('Không có quyền xem dự án.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByRole('heading', { name: 'Cung cấp máy bơm' })).toBeTruthy();
  });
});
