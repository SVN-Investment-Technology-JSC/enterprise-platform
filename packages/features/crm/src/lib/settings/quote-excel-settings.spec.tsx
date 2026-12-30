/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { utils, write } from 'xlsx';
import type { QuoteExcelSettings } from '@enterprise-platform/contracts-crm';
import { quoteExcelLibrary } from '../quotes/quote-excel-library';
import { QuoteExcelPanel } from './quote-excel-settings';

const mockLoad = jest.fn(async (): Promise<QuoteExcelSettings> => ({ version: 0, templates: [] }));

const mockSave = jest.fn(async (input: QuoteExcelSettings) => ({ ...input, version: input.version + 1 }));
jest.mock('../crm-api', () => ({
  getQuoteExcelSettings: () => mockLoad(),
  saveQuoteExcelSettings: (input: QuoteExcelSettings) => mockSave(input),
  errorMessage: (error: Error) => error.message,
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  toast: { success: jest.fn() },
}));

describe('Cấu hình mẫu Excel báo giá', () => {
  beforeAll(() => {
    globalThis.ResizeObserver = class {
      observe = jest.fn();
      unobserve = jest.fn();
      disconnect = jest.fn();
    } as never;
  });
  beforeEach(() => { jest.clearAllMocks(); });

  it('chưa cấu hình thì không tự lưu, chọn mẫu đầu tiên mới tạo mặc định và không lưu dòng minh họa', async () => {
    render(<QuoteExcelPanel />);
    const choose = await screen.findByRole('button', { name: 'Xem và thêm Báo giá dịch vụ' });
    expect(screen.getAllByRole('button', { name: /Tải tệp mẫu/ })).toHaveLength(4);
    fireEvent.click(choose);
    expect(screen.getByText('Bảo trì hệ thống')).toBeTruthy();
    expect(mockSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Thêm vào mẫu công ty' }));
    await screen.findByText('Đã thêm');
    expect(mockSave).toHaveBeenCalledTimes(1);
    const [settings] = mockSave.mock.calls[0];
    expect(settings).toMatchObject({ version: 0, templates: [{ name: 'Báo giá dịch vụ', active: true, isDefault: true }] });
    expect(JSON.stringify(settings)).not.toContain('Bảo trì hệ thống');
    expect(screen.queryByRole('button', { name: 'Xem và thêm Báo giá dịch vụ' })).toBeNull();
  });

  it('xem, hủy rồi thêm mẫu khác vẫn giữ nguyên mặc định, mẫu tắt và phiên bản của công ty', async () => {
    const own = { ...quoteExcelLibrary[1].template, id: 'company', name: 'Mẫu riêng POSO', heading: 'POSO', isDefault: true };
    const off = { ...quoteExcelLibrary[2].template, id: 'old', active: false };
    const original = JSON.stringify([own, off]);
    mockLoad.mockResolvedValueOnce({ version: 8, templates: [own, off] });
    render(<QuoteExcelPanel />);
    const select = await screen.findByRole('button', { name: 'Xem và thêm Báo giá cơ bản' });
    fireEvent.click(select);
    expect((screen.getByLabelText('Đặt làm mẫu mặc định') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    expect(mockSave).not.toHaveBeenCalled();
    fireEvent.click(select);
    fireEvent.click(screen.getByRole('button', { name: 'Thêm vào mẫu công ty' }));
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
    const [saved] = mockSave.mock.calls[0];
    expect(saved.version).toBe(8);
    expect(JSON.stringify(saved.templates.slice(0, 2))).toBe(original);
    expect(saved.templates[2]).toMatchObject({ name: 'Báo giá cơ bản', active: true, isDefault: false });
  });

  it('chỉ đổi mặc định khi chủ động chọn và không thay cấu trúc mẫu cũ', async () => {
    const old = { ...quoteExcelLibrary[0].template, id: 'current', name: 'Mẫu riêng', isDefault: true };
    mockLoad.mockResolvedValueOnce({ version: 3, templates: [old] });
    render(<QuoteExcelPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Xem và thêm Báo giá thiết bị' }));
    fireEvent.click(screen.getByLabelText('Đặt làm mẫu mặc định'));
    fireEvent.click(screen.getByRole('button', { name: 'Thêm vào mẫu công ty' }));
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
    expect(mockSave.mock.calls[0][0].templates).toEqual([
      { ...old, isDefault: false }, expect.objectContaining({ isDefault: true, name: 'Báo giá thiết bị' }),
    ]);
    expect(old.isDefault).toBe(true);
  });

  it('tải mẫu, xem trước và lưu cột dùng chung, loại bỏ dữ liệu của khách cũ', async () => {
    render(<QuoteExcelPanel />);
    await screen.findByText(/Chưa có mẫu riêng/);
    fireEvent.click(screen.getByRole('button', { name: 'Thêm mẫu Excel' }));
    const book = utils.book_new();
    utils.book_append_sheet(book, utils.aoa_to_sheet([
      ['Khách cũ'],
      ['Tên hàng', 'Đơn giá', 'SL', 'ĐVT', 'Thành tiền'],
      ['Cáp dùng thử', 100, 3, 'm', 300],
    ]), 'Báo giá điện');
    const data = write(book, { type: 'array', bookType: 'xlsx' });
    const file = { name: 'bang-gia.xlsx', size: data.byteLength, arrayBuffer: async () => data };
    fireEvent.change(screen.getByLabelText('Tệp Excel mẫu'), { target: { files: [file] } });
    expect(await screen.findByText('Cáp dùng thử')).toBeTruthy();
    expect(mockSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu mẫu' }));
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
    const [settings] = mockSave.mock.calls[0];
    expect(settings).toMatchObject({
      version: 0, templates: [{
        name: 'Báo giá điện', active: true, isDefault: true, headerRow: 2, firstRow: 3,
        columns: { name: 0, material: 1, quantity: 2, unit: 3, amount: 4 },
      }],
    });
    expect(JSON.stringify(settings)).not.toMatch(/Khách cũ|Cáp dùng thử/);
    expect(await screen.findByText('Báo giá điện')).toBeTruthy();
  });
});
