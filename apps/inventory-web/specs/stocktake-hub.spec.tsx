import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from '@enterprise-platform/shared-ui';
import {
  InventoryPermissionsContext,
  StocktakeHub,
  isSelfApprovalBlocked,
} from '@enterprise-platform/feature-inventory';

// Màn kiểm kê (ISS-BE-001): ẩn nút tự duyệt, nút ghi sổ lại cho đợt đã duyệt, lý do huỷ bắt buộc, lỗi hiện bằng toast.
const mockApi = {
  loadStocktakes: jest.fn(),
  loadStocktakeLines: jest.fn(),
  loadCurrentUserId: jest.fn(),
  loadInventorySettings: jest.fn(),
  approveAndPostStocktake: jest.fn(),
  postStocktake: jest.fn(),
  cancelStocktakeSession: jest.fn(),
};

jest.mock('../../../packages/features/inventory/src/lib/inventory-api', () => ({
  loadStocktakes: (...args: unknown[]) => mockApi.loadStocktakes(...args),
  loadStocktakeLines: (...args: unknown[]) => mockApi.loadStocktakeLines(...args),
  loadCurrentUserId: (...args: unknown[]) => mockApi.loadCurrentUserId(...args),
  loadInventorySettings: (...args: unknown[]) => mockApi.loadInventorySettings(...args),
  approveAndPostStocktake: (...args: unknown[]) => mockApi.approveAndPostStocktake(...args),
  postStocktake: (...args: unknown[]) => mockApi.postStocktake(...args),
  cancelStocktakeSession: (...args: unknown[]) => mockApi.cancelStocktakeSession(...args),
  createStocktakeSession: jest.fn(),
  startStocktakeCounting: jest.fn(),
  saveStocktakeLines: jest.fn(),
  submitStocktakeForApproval: jest.fn(),
  rejectStocktakeSession: jest.fn(),
  loadAuditorCandidates: jest.fn(async () => []),
}));

const WORKSPACE = { warehouses: [], materials: [], assets: [], stock: [] };

function session(patch: Record<string, unknown> = {}) {
  return {
    id: 'st-1',
    code: 'KK-0001',
    title: 'Kiểm kê tháng 11',
    warehouseId: 'w1',
    warehouseCode: 'KHO-1',
    status: 'PENDING_APPROVAL',
    scopeType: 'ALL',
    leadAuditor: 'Thủ kho',
    totalItems: 2,
    countedItems: 2,
    differenceItems: 1,
    totalVarianceValue: 0,
    createdAt: '2026-11-20T01:00:00Z',
    updatedAt: '2026-11-20T01:00:00Z',
    createdBy: 'u-creator',
    submittedBy: 'u-creator',
    ...patch,
  };
}

function settings(allowSelfApproval: boolean) {
  return { 'documents.approval': { value: { allowSelfApproval }, version: 1 } };
}

function line(patch: Record<string, unknown> = {}) {
  return {
    id: 'l-1',
    sessionId: 'st-1',
    materialId: 'm1',
    materialCode: 'VT-001',
    materialName: 'Cáp điện 3x2.5',
    unit: 'Mét',
    binLocation: 'Khu A / Kệ 1',
    systemQuantity: 10,
    difference: 0,
    status: 'UNCOUNTED',
    ...patch,
  };
}

async function setup(options: {
  lines?: Record<string, unknown>[];
  sessions?: Record<string, unknown>[];
  open?: boolean;
  session?: Record<string, unknown>;
  viewerId?: string;
  allowSelfApproval?: boolean;
  canApprove?: boolean;
  canCreate?: boolean;
}) {
  mockApi.loadStocktakes.mockResolvedValue(options.sessions ?? [session(options.session)]);
  mockApi.loadStocktakeLines.mockResolvedValue(options.lines ?? []);
  mockApi.loadCurrentUserId.mockResolvedValue(options.viewerId);
  mockApi.loadInventorySettings.mockResolvedValue(settings(options.allowSelfApproval ?? false));
  const onNotice = jest.fn();
  render(
    <InventoryPermissionsContext.Provider
      value={{
        canManage: false,
        canWriteTransactions: false,
        canWriteQuality: false,
        canApproveDocuments: false,
        canCreateStocktake: options.canCreate ?? false,
        canApproveStocktake: options.canApprove ?? true,
      }}
    >
      <StocktakeHub workspace={WORKSPACE as never} onNotice={onNotice} />
    </InventoryPermissionsContext.Provider>,
  );
  // Màn mở ở danh sách đợt; bấm dòng để vào hồ sơ đợt.
  if (options.open !== false) {
    fireEvent.click(await screen.findByText('KK-0001'));
    await screen.findByText('KK-0001', { selector: 'h2' });
  }
  return { onNotice };
}

async function waitForSettings() {
  await waitFor(() => expect(mockApi.loadInventorySettings).toHaveBeenCalled());
  await waitFor(() => expect(mockApi.loadCurrentUserId).toHaveBeenCalled());
}

describe('StocktakeHub', () => {
  let alertSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    alertSpy = jest.spyOn(window, 'alert').mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    alertSpy.mockRestore();
  });

  it('isSelfApprovalBlocked chỉ chặn người lập/gửi duyệt khi không cho tự duyệt', () => {
    const s = { createdBy: 'a', submittedBy: 'b' };
    expect(isSelfApprovalBlocked(s, 'a', false)).toBe(true);
    expect(isSelfApprovalBlocked(s, 'b', false)).toBe(true);
    expect(isSelfApprovalBlocked(s, 'c', false)).toBe(false);
    expect(isSelfApprovalBlocked(s, 'a', true)).toBe(false);
    // Chưa biết người xem thì để server quyết.
    expect(isSelfApprovalBlocked(s, undefined, false)).toBe(false);
  });

  it('người lập đợt không thấy nút "Duyệt & Ghi sổ" khi tắt tự duyệt', async () => {
    await setup({ viewerId: 'u-creator' });
    await screen.findByText('Bạn đã lập hoặc gửi duyệt đợt này, cần người khác duyệt.');
    expect(screen.queryByRole('button', { name: /Duyệt & Ghi sổ/ })).toBeNull();
  });

  it('người lập thấy nút duyệt khi cấu hình cho tự duyệt', async () => {
    await setup({ viewerId: 'u-creator', allowSelfApproval: true });
    await waitForSettings();
    expect(await screen.findByRole('button', { name: /Duyệt & Ghi sổ/ })).toBeTruthy();
    expect(screen.queryByText('Bạn đã lập hoặc gửi duyệt đợt này, cần người khác duyệt.')).toBeNull();
  });

  it('người duyệt khác thấy nút, lỗi duyệt hiện bằng toast thay vì alert', async () => {
    const errorSpy = jest.spyOn(toast, 'error').mockImplementation(() => 'toast-id');
    mockApi.approveAndPostStocktake.mockRejectedValue(new Error('Bạn không có quyền duyệt và ghi sổ kiểm kê kho.'));
    await setup({ viewerId: 'u-approver' });
    await waitForSettings();
    fireEvent.click(await screen.findByRole('button', { name: /Duyệt & Ghi sổ/ }));
    // Popconfirm hỏi lại; nút xác nhận cùng nhãn.
    const confirmButtons = await screen.findAllByRole('button', { name: /Duyệt & Ghi sổ/ });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);
    await waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith(
        'Không thể duyệt và ghi sổ: Bạn không có quyền duyệt và ghi sổ kiểm kê kho.',
      ),
    );
    expect(alertSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('đợt APPROVED có nút "Ghi sổ" gọi ghi sổ lại, bấm nhanh hai lần chỉ gọi một lần', async () => {
    let resolvePost: (value: unknown) => void = () => undefined;
    mockApi.postStocktake.mockImplementation(
      () => new Promise((resolve) => {
        resolvePost = resolve;
      }),
    );
    const { onNotice } = await setup({ session: { status: 'APPROVED' }, viewerId: 'u-approver' });
    const button = await screen.findByRole('button', { name: /^Ghi sổ$/ });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(mockApi.postStocktake).toHaveBeenCalledTimes(1);
    expect(mockApi.postStocktake).toHaveBeenCalledWith('st-1');
    expect(mockApi.approveAndPostStocktake).not.toHaveBeenCalled();
    resolvePost({ session: session({ status: 'POSTED', documentCode: 'DC-0001' }) });
    await waitFor(() => expect(onNotice).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /^Ghi sổ$/ })).toBeNull();
    // Không có giữ chỗ thiếu hàng thì không có dải cảnh báo.
    expect(screen.queryByText(/giữ chỗ không còn đủ hàng/)).toBeNull();
  });

  const shortfall = (patch: Record<string, unknown> = {}) => ({
    materialCode: 'VT-001',
    materialName: 'Cáp điện 3x2.5',
    unit: 'Mét',
    warehouseCode: 'KHO-1',
    quantity: 5,
    reserved: 8,
    shortfall: 3,
    reservationCodes: ['GH-0001'],
    ...patch,
  });

  it('ghi sổ xong mà có giữ chỗ không còn đủ hàng: hiện cảnh báo vàng nêu mã, số thiếu, mã giữ chỗ; đóng được', async () => {
    mockApi.approveAndPostStocktake.mockResolvedValue({
      session: session({ status: 'POSTED', documentCode: 'DC-0001' }),
      reservationShortfalls: [shortfall(), shortfall({ materialCode: 'VT-002', shortfall: 1.5, reservationCodes: [] })],
    });
    const { onNotice } = await setup({ viewerId: 'u-approver' });
    fireEvent.click(await screen.findByRole('button', { name: /Duyệt & Ghi sổ/ }));
    const confirmButtons = await screen.findAllByRole('button', { name: /Duyệt & Ghi sổ/ });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);

    const banner = await screen.findByRole('status');
    expect(banner.textContent).toContain('Có 2 giữ chỗ không còn đủ hàng sau điều chỉnh:');
    expect(banner.textContent).toContain('VT-001 (kho KHO-1) thiếu 3 Mét: giữ 8, tồn thực tế 5, giữ chỗ GH-0001');
    expect(banner.textContent).toContain('VT-002');
    expect(banner.textContent).toContain('không tự hủy giữ chỗ');
    expect(banner.className).toContain('bg-amber-50');
    expect(onNotice).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Đóng cảnh báo giữ chỗ' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('ghi sổ lại (đợt đã duyệt) cũng hiện cảnh báo giữ chỗ thiếu hàng', async () => {
    mockApi.postStocktake.mockResolvedValue({
      session: session({ status: 'POSTED' }),
      reservationShortfalls: [shortfall()],
    });
    await setup({ session: { status: 'APPROVED' }, viewerId: 'u-approver' });
    fireEvent.click(await screen.findByRole('button', { name: /^Ghi sổ$/ }));
    expect((await screen.findByRole('status')).textContent).toContain('Có 1 giữ chỗ không còn đủ hàng sau điều chỉnh');
  });

  it('cảnh báo gọn khi nhiều mã: nêu 5 mã đầu rồi "và n mã khác"', async () => {
    mockApi.approveAndPostStocktake.mockResolvedValue({
      session: session({ status: 'POSTED' }),
      reservationShortfalls: Array.from({ length: 7 }, (_, index) => shortfall({ materialCode: `VT-${index + 1}` })),
    });
    await setup({ viewerId: 'u-approver' });
    fireEvent.click(await screen.findByRole('button', { name: /Duyệt & Ghi sổ/ }));
    const confirmButtons = await screen.findAllByRole('button', { name: /Duyệt & Ghi sổ/ });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);
    const banner = await screen.findByRole('status');
    expect(banner.textContent).toContain('Có 7 giữ chỗ');
    expect(banner.textContent).toContain('VT-5 ');
    expect(banner.textContent).not.toContain('VT-6 ');
    expect(banner.textContent).toContain('và 2 mã khác');
  });

  it('không có quyền duyệt thì không có nút "Ghi sổ" cho đợt APPROVED', async () => {
    await setup({ session: { status: 'APPROVED' }, viewerId: 'u-approver', canApprove: false });
    await screen.findByText('KK-0001', { selector: 'h2' });
    expect(screen.queryByRole('button', { name: /^Ghi sổ$/ })).toBeNull();
  });

  it('huỷ đợt bắt buộc nhập lý do và gửi đúng lý do người dùng nhập', async () => {
    mockApi.cancelStocktakeSession.mockResolvedValue(session({ status: 'CANCELLED', cancelReason: 'Sai phạm vi kho' }));
    const { onNotice } = await setup({ session: { status: 'DRAFT' }, canCreate: true, viewerId: 'u-creator' });
    fireEvent.click(await screen.findByRole('button', { name: 'Hủy đợt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận hủy đợt' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Vui lòng nhập lý do hủy đợt kiểm kê.');
    expect(mockApi.cancelStocktakeSession).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Lý do hủy đợt/), { target: { value: '  Sai phạm vi kho  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận hủy đợt' }));
    await waitFor(() => expect(mockApi.cancelStocktakeSession).toHaveBeenCalledWith('st-1', 'Sai phạm vi kho'));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith('Đã hủy đợt kiểm kê KK-0001.'));
    expect(screen.queryByRole('button', { name: 'Xác nhận hủy đợt' })).toBeNull();
  });
  it('màn mở ở danh sách đợt dạng bảng chuẩn: bấm tiêu đề để sắp xếp, có chân phân trang', async () => {
    await setup({
      open: false,
      sessions: [
        session({ id: 'st-1', code: 'KK-0001', title: 'Đợt Bắc', status: 'COUNTING' }),
        session({ id: 'st-2', code: 'KK-0002', title: 'Đợt An', status: 'POSTED' }),
        session({ id: 'st-3', code: 'KK-0003', title: 'Đợt Cường', status: 'DRAFT' }),
      ],
    });
    const table = await screen.findByRole('table', { name: 'Danh sách đợt kiểm kê' });
    const titles = () => Array.from(table.querySelectorAll('tbody tr')).map((row) => row.querySelector('td')?.textContent ?? '');
    expect(titles()[0]).toContain('Đợt Bắc');
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Đợt kiểm kê' }));
    expect(titles()[0]).toContain('Đợt An');
    expect(titles()[2]).toContain('Đợt Cường');
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Đợt kiểm kê' }));
    expect(titles()[0]).toContain('Đợt Cường');
    // Chân phân trang chuẩn và tay nắm kéo co giãn cột.
    expect(screen.getByText('Trang 1 / 1')).toBeTruthy();
    expect(screen.getByRole('separator', { name: 'Đổi độ rộng cột Đợt kiểm kê' })).toBeTruthy();
  });

  it('lọc danh sách đợt theo ô tìm và bỏ lọc bằng "Xoá bộ lọc"', async () => {
    await setup({
      open: false,
      sessions: [
        session({ id: 'st-1', code: 'KK-0001', title: 'Đợt Bắc' }),
        session({ id: 'st-2', code: 'KK-0002', title: 'Đợt An' }),
      ],
    });
    await screen.findByText('Đợt Bắc');
    fireEvent.change(screen.getByLabelText('Tìm đợt kiểm kê'), { target: { value: 'KK-0002' } });
    expect(screen.queryByText('Đợt Bắc')).toBeNull();
    expect(screen.getByText('Đợt An')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xoá bộ lọc' }));
    expect(screen.getByText('Đợt Bắc')).toBeTruthy();
  });

  it('bảng kiểm đếm: ô thực đếm căn phải, nhập số tính ngay chênh lệch và đánh dấu có thay đổi', async () => {
    await setup({ session: { status: 'COUNTING' }, canCreate: true, viewerId: 'u-creator', lines: [line()] });
    const table = await screen.findByRole('table', { name: 'Bảng kiểm đếm' });
    // Tiêu đề cột số cùng căn phải với ô dữ liệu.
    expect(screen.getByRole('columnheader', { name: /Thực đếm/ }).className).toContain('text-right');
    expect(screen.getByRole('columnheader', { name: /Tồn sổ/ }).className).toContain('text-right');
    // ĐVT là cột riêng (chữ căn trái), cột số chỉ có số.
    expect(screen.getByRole('columnheader', { name: /ĐVT/ }).className).toContain('text-left');
    expect(screen.getByText('Mét').closest('td')?.className).toContain('text-left');
    const input = (await screen.findByLabelText('Thực đếm của VT-001')) as HTMLInputElement;
    expect(input.style.textAlign).toBe('right');
    fireEvent.change(input, { target: { value: '8' } });
    // Lệch -2 hiện đỏ ở cột Lệch; nút Lưu chuyển sang "Lưu thay đổi *".
    expect(table.querySelector('tbody tr')?.textContent).toContain('-2');
    expect(screen.getByRole('button', { name: /Lưu thay đổi/ })).toBeTruthy();
  });

  it('bảng kiểm đếm không cắt chữ "…" và chuyển lọc theo trạng thái đếm', async () => {
    await setup({
      session: { status: 'COUNTING' },
      canCreate: true,
      lines: [
        line({ id: 'l-1', materialCode: 'VT-001', actualQuantity: 10, status: 'MATCHED' }),
        line({ id: 'l-2', materialCode: 'VT-002', materialName: 'Tên vật tư rất dài '.repeat(8) }),
      ],
    });
    const table = await screen.findByRole('table', { name: 'Bảng kiểm đếm' });
    expect(table.querySelectorAll('.truncate, .text-ellipsis, .whitespace-nowrap').length).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: /Chưa đếm/ }));
    expect(screen.queryByText('VT-001')).toBeNull();
    expect(screen.getByText('VT-002')).toBeTruthy();
  });
});
