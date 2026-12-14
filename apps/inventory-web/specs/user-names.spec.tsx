import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import {
  MaterialHistorySection,
  loadUserNames,
  resetUserNamesForTest,
  userLabel,
} from '@enterprise-platform/feature-inventory';

const USER_ID = 'fe5f4c6c-7881-4fe6-b882-481c352ba066';
const mockAuthFetch = jest.fn();
const mockHistory = jest.fn();

jest.mock('@enterprise-platform/shared-ui', () => ({
  // Các hàm và ô nhập dùng chung là mã thuần, dùng bản thật để test khớp hành vi trên giao diện.
  ...jest.requireActual('../../../packages/shared/ui/src/lib/currency-format'),
  ...jest.requireActual('../../../packages/shared/ui/src/lib/vn-number-input'),
  ...jest.requireActual('../../../packages/shared/ui/src/lib/close-guard'),
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
  formatDateTime: (value: string) => value,
  // Chân phân trang của bảng chuẩn dùng ô chọn số dòng; bản giả đủ cho test này (không thao tác với nó).
  SearchableSelect: () => null,
}));

jest.mock('../../../packages/features/inventory/src/lib/inventory-api', () => ({
  loadMaterialHistory: () => mockHistory(),
}));

const ROW = {
  id: 'h1',
  transactionCode: 'TXN-1793176477443-234',
  warehouseId: 'w1',
  materialId: 'm1',
  type: 'RECEIPT',
  quantity: 2,
  createdBy: USER_ID,
  createdAt: '2026-10-28T14:12:00Z',
  documentNumber: 'test',
};
const WAREHOUSES = [{ id: 'w1', code: 'K1', name: 'Kho Gia Lai', type: 'MAIN', isActive: true }] as never;

beforeEach(() => {
  resetUserNamesForTest();
  mockAuthFetch.mockReset();
  mockHistory.mockResolvedValue([ROW]);
});
afterEach(cleanup);

describe('userLabel', () => {
  const names = new Map([[USER_ID, 'Nguyễn Văn An']]);

  it('có trong danh bạ thì hiện tên; dữ liệu cũ lưu thẳng tên thì giữ nguyên', () => {
    expect(userLabel(names, USER_ID)).toBe('Nguyễn Văn An');
    expect(userLabel(names, 'Thủ kho')).toBe('Thủ kho');
  });

  it('id không tra được thì "Người dùng khác" (không hiện mã), chưa nạp xong thì "…", rỗng thì hiện dấu gạch', () => {
    expect(userLabel(names, '11111111-2222-3333-4444-555555555555')).toBe('Người dùng khác');
    expect(userLabel(names, '11111111-2222-3333-4444-555555555555', '—', false)).toBe('…');
    expect(userLabel(names, undefined)).toBe('—');
    expect(userLabel(names, '  ', 'Hệ thống')).toBe('Hệ thống');
  });
});

describe('loadUserNames', () => {
  it('đọc danh bạ Workspace và danh sách tên nền tảng một lần cho cả phiên', async () => {
    mockAuthFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ people: [{ userId: USER_ID, displayName: 'Nguyễn Văn An' }, { userId: 'x' }] }),
    });
    const first = await loadUserNames();
    await loadUserNames();
    expect(first.get(USER_ID)).toBe('Nguyễn Văn An');
    expect(first.has('x')).toBe(false);
    expect(mockAuthFetch).toHaveBeenCalledTimes(2);
    expect(mockAuthFetch.mock.calls.map((call) => call[0]).sort()).toEqual([
      '/api/platform/v1/user-names',
      '/api/workspace/v1/directory',
    ]);
  });

  it('E-05: Workspace không dùng được (không quyền, chưa bật) thì lấy tên từ danh sách tên của nền tảng', async () => {
    const OTHER = 'aaaaaaaa-1111-4222-8333-444444444444';
    mockAuthFetch.mockImplementation(async (path: string) =>
      path === '/api/workspace/v1/directory'
        ? { ok: false, status: 403, json: async () => ({}) }
        : {
            ok: true,
            json: async () => ({
              people: [
                { userId: OTHER, displayName: 'Trần Thị Thu' },
                { userId: USER_ID, displayName: 'Nguyễn Văn An', inactive: true },
              ],
            }),
          },
    );
    const names = await loadUserNames();
    expect(names.get(OTHER)).toBe('Trần Thị Thu');
    expect(names.get(USER_ID)).toBe('Nguyễn Văn An');
  });

  it('lỗi cả hai thì trả danh bạ rỗng và lần sau thử lại', async () => {
    mockAuthFetch.mockResolvedValue({ ok: false, status: 403, json: async () => ({}) });
    expect((await loadUserNames()).size).toBe(0);
    mockAuthFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ people: [{ userId: USER_ID, displayName: 'Nguyễn Văn An' }] }),
    });
    expect((await loadUserNames()).get(USER_ID)).toBe('Nguyễn Văn An');
  });
});

describe('Lịch sử xuất nhập: người thực hiện', () => {
  const material = { code: 'BO-DO', unit: 'Bộ', kind: 'STOCK' } as never;

  it('hiện tên người dùng thay cho id', async () => {
    mockAuthFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ people: [{ userId: USER_ID, displayName: 'Nguyễn Văn An' }] }),
    });
    render(<MaterialHistorySection material={material} warehouses={WAREHOUSES} />);
    expect(await screen.findByText('Nguyễn Văn An')).toBeTruthy();
    expect(screen.queryByText(USER_ID)).toBeNull();
  });

  it('không tra được tên thì "Người dùng khác", không để lộ mã', async () => {
    mockAuthFetch.mockRejectedValue(new Error('offline'));
    render(<MaterialHistorySection material={material} warehouses={WAREHOUSES} />);
    await waitFor(() => expect(screen.getByText('Người dùng khác')).toBeTruthy());
    expect(screen.queryByText(USER_ID)).toBeNull();
    expect(screen.queryByText('fe5f4c6c')).toBeNull();
  });

  it('số phiếu luôn là mã giao dịch; số hóa đơn nhập tay hiện dòng dưới khi có', async () => {
    mockAuthFetch.mockRejectedValue(new Error('offline'));
    mockHistory.mockResolvedValue([
      ROW,
      { ...ROW, id: 'h2', transactionCode: 'TXN-2', documentNumber: undefined },
    ]);
    render(<MaterialHistorySection material={material} warehouses={WAREHOUSES} />);
    expect(await screen.findByText('Hóa đơn: test')).toBeTruthy();
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows[0].textContent).toContain('TXN-1793176477443-234');
    expect(rows[1].textContent).toContain('TXN-2');
    // Dòng không có số hóa đơn thì không có dòng phụ.
    expect(rows[1].textContent).not.toContain('Hóa đơn');
    expect(screen.getAllByText(/^Hóa đơn:/)).toHaveLength(1);
  });
});
