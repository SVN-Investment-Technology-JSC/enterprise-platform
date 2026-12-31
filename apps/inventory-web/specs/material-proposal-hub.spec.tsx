import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MaterialProposalHub } from '@enterprise-platform/feature-inventory';
import { candidatePurchases } from '../../../packages/features/inventory/src/lib/components/material-proposal-link-dialog';

const mockLoad = jest.fn();
const mockSettle = jest.fn();
const mockLink = jest.fn();
const mockUnlink = jest.fn();
const mockLoadPurchases = jest.fn();
const mockSubmit = jest.fn();
const mockApprove = jest.fn();
const mockReject = jest.fn();
const mockWithdraw = jest.fn();
let mockPermissions = { canManage: true, canWriteTransactions: true };

jest.mock('../../../packages/features/inventory/src/lib/inventory-api', () => ({
  loadMaterialProposals: (...args: unknown[]) => mockLoad(...args),
  submitMaterialProposal: (...args: unknown[]) => mockSubmit(...args),
  approveMaterialProposal: (...args: unknown[]) => mockApprove(...args),
  rejectMaterialProposal: (...args: unknown[]) => mockReject(...args),
  withdrawMaterialProposal: (...args: unknown[]) => mockWithdraw(...args),
  settleMaterialProposal: (...args: unknown[]) => mockSettle(...args),
  linkMaterialProposalPurchase: (...args: unknown[]) => mockLink(...args),
  unlinkMaterialProposalPurchase: (...args: unknown[]) => mockUnlink(...args),
  loadPurchaseReceipts: () => mockLoadPurchases(),
}));

jest.mock('../../../packages/features/inventory/src/lib/inventory-permissions', () => ({
  useInventoryPermissions: () => mockPermissions,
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
    placeholder,
    onChange,
    'aria-label': ariaLabel,
  }: {
    options: { value: string; label: string }[];
    value: string;
    placeholder?: string;
    'aria-label'?: string;
    onChange: (value: string) => void;
  }) => (
    <select aria-label={ariaLabel ?? placeholder ?? 'Số bản ghi'} value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

const line = { id: 'l1', lineNo: 1, materialCode: 'VT-1', materialName: 'Cáp điện', unit: 'Cuộn', warehouseCode: 'KHO1', quantity: 6, neededOn: null as string | null };
const INSTANCE = '55555555-5555-4555-8555-555555555555';
const purchase = (instanceId = INSTANCE, orderCode = 'MH-1') => ({ instanceId, orderCode, linkedAt: '2026-12-17T00:00:00.000Z', linkedBy: null });
const proposal = (id: string, code: string, status: 'PENDING_APPROVAL' | 'REJECTED' | 'OPEN' | 'CLOSED' | 'CANCELLED', sourceCode = 'DB-001') => ({
  id,
  code,
  status,
  sourceType: 'crm_order',
  sourceId: 'o1',
  sourceCode,
  note: null,
  createdAt: '2026-12-16T03:00:00.000Z',
  createdBy: null,
  closedAt: null,
  closedBy: null,
  closeNote: null,
  lines: [line],
  purchases: [] as ReturnType<typeof purchase>[],
  progress: null as unknown,
});

const order = (over: Record<string, unknown> = {}) => ({
  orderCode: 'MH-1',
  instanceId: INSTANCE,
  title: 'Mua cáp',
  procedureStatus: 'running',
  approvalsComplete: true,
  createdAt: '2026-12-16T00:00:00.000Z',
  parentInstanceId: 'x',
  parentCode: 'TU-1',
  status: 'OPEN',
  lines: [{ materialCode: 'VT-1', materialName: 'Cáp điện', ordered: 10, received: 4, remaining: 6 }],
  documents: [],
  ...over,
});

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
  mockPermissions = { canManage: true, canWriteTransactions: true };
});

describe('MaterialProposalHub', () => {
  it('mặc định chỉ hiện phiếu Chờ xử lý, ghi rõ vật tư, số lượng thiếu và kho', async () => {
    mockLoad.mockResolvedValue([proposal('p1', 'DXVT-000001', 'OPEN'), proposal('p2', 'DXVT-000002', 'CLOSED', 'DB-002')]);
    render(<MaterialProposalHub />);
    expect(await screen.findByText('DXVT-000001')).toBeTruthy();
    expect(screen.queryByText('DXVT-000002')).toBeNull();
    expect(screen.getByText(/Thiếu 6 Cuộn/)).toBeTruthy();
    expect(screen.getByText('(KHO1)')).toBeTruthy();
    fireEvent.change(within(screen.getByRole('group', { name: 'Trạng thái' })).getByRole('combobox'), { target: { value: 'CLOSED' } });
    expect(await screen.findByText('DXVT-000002')).toBeTruthy();
  });

  it('bấm một dòng mở drawer chi tiết: nguồn, vật tư, hồ sơ mua; chưa bấm thì chưa mở', async () => {
    mockLoad.mockResolvedValue([proposal('p1', 'DXVT-000001', 'OPEN')]);
    render(<MaterialProposalHub />);
    await screen.findByText('DXVT-000001');
    expect(screen.queryByRole('dialog', { name: /Chi tiết đề xuất vật tư/ })).toBeNull();
    fireEvent.click(screen.getByText('DXVT-000001'));
    const drawer = await screen.findByRole('dialog');
    expect(drawer.getAttribute('aria-label')).toBe('Chi tiết đề xuất vật tư DXVT-000001');
    expect(within(drawer).getByText('Đơn bán nguồn')).toBeTruthy();
    expect(within(drawer).getByText('Chưa gắn hồ sơ mua nào.')).toBeTruthy();
    expect(within(drawer).getByRole('table', { name: 'Vật tư của đề xuất' })).toBeTruthy();
  });

  it('đánh dấu đã xử lý gọi API close rồi tải lại', async () => {
    mockLoad.mockResolvedValue([proposal('p1', 'DXVT-000001', 'OPEN')]);
    mockSettle.mockResolvedValue({});
    render(<MaterialProposalHub />);
    await screen.findByText('DXVT-000001');
    fireEvent.click(screen.getByRole('button', { name: 'Đã xử lý' }));
    const buttons = await screen.findAllByRole('button', { name: 'Đã xử lý' });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(mockSettle).toHaveBeenCalledWith('p1', 'close'));
    await waitFor(() => expect(mockLoad).toHaveBeenCalledTimes(2));
  });

  it('không có quyền ghi thì không hiện nút xử lý', async () => {
    mockPermissions = { canManage: false, canWriteTransactions: false };
    mockLoad.mockResolvedValue([proposal('p1', 'DXVT-000001', 'OPEN')]);
    render(<MaterialProposalHub />);
    await screen.findByText('DXVT-000001');
    expect(screen.queryByRole('button', { name: 'Đã xử lý' })).toBeNull();
  });

  it('phiếu đã gắn hồ sơ mua hiện mã hồ sơ, giai đoạn và tiến độ từng dòng', async () => {
    const linked = {
      ...proposal('p1', 'DXVT-000001', 'OPEN'),
      lines: [{ ...line, neededOn: '2026-12-30' }],
      purchases: [purchase()],
      progress: { stage: 'PURCHASING', lines: [{ lineId: 'l1', materialCode: 'VT-1', needed: 6, ordered: 6, received: 4, remaining: 2 }] },
    };
    mockLoad.mockResolvedValue([linked]);
    render(<MaterialProposalHub />);
    await screen.findByText('DXVT-000001');
    expect(screen.getByText('MH-1')).toBeTruthy();
    expect(screen.getByText('Đang mua')).toBeTruthy();
    expect(screen.getByText(/Cần 6 · Đã đặt 6 · Đã nhập 4/)).toBeTruthy();
    expect(screen.getByText(/Còn thiếu 2 Cuộn/)).toBeTruthy();
    expect(screen.getByText(/Cần trước 2026-12-30/)).toBeTruthy();
  });

  it('không đọc được tiến độ thì báo ngay trên phiếu nhưng vẫn hiện danh sách', async () => {
    mockLoad.mockResolvedValue([{ ...proposal('p1', 'DXVT-000001', 'OPEN'), purchases: [purchase()], progressUnavailable: true }]);
    render(<MaterialProposalHub />);
    await screen.findByText('DXVT-000001');
    expect(screen.getByText('Chưa đọc được tiến độ từ Quy trình')).toBeTruthy();
  });

  it('gắn hồ sơ mua: chọn hồ sơ rồi gọi API và tải lại', async () => {
    mockLoad.mockResolvedValue([proposal('p1', 'DXVT-000001', 'OPEN')]);
    mockLoadPurchases.mockResolvedValue([order(), order({ orderCode: 'MH-2', instanceId: 'other', lines: [{ materialCode: 'VT-9', ordered: 1, received: 0, remaining: 1 }] })]);
    mockLink.mockResolvedValue({});
    render(<MaterialProposalHub />);
    await screen.findByText('DXVT-000001');
    fireEvent.click(screen.getByRole('button', { name: 'Gắn hồ sơ mua' }));
    const picker = await screen.findByRole('combobox', { name: 'Chọn hồ sơ mua' });
    expect(within(picker).queryByText(/MH-2/)).toBeNull();
    fireEvent.change(picker, { target: { value: INSTANCE } });
    const confirm = (await screen.findAllByRole('button', { name: 'Gắn hồ sơ mua' })).pop() as HTMLElement;
    fireEvent.click(confirm);
    await waitFor(() => expect(mockLink).toHaveBeenCalledWith('p1', { instanceId: INSTANCE, orderCode: 'MH-1' }));
    await waitFor(() => expect(mockLoad).toHaveBeenCalledTimes(2));
  });

  it('bỏ gắn hồ sơ mua gọi API gỡ liên kết', async () => {
    mockLoad.mockResolvedValue([{ ...proposal('p1', 'DXVT-000001', 'OPEN'), purchases: [purchase()] }]);
    mockUnlink.mockResolvedValue({});
    render(<MaterialProposalHub />);
    await screen.findByText('DXVT-000001');
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ hồ sơ mua MH-1' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Bỏ gắn' }));
    await waitFor(() => expect(mockUnlink).toHaveBeenCalledWith('p1', INSTANCE));
  });
});

const approvalState = (over: Record<string, unknown> = {}) => ({
  mode: 'POSITION',
  requirement: 'ANY',
  approverLabels: ['Trưởng kho'],
  approvals: [],
  canApprove: false,
  canWithdraw: false,
  ...over,
});

const chooseStatus = (value: string) => fireEvent.change(within(screen.getByRole('group', { name: 'Trạng thái' })).getByRole('combobox'), { target: { value } });

describe('Duyệt đề xuất vật tư', () => {
  it('đề xuất chờ duyệt: người có quyền duyệt bấm Duyệt thì gọi API approve', async () => {
    mockLoad.mockResolvedValue([{ ...proposal('p1', 'DXVT-000001', 'PENDING_APPROVAL'), approval: approvalState({ canApprove: true }) }]);
    mockApprove.mockResolvedValue({ status: 'OPEN' });
    render(<MaterialProposalHub />);
    chooseStatus('PENDING_APPROVAL');
    await screen.findByText('DXVT-000001');
    fireEvent.click(screen.getByRole('button', { name: 'Duyệt' }));
    const confirm = (await screen.findAllByRole('button', { name: 'Duyệt' })).pop() as HTMLElement;
    fireEvent.click(confirm);
    await waitFor(() => expect(mockApprove).toHaveBeenCalledWith('p1'));
  });

  it('từ chối bắt buộc lý do rồi gửi kèm ghi chú', async () => {
    mockLoad.mockResolvedValue([{ ...proposal('p1', 'DXVT-000001', 'PENDING_APPROVAL'), approval: approvalState({ canApprove: true }) }]);
    mockReject.mockResolvedValue({ status: 'REJECTED' });
    render(<MaterialProposalHub />);
    chooseStatus('PENDING_APPROVAL');
    fireEvent.click(await screen.findByText('DXVT-000001'));
    const drawer = await screen.findByRole('dialog');
    fireEvent.click(within(drawer).getByRole('button', { name: 'Từ chối' }));
    fireEvent.change(await screen.findByPlaceholderText(/Nhập lý do/), { target: { value: 'Chưa đủ căn cứ' } });
    const buttons = await screen.findAllByRole('button', { name: 'Từ chối' });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(mockReject).toHaveBeenCalledWith('p1', { note: 'Chưa đủ căn cứ' }));
  });

  it('duyệt theo quy trình: không hiện Duyệt hay Từ chối tại Kho, chỉ chỉ dẫn sang Quy trình', async () => {
    const procedure = { instanceId: 'inst-1', instanceCode: 'QT-0001', status: 'running', currentStepName: 'Trưởng phòng duyệt', currentAssigneeName: 'An', actionable: false };
    mockLoad.mockResolvedValue([{ ...proposal('p1', 'DXVT-000001', 'PENDING_APPROVAL'), approval: approvalState({ mode: 'PROCEDURE', procedure }) }]);
    render(<MaterialProposalHub />);
    chooseStatus('PENDING_APPROVAL');
    fireEvent.click(await screen.findByText('DXVT-000001'));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('QT-0001')).toBeTruthy();
    expect(within(drawer).getByText(/Bước hiện tại: Trưởng phòng duyệt/)).toBeTruthy();
    expect(within(drawer).getByRole('link', { name: 'màn Quy trình' }).getAttribute('href')).toBe('/modules/procedure#workspace/inst-1');
    expect(within(drawer).queryByRole('button', { name: 'Duyệt' })).toBeNull();
    expect(within(drawer).queryByRole('button', { name: 'Từ chối' })).toBeNull();
    expect(within(drawer).queryByRole('button', { name: 'Gửi duyệt' })).toBeNull();
  });

  it('đề xuất bị từ chối hiện lý do và cho gửi duyệt lại', async () => {
    mockLoad.mockResolvedValue([{ ...proposal('p1', 'DXVT-000001', 'REJECTED'), rejectNote: 'Thiếu căn cứ', approval: approvalState() }]);
    mockSubmit.mockResolvedValue({ status: 'PENDING_APPROVAL' });
    render(<MaterialProposalHub />);
    chooseStatus('REJECTED');
    fireEvent.click(await screen.findByText('DXVT-000001'));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('Thiếu căn cứ')).toBeTruthy();
    fireEvent.click(within(drawer).getByRole('button', { name: 'Gửi duyệt' }));
    const buttons = await screen.findAllByRole('button', { name: 'Gửi duyệt' });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(mockSubmit).toHaveBeenCalledWith('p1'));
  });

  it('người lập thu hồi đề xuất đang chờ duyệt', async () => {
    mockLoad.mockResolvedValue([{ ...proposal('p1', 'DXVT-000001', 'PENDING_APPROVAL'), approval: approvalState({ canWithdraw: true }) }]);
    mockWithdraw.mockResolvedValue({ status: 'REJECTED' });
    render(<MaterialProposalHub />);
    chooseStatus('PENDING_APPROVAL');
    fireEvent.click(await screen.findByText('DXVT-000001'));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Thu hồi' }));
    const buttons = await screen.findAllByRole('button', { name: 'Thu hồi' });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(mockWithdraw).toHaveBeenCalledWith('p1'));
  });

  it('bộ lọc Chờ tôi duyệt tải lại với awaitingMe và chuyển sang trạng thái Chờ duyệt', async () => {
    mockLoad.mockResolvedValue([]);
    render(<MaterialProposalHub />);
    await waitFor(() => expect(mockLoad).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByLabelText('Chờ tôi duyệt'));
    await waitFor(() => expect(mockLoad).toHaveBeenLastCalledWith({ awaitingMe: true }));
  });
});

describe('candidatePurchases', () => {
  const base = proposal('p1', 'DXVT-000001', 'OPEN') as unknown as Parameters<typeof candidatePurchases>[0];
  const orders = [
    order(),
    order({ orderCode: 'MH-2', instanceId: 'b', lines: [{ materialCode: 'VT-9', ordered: 1, received: 0, remaining: 1 }] }),
    order({ orderCode: 'MH-3', instanceId: 'c', status: 'RECEIVED' }),
  ] as unknown as Parameters<typeof candidatePurchases>[1];

  it('chỉ giữ hồ sơ còn phải nhập và có vật tư của đề xuất', () => {
    expect(candidatePurchases(base, orders).map((item) => item.orderCode)).toEqual(['MH-1']);
  });

  it('bỏ hồ sơ đã gắn vào đề xuất này', () => {
    const linked = { ...base, purchases: [purchase()] } as unknown as Parameters<typeof candidatePurchases>[0];
    expect(candidatePurchases(linked, orders)).toEqual([]);
  });
});
