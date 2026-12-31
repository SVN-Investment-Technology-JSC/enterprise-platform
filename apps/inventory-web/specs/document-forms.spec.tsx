import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MaterialProposalCreateDialog, StockDocumentForm, emptyDraft, validateProposalDraft } from '@enterprise-platform/feature-inventory';

const mockCreate = jest.fn();
const mockUpdate = jest.fn();
const mockSubmitProposal = jest.fn();

jest.mock('../../../packages/features/inventory/src/lib/inventory-api', () => ({
  createMaterialProposal: (...args: unknown[]) => mockCreate(...args),
  updateMaterialProposal: (...args: unknown[]) => mockUpdate(...args),
  submitMaterialProposal: (...args: unknown[]) => mockSubmitProposal(...args),
  createStockDocument: jest.fn(),
  postStockDocument: jest.fn(),
  submitStockDocument: jest.fn(),
  updateStockDocument: jest.fn(),
}));

const warehouses = [
  { id: 'w1', code: 'KHO-01', name: 'Kho chính', type: 'PHYSICAL', isActive: true },
  { id: 'w2', code: 'KHO-02', name: 'Kho phụ', type: 'PHYSICAL', isActive: true },
] as never;
const materials = [
  { id: 'm1', code: 'HH_0001', name: 'Vật tư A', unit: 'Cái', kind: 'GOODS', isActive: true },
  { id: 'm2', code: 'VT-001', name: 'Cáp điện', unit: 'Mét', kind: 'GOODS', isActive: true },
] as never;

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

const HEADS = ['Loại phiếu', 'Kho', 'Ngày chứng từ', 'Nguồn', 'Người lập', 'Trạng thái'];

describe('Form chứng từ kho dùng chung một khung', () => {
  it.each([
    ['RECEIPT_PURCHASE', 'Kho'],
    ['ISSUE_OTHER', 'Kho'],
    ['TRANSFER', 'Kho nguồn'],
  ] as const)('loại %s có thẻ Thông tin chính đủ ô, thẻ Vật tư và Ghi chú, nút Hủy', (docType, khoLabel) => {
    render(<StockDocumentForm open initial={emptyDraft(docType, 'KHO-01')} warehouses={warehouses} materials={materials} onSaved={jest.fn()} onClose={jest.fn()} />);
    const main = screen.getByRole('region', { name: 'Thông tin chính' });
    const labels = Array.from(main.querySelectorAll('span')).map((node) => node.textContent);
    for (const head of HEADS) expect(labels).toContain(head === 'Kho' ? khoLabel : head);
    if (docType === 'TRANSFER') expect(labels).toContain('Kho đích');
    expect(screen.getByRole('region', { name: 'Vật tư' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Ghi chú' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hủy' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Lưu nháp' })).toBeTruthy();
    const table = screen.getByRole('table', { name: 'Dòng chứng từ' });
    expect(within(table).getByText('#')).toBeTruthy();
    expect(within(table).getByText('Vật tư')).toBeTruthy();
    expect(within(table).getByText('ĐVT')).toBeTruthy();
  });

  it('câu hướng dẫn duyệt không còn nói người lập không tự duyệt được', () => {
    render(<StockDocumentForm open initial={emptyDraft('ISSUE_OTHER', 'KHO-01')} warehouses={warehouses} materials={materials} onSaved={jest.fn()} onClose={jest.fn()} />);
    expect(screen.queryByText(/người lập không tự duyệt/)).toBeNull();
    expect(screen.getByText(/Người lập tự duyệt được nếu chính sách/)).toBeTruthy();
  });

  it('hiện tên người lập và trạng thái được truyền vào', () => {
    render(<StockDocumentForm open creatorName="Bùi Hữu Vân" statusLabel="Nháp" initial={emptyDraft('RECEIPT_OTHER', 'KHO-01')} warehouses={warehouses} materials={materials} onSaved={jest.fn()} onClose={jest.fn()} />);
    const main = screen.getByRole('region', { name: 'Thông tin chính' });
    expect(within(main).getByText('Bùi Hữu Vân')).toBeTruthy();
    expect(within(main).getByText('Nháp')).toBeTruthy();
  });
});

describe('validateProposalDraft', () => {
  const codes = new Set(['HH_0001', 'VT-001']);
  const line = (materialCode: string, quantity: number) => ({ key: materialCode + quantity, materialCode, quantity });
  it('báo thiếu vật tư, số lượng không dương và dòng trùng', () => {
    expect(validateProposalDraft([line('', 1)], codes)).toEqual(['Chọn ít nhất một vật tư.']);
    expect(validateProposalDraft([line('HH_0001', 0)], codes)).toEqual(['Dòng 1: Số lượng phải lớn hơn 0.']);
    expect(validateProposalDraft([line('HH_0001', 1), line('HH_0001', 2)], codes)).toEqual(['Mỗi vật tư chỉ nên có một dòng; gộp các dòng trùng lại.']);
    expect(validateProposalDraft([line('HH_0001', 1), line('VT-001', 2)], codes)).toEqual([]);
  });
});

describe('Form tạo đề xuất vật tư', () => {
  const open = (onCreated = jest.fn(), onClose = jest.fn()) =>
    render(<MaterialProposalCreateDialog workspace={{ materials, warehouses } as never} onCreated={onCreated} onClose={onClose} />);

  it('cùng khung với form phiếu và ghi rõ nguồn tự lập', () => {
    open();
    const main = screen.getByRole('region', { name: 'Thông tin chính' });
    expect(within(main).getByText('Đề xuất vật tư')).toBeTruthy();
    expect(within(main).getByText('Thủ kho tự lập')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Vật tư' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hủy' })).toBeTruthy();
  });

  it('không gửi khi chưa chọn vật tư và hiện lỗi tiếng Việt', async () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Tạo đề xuất' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Chọn ít nhất một vật tư.');
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('tạo đề xuất, gọi onCreated rồi đóng', async () => {
    mockCreate.mockResolvedValue({ id: 'p1', code: 'DXVT-000009' });
    const onCreated = jest.fn();
    const onClose = jest.fn();
    open(onCreated, onClose);
    const table = screen.getByRole('table', { name: 'Dòng vật tư đề xuất' });
    fireEvent.click(within(table).getAllByRole('textbox')[0]);
    fireEvent.click(await screen.findByRole('option', { name: /HH_0001/ }));
    fireEvent.change(screen.getByLabelText('Lý do đề xuất'), { target: { value: 'Cần cho công trình' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo đề xuất' }));
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(mockCreate).toHaveBeenCalledWith({ note: 'Cần cho công trình', lines: [{ materialCode: 'HH_0001', quantity: 1 }] });
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith({ id: 'p1', code: 'DXVT-000009' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('hiện lỗi của server và không đóng form', async () => {
    mockCreate.mockRejectedValue(new Error('Kho không tồn tại.'));
    const onClose = jest.fn();
    open(jest.fn(), onClose);
    const table = screen.getByRole('table', { name: 'Dòng vật tư đề xuất' });
    fireEvent.click(within(table).getAllByRole('textbox')[0]);
    fireEvent.click(await screen.findByRole('option', { name: /VT-001/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Tạo đề xuất' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Kho không tồn tại.');
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('Form sửa đề xuất vật tư Bị từ chối', () => {
  const rejected = {
    id: 'p7',
    code: 'DXVT-000007',
    status: 'REJECTED',
    sourceType: 'inventory_manual',
    note: 'Cần gấp',
    lines: [
      { id: 'l1', lineNo: 1, materialCode: 'HH_0001', materialName: 'Vật tư A', unit: 'Cái', warehouseCode: 'KHO-01', quantity: 4, neededOn: '2026-12-30' },
      { id: 'l2', lineNo: 2, materialCode: 'VT-001', materialName: 'Cáp điện', unit: 'Mét', warehouseCode: 'KHO-01', quantity: 9, neededOn: '2026-12-30' },
    ],
  } as never;
  const open = (onCreated = jest.fn(), onClose = jest.fn()) =>
    render(<MaterialProposalCreateDialog workspace={{ materials, warehouses } as never} proposal={rejected} onCreated={onCreated} onClose={onClose} />);

  it('nạp sẵn ghi chú, dòng, kho và ngày chung; tiêu đề nêu mã và trạng thái Bị từ chối', () => {
    open();
    expect(screen.getByText('Sửa đề xuất vật tư DXVT-000007')).toBeTruthy();
    expect((screen.getByLabelText('Lý do đề xuất') as HTMLInputElement).value).toBe('Cần gấp');
    const table = screen.getByRole('table', { name: 'Dòng vật tư đề xuất' });
    expect(within(table).getAllByLabelText('Số lượng').map((input) => (input as HTMLInputElement).value)).toEqual(['4', '9']);
    expect(screen.getByText('Bị từ chối, đang sửa')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Lưu' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Tạo đề xuất' })).toBeNull();
  });

  it('Lưu: gọi sửa với dòng giữ kho và ngày cần hàng, không gửi duyệt', async () => {
    mockUpdate.mockResolvedValue({ id: 'p7', code: 'DXVT-000007', status: 'REJECTED' });
    const onCreated = jest.fn();
    const onClose = jest.fn();
    open(onCreated, onClose);
    fireEvent.change(screen.getByLabelText('Lý do đề xuất'), { target: { value: 'Cần gấp, đã bổ sung' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate).toHaveBeenCalledWith('p7', {
      note: 'Cần gấp, đã bổ sung',
      lines: [
        { materialCode: 'HH_0001', quantity: 4, warehouseCode: 'KHO-01', neededOn: '2026-12-30' },
        { materialCode: 'VT-001', quantity: 9, warehouseCode: 'KHO-01', neededOn: '2026-12-30' },
      ],
    });
    expect(mockSubmitProposal).not.toHaveBeenCalled();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onCreated).toHaveBeenCalledWith({ id: 'p7', code: 'DXVT-000007', status: 'REJECTED' });
  });

  it('Lưu và gửi duyệt: sửa rồi gửi duyệt lại, trả bản đã gửi; lỗi server giữ form mở', async () => {
    mockUpdate.mockResolvedValue({ id: 'p7' });
    mockSubmitProposal.mockResolvedValue({ id: 'p7', code: 'DXVT-000007', status: 'PENDING_APPROVAL' });
    const onCreated = jest.fn();
    open(onCreated);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu và gửi duyệt' }));
    await waitFor(() => expect(mockSubmitProposal).toHaveBeenCalledWith('p7'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith({ id: 'p7', code: 'DXVT-000007', status: 'PENDING_APPROVAL' }));
    cleanup();
    mockUpdate.mockRejectedValue(new Error('Đề xuất đang ở trạng thái khác.'));
    const onClose = jest.fn();
    open(jest.fn(), onClose);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Đề xuất đang ở trạng thái khác.');
    expect(onClose).not.toHaveBeenCalled();
  });
});
