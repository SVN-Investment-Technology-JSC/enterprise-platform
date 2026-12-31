import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PurchaseApprovalSection } from '@enterprise-platform/feature-inventory';

const mockSave = jest.fn();
const mockProcedures = jest.fn();

jest.mock('../../../packages/features/inventory/src/lib/inventory-api', () => ({
  loadApprovalPositions: () =>
    Promise.resolve([
      { id: 'pos1', name: 'Trưởng kho' },
      { id: 'pos2', name: 'Giám đốc' },
    ]),
  loadApprovalProcedures: () => mockProcedures(),
  saveInventorySetting: (...args: unknown[]) => mockSave(...args),
}));

jest.mock('../../../packages/features/inventory/src/lib/user-names', () => ({
  loadDirectoryPeople: () =>
    Promise.resolve([
      { userId: 'u1', name: 'Nguyễn An' },
      { userId: 'u2', name: 'Lê Bình' },
    ]),
}));

const entry = (value: unknown, version = 1) => ({ value, version, updatedAt: '2026-12-28T00:00:00.000Z', updatedBy: null });
const NONE = { mode: 'NOT_APPLICABLE', requirement: 'ANY', allowSelfApproval: false, userIds: [] };
const settings = {
  'proposal.approval': entry(NONE),
  'purchase.approval': entry(NONE),
  'purchase.rules': entry({ requireApprovedProposal: false }, 3),
} as never;

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

const row = (name: string) => screen.getByRole('listitem', { name });
/** Ô chọn (SearchableSelect thật) nằm trong nhóm có tên `groupName` của dòng. */
const box = (rowName: string, groupName: string) =>
  within(within(row(rowName)).getByRole('group', { name: groupName })).getByRole('textbox') as HTMLInputElement;
async function pick(input: HTMLElement, option: string | RegExp) {
  fireEvent.click(input);
  fireEvent.click(await screen.findByRole('option', { name: option }));
}
const PURCHASE = 'Cách duyệt Đơn mua';
const PROPOSAL = 'Cách duyệt Đề xuất vật tư';
const saveButton = (label: string) => screen.getByRole('button', { name: `Lưu cách duyệt ${label}` }) as HTMLButtonElement;
async function confirmSave(label: string) {
  fireEvent.click(saveButton(label));
  fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận' }));
}

describe('Cài đặt Duyệt của Kho (bố cục như duyệt đơn từ của HRM)', () => {
  it('có hàng tiêu đề bốn cột, mỗi loại việc một dòng, bốn cách duyệt và không còn lựa chọn bị khoá', async () => {
    mockProcedures.mockResolvedValue([]);
    const { container } = render(<PurchaseApprovalSection settings={settings} canManage onSaved={jest.fn()} />);
    const header = container.querySelector('[aria-hidden="true"].hidden') as HTMLElement;
    expect(within(header).getByText('Loại việc')).toBeTruthy();
    expect(within(header).getByText('Cách duyệt')).toBeTruthy();
    expect(within(header).getByText('Quy trình / Chức danh, người duyệt')).toBeTruthy();
    expect(within(header).getByText('Thao tác')).toBeTruthy();
    expect(row(PROPOSAL)).toBeTruthy();
    expect(row(PURCHASE)).toBeTruthy();

    fireEvent.click(box(PURCHASE, 'Cách duyệt của Đơn mua'));
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      expect.stringContaining('Theo chức danh'),
      expect.stringContaining('Chỉ định người duyệt'),
      expect.stringContaining('Theo quy trình'),
      expect.stringContaining('Không áp dụng'),
    ]);
    expect(options.every((option) => option.getAttribute('aria-disabled') !== 'true')).toBe(true);
  });

  it('chưa có quy trình đã xuất bản: vẫn chọn được Theo quy trình, thấy trạng thái rỗng kèm đường dẫn, không lưu được', async () => {
    mockProcedures.mockResolvedValue([]);
    render(<PurchaseApprovalSection settings={settings} canManage onSaved={jest.fn()} />);
    await pick(box(PURCHASE, 'Cách duyệt của Đơn mua'), /^Theo quy trình/);
    const note = await within(row(PURCHASE)).findByText(/Chưa có quy trình đã xuất bản\. Tạo và xuất bản/);
    expect(within(note.closest('p') as HTMLElement).getByRole('link', { name: 'trình thiết kế quy trình' }).getAttribute('href')).toContain('/modules/procedure');
    expect(within(row(PURCHASE)).getByText('Chọn quy trình để lưu.')).toBeTruthy();
    expect(saveButton('Đơn mua').disabled).toBe(true);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('Theo quy trình: chọn quy trình đã công bố rồi lưu đúng khoá proposal.approval, kèm mã quy trình', async () => {
    mockProcedures.mockResolvedValue([{ id: 'pd1', code: 'QT-MUA', name: 'Duyệt mua hàng' }]);
    mockSave.mockResolvedValue({});
    const onSaved = jest.fn();
    render(<PurchaseApprovalSection settings={settings} canManage onSaved={onSaved} />);
    await pick(box(PROPOSAL, 'Cách duyệt của Đề xuất vật tư'), /^Theo quy trình/);
    expect(saveButton('Đề xuất vật tư').disabled).toBe(true);
    await pick(box(PROPOSAL, 'Quy trình của Đề xuất vật tư'), 'Duyệt mua hàng (QT-MUA)');
    expect(saveButton('Đề xuất vật tư').disabled).toBe(false);
    await confirmSave('Đề xuất vật tư');
    await waitFor(() =>
      expect(mockSave).toHaveBeenCalledWith(
        'proposal.approval',
        { mode: 'PROCEDURE', requirement: 'ANY', allowSelfApproval: false, userIds: [], procedureDefinitionId: 'pd1' },
        1,
      ),
    );
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Đã lưu cách duyệt đề xuất vật tư.'));
  });

  it('Quy trình không trả lời thì báo ngay dưới ô chọn quy trình', async () => {
    mockProcedures.mockRejectedValue(new Error('Không hỏi được module Quy trình.'));
    render(<PurchaseApprovalSection settings={settings} canManage onSaved={jest.fn()} />);
    await pick(box(PURCHASE, 'Cách duyệt của Đơn mua'), /^Theo quy trình/);
    const alert = await within(row(PURCHASE)).findByRole('alert');
    expect(alert.textContent).toContain('Không hỏi được module Quy trình.');
  });

  it('Theo chức danh: phải chọn chức danh; thêm chức danh dự phòng mới hiện ô "Khi có nhiều người duyệt", Tất cả phải duyệt lưu ALL', async () => {
    mockProcedures.mockResolvedValue([]);
    mockSave.mockResolvedValue({});
    render(<PurchaseApprovalSection settings={settings} canManage onSaved={jest.fn()} />);
    await pick(box(PURCHASE, 'Cách duyệt của Đơn mua'), /^Theo chức danh/);
    expect(within(row(PURCHASE)).getByText('Chọn chức danh duyệt để lưu.')).toBeTruthy();
    expect(saveButton('Đơn mua').disabled).toBe(true);
    expect(within(row(PURCHASE)).queryByRole('group', { name: 'Khi có nhiều người duyệt của Đơn mua' })).toBeNull();

    await pick(box(PURCHASE, 'Chức danh duyệt của Đơn mua'), 'Trưởng kho');
    await pick(box(PURCHASE, 'Chức danh dự phòng của Đơn mua'), 'Giám đốc');
    await pick(box(PURCHASE, 'Khi có nhiều người duyệt của Đơn mua'), /^Tất cả phải duyệt/);
    await confirmSave('Đơn mua');
    await waitFor(() =>
      expect(mockSave).toHaveBeenCalledWith(
        'purchase.approval',
        { mode: 'POSITION', requirement: 'ALL', allowSelfApproval: false, positionId: 'pos1', fallbackPositionId: 'pos2', userIds: [] },
        1,
      ),
    );
  });

  it('Chỉ định người duyệt: chọn hai người, một trong hai là đủ; Hoàn tác trả về cấu hình đã lưu', async () => {
    mockProcedures.mockResolvedValue([]);
    mockSave.mockResolvedValue({});
    render(<PurchaseApprovalSection settings={settings} canManage onSaved={jest.fn()} />);
    expect(screen.queryByRole('button', { name: 'Hoàn tác thay đổi của Đơn mua' })).toBeNull();
    await pick(box(PURCHASE, 'Cách duyệt của Đơn mua'), /^Chỉ định người duyệt/);
    await pick(box(PURCHASE, 'Người duyệt thứ nhất của Đơn mua'), 'Nguyễn An');
    await pick(box(PURCHASE, 'Người duyệt thứ hai của Đơn mua'), 'Lê Bình');
    await confirmSave('Đơn mua');
    await waitFor(() =>
      expect(mockSave).toHaveBeenCalledWith('purchase.approval', { mode: 'USERS', requirement: 'ANY', allowSelfApproval: false, userIds: ['u1', 'u2'] }, 1),
    );

    cleanup();
    render(<PurchaseApprovalSection settings={settings} canManage onSaved={jest.fn()} />);
    await pick(box(PROPOSAL, 'Cách duyệt của Đề xuất vật tư'), /^Theo chức danh/);
    fireEvent.click(screen.getByRole('button', { name: 'Hoàn tác thay đổi của Đề xuất vật tư' }));
    expect(box(PROPOSAL, 'Cách duyệt của Đề xuất vật tư').value).toBe('Không áp dụng');
    expect(screen.queryByRole('button', { name: 'Lưu cách duyệt Đề xuất vật tư' })).toBeNull();
  });

  it('công tắc đơn mua bắt buộc gắn đề xuất đã duyệt lưu purchase.rules theo phiên bản hiện có', async () => {
    mockProcedures.mockResolvedValue([]);
    mockSave.mockResolvedValue({});
    render(<PurchaseApprovalSection settings={settings} canManage onSaved={jest.fn()} />);
    fireEvent.click(screen.getByLabelText(/Đơn mua bắt buộc gắn đề xuất đã duyệt/));
    await waitFor(() => expect(mockSave).toHaveBeenCalledWith('purchase.rules', { requireApprovedProposal: true }, 3));
  });

  it('không có quyền quản lý thì công tắc và các ô chọn bị khoá', () => {
    mockProcedures.mockResolvedValue([]);
    render(<PurchaseApprovalSection settings={settings} canManage={false} onSaved={jest.fn()} />);
    expect((screen.getByLabelText(/Đơn mua bắt buộc gắn đề xuất đã duyệt/) as HTMLInputElement).disabled).toBe(true);
    expect(box(PURCHASE, 'Cách duyệt của Đơn mua').disabled).toBe(true);
  });
});
