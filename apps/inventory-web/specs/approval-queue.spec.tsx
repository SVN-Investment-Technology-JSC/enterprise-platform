import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  ApprovalQueueHub,
  approvalTimeline,
  buildQueue,
  documentQueueKind,
  EMPTY_QUEUE_ADVANCED,
  filterQueue,
  mineCount,
  queueAdvancedCount,
  queueIndexOf,
  queueItemHash,
  queueKeyFromHash,
  queueKindCounts,
  queueRequestOf,
  queueTabCounts,
  resolveStockSubTab,
  stockMaterialHashTarget,
  type QueueItem,
} from '@enterprise-platform/feature-inventory';

const mockDocuments = jest.fn();
const mockProposals = jest.fn();
const mockOrders = jest.fn();
const mockReceipts = jest.fn();
const mockRequisitions = jest.fn();
const mockApproveProposal = jest.fn();
const mockRejectProposal = jest.fn();
const mockApproveOrder = jest.fn();
const mockRejectIssueRequest = jest.fn();
const mockApproveDocument = jest.fn();
const mockPostDocument = jest.fn();
const mockLoadDocument = jest.fn();
const mockLoadComments = jest.fn();
const mockPostComment = jest.fn();
const mockWithdrawDocument = jest.fn();
const mockSubmitProposal = jest.fn();
let mockPermissions = { canManage: true, canWriteTransactions: true, canApproveDocuments: true, canReverseDocuments: false };

jest.mock('../../../packages/features/inventory/src/lib/inventory-api', () => ({
  ...jest.requireActual('../../../packages/features/inventory/src/lib/inventory-api'),
  loadStockDocuments: (...args: unknown[]) => mockDocuments(...args),
  loadStockDocument: (...args: unknown[]) => mockLoadDocument(...args),
  loadMaterialProposals: (...args: unknown[]) => mockProposals(...args),
  loadPurchaseOrders: (...args: unknown[]) => mockOrders(...args),
  loadPurchaseReceipts: (...args: unknown[]) => mockReceipts(...args),
  loadProcedureRequisitions: (...args: unknown[]) => mockRequisitions(...args),
  approveMaterialProposal: (...args: unknown[]) => mockApproveProposal(...args),
  rejectMaterialProposal: (...args: unknown[]) => mockRejectProposal(...args),
  approvePurchaseOrder: (...args: unknown[]) => mockApproveOrder(...args),
  rejectIssueRequest: (...args: unknown[]) => mockRejectIssueRequest(...args),
  approveStockDocument: (...args: unknown[]) => mockApproveDocument(...args),
  postStockDocument: (...args: unknown[]) => mockPostDocument(...args),
  withdrawStockDocument: (...args: unknown[]) => mockWithdrawDocument(...args),
  submitMaterialProposal: (...args: unknown[]) => mockSubmitProposal(...args),
  loadCurrentUserId: async () => 'u3',
}));

jest.mock('../../../packages/features/inventory/src/lib/components/material-proposal-create-dialog', () => ({
  MaterialProposalCreateDialog: ({ proposal, onClose, onCreated }: { proposal?: { code: string }; onClose: () => void; onCreated: (saved: unknown) => void }) => (
    <div role="dialog" aria-label="Form đề xuất">
      Sửa đề xuất {proposal?.code}
      <button type="button" onClick={() => { onCreated({ code: proposal?.code, status: 'REJECTED' }); onClose(); }}>
        Lưu form
      </button>
    </div>
  ),
}));

jest.mock('../../../packages/features/inventory/src/lib/inventory-comments.api', () => ({
  loadInventoryComments: (...args: unknown[]) => mockLoadComments(...args),
  postInventoryComment: (...args: unknown[]) => mockPostComment(...args),
}));

jest.mock('../../../packages/features/inventory/src/lib/components/stock-document-form', () => ({
  StockDocumentForm: ({ documentId, onClose }: { documentId?: string; onClose: () => void }) => (
    <div role="dialog" aria-label="Form phiếu kho">
      Form sửa phiếu {documentId}
      <button type="button" onClick={onClose}>
        Đóng form
      </button>
    </div>
  ),
}));

jest.mock('../../../packages/features/inventory/src/lib/inventory-permissions', () => ({
  useInventoryPermissions: () => mockPermissions,
}));

jest.mock('../../../packages/features/inventory/src/lib/user-names', () => ({
  useUserLabel: () => (id?: string) => (id ? `Tên ${id}` : '—'),
}));

jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('../../../packages/shared/ui/src/lib/popconfirm'),
  formatDate: (value: string) => value.slice(0, 10),
  formatDateTime: (value: string, fallback = '') => (value ? value.slice(0, 16).replace('T', ' ') : fallback),
  formatQuantityVn: (value: number) => value.toLocaleString('vi-VN', { maximumFractionDigits: 3 }),
  toast: { success: jest.fn(), error: jest.fn(), warning: jest.fn() },
  SearchableSelect: ({
    options,
    value,
    onChange,
    'aria-label': ariaLabel,
  }: {
    options: { value: string; label: string }[];
    value: string;
    'aria-label'?: string;
    onChange: (value: string) => void;
  }) => (
    <select aria-label={ariaLabel ?? 'Chọn'} value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

const WORKSPACE = { warehouses: [], materials: [] } as never;

const approval = (over: Record<string, unknown> = {}) => ({
  mode: 'POSITION',
  requirement: 'ANY',
  approverLabels: ['Trưởng kho'],
  approvals: [] as unknown[],
  canApprove: false,
  canWithdraw: false,
  ...over,
});

const proposalLine = { id: 'l1', lineNo: 1, materialCode: 'VT-1', materialName: 'Cáp điện', unit: 'Cuộn', warehouseCode: 'KHO1', quantity: 6, neededOn: null };
const proposal = (id: string, code: string, status: string, over: Record<string, unknown> = {}) => ({
  id,
  code,
  status,
  sourceType: 'crm_order',
  sourceId: 'o1',
  sourceCode: 'DB-001',
  note: null,
  createdAt: '2026-12-20T03:00:00.000Z',
  createdBy: 'u1',
  closedAt: null,
  closedBy: null,
  closeNote: null,
  lines: [proposalLine],
  purchases: [],
  progress: null,
  ...over,
});

const order = (id: string, code: string, status: string, over: Record<string, unknown> = {}) => ({
  id,
  code,
  status,
  purpose: 'STOCK',
  purposeRefs: [],
  proposalApproved: 'NONE',
  supplierId: 's1',
  supplierCode: 'NCC1',
  supplierName: 'Công ty An Phát',
  orderDate: '2026-12-19',
  expectedOn: null,
  note: null,
  subtotal: 1200000,
  createdAt: '2026-12-19T03:00:00.000Z',
  createdBy: 'u2',
  approvedAt: null,
  approvedBy: null,
  cancelledAt: null,
  cancelNote: null,
  lines: [{ id: 'ol1', lineNo: 1, materialCode: 'VT-1', materialName: 'Cáp điện', unit: 'Cuộn', quantity: 4, unitPrice: 300000, vatRate: null, note: null, sources: [] }],
  ...over,
});

const document = (id: string, code: string, status: string, docType = 'ISSUE_OTHER', createdAt = '2026-12-18T03:00:00.000Z') => ({
  id,
  code,
  docType,
  status,
  warehouseId: 'w1',
  warehouseCode: 'KHO1',
  documentDate: '2026-12-18',
  createdBy: 'u3',
  createdAt,
  updatedAt: createdAt,
  lines: [{ id: `${id}-l1`, lineNo: 1, materialId: 'm1', materialCode: 'VT-1', materialName: 'Cáp điện', unit: 'Cuộn', quantity: 2, direction: 'OUT', unitCost: 0 }],
});

const receipt = (over: Record<string, unknown> = {}) => ({
  orderCode: 'MH-1',
  instanceId: 'inst-mh-1',
  title: 'Mua ống luồn',
  procedureStatus: 'running',
  approvalsComplete: true,
  createdAt: '2026-12-17T00:00:00.000Z',
  parentInstanceId: 'x',
  parentCode: 'TU-1',
  status: 'OPEN',
  lines: [{ materialCode: 'VT-2', materialName: 'Ống luồn', ordered: 10, received: 0, remaining: 10 }],
  documents: [],
  ...over,
});

const VIEWER = { canWriteTransactions: true, canApproveDocuments: true };

function seed() {
  mockDocuments.mockImplementation(async (query: { status?: string; docTypes?: string[] }) => {
    if (query.status === 'PENDING') return { items: [document('d1', 'PK-0001', 'PENDING')], total: 1, limit: 200, offset: 0 };
    if (query.status === 'DRAFT') return { items: [document('d2', 'YC-0001', 'DRAFT', 'ISSUE_SALES', '2026-12-21T03:00:00.000Z')], total: 1, limit: 200, offset: 0 };
    return { items: [document('d3', 'PK-0003', 'POSTED', 'ISSUE_OTHER', '2026-12-10T03:00:00.000Z')], total: 1, limit: 60, offset: 0 };
  });
  mockProposals.mockResolvedValue([
    proposal('p1', 'DXVT-000001', 'PENDING_APPROVAL', { approval: approval({ canApprove: true }) }),
    proposal('p2', 'DXVT-000002', 'REJECTED', { rejectNote: 'Thiếu căn cứ', createdAt: '2026-12-11T03:00:00.000Z', approval: approval({ approvals: [{ userId: 'u9', decision: 'REJECTED', decidedAt: '2026-12-12T03:00:00.000Z', note: 'Thiếu căn cứ' }] }) }),
    proposal('p3', 'DXVT-000003', 'OPEN'),
  ]);
  mockOrders.mockResolvedValue([order('o1', 'DM-000001', 'PENDING_APPROVAL', { approval: approval() })]);
  mockReceipts.mockResolvedValue([receipt()]);
  mockRequisitions.mockResolvedValue([]);
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  mockLoadComments.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
  mockPermissions = { canManage: true, canWriteTransactions: true, canApproveDocuments: true, canReverseDocuments: false };
});

describe('approval-queue.model', () => {
  const build = () =>
    buildQueue(
      {
        documents: [document('d1', 'PK-0001', 'PENDING'), document('d2', 'YC-0001', 'DRAFT', 'ISSUE_SALES', '2026-12-21T03:00:00.000Z'), document('d4', 'PK-0004', 'DRAFT'), document('d3', 'PK-0003', 'POSTED')] as never,
        proposals: [
          proposal('p1', 'DXVT-000001', 'PENDING_APPROVAL', { approval: approval({ canApprove: true }) }),
          proposal('p2', 'DXVT-000002', 'REJECTED', { approval: approval() }),
          proposal('p3', 'DXVT-000003', 'OPEN'),
        ] as never,
        orders: [order('o1', 'DM-000001', 'PENDING_APPROVAL', { approval: approval() }), order('o2', 'DM-000002', 'DRAFT')] as never,
        receipts: [receipt(), receipt({ orderCode: 'MH-2', instanceId: 'inst-2', approvalsComplete: false })] as never,
        requisitions: [],
      },
      VIEWER,
    );

  it('phân loại việc vào Chờ tôi, Đang xử lý và Đã xử lý; bỏ phiếu nháp thường và đơn mua nháp', () => {
    const items = build();
    const bucket = (code: string) => items.find((item) => item.code === code)?.bucket;
    expect(bucket('PK-0001')).toBe('MINE');
    expect(bucket('YC-0001')).toBe('MINE');
    expect(bucket('PK-0003')).toBe('DONE');
    expect(bucket('DXVT-000001')).toBe('MINE');
    expect(bucket('DXVT-000002')).toBe('DONE');
    expect(bucket('DM-000001')).toBe('PROCESSING');
    expect(bucket('MH-1')).toBe('MINE');
    expect(bucket('MH-2')).toBe('PROCESSING');
    // Đề xuất đã duyệt (Chờ xử lý) vẫn ở hàng đợi để theo dõi tiến độ mua hàng.
    expect(bucket('DXVT-000003')).toBe('PROCESSING');
    // Phiếu nháp của người lập và đơn mua nháp không thuộc hàng đợi.
    for (const code of ['PK-0004', 'DM-000002']) expect(bucket(code)).toBeUndefined();
    expect(queueTabCounts(items)).toEqual({ MINE: 4, PROCESSING: 3, DONE: 2, ALL: 9 });
    expect(mineCount(items)).toBe(4);
  });

  it('người không có quyền duyệt hay ghi thì việc rơi vào Đang xử lý', () => {
    const items = buildQueue(
      { documents: [document('d1', 'PK-0001', 'PENDING'), document('d2', 'YC-0001', 'DRAFT', 'ISSUE_SALES')] as never, proposals: [], orders: [], receipts: [receipt()] as never, requisitions: [] },
      { canWriteTransactions: false, canApproveDocuments: false },
    );
    expect(items.every((item) => item.bucket === 'PROCESSING')).toBe(true);
  });

  it('lọc theo tab, loại và từ khoá không dấu; đếm theo loại trong tab; sắp mới nhất trước', () => {
    const items = build();
    expect(items[0].code).toBe('YC-0001');
    expect(filterQueue(items, { tab: 'MINE', kind: '', search: '' }).map((item) => item.code)).toEqual(['YC-0001', 'DXVT-000001', 'PK-0001', 'MH-1']);
    expect(filterQueue(items, { tab: 'ALL', kind: 'ORDER', search: '' }).map((item) => item.code)).toEqual(['DM-000001']);
    expect(filterQueue(items, { tab: 'ALL', kind: '', search: 'an phat' }).map((item) => item.code)).toEqual(['DM-000001']);
    expect(filterQueue(items, { tab: 'ALL', kind: '', search: 'ten u3', userName: (id) => `Tên ${id}` }).map((item) => item.code)).toContain('PK-0001');
    expect(queueKindCounts(items, 'MINE')).toMatchObject({ DOCUMENT_IN: 0, DOCUMENT_OUT: 1, ISSUE_REQUEST: 1, PROPOSAL: 1, ORDER: 0, PROCEDURE_PURCHASE: 1 });
  });

  it('phiếu kho tách theo chiều: nhập, xuất, điều chỉnh và điều chuyển; mỗi loại một nhãn', () => {
    expect(documentQueueKind('RECEIPT_PURCHASE')).toBe('DOCUMENT_IN');
    expect(documentQueueKind('RECEIPT_OTHER')).toBe('DOCUMENT_IN');
    expect(documentQueueKind('ISSUE_SALES')).toBe('DOCUMENT_OUT');
    expect(documentQueueKind('ISSUE_OTHER')).toBe('DOCUMENT_OUT');
    expect(documentQueueKind('ADJUSTMENT')).toBe('DOCUMENT_ADJUST');
    expect(documentQueueKind('TRANSFER')).toBe('DOCUMENT_ADJUST');
    const items = buildQueue(
      {
        documents: [document('d1', 'PN-0001', 'PENDING', 'RECEIPT_OTHER'), document('d2', 'PX-0001', 'PENDING', 'ISSUE_OTHER'), document('d3', 'DC-0001', 'PENDING', 'ADJUSTMENT')] as never,
        proposals: [],
        orders: [],
        receipts: [],
        requisitions: [],
      },
      VIEWER,
    );
    expect(filterQueue(items, { tab: 'ALL', kind: 'DOCUMENT_IN', search: '' }).map((item) => item.code)).toEqual(['PN-0001']);
    expect(filterQueue(items, { tab: 'ALL', kind: 'DOCUMENT_OUT', search: '' }).map((item) => item.code)).toEqual(['PX-0001']);
    expect(filterQueue(items, { tab: 'ALL', kind: 'DOCUMENT_ADJUST', search: '' }).map((item) => item.code)).toEqual(['DC-0001']);
    // Nguồn của phiếu vẫn là phiếu kho để mở màn đầy đủ.
    expect(items.every((item) => item.source.kind === 'DOCUMENT')).toBe(true);
  });

  it('đề xuất vật tư ở mọi trạng thái đều vào hàng đợi: đang mua là Đang xử lý, xong hoặc huỷ là Đã xử lý', () => {
    const items = buildQueue(
      {
        documents: [],
        proposals: [
          proposal('p1', 'DX-OPEN', 'OPEN', { progress: { stage: 'PURCHASING', lines: [] } }),
          proposal('p2', 'DX-CLOSED', 'CLOSED'),
          proposal('p3', 'DX-CANCELLED', 'CANCELLED'),
        ] as never,
        orders: [],
        receipts: [],
        requisitions: [],
      },
      VIEWER,
    );
    const find = (code: string) => items.find((item) => item.code === code);
    expect(find('DX-OPEN')).toMatchObject({ bucket: 'PROCESSING', step: 'Đang mua' });
    expect(find('DX-CLOSED')?.bucket).toBe('DONE');
    expect(find('DX-CANCELLED')?.bucket).toBe('DONE');
  });

  it('vị trí trong danh sách và dòng thời gian duyệt', () => {
    const items = build();
    expect(queueIndexOf(items, items[2].key)).toBe(2);
    expect(queueIndexOf(items, 'khong-co')).toBe(-1);
    expect(queueIndexOf(items, undefined)).toBe(-1);
    const steps = approvalTimeline({
      createdBy: 'u1',
      createdAt: '2026-12-20T03:00:00.000Z',
      approval: approval({ approvals: [{ userId: 'u9', decision: 'APPROVED', decidedAt: '2026-12-21T03:00:00.000Z', note: null }] }) as never,
      pending: true,
    });
    expect(steps.map((step) => [step.label, step.state, step.statusLabel])).toEqual([
      ['Người gửi', 'done', 'Đã gửi'],
      ['Người duyệt', 'done', 'Đã duyệt'],
      ['Duyệt', 'current', 'Đang chờ duyệt'],
    ]);
    expect(steps[2].actorLabel).toBe('Trưởng kho');
  });
});

describe('điều hướng nhóm Cần xử lý', () => {
  it('mã tab con cũ chuyển về hàng đợi hoặc trang Mua hàng; tab Lịch sử xuất nhập không còn', () => {
    expect(resolveStockSubTab('queue')).toBe('queue');
    expect(resolveStockSubTab('history')).toBe('queue');
    expect(resolveStockSubTab('intake')).toBe('queue');
    expect(resolveStockSubTab('purchase-demand')).toBe('purchase-orders');
    expect(resolveStockSubTab('stocktakes')).toBe('stocktake');
    expect(resolveStockSubTab('stocktake')).toBe('stocktake');
    // Đề xuất vật tư và Nhu cầu - thiếu hụt không còn là tab con, link cũ mở hàng đợi.
    expect(resolveStockSubTab('proposals')).toBe('queue');
    expect(resolveStockSubTab('demand')).toBe('queue');
    expect(resolveStockSubTab('khong-co')).toBeUndefined();
  });

  it('link cũ mở hàng đợi đúng tab và loại việc', () => {
    expect(queueRequestOf('history')).toEqual({ tab: 'DONE' });
    expect(queueRequestOf('transactions')).toEqual({ tab: 'DONE' });
    expect(queueRequestOf('proposals')).toEqual({ tab: 'ALL', kind: 'PROPOSAL' });
    expect(queueRequestOf('demand')).toEqual({ tab: 'ALL', kind: 'ISSUE_REQUEST' });
    expect(queueRequestOf('queue')).toBeUndefined();
  });

  it('đoạn #stock/queue và #stock/intake là tab con, không bị hiểu là mã mặt hàng', () => {
    for (const hash of ['#stock/queue', '#stock/intake', '#stock/demand', '#stock/purchase-orders', '#stock/history', '#stock/stocktake', '#stock/proposals']) {
      expect(stockMaterialHashTarget(hash)).toBeUndefined();
    }
    expect(stockMaterialHashTarget('#stock/mat-1')).toBe('mat-1');
  });
});

describe('ApprovalQueueHub', () => {
  const renderHub = (props: Partial<React.ComponentProps<typeof ApprovalQueueHub>> = {}) =>
    render(<ApprovalQueueHub workspace={WORKSPACE} onOpenFull={jest.fn()} {...props} />);

  it('mở ở tab Chờ tôi xử lý: mỗi việc một dòng, đủ cột; đổi tab thấy phần còn lại', async () => {
    seed();
    const onMineCount = jest.fn();
    renderHub({ onMineCount });
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    await waitFor(() => expect(within(table).getByText('DXVT-000001')).toBeTruthy());
    for (const header of ['Mã', 'Loại', 'Nội dung', 'Người tạo', 'Ngày tạo', 'Trạng thái', 'Bước hiện tại']) {
      expect(within(table).getByRole('columnheader', { name: new RegExp(header) })).toBeTruthy();
    }
    for (const code of ['PK-0001', 'YC-0001', 'DXVT-000001', 'MH-1']) expect(within(table).getByText(code)).toBeTruthy();
    expect(within(table).queryByText('DM-000001')).toBeNull();
    expect(within(table).queryByText('PK-0003')).toBeNull();
    await waitFor(() => expect(onMineCount).toHaveBeenLastCalledWith(4));

    fireEvent.click(screen.getByRole('button', { name: /^Đang xử lý/ }));
    expect(await within(table).findByText('DM-000001')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Đã xử lý/ }));
    expect(await within(table).findByText('PK-0003')).toBeTruthy();
    expect(within(table).getByText('DXVT-000002')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Tất cả/ }));
    expect(await within(table).findByText('DM-000001')).toBeTruthy();
    expect(within(table).getByText('PK-0001')).toBeTruthy();
  });

  it('requestedTab mở thẳng tab Đã xử lý (link cũ của lịch sử xuất nhập)', async () => {
    seed();
    renderHub({ requestedTab: 'DONE' });
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    expect(await within(table).findByText('PK-0003')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Đã xử lý/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('không còn hàng thẻ thống kê theo loại; lọc loại bằng ô chọn kèm số việc, xoá bộ lọc', async () => {
    seed();
    renderHub();
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    await within(table).findByText('PK-0001');
    expect(screen.queryByRole('group', { name: 'Thống kê việc theo loại' })).toBeNull();
    expect(screen.queryByTestId('queue-stat-PROPOSAL')).toBeNull();
    const kindSelect = within(screen.getByRole('group', { name: 'Loại việc' })).getByRole('combobox');
    // Số việc theo loại nằm ngay trong ô chọn, tính theo tab đang xem (Chờ tôi xử lý).
    expect(within(kindSelect).getByRole('option', { name: 'Phiếu xuất kho · 1' })).toBeTruthy();
    expect(within(kindSelect).getByRole('option', { name: 'Đề xuất vật tư · 1' })).toBeTruthy();
    expect(within(kindSelect).getByRole('option', { name: 'Phiếu nhập kho' })).toBeTruthy();
    fireEvent.change(kindSelect, { target: { value: 'PROPOSAL' } });
    await waitFor(() => expect(within(table).queryByText('PK-0001')).toBeNull());
    expect(within(table).getByText('DXVT-000001')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xoá bộ lọc' }));
    expect(await within(table).findByText('PK-0001')).toBeTruthy();
    fireEvent.change(kindSelect, { target: { value: 'PROCEDURE_PURCHASE' } });
    await waitFor(() => expect(within(table).queryByText('PK-0001')).toBeNull());
    expect(within(table).getByText('MH-1')).toBeTruthy();
  });

  it('bấm một dòng mở hộp thoại chi tiết có "n / tổng", nút lùi tiến và ba phần', async () => {
    seed();
    mockLoadDocument.mockResolvedValue({ ...document('d1', 'PK-0001', 'PENDING'), events: [{ action: 'CREATED', actorId: 'u3', selfApproved: false, occurredAt: '2026-12-18T03:00:00.000Z' }, { action: 'SUBMITTED', actorId: 'u3', selfApproved: false, note: 'Gửi duyệt gấp', occurredAt: '2026-12-18T04:00:00.000Z' }] });
    renderHub();
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    fireEvent.click(await within(table).findByText('DXVT-000001'));
    const dialog = await screen.findByRole('dialog');
    // Tab Chờ tôi, mới nhất trước: YC-0001 (21/12), DXVT-000001 (20/12), PK-0001 (18/12), MH-1 (17/12).
    expect(within(dialog).getByText('2 / 4')).toBeTruthy();
    for (const heading of [/^Thông tin chính$/, /^Người duyệt$/, /^Trao đổi và ý kiến \(\d+\)$/]) expect(within(dialog).getByRole('heading', { name: heading })).toBeTruthy();
    expect(within(dialog).getByText('Cáp điện')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Mục sau' }));
    expect(await within(dialog).findByText('3 / 4')).toBeTruthy();
    // Mục thứ ba là phiếu kho PK-0001: nhật ký đọc từ máy chủ, ý kiến hiện ghi chú của người gửi.
    expect(await within(dialog).findByText('Gửi duyệt gấp')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Mục sau' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mục sau' }));
    expect(await within(dialog).findByText('4 / 4')).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Mục sau' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mục trước' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mục trước' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mục trước' }));
    expect(await within(dialog).findByText('1 / 4')).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Mục trước' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('duyệt đề xuất trong hộp thoại gọi đúng API rồi tải lại; mục đã xử lý rời tab Chờ tôi', async () => {
    seed();
    mockApproveProposal.mockImplementation(async () => {
      mockProposals.mockResolvedValue([proposal('p1', 'DXVT-000001', 'OPEN', { approval: approval({ approvals: [{ userId: 'u9', decision: 'APPROVED', decidedAt: '2026-12-21T03:00:00.000Z', note: null }] }) })]);
      return { status: 'OPEN' };
    });
    renderHub();
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    fireEvent.click(await within(table).findByText('DXVT-000001'));
    const dialog = await screen.findByRole('dialog');
    // Duyệt không hỏi lại: bấm một lần là gọi API, giống phiếu kho và đơn mua.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Duyệt' }));
    await waitFor(() => expect(mockApproveProposal).toHaveBeenCalledWith('p1'));
    await waitFor(() => expect(within(table).queryByText('DXVT-000001')).toBeNull());
  });

  it('từ chối đề xuất bắt buộc lý do', async () => {
    seed();
    mockRejectProposal.mockResolvedValue({});
    renderHub();
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    fireEvent.click(await within(table).findByText('DXVT-000001'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Từ chối' }));
    fireEvent.change(await screen.findByPlaceholderText(/Nhập lý do/), { target: { value: 'Chưa đủ căn cứ' } });
    const buttons = await screen.findAllByRole('button', { name: 'Từ chối' });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(mockRejectProposal).toHaveBeenCalledWith('p1', { note: 'Chưa đủ căn cứ' }));
  });

  it('duyệt theo quy trình: không có Duyệt hay Từ chối ở Kho, chỉ liên kết sang Quy trình', async () => {
    seed();
    const procedure = { instanceId: 'inst-1', instanceCode: 'QT-0001', status: 'running', currentStepName: 'Trưởng phòng duyệt', currentAssigneeName: 'An', actionable: false };
    mockProposals.mockResolvedValue([proposal('p1', 'DXVT-000001', 'PENDING_APPROVAL', { approval: approval({ mode: 'PROCEDURE', procedure }) })]);
    renderHub();
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    fireEvent.click(await screen.findByRole('button', { name: /^Đang xử lý/ }));
    fireEvent.click(await within(table).findByText('DXVT-000001'));
    const dialog = await screen.findByRole('dialog');
    // Bước hiện tại là mốc vàng của dòng thời gian, dòng trạng thái ghi Đang chờ duyệt.
    expect(within(dialog).getByText('Trưởng phòng duyệt')).toBeTruthy();
    expect(within(dialog).getByText(/Đang chờ duyệt/)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Duyệt' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Từ chối' })).toBeNull();
    const links = within(dialog).getAllByRole('link');
    expect(links.some((link) => link.getAttribute('href') === '/modules/procedure#workspace/inst-1')).toBe(true);
  });

  it('phiếu yêu cầu xuất: xử lý ngay trong hộp thoại (Ghi sổ, Chỉnh sửa, Từ chối có lý do), không chuyển trang', async () => {
    seed();
    mockRejectIssueRequest.mockResolvedValue({});
    mockPostDocument.mockResolvedValue({ document: document('d2', 'YC-0001', 'POSTED', 'ISSUE_SALES'), transactions: [] });
    renderHub();
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    // Ghi sổ xuất kho làm tại chỗ, có hỏi lại vì tồn đổi ngay.
    fireEvent.click(await within(table).findByText('YC-0001'));
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('button', { name: 'Xử lý phiếu' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ghi sổ' }));
    expect(mockPostDocument).not.toHaveBeenCalled();
    const confirmPost = await screen.findAllByRole('button', { name: 'Ghi sổ' });
    fireEvent.click(confirmPost[confirmPost.length - 1]);
    await waitFor(() => expect(mockPostDocument).toHaveBeenCalledWith('d2'));
    fireEvent.click(within(dialog).getByRole('button', { name: /^Đóng/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(await within(table).findByText('YC-0001'));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Chỉnh sửa' }));
    const form = await screen.findByRole('dialog', { name: 'Form phiếu kho' });
    expect(within(form).getByText('Form sửa phiếu d2')).toBeTruthy();
    fireEvent.click(within(form).getByRole('button', { name: 'Đóng form' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(await within(table).findByText('YC-0001'));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Từ chối' }));
    fireEvent.change(await screen.findByPlaceholderText(/Nhập lý do/), { target: { value: 'Đơn bán sai số lượng' } });
    const buttons = await screen.findAllByRole('button', { name: 'Từ chối' });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(mockRejectIssueRequest).toHaveBeenCalledWith('d2', 'Đơn bán sai số lượng'));
  });

  it('phiếu nhập và phiếu xuất là hai loại riêng; hộp thoại có dòng thời gian người duyệt có đường nối', async () => {
    mockDocuments.mockImplementation(async (query: { status?: string }) =>
      query.status === 'PENDING'
        ? { items: [document('d1', 'PN-0001', 'PENDING', 'RECEIPT_OTHER'), document('d2', 'PX-0001', 'PENDING', 'ISSUE_OTHER')], total: 2, limit: 200, offset: 0 }
        : { items: [], total: 0, limit: 200, offset: 0 },
    );
    mockLoadDocument.mockResolvedValue({
      ...document('d1', 'PN-0001', 'PENDING', 'RECEIPT_OTHER'),
      events: [
        { action: 'CREATED', actorId: 'u3', selfApproved: false, occurredAt: '2026-12-18T03:00:00.000Z' },
        { action: 'SUBMITTED', actorId: 'u3', selfApproved: false, occurredAt: '2026-12-18T04:00:00.000Z' },
      ],
    });
    mockProposals.mockResolvedValue([]);
    mockOrders.mockResolvedValue([]);
    mockReceipts.mockResolvedValue([]);
    mockRequisitions.mockResolvedValue([]);
    renderHub();
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    expect(await within(table).findByText('Phiếu nhập kho')).toBeTruthy();
    expect(within(table).getByText('Phiếu xuất kho')).toBeTruthy();
    const kindSelect = within(screen.getByRole('group', { name: 'Loại việc' })).getByRole('combobox');
    fireEvent.change(kindSelect, { target: { value: 'DOCUMENT_IN' } });
    await waitFor(() => expect(within(table).queryByText('PX-0001')).toBeNull());
    fireEvent.click(within(table).getByText('PN-0001'));
    const dialog = await screen.findByRole('dialog');
    const steps = await within(dialog).findByRole('list', { name: 'Các bước duyệt' });
    await waitFor(() => expect(within(steps).getAllByRole('listitem').length).toBe(3));
    const items = within(steps).getAllByRole('listitem');
    // Người lập và Người gửi đã xong (dấu tích), bước Duyệt đang chờ (vàng); các mốc nối với nhau bằng đường dọc.
    expect(items.map((item) => item.getAttribute('data-state'))).toEqual(['done', 'done', 'current']);
    expect(within(items[2]).getByText('Đang chờ duyệt')).toBeTruthy();
    expect(within(items[0]).getByText('Tên u3')).toBeTruthy();
    expect(items[0].querySelector('span[aria-hidden="true"].w-0\\.5')).not.toBeNull();
    expect(items[2].querySelector('span[aria-hidden="true"].w-0\\.5')).toBeNull();
  });

  it('đề xuất đã duyệt nằm ở Đang xử lý; mở tiến độ và xử lý mua hàng ngay trong Cần xử lý', async () => {
    seed();
    mockProposals.mockResolvedValue([
      proposal('p3', 'DXVT-000003', 'OPEN', {
        approval: approval({ approvals: [{ userId: 'u9', decision: 'APPROVED', decidedAt: '2026-12-21T03:00:00.000Z', note: null }] }),
        progress: { stage: 'PURCHASING', lines: [{ lineId: 'l1', needed: 6, ordered: 4, received: 0, remaining: 6 }] },
      }),
    ]);
    renderHub();
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    fireEvent.click(await screen.findByRole('button', { name: /^Đang xử lý/ }));
    fireEvent.click(await within(table).findByText('DXVT-000003'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('columnheader', { name: 'Đã đặt' })).toBeTruthy();
    expect(within(dialog).getByRole('columnheader', { name: 'Đã nhập' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xử lý mua hàng' }));
    // Ngăn chi tiết đề xuất mở ngay tại đây, có nút gắn hồ sơ mua và đánh dấu đã xử lý.
    expect(await screen.findByRole('button', { name: 'Gắn hồ sơ mua' })).toBeTruthy();
  });

  it('phím mũi tên trái/phải đổi mục; không đổi khi đang gõ trong ô nhập', async () => {
    seed();
    renderHub();
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    fireEvent.click(await within(table).findByText('DXVT-000001'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('2 / 4')).toBeTruthy();
    fireEvent.keyDown(dialog, { key: 'ArrowRight' });
    expect(await within(dialog).findByText('3 / 4')).toBeTruthy();
    fireEvent.keyDown(dialog, { key: 'ArrowLeft' });
    fireEvent.keyDown(dialog, { key: 'ArrowLeft' });
    expect(await within(dialog).findByText('1 / 4')).toBeTruthy();
    const input = dialog.ownerDocument.createElement('input');
    dialog.appendChild(input);
    fireEvent.keyDown(input, { key: 'ArrowRight' });
    expect(within(dialog).getByText('1 / 4')).toBeTruthy();
  });

  it('mọi loại phiếu có cùng sáu trường chung; nguồn là nhãn tiếng Việt, không phải mã kỹ thuật', async () => {
    mockDocuments.mockImplementation(async (query: { status?: string }) =>
      query.status === 'PENDING'
        ? { items: [{ ...document('d1', 'PN-0001', 'PENDING', 'RECEIPT_PURCHASE'), sourceType: 'purchase_order', sourceId: 'MH-0007' }], total: 1, limit: 200, offset: 0 }
        : { items: [], total: 0, limit: 200, offset: 0 },
    );
    mockLoadDocument.mockResolvedValue(document('d1', 'PN-0001', 'PENDING', 'RECEIPT_PURCHASE'));
    renderHub();
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    fireEvent.click(await within(table).findByText('PN-0001'));
    const dialog = await screen.findByRole('dialog');
    const info = within(dialog).getByRole('region', { name: 'Thông tin chính' });
    for (const label of ['Loại phiếu', 'Kho', 'Ngày chứng từ', 'Nguồn', 'Người lập', 'Trạng thái']) expect(within(info).getByText(label)).toBeTruthy();
    expect(within(dialog).getByText('Đơn mua · MH-0007')).toBeTruthy();
    expect(within(dialog).queryByText(/purchase_order/)).toBeNull();
    expect(within(dialog).getByRole('columnheader', { name: 'Số lượng' })).toBeTruthy();
    expect(within(dialog).getByRole('columnheader', { name: 'ĐVT' })).toBeTruthy();
  });

  it('cột Loại chỉ có chữ, không có biểu tượng', async () => {
    seed();
    renderHub();
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    const cell = (await within(table).findByText('Phiếu yêu cầu vật tư')).closest('td');
    expect(cell?.querySelector('svg')).toBeNull();
  });

  it('requestedKind lọc sẵn loại việc (link cũ #stock/proposals)', async () => {
    seed();
    renderHub({ requestedTab: 'ALL', requestedKind: 'PROPOSAL' });
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    expect(await within(table).findByText('DXVT-000001')).toBeTruthy();
    expect(within(table).queryByText('PK-0001')).toBeNull();
    expect(within(table).getByText('DXVT-000003')).toBeTruthy();
  });

  it('một nguồn lỗi thì báo nguồn đó và vẫn hiện phần còn lại', async () => {
    seed();
    mockOrders.mockRejectedValue(new Error('Máy chủ bận'));
    renderHub();
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    expect(await within(table).findByText('DXVT-000001')).toBeTruthy();
    expect((await screen.findByRole('alert')).textContent).toContain('đơn mua');
  });

  it('hết việc thì nói rõ tab đang trống', async () => {
    mockDocuments.mockResolvedValue({ items: [], total: 0, limit: 200, offset: 0 });
    mockProposals.mockResolvedValue([]);
    mockOrders.mockResolvedValue([]);
    mockReceipts.mockResolvedValue([]);
    mockRequisitions.mockResolvedValue([]);
    renderHub();
    expect(await screen.findByText('Bạn không còn việc nào cần xử lý.')).toBeTruthy();
  });
});

describe('liên kết tới một mục và bộ lọc nâng cao (model)', () => {
  const viewer = { canWriteTransactions: true, canApproveDocuments: true };
  const build = () =>
    buildQueue(
      {
        documents: [document('d1', 'PK-0001', 'PENDING'), document('d3', 'PK-0003', 'POSTED', 'ISSUE_OTHER', '2026-12-10T03:00:00.000Z')] as never,
        proposals: [proposal('p1', 'DXVT-000001', 'PENDING_APPROVAL', { approval: approval({ canApprove: true }) })] as never,
        orders: [] as never,
        receipts: [receipt()] as never,
        requisitions: [] as never,
      },
      viewer,
    );

  it('hash trỏ tới mục có dạng #stock/queue/<loại nguồn>/<id> và đọc ngược được', () => {
    expect(queueItemHash({ key: 'DOCUMENT:d1' })).toBe('#stock/queue/DOCUMENT/d1');
    expect(queueItemHash({ key: 'PROCEDURE_ISSUE:YC 1/2' })).toBe('#stock/queue/PROCEDURE_ISSUE/YC%201%2F2');
    expect(queueKeyFromHash('#stock/queue/DOCUMENT/d1')).toBe('DOCUMENT:d1');
    expect(queueKeyFromHash('#stock/queue/PROCEDURE_ISSUE/YC%201%2F2')).toBe('PROCEDURE_ISSUE:YC 1/2');
    expect(queueKeyFromHash('#stock/queue')).toBeUndefined();
    expect(queueKeyFromHash('#stock/warehouse/DOCUMENT/d1')).toBeUndefined();
    // Hash có đoạn thứ ba vẫn là tab con hàng đợi, không bị hiểu là mã mặt hàng.
    expect(resolveStockSubTab('queue')).toBe('queue');
    expect(stockMaterialHashTarget('#stock/queue/DOCUMENT/d1')).toBeUndefined();
  });

  it('lọc nâng cao theo kho, người lập, trạng thái, bước và khoảng ngày tạo; đếm số bộ lọc', () => {
    const items = build();
    const all = { tab: 'ALL' as const, kind: '' as const, search: '' };
    const pick = (advanced: Partial<typeof EMPTY_QUEUE_ADVANCED>) => filterQueue(items, { ...all, advanced: { ...EMPTY_QUEUE_ADVANCED, ...advanced } }).map((item) => item.code);
    expect(pick({}).length).toBe(4);
    expect(pick({ warehouse: 'KHO1' }).sort()).toEqual(['PK-0001', 'PK-0003']);
    expect(pick({ creator: 'u1' })).toEqual(['DXVT-000001']);
    expect(pick({ status: 'Chờ duyệt' }).sort()).toEqual(['DXVT-000001', 'PK-0001'].sort());
    expect(pick({ step: 'Chờ duyệt phiếu' })).toEqual(['PK-0001']);
    expect(pick({ from: '2026-12-19' })).toEqual(['DXVT-000001']);
    expect(pick({ to: '2026-12-11' })).toEqual(['PK-0003']);
    expect(pick({ from: '2026-12-17', to: '2026-12-18' }).sort()).toEqual(['MH-1', 'PK-0001']);
    expect(queueAdvancedCount({ ...EMPTY_QUEUE_ADVANCED, warehouse: 'KHO1', from: '2026-12-01', to: '2026-12-31' })).toBe(2);
  });
});

describe('hộp thoại chi tiết: khung cố định, liên kết, ý kiến và nút theo trạng thái', () => {
  const renderHub = () => render(<ApprovalQueueHub workspace={WORKSPACE} />);
  const openRow = async (code: string) => {
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    fireEvent.click(await within(table).findByText(code));
    return screen.findByRole('dialog');
  };

  it('khung cố định chiều cao; đổi mục thì cuộn phần giữa về đầu', async () => {
    seed();
    renderHub();
    const dialog = await openRow('DXVT-000001');
    expect(dialog.className).toContain('h-[min(780px');
    const body = dialog.querySelector('[data-slot="dialog-body"]') as HTMLElement;
    body.scrollTop = 300;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mục sau' }));
    await within(dialog).findByText('3 / 4');
    expect(body.scrollTop).toBe(0);
  });

  it('hash trỏ tới mục đang mở, đổi theo nút lùi/tiến và về #stock/queue khi đóng', async () => {
    seed();
    renderHub();
    const dialog = await openRow('DXVT-000001');
    await waitFor(() => expect(window.location.hash).toBe('#stock/queue/PROPOSAL/p1'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mục sau' }));
    await waitFor(() => expect(window.location.hash).toBe('#stock/queue/DOCUMENT/d1'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đóng' }));
    await waitFor(() => expect(window.location.hash).toBe('#stock/queue'));
  });

  it('mở trang với hash của một mục thì tự mở đúng mục, kể cả khi mục nằm ở tab khác', async () => {
    seed();
    window.history.replaceState(null, '', '#stock/queue/PROPOSAL/p3');
    renderHub();
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/DXVT-000003/)).toBeTruthy();
  });

  it('hash của mục không còn thì báo và không mở gì', async () => {
    seed();
    window.history.replaceState(null, '', '#stock/queue/PROPOSAL/khong-co');
    const onNotice = jest.fn();
    render(<ApprovalQueueHub workspace={WORKSPACE} onNotice={onNotice} />);
    await waitFor(() => expect(onNotice).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(window.location.hash).toBe('#stock/queue');
  });

  it('nút Sao chép liên kết ghi URL sâu vào clipboard', async () => {
    seed();
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderHub();
    const dialog = await openRow('DXVT-000001');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sao chép liên kết' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(String(writeText.mock.calls[0][0])).toMatch(/#stock\/queue\/PROPOSAL\/p1$/);
  });

  it('đề xuất đang chờ duyệt không còn nút mở ngăn chi tiết thứ hai; Từ chối đứng trước Duyệt', async () => {
    seed();
    renderHub();
    const dialog = await openRow('DXVT-000001');
    expect(within(dialog).queryByRole('button', { name: /Chi tiết đề xuất|Tiến độ và xử lý mua hàng|Xử lý mua hàng/ })).toBeNull();
    const names = within(dialog)
      .getAllByRole('button')
      .map((button) => button.textContent);
    expect(names.indexOf('Từ chối')).toBeGreaterThan(-1);
    expect(names.indexOf('Từ chối')).toBeLessThan(names.indexOf('Duyệt'));
  });

  it('Trao đổi hiện luôn ô nhập (không có nút Thêm ý kiến); Enter gửi, Shift+Enter xuống dòng', async () => {
    seed();
    mockLoadComments.mockResolvedValue([{ id: 'c0', targetType: 'material_proposal', targetId: 'p1', authorId: 'u5', authorName: 'Người cũ', body: 'Ý kiến đã có', createdAt: '2026-12-20T05:00:00.000Z' }]);
    mockPostComment.mockResolvedValue({ id: 'c1', targetType: 'material_proposal', targetId: 'p1', authorId: 'u1', authorName: 'Tôi', body: 'Cần bổ sung báo giá', createdAt: '2026-12-21T05:00:00.000Z' });
    renderHub();
    const dialog = await openRow('DXVT-000001');
    expect(await within(dialog).findByText('Ý kiến đã có')).toBeTruthy();
    expect(mockLoadComments).toHaveBeenCalledWith('material_proposal', 'p1');
    expect(within(dialog).getByRole('heading', { name: 'Trao đổi và ý kiến (1)' })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Thêm ý kiến' })).toBeNull();
    const input = within(dialog).getByLabelText('Nhập trao đổi') as HTMLTextAreaElement;
    expect(input.placeholder).toBe('Viết trao đổi... Enter để gửi, Shift+Enter xuống dòng');
    fireEvent.change(input, { target: { value: 'Cần bổ sung báo giá' } });
    // Shift+Enter không gửi.
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(mockPostComment).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(mockPostComment).toHaveBeenCalledWith('material_proposal', 'p1', 'Cần bổ sung báo giá'));
    expect(await within(dialog).findByText('Cần bổ sung báo giá')).toBeTruthy();
    expect(within(dialog).getByRole('heading', { name: 'Trao đổi và ý kiến (2)' })).toBeTruthy();
    // Gửi xong ô nhập trống, vẫn hiện để viết tiếp.
    expect((within(dialog).getByLabelText('Nhập trao đổi') as HTMLTextAreaElement).value).toBe('');
    // Nút gửi cũng gửi được.
    mockPostComment.mockResolvedValueOnce({ id: 'c2', targetType: 'material_proposal', targetId: 'p1', authorId: 'u1', authorName: 'Tôi', body: 'Đã bổ sung', createdAt: '2026-12-21T06:00:00.000Z' });
    fireEvent.change(within(dialog).getByLabelText('Nhập trao đổi'), { target: { value: 'Đã bổ sung' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Gửi trao đổi' }));
    await waitFor(() => expect(mockPostComment).toHaveBeenCalledWith('material_proposal', 'p1', 'Đã bổ sung'));
  });

  it('loại do Quy trình quản lý chưa có nơi lưu trao đổi nên không có nút Thêm ý kiến', async () => {
    seed();
    renderHub();
    const dialog = await openRow('MH-1');
    expect(within(dialog).queryByRole('button', { name: 'Thêm ý kiến' })).toBeNull();
    expect(mockLoadComments).not.toHaveBeenCalled();
  });

  it('Bộ lọc nâng cao: chọn kho, trạng thái rồi xoá; nút hiện số bộ lọc đang bật', async () => {
    seed();
    renderHub();
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    await within(table).findByText('PK-0001');
    fireEvent.click(screen.getByRole('button', { name: /^Tất cả/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Bộ lọc/ }));
    const panel = await screen.findByRole('dialog', { name: 'Bộ lọc nâng cao' });
    const select = (label: string) => within(within(panel).getByRole('group', { name: label })).getByRole('combobox') as HTMLSelectElement;
    fireEvent.change(select('Kho'), { target: { value: 'KHO1' } });
    await waitFor(() => expect(within(table).queryByText('DXVT-000001')).toBeNull());
    expect(within(table).getByText('PK-0001')).toBeTruthy();
    fireEvent.change(select('Trạng thái'), { target: { value: 'Đã ghi sổ' } });
    await waitFor(() => expect(within(table).queryByText('PK-0001')).toBeNull());
    expect(within(table).getByText('PK-0003')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Bộ lọc/ }).textContent).toContain('2');
    fireEvent.click(within(panel).getByRole('button', { name: 'Xoá bộ lọc' }));
    expect(await within(table).findByText('DXVT-000001')).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Xong' }));
    expect(screen.queryByRole('dialog', { name: 'Bộ lọc nâng cao' })).toBeNull();
  });
});

describe('thu hồi và chỉnh sửa chứng từ của người lập', () => {
  const renderHub = () => render(<ApprovalQueueHub workspace={WORKSPACE} />);
  const openRow = async (code: string) => {
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    fireEvent.click(await within(table).findByText(code));
    return screen.findByRole('dialog');
  };

  it('phiếu kho đang chờ duyệt: người lập thấy Thu hồi, xác nhận rồi gọi API và tải lại', async () => {
    seed();
    mockWithdrawDocument.mockResolvedValue({ ...document('d1', 'PK-0001', 'DRAFT') });
    renderHub();
    const dialog = await openRow('PK-0001');
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Thu hồi' }));
    expect(mockWithdrawDocument).not.toHaveBeenCalled();
    const confirm = await screen.findAllByRole('button', { name: 'Thu hồi' });
    fireEvent.click(confirm[confirm.length - 1]);
    await waitFor(() => expect(mockWithdrawDocument).toHaveBeenCalledWith('d1'));
    await waitFor(() => expect(mockDocuments.mock.calls.length).toBeGreaterThan(4));
  });

  it('người không phải người lập và không quản lý Kho không thấy Thu hồi; người quản lý thấy', async () => {
    seed();
    mockPermissions = { ...mockPermissions, canManage: false };
    mockDocuments.mockImplementation(async (query: { status?: string }) =>
      query.status === 'PENDING' ? { items: [{ ...document('d1', 'PK-0001', 'PENDING'), createdBy: 'u9' }], total: 1, limit: 200, offset: 0 } : { items: [], total: 0, limit: 200, offset: 0 },
    );
    renderHub();
    let dialog = await openRow('PK-0001');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(within(dialog).queryByRole('button', { name: 'Thu hồi' })).toBeNull();
    cleanup();
    mockPermissions = { ...mockPermissions, canManage: true };
    renderHub();
    dialog = await openRow('PK-0001');
    expect(await within(dialog).findByRole('button', { name: 'Thu hồi' })).toBeTruthy();
  });

  it('phiếu Nháp (vừa thu hồi) của chính người lập hiện ở Chờ tôi xử lý với Chỉnh sửa và Gửi duyệt; Nháp của người khác không hiện', async () => {
    seed();
    mockDocuments.mockImplementation(async (query: { status?: string }) =>
      query.status === 'DRAFT'
        ? { items: [{ ...document('d7', 'PK-0007', 'DRAFT'), docType: 'RECEIPT_OTHER' }, { ...document('d8', 'PK-0008', 'DRAFT'), docType: 'RECEIPT_OTHER', createdBy: 'u9' }], total: 2, limit: 200, offset: 0 }
        : { items: [], total: 0, limit: 200, offset: 0 },
    );
    renderHub();
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    fireEvent.click(await within(table).findByText('PK-0007'));
    expect(within(table).queryByText('PK-0008')).toBeNull();
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Gửi duyệt' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Chỉnh sửa' }));
    expect(await screen.findByText('Form sửa phiếu d7')).toBeTruthy();
  });

  it('phiếu kho Bị từ chối: người lập có Chỉnh sửa (sửa xong về Nháp rồi gửi lại)', async () => {
    seed();
    mockDocuments.mockImplementation(async (query: { status?: string; limit?: number }) =>
      query.status === undefined ? { items: [document('d9', 'PK-0009', 'REJECTED')], total: 1, limit: 60, offset: 0 } : { items: [], total: 0, limit: 200, offset: 0 },
    );
    renderHub();
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    fireEvent.click(screen.getByRole('button', { name: /^Tất cả/ }));
    fireEvent.click(await within(table).findByText('PK-0009'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Chỉnh sửa' }));
    expect(await screen.findByText('Form sửa phiếu d9')).toBeTruthy();
  });

  it('đề xuất Bị từ chối do Kho lập: người lập có Chỉnh sửa, mở form sửa; đề xuất của đơn bán thì không', async () => {
    seed();
    mockPermissions = { ...mockPermissions, canManage: false };
    mockProposals.mockResolvedValue([
      proposal('p2', 'DXVT-000002', 'REJECTED', { sourceType: 'inventory_manual', createdBy: 'u3', approval: approval() }),
      proposal('p4', 'DXVT-000004', 'REJECTED', { sourceType: 'crm_order', createdBy: 'u3', approval: approval() }),
      proposal('p5', 'DXVT-000005', 'REJECTED', { sourceType: 'inventory_manual', createdBy: 'u9', approval: approval() }),
    ]);
    renderHub();
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    fireEvent.click(screen.getByRole('button', { name: /^Tất cả/ }));
    fireEvent.click(await within(table).findByText('DXVT-000004'));
    let dialog = await screen.findByRole('dialog');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(within(dialog).queryByRole('button', { name: 'Chỉnh sửa' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đóng' }));
    fireEvent.click(await within(table).findByText('DXVT-000005'));
    dialog = await screen.findByRole('dialog');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(within(dialog).queryByRole('button', { name: 'Chỉnh sửa' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đóng' }));
    fireEvent.click(await within(table).findByText('DXVT-000002'));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Chỉnh sửa' }));
    const form = await screen.findByRole('dialog', { name: 'Form đề xuất' });
    expect(within(form).getByText('Sửa đề xuất DXVT-000002')).toBeTruthy();
    fireEvent.click(within(form).getByRole('button', { name: 'Lưu form' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('ApprovalQueueHub: duyệt là ghi sổ luôn, thứ tự sắp xếp, liên kết phiếu yêu cầu xuất', () => {
  const renderHub = () => render(<ApprovalQueueHub workspace={WORKSPACE} />);
  const openRow = async (code: string) => {
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    fireEvent.click(await within(table).findByText(code));
    return screen.findByRole('dialog');
  };

  it('Duyệt phiếu kho: một lần gọi duyệt, không còn bước Ghi sổ riêng; đơn mua duyệt không hỏi lại', async () => {
    seed();
    mockApproveDocument.mockResolvedValue(document('d1', 'PK-0001', 'POSTED'));
    renderHub();
    let dialog = await openRow('PK-0001');
    expect(within(dialog).queryByRole('button', { name: 'Ghi sổ' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Duyệt' }));
    await waitFor(() => expect(mockApproveDocument).toHaveBeenCalledWith('d1'));
    expect(mockPostDocument).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: /^Đóng/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    mockApproveOrder.mockResolvedValue({ status: 'APPROVED' });
    mockOrders.mockResolvedValue([order('o1', 'DM-000001', 'PENDING_APPROVAL', { approval: approval({ canApprove: true }) })]);
    fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Tất cả/ }));
    dialog = await openRow('DM-000001');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Duyệt' }));
    await waitFor(() => expect(mockApproveOrder).toHaveBeenCalledWith('o1'));
  });

  it('phiếu Đã duyệt từ dữ liệu cũ chỉ còn nút Ghi nhận biến động, không có bước Ghi sổ', async () => {
    mockDocuments.mockImplementation(async (query: { status?: string }) =>
      query.status === 'PENDING' ? { items: [], total: 0, limit: 200, offset: 0 } : query.status === 'DRAFT' ? { items: [], total: 0, limit: 200, offset: 0 } : { items: [document('d9', 'PK-0009', 'APPROVED')], total: 1, limit: 60, offset: 0 },
    );
    mockProposals.mockResolvedValue([]);
    mockOrders.mockResolvedValue([]);
    mockReceipts.mockResolvedValue([]);
    mockRequisitions.mockResolvedValue([]);
    renderHub();
    const dialog = await openRow('PK-0009');
    expect(within(dialog).getByRole('button', { name: 'Ghi nhận biến động' })).toBeTruthy();
    expect(within(dialog).getByText('Phiếu duyệt trước khi hệ thống tự ghi nhận.')).toBeTruthy();
    expect(within(dialog).queryByText('Đang chờ ghi sổ')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Ghi sổ' })).toBeNull();
  });

  it('sắp xếp theo cột Loại: bấm dòng đầu hiện 1 / n, nút lùi/tiến và phím mũi tên đi theo thứ tự đang hiện', async () => {
    seed();
    renderHub();
    const table = await screen.findByRole('table', { name: 'Danh sách việc cần xử lý' });
    await within(table).findByText('PK-0001');
    fireEvent.click(screen.getByRole('button', { name: /^Tất cả/ }));
    const rowCodes = () =>
      within(table)
        .getAllByRole('row')
        .slice(1)
        .map((row) => within(row).getAllByRole('cell')[0]?.textContent);
    fireEvent.click(within(table).getByRole('button', { name: /Loại/ }));
    await waitFor(() => expect(rowCodes().length).toBeGreaterThan(3));
    const ordered = rowCodes();
    fireEvent.click(await within(table).findByText(ordered[0] as string));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(new RegExp(`^1 / ${ordered.length}$`))).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mục sau' }));
    await within(dialog).findByText(new RegExp(`^2 / ${ordered.length}$`));
    expect(within(dialog).getByRole('heading', { hidden: true, name: new RegExp(ordered[1] as string) })).toBeTruthy();
    fireEvent.keyDown(dialog, { key: 'ArrowLeft' });
    await within(dialog).findByText(new RegExp(`^1 / ${ordered.length}$`));
    expect(dialog.getAttribute('aria-label')).toContain(ordered[0] as string);
  });

  it('phiếu yêu cầu xuất dùng khoá DOCUMENT như mọi phiếu kho; liên kết cũ ISSUE_REQUEST vẫn mở đúng phiếu', async () => {
    seed();
    window.history.replaceState(null, '', '#stock/queue/ISSUE_REQUEST/d2');
    renderHub();
    const dialog = await screen.findByRole('dialog');
    expect(dialog.getAttribute('aria-label')).toContain('YC-0001');
    await waitFor(() => expect(window.location.hash).toBe('#stock/queue/DOCUMENT/d2'));
  });

  it('điều chuyển kho chờ duyệt hiện trong Cần xử lý, nhóm Phiếu điều chỉnh, điều chuyển', async () => {
    mockDocuments.mockImplementation(async (query: { status?: string }) =>
      query.status === 'PENDING'
        ? { items: [document('t1', 'PC-0001', 'PENDING', 'TRANSFER')], total: 1, limit: 200, offset: 0 }
        : { items: [], total: 0, limit: 200, offset: 0 },
    );
    mockProposals.mockResolvedValue([]);
    mockOrders.mockResolvedValue([]);
    mockReceipts.mockResolvedValue([]);
    mockRequisitions.mockResolvedValue([]);
    renderHub();
    const dialog = await openRow('PC-0001');
    expect(dialog.getAttribute('aria-label')).toContain('Phiếu điều chỉnh, điều chuyển');
    expect(within(dialog).getByRole('button', { name: 'Duyệt' })).toBeTruthy();
  });
});

describe('queueLoadWarning: câu báo nguồn không tải được', () => {
  const { queueLoadWarning } = jest.requireActual('../../../packages/features/inventory/src/lib/approval-queue.loader');
  it('không lỗi thì không có câu báo', () => {
    expect(queueLoadWarning([])).toBeUndefined();
  });
  it('nguồn từ Quy trình lỗi: nói rõ do phân hệ Quy trình chưa kết nối, các việc khác vẫn đầy đủ', () => {
    const text = queueLoadWarning(['hồ sơ mua từ Quy trình'], 'Danh sách bên dưới có thể còn thiếu.') as string;
    expect(text).toContain('Chưa tải được: hồ sơ mua từ Quy trình.');
    expect(text).toContain('phân hệ Quy trình');
    expect(text).toContain('Các việc khác vẫn đầy đủ');
    expect(text).toContain('Hồ sơ mua là hồ sơ đề nghị mua hàng');
  });
  it('yêu cầu cấp vật tư từ Quy trình đang ẩn: câu báo không giải thích mục này', () => {
    const text = queueLoadWarning(['hồ sơ mua từ Quy trình']) as string;
    expect(text).not.toContain('yêu cầu cấp vật tư');
  });
  it('nguồn khác lỗi: giữ câu cũ, không nhắc Quy trình', () => {
    const text = queueLoadWarning(['đơn mua']) as string;
    expect(text).toBe('Chưa tải được: đơn mua. Danh sách có thể còn thiếu.');
  });
  it('có lý do ngắn từ máy chủ thì ghi cạnh tên nguồn; câu lộ địa chỉ hay mã bí mật bị bỏ', () => {
    const { shortFailureReason } = jest.requireActual('../../../packages/features/inventory/src/lib/approval-queue.loader');
    expect(queueLoadWarning(['đơn mua'], undefined, { 'đơn mua': 'Máy chủ không trả lời' })).toBe('Chưa tải được: đơn mua (Máy chủ không trả lời). Danh sách có thể còn thiếu.');
    expect(shortFailureReason(new Error('connect ECONNREFUSED http://localhost:3334/x'))).toBeUndefined();
    expect(shortFailureReason(new Error('Quy trình chưa kết nối.'))).toBe('Quy trình chưa kết nối.');
    expect(shortFailureReason(new Error('a'.repeat(300)))?.length).toBe(120);
  });
});


describe('Ẩn mục "Yêu cầu cấp vật tư từ Quy trình" (cờ SHOW_PROCEDURE_REQUISITIONS)', () => {
  const requisition = { code: 'PR-9', title: 'Xin vật tư', startedAt: '2026-12-20T03:00:00.000Z', status: 'completed', fulfilment: undefined } as never;
  const input = { documents: [], proposals: [], orders: [], receipts: [], requisitions: [requisition] };

  it('cờ đang tắt: bảng không có loại này trong danh sách chọn loại', () => {
    const { SHOW_PROCEDURE_REQUISITIONS, VISIBLE_QUEUE_KINDS } = jest.requireActual('../../../packages/features/inventory/src/lib/approval-queue.model');
    expect(SHOW_PROCEDURE_REQUISITIONS).toBe(false);
    expect(VISIBLE_QUEUE_KINDS).not.toContain('PROCEDURE_ISSUE');
    expect(VISIBLE_QUEUE_KINDS).toContain('PROCEDURE_PURCHASE');
  });

  it('buildQueue mặc định bỏ yêu cầu cấp vật tư, bật cờ (tham số) thì có lại', () => {
    expect(buildQueue(input, VIEWER)).toHaveLength(0);
    const items = buildQueue(input, VIEWER, true);
    expect(items.map((item) => item.key)).toEqual(['PROCEDURE_ISSUE:PR-9']);
  });

  it('loader không gọi API yêu cầu cấp vật tư và không tính là nguồn lỗi', async () => {
    const { loadApprovalQueue } = jest.requireActual('../../../packages/features/inventory/src/lib/approval-queue.loader');
    mockRequisitions.mockClear();
    mockRequisitions.mockRejectedValue(new Error('Quy trình tắt'));
    const result = await loadApprovalQueue(VIEWER);
    expect(mockRequisitions).not.toHaveBeenCalled();
    expect(result.failed).not.toContain('yêu cầu cấp vật tư từ Quy trình');
    mockRequisitions.mockResolvedValue([]);
  });
});
